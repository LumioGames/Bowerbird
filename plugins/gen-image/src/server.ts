/**
 * Official optional built-in image generation plugin (`bowerbird.gen-image`).
 * Supports OpenAI gpt-image-2.6-sunburst / gpt-image-2.6-flare / gpt-image-1.5, Google Gemini/Imagen (Nano Banana 3
 * through the Interactions API, ADR-110), and OpenAI-compatible Diffusion gateways, with post-gen PNG quality
 * inspection and masked composite lock. Each gateway's own model list can be pulled into its profile (ADR-111).
 */
import fs from 'node:fs'
import path from 'node:path'
import { defineServerPlugin, LocalizedError, type CandidateFile, type PluginContext } from '@bowerbird/plugin-sdk'
import { msg } from './messages.en.js'
import { materializeMessage, type DiagnosticStep, type IoRouteRule } from '@bowerbird/schema'
import {
  fetchGateway, gatewayDetail, gatewayError, gatewayFailureMessage, gatewayKey, gatewayObject, invalidGatewayUrl, isGatewayUrl, readGatewayJson, redactGatewayText,
  unexpectedGatewayResponse, normalizeImagePng, inspectGeneratedPng, callOpenAiImages, compositeMaskedEdit, ConcurrencyPool, previewOpenAiImagesRequest,
  resolveSizeFromResAspect, summarizeDiagnostics, validateEditLayer, validateOpenAiImageSize, type OpenAiImageInput
} from '@bowerbird/pipeline-kit'
import { creatorParams } from '@bowerbird/schema'
import { composeFullPrompt, IMAGE_KIND_PRESETS } from './presets.js'
import {
  buildDynamicImageSchema, findProfileForModel, isDiffusionModel, isGeminiModel, type ImageGatewayProfile
} from './schema.js'
import { callNanoBanana, geminiNoImage, isNanoBanana3, nanoBananaMaskMargin, planNanoBanana } from './nano-banana.js'
import { listGatewayModels } from './model-list.js'

const DEFAULT_PROFILES: ImageGatewayProfile[] = [
  {
    id: 'openai-images',
    name: 'OpenAI Images',
    protocol: 'openai-images',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-1.5']
  },
  {
    id: 'google-gemini',
    name: 'Google Gemini',
    protocol: 'google-gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-nano-banana-3', 'gemini-2.5-flash-image']
  }
]

const IO_ROUTES: IoRouteRule[] = [
  {
    id: 'text-to-image',
    accepts: [{ kind: 'text', min: 0, max: 1 }],
    produces: 'image',
    modeLabel: '文生图'
  },
  {
    id: 'image-edit',
    accepts: [{ kind: 'image', min: 1, max: 6 }, { kind: 'text', min: 0, max: 1 }],
    produces: 'image',
    modeLabel: '多图参考 / 编辑',
    supportsEditMask: true
  }
]

interface GenParams {
  model?: string
  prompt?: string
  kind?: string
  n?: number
  size?: string
  customSize?: string
  res?: '1k' | '2k' | '4k' | '8k'
  aspect?: string
  quality?: string
  complexity?: string
  background?: 'auto' | 'opaque' | 'transparent'
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif'
  outputCompression?: number
  frameCount?: number
  frameDurationMs?: number
  moderation?: 'auto' | 'low'
  inputFidelity?: 'high' | 'low'
  grid?: string
  negativePrompt?: string
  cfg?: number
  seed?: number
  refWeights?: Array<{ adapter: string; weight: number }>
  denoise?: number
  compositeOutsideMask?: boolean
  /** Optional base64-encoded transparent PNG markup layer from canvas local edit modal. */
  markupPngBase64?: string
  /** Optional base64-encoded alpha mask PNG from canvas local edit modal. */
  maskPngBase64?: string
}

const pool = new ConcurrencyPool(3)
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const isPngBytes = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(8, bytes.byteLength)).equals(PNG_MAGIC)

function imageOutput(p: GenParams, gemini: boolean) {
  const locking = Boolean(p.maskPngBase64 || p.markupPngBase64) && p.compositeOutsideMask !== false
  const format = locking || gemini ? 'png' : p.outputFormat ?? 'png'
  return { format, locking }
}

function readProfiles(ctx: PluginContext): ImageGatewayProfile[] {
  const raw = ctx.settings.get<ImageGatewayProfile[]>('profiles')
  return Array.isArray(raw) && raw.length ? raw : DEFAULT_PROFILES
}

function decodeBase64Png(b64: string, name: string): OpenAiImageInput {
  const clean = b64.replace(/^data:image\/\w+;base64,/, '')
  return { bytes: new Uint8Array(Buffer.from(clean, 'base64')), name, mime: 'image/png' }
}

async function callGeminiImage(opts: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  inputs: OpenAiImageInput[]
  signal: AbortSignal
  n: number
  aspect?: string
}): Promise<{ requestId: string; images: Array<{ bytes: Uint8Array }> }> {
  const base = opts.baseUrl.replace(/\/+$/, '')
  const imagen = /^imagen-/i.test(opts.model)
  if (imagen && opts.inputs.length) throw new LocalizedError(materializeMessage(msg`Imagen 文生图不接受参考图`))
  const url = `${base}/models/${encodeURIComponent(opts.model)}:${imagen ? 'predict' : 'generateContent'}`
  const parts: Array<Record<string, unknown>> = [{ text: opts.prompt }]
  for (const inp of opts.inputs) {
    const bytes = inp.bytes ?? (inp.path ? await fs.promises.readFile(inp.path) : null)
    if (!bytes) continue
    parts.push({ inlineData: { mimeType: inp.mime ?? 'image/png', data: Buffer.from(bytes).toString('base64') } })
  }
  const res = await fetchGateway(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
    body: JSON.stringify(imagen ? {
      instances: [{ prompt: opts.prompt }], parameters: { sampleCount: opts.n, aspectRatio: opts.aspect ?? '1:1' }
    } : {
      contents: [{ parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: opts.aspect ?? '1:1' } }
    }),
    signal: AbortSignal.any([opts.signal, AbortSignal.timeout(5 * 60_000)])
  }, opts.apiKey)
  const headerId = res.headers.get('x-request-id')
  const requestId = redactGatewayText(headerId ?? '(无)', opts.apiKey)
  const reply = await readGatewayJson(res, opts.apiKey)
  if (!res.ok || reply?.error) {
    const id = headerId === null ? msg`(无)` : requestId
    throw new LocalizedError(gatewayFailureMessage(msg`Gemini HTTP ${res.status}（${id}）`, reply, opts.apiKey, 'gemini', res.status))
  }
  const json = reply as {
    predictions?: Array<{ bytesBase64Encoded?: string }>
    candidates?: Array<{ finishReason?: unknown; content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>
    promptFeedback?: { blockReason?: unknown }
  } | undefined
  if (!json || !Array.isArray(imagen ? json.predictions : json.candidates)) {
    throw geminiNoImage(res.status, opts.apiKey, { blockReason: json?.promptFeedback?.blockReason }, false)
  }
  const images: Array<{ bytes: Uint8Array }> = []
  for (const p of Array.isArray(json.predictions) ? json.predictions : []) {
    if (typeof p?.bytesBase64Encoded === 'string' && p.bytesBase64Encoded) images.push({ bytes: Buffer.from(p.bytesBase64Encoded, 'base64') })
  }
  for (const cand of Array.isArray(json.candidates) ? json.candidates : []) {
    for (const part of Array.isArray(cand?.content?.parts) ? cand.content.parts : []) {
      if (typeof part?.inlineData?.data === 'string' && part.inlineData.data) images.push({ bytes: new Uint8Array(Buffer.from(part.inlineData.data, 'base64')) })
    }
  }
  if (!images.length) {
    const candidates = Array.isArray(json.candidates) ? json.candidates : []
    throw geminiNoImage(res.status, opts.apiKey, {
      blockReason: json.promptFeedback?.blockReason, finishReasons: candidates.map(c => c?.finishReason)
    })
  }
  return { requestId, images }
}

/** Some proxies report authentication errors with HTTP 200. Avoid buffering a whole model catalogue. */
async function readProbeJson(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return
  const bytes = new Uint8Array(64 * 1024)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return gatewayObject(JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))))
      if (length + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {})
        return
      }
      bytes.set(value, length)
      length += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
}

async function checkGateway(profile: ImageGatewayProfile) {
  const start = performance.now()
  const apiKey = gatewayKey(profile.apiKey)
  if (!apiKey) return { ok: false, message: '尚未填写 API Key' }
  const google = profile.protocol === 'google-gemini'
  if (!isGatewayUrl(profile.baseUrl.trim())) return { ok: false, message: invalidGatewayUrl.source }
  try {
    const url = new URL(profile.baseUrl.trim().replace(/\/+$/, '') + '/models')
    const resp = await fetch(url, {
      headers: google ? { 'x-goog-api-key': apiKey } : { Authorization: 'Bearer ' + apiKey },
      signal: AbortSignal.timeout(10_000)
    })
    const latencyMs = Math.round(performance.now() - start)
    const json = resp.ok ? await readProbeJson(resp).catch(() => undefined) : await readGatewayJson(resp, apiKey)
    if (resp.ok && !(json && Object.hasOwn(json, 'error'))) {
      return { ok: true, status: resp.status, latencyMs, message: `连通正常（${latencyMs} ms）` }
    }
    const detail = gatewayDetail(google ? 'gemini' : 'openai', json, apiKey)
    return { ok: false, status: resp.status, latencyMs, message: detail ? `HTTP ${resp.status}，${detail}` : unexpectedGatewayResponse(resp.status).source }
  } catch (e) {
    return { ok: false, message: `无法连接网关，请检查地址和网络（${gatewayError(e, apiKey).message}）` }
  }
}

export default defineServerPlugin({
  activate(ctx) {

    ctx.register.creator({
      id: 'generate',
      displayName: '生成图片',
      acceptsCandidates: true,
      ioRoutes: IO_ROUTES,
      inputs: [
        { role: 'input', displayName: '输入图', formats: ['image'], required: false },
        { role: 'reference', displayName: '参考图', formats: ['image'], required: false }
      ],
      params: buildDynamicImageSchema({ inputKinds: [], inputCount: 0 }, readProfiles(ctx), ctx.settings.get<string>('defaultModel')).schema,
      getParams(query) {
        return buildDynamicImageSchema(query, readProfiles(ctx), ctx.settings.get<string>('defaultModel') ?? 'gpt-image-2.6-sunburst')
      },
      outputExtension(params) {
        const p = (params ?? {}) as GenParams
        const model = String(p.model ?? ctx.settings.get<string>('defaultModel') ?? 'gpt-image-2.6-sunburst').trim()
        const profile = findProfileForModel(readProfiles(ctx), model, ctx.settings.get<string>('defaultProfileId') ?? 'openai-images')
        const { format } = imageOutput(p, !isDiffusionModel(model, profile) && isGeminiModel(model, profile))
        return format === 'jpeg' ? '.jpg' : '.' + format
      },
      async run(request, job) {
        const supplied = (request.params ?? {}) as Record<string, unknown>
        const profiles = readProfiles(ctx)
        const defaultModel = ctx.settings.get<string>('defaultModel') ?? 'gpt-image-2.6-sunburst'
        const defaultProfileId = ctx.settings.get<string>('defaultProfileId') ?? 'openai-images'
        const styleAnchor = ctx.settings.get<string>('styleAnchor') ?? ''
        const model = String(supplied.model ?? defaultModel).trim()
        const sources = request.sourceInputs ?? request.inputs
        const { schema } = buildDynamicImageSchema({
          modelId: model, inputKinds: sources.map(() => 'image'), inputCount: sources.length
        }, profiles, defaultModel)
        const p = creatorParams(schema, supplied, request.locale) as GenParams
        if (supplied.n == null && (job.delivery !== 'pick' || job.replaceAssetId)) p.n = 1
        const profile = findProfileForModel(profiles, model, defaultProfileId)
        if (!profile) throw new LocalizedError(materializeMessage(msg`没有可用的生图网关配置`))

        const promptText = String(p.prompt ?? '').trim()
        if (!promptText) throw new LocalizedError(materializeMessage(msg`请填写提示词`))
        if (p.kind && !Object.hasOwn(IMAGE_KIND_PRESETS, p.kind)) throw new LocalizedError(materializeMessage(msg`不支持的美术类型`))
        const preset = p.kind ? IMAGE_KIND_PRESETS[p.kind] : undefined
        const grid = p.grid ?? (p.kind === 'turnaround' ? ctx.settings.get<string>('defaultTurnaroundGrid') ?? '2x2' : undefined)
        if (p.kind === 'turnaround' && grid !== '2x2' && grid !== '1x4') throw new LocalizedError(materializeMessage(msg`四视图网格应为 2x2 或 1x4`))
        const views = preset?.views && grid === '1x4' ? { ...preset.views, rows: 1, cols: 4 } : preset?.views
        const fullPrompt = composeFullPrompt(promptText, { kind: p.kind, grid, styleAnchor })

        // Resolve input asset files
        const inputs: OpenAiImageInput[] = []
        for (const inp of request.sourceInputs ?? request.inputs) {
          if ('candidate' in inp) {
            if (inp.candidate.kind !== 'image') throw new LocalizedError(materializeMessage(msg`需要图片候选`))
            inputs.push(inp.candidate)
            continue
          }
          const fp = await ctx.library.filePath(inp.asset.id)
          if (!fp) throw new LocalizedError(materializeMessage(msg`找不到输入资产文件：${inp.asset.name}`))
          const ext = path.extname(fp).slice(1).toLowerCase()
          inputs.push({ path: fp, name: path.basename(fp), mime: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` })
        }

        const isDiff = isDiffusionModel(model, profile)
        const isGem = !isDiff && isGeminiModel(model, profile)
        // Only this model goes through the Interactions API; the other Gemini models keep generateContent / predict.
        const isNb3 = isGem && isNanoBanana3(model)
        const { format, locking } = imageOutput(p, isGem)
        const background = p.background
        let size = isGem ? undefined : p.size === 'custom' ? p.customSize : p.size
        // `auto` is the Nano Banana 3 form's "not chosen"; left over on a node switched to another model it means the same.
        const aspectGiven = p.aspect && p.aspect !== 'auto' ? p.aspect : undefined
        if (!isGem && (p.res || aspectGiven)) {
          size = resolveSizeFromResAspect((p.res ?? '1k') as '1k' | '2k' | '4k', aspectGiven ?? '1:1')
        }
        if (size && size !== 'auto') {
          const ck = validateOpenAiImageSize(size, { format })
          if (!ck.ok) throw new LocalizedError(ck.errorI18n)
          size = ck.normalized
        }

        const mask = p.maskPngBase64 ? decodeBase64Png(p.maskPngBase64, 'mask.png') : undefined
        const markup = p.markupPngBase64 ? decodeBase64Png(p.markupPngBase64, 'markup.png') : undefined
        const editLayer = markup ?? mask
        let baseSize: { width: number; height: number } | undefined
        if (editLayer?.bytes) {
          const original = inputs[0]?.bytes ?? inputs[0]?.path
          if (isNb3 && markup) throw new LocalizedError(materializeMessage(msg`${model} 没有标注图层（markup）：请改用遮罩局部编辑，或把画了标注的图连成参考图并在提示词里说明`))
          if (!original || (isGem && !isNb3) || (mask && markup)) throw new LocalizedError(materializeMessage(msg`编辑需要一张底图和一个受支持的 PNG 图层`))
          baseSize = await validateEditLayer(original, editLayer.bytes)
        }
        const count = Number(p.n)
        if (!Number.isInteger(count) || count < 1 || count > 4) throw new LocalizedError(materializeMessage(msg`候选数量必须为 1 到 4 的整数`))
        if (job.replaceAssetId && job.delivery !== 'pick' && count > 1) throw new LocalizedError(materializeMessage(msg`替换资产时只能生成一个输出`))
        if (isGem && !isNb3 && !isGatewayUrl(profile.baseUrl.trim())) throw new LocalizedError(invalidGatewayUrl)
        const nanoBanana = isNb3 ? await planNanoBanana({
          baseUrl: profile.baseUrl, model, prompt: fullPrompt, inputs, mask: mask?.bytes,
          params: { ...p, background }, preset
        }) : null
        const imageRequest = {
          baseUrl: profile.baseUrl, model, prompt: fullPrompt, size, outputFormat: format, n: count, inputs, mask, markup,
          ...(isDiff ? { diffusion: {
            cfg_scale: p.cfg, seed: p.seed, negative_prompt: p.negativePrompt,
            ...(mask ? { denoise: p.denoise } : {}), ...(p.refWeights ? { ref_weights: p.refWeights } : {})
          } } : {
            quality: p.quality, complexity: p.complexity, background, moderation: p.moderation, inputFidelity: p.inputFidelity,
            ...(['jpeg', 'webp'].includes(format) ? { outputCompression: p.outputCompression } : {}),
            ...(format === 'gif' ? { frameCount: p.frameCount, frameDurationMs: p.frameDurationMs } : {})
          })
        }
        if (request.dryRun) {
          if (isGem && /^imagen-/i.test(model) && inputs.length) throw new LocalizedError(materializeMessage(msg`Imagen 文生图不接受参考图`))
          const preview = nanoBanana ? { ...nanoBanana.preview, calls: count }
            : isGem ? { model, prompt: fullPrompt, inputCount: inputs.length, n: count }
            : previewOpenAiImagesRequest({ ...imageRequest, apiKey: '' })
          job.progress(1, JSON.stringify({ dryRun: true, profile: profile.name, preview }))
          return
        }

        const apiKey = gatewayKey(profile.apiKey)
        const profileName = profile.name
        if (!apiKey) throw new LocalizedError(materializeMessage(msg`网关「${profileName}」尚未配置 API Key，请前往「设置 → 插件」配置`))

        job.progress(0.15, materializeMessage(msg`正在调用 ${model}（${profileName}）…`))

        let requestId = '(无)'
        let endpoint = inputs.length ? 'images.edit' : 'images.generate'
        let rawImages: Array<{ bytes: Uint8Array; mime?: string; requestId?: string; usage?: Record<string, unknown> }> = []
        let usage: Record<string, unknown> | undefined
        const runNotes: string[] = []

        if (nanoBanana) {
          // The model has no `n`: one call per candidate asked for. A call may still return several pictures.
          endpoint = 'gemini.interactions'
          const body = await nanoBanana.buildBody()
          const calls = await Promise.allSettled(Array.from({ length: count }, () =>
            pool.run(() => callNanoBanana({ url: nanoBanana.url, apiKey, body, signal: job.signal }))))
          const failed = calls.filter(c => c.status === 'rejected')
          // Pictures that did come back were paid for: keep them, and say how many calls failed and why.
          if (failed.length === calls.length) throw failed[0]!.reason
          if (failed.length) runNotes.push(`${calls.length} 次调用里有 ${failed.length} 次失败：${redactGatewayText(String((failed[0]!.reason as Error).message), apiKey)}`)
          runNotes.push(...nanoBanana.notes)
          for (const call of calls) {
            if (call.status !== 'fulfilled') continue
            const res = call.value
            rawImages.push(...res.images.map(img => ({ ...img, requestId: res.requestId, ...(res.usage ? { usage: res.usage } : {}) })))
          }
        } else if (isGem) {
          const imagen = /^imagen-/i.test(model)
          endpoint = imagen ? 'imagen.predict' : 'gemini.generateContent'
          for (let i = 0; i < (imagen ? 1 : count); i++) {
            const res = await pool.run(() => callGeminiImage({ baseUrl: profile.baseUrl, apiKey, model, prompt: fullPrompt, inputs, signal: job.signal, n: count, aspect: aspectGiven }))
            requestId = res.requestId
            rawImages.push(...res.images)
          }
        } else {
          const res = await pool.run(() => callOpenAiImages({ ...imageRequest, apiKey, signal: job.signal }))
          requestId = res.requestId
          endpoint = res.endpoint === 'edits' ? 'images.edit' : 'images.generate'
          rawImages = res.images
          usage = res.usage
        }

        job.progress(0.8, materializeMessage(msg`已收到 ${rawImages.length} 张图，正在体检并暂存…`))

        const jobDir = path.join(ctx.tmpDir, 'jobs', job.id)
        fs.mkdirSync(jobDir, { recursive: true })

        const origFirstBytes = locking && inputs[0]
          ? (inputs[0].bytes ?? (inputs[0].path ? new Uint8Array(fs.readFileSync(inputs[0].path)) : null))
          : null

        const candidates: CandidateFile[] = []
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)

        for (let i = 0; i < rawImages.length; i++) {
          const returned = rawImages[i]!
          const notes = [...runNotes]
          let bytes = returned.bytes
          if (isNb3) {
            // PNG was asked for and is kept as it came (its alpha is real); anything else is converted, and said so.
            if (!isPngBytes(bytes)) {
              bytes = await normalizeImagePng(bytes)
              notes.push(`要的是 PNG，接口给的是 ${redactGatewayText(returned.mime ?? '别的格式', apiKey)}，已转成 PNG`)
            }
          } else if (isGem) bytes = await normalizeImagePng(bytes)
          if (returned.requestId) requestId = returned.requestId
          if (returned.usage) usage = returned.usage
          // Nano Banana 3: what was sent, which next to a mask is no background at all (no transparent result to expect)
          const sentBackground = nanoBanana ? nanoBanana.background : background
          // Mitigate gpt-image-2.6 outside-mask pixel drift by compositing only the feathered masked region back
          const inspectOptions = { expectTransparent: sentBackground === 'transparent', expectSeamless: preset?.expectSeamless }
          let inspected = isPngBytes(bytes) ? await inspectGeneratedPng(bytes, inspectOptions) : null
          if (format === 'png' && !inspected) throw new LocalizedError(materializeMessage(msg`网关返回的文件并非 PNG`))
          const returnedSize = inspected ? `${inspected.width}x${inspected.height}` : undefined
          if (editLayer?.bytes && origFirstBytes) {
            // Nano Banana 3 keeps to the mask but redraws a thin ring around it: keep that ring, restore the rest (ADR-110).
            bytes = await compositeMaskedEdit(origFirstBytes, bytes, editLayer.bytes, isNb3 && baseSize
              ? { invertMaskAlpha: true, outside: nanoBananaMaskMargin(baseSize.width, baseSize.height) }
              : { featherPx: 4, invertMaskAlpha: !!mask })
            inspected = await inspectGeneratedPng(bytes, inspectOptions)
            if (isNb3 && baseSize && returnedSize !== `${baseSize.width}x${baseSize.height}`) {
              notes.push(`底图 ${baseSize.width}x${baseSize.height}，模型返回 ${returnedSize}，已缩放到底图尺寸再回贴；要对上像素请把清晰度调到与底图相当的一档`)
            }
          }
          if (inspected && size && size !== 'auto' && size !== returnedSize) {
            inspected.warnings.push(`请求尺寸 ${size}，网关返回 ${returnedSize}`)
          }
          if (inspected) inspected.warnings.push(...notes)

          const actualFormat = inspected ? 'png' : format
          const ext = actualFormat === 'jpeg' ? 'jpg' : actualFormat
          const mime = `image/${actualFormat}`
          const fileName = `${p.kind ?? 'gen'}-${stamp}${rawImages.length > 1 ? `-${i + 1}` : ''}.${ext}`
          const tempPath = path.join(jobDir, fileName)
          fs.writeFileSync(tempPath, bytes)

          const provenanceParams: Record<string, unknown> = {
            endpoint,
            model,
            ...(p.kind ? { kind: p.kind } : {}),
            ...(size ? { size } : {}),
            // Nano Banana 3 has no quality: a value left over from another model was not sent, so it is not recorded
            ...(p.quality && !isNb3 ? { quality: p.quality } : {}),
            ...(p.complexity ? { complexity: p.complexity } : {}),
            ...(nanoBanana?.aspect ? { aspect_ratio: nanoBanana.aspect } : {}),
            ...(nanoBanana?.imageSize ? { image_size: nanoBanana.imageSize } : {}),
            ...(nanoBanana?.thinkingLevel ? { thinking_level: nanoBanana.thinkingLevel } : {}),
            ...(sentBackground ? { background: sentBackground } : {}),
            output_format: actualFormat,
            requestId,
            ...(usage ? { usage } : {}),
            ...(inspected ? { measured: { width: inspected.width, height: inspected.height, ...(inspected.alpha ? { alpha: inspected.alpha } : {}), seam: inspected.seam, ...(inspected.warnings.length ? { warnings: inspected.warnings } : {}) } } : {})
          }

          candidates.push({
            cid: `img_${i + 1}`,
            label: `${preset?.label ?? '方案'} #${i + 1}`,
            tempPath,
            mime,
            kind: 'image',
            meta: {
              model,
              endpoint,
              requestId,
              ...(inspected ? { width: inspected.width, height: inspected.height, alphaStats: inspected.alpha ?? { clear: 0, partial: 0, solid: 1 }, ...(preset?.expectSeamless ? { seamScore: inspected.seam } : {}), warnings: inspected.warnings } : {})
            },
            registerDefaults: {
              ...(request.folder !== undefined ? { folder: request.folder } : {}),
              name: fileName, onConflict: 'keep-both',
              ...(views ? { views } : {}),
              provenance: {
                method: 'bowerbird.gen-image/generate',
                tool: model,
                prompt: fullPrompt,
                params: provenanceParams
              }
            }
          })
        }

        if (job.delivery === 'pick' && job.stageCandidates) {
          await job.stageCandidates(candidates)
          job.progress(1, materializeMessage(msg`已生成 ${candidates.length} 张候选，待画布挑选`))
          return
        }

        for (const c of candidates) {
          const outReq = { ...(c.registerDefaults ?? {}), file: { kind: 'path' as const, path: c.tempPath, name: c.registerDefaults?.name ?? path.basename(c.tempPath) } }
          if (job.replaceAssetId && job.replaceAsset && candidates.length === 1) {
            await job.replaceAsset(job.replaceAssetId, outReq)
          } else {
            await job.register(outReq)
          }
        }
        fs.rmSync(jobDir, { recursive: true, force: true })
        job.progress(1, materializeMessage(msg`已生成并登记 ${candidates.length} 张图片`))
      }
    })

    // Custom route: test single gateway profile connectivity without leaking keys
    ctx.register.route({
      method: 'POST',
      path: 'test-profile',
      async handler(req) {
        const body = (req.body ?? {}) as { profileId?: string }
        const profiles = readProfiles(ctx)
        const target = body.profileId ? profiles.find(p => p.id === body.profileId) : profiles[0]
        if (!target) return { status: 404, body: { ok: false, message: '未找到指定网关' } }
        return { status: 200, body: await checkGateway(target) }
      }
    })

    // Custom route: the model list one saved gateway reports itself (ADR-111). Nothing is written: the settings page
    // puts the chosen names into the profile's `models`. The key stays on this side and never appears in the reply.
    ctx.register.route({
      method: 'POST',
      path: 'list-models',
      async handler(req) {
        const body = (req.body ?? {}) as { profileId?: string }
        const profiles = readProfiles(ctx)
        const target = body.profileId ? profiles.find(p => p.id === body.profileId) : profiles[0]
        if (!target) return { status: 404, body: { ok: false, message: '未找到指定网关' } }
        return { status: 200, body: await listGatewayModels(target) }
      }
    })
  },

  async diagnose(activeCtx) {
    if (!activeCtx) {
      return summarizeDiagnostics([{ id: 'config', label: '插件状态', status: 'fail', detail: '插件尚未激活' }])
    }
    const profiles = readProfiles(activeCtx)
    const configured = profiles.filter(p => gatewayKey(p.apiKey))
    const steps: DiagnosticStep[] = [
      {
        id: 'config',
        label: '1. 网关配置',
        status: profiles.length > 0 ? 'pass' : 'fail',
        detail: `已配置 ${profiles.length} 个网关（共 ${profiles.reduce((n, p) => n + (p.models?.length ?? 0), 0)} 个模型）`
      },
      {
        id: 'auth',
        label: '2. 访问凭据',
        status: configured.length > 0 ? 'pass' : 'warn',
        detail: configured.length > 0
          ? `已就绪网关：${configured.map(p => p.name).join('、')}`
          : '尚未配置任何网关 API Key，请在本机设置中填写（仅存本机，不进资产库）'
      }
    ]
    const modelCount = profiles.reduce((count, profile) => count + (profile.models?.length ?? 0), 0)
    steps.push({ id: 'models', label: '3. 模型列表', status: modelCount ? 'pass' : 'fail', detail: `${modelCount} 个可用模型` })
    const profile = configured.find(p => p.id === activeCtx.settings.get<string>('defaultProfileId')) ?? configured[0]
    if (profile) {
      const result = await checkGateway(profile)
      steps.push({ id: 'handshake', label: '4. 网关连通性', status: result.ok ? 'pass' : 'fail',
        detail: result.message, latencyMs: result.latencyMs })
    } else steps.push({ id: 'handshake', label: '4. 网关连通性', status: 'skipped', detail: '等待配置访问凭据' })
    return summarizeDiagnostics(steps)
  }
})
