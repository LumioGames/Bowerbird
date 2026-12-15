/**
 * Google Nano Banana 3 (`gemini-nano-banana-3`) through the Gemini Interactions API (ADR-110).
 *
 * The request and reply shapes follow the calls made with a real key on 2026-12-08 by the image generation script of an in-house game project:
 * `POST {baseUrl}/interactions` with `x-goog-api-key` and `Api-Revision`; images inline as base64; `store: false`, so
 * every call stands alone and the reply carries no id. Only this model takes this road: whether the other Gemini image
 * models accept the same request has not been tried, so they stay on `generateContent`.
 */
import fs from 'node:fs'
import { LocalizedError } from '@bowerbird/plugin-sdk'
import { joinMessages, materializeMessage } from '@bowerbird/schema'
import { msg } from './messages.en.js'
import {
  alphaMaskToBinaryMask, boundedGatewayMessage, countTransparentPixels, gatewayDetail, gatewayError, gatewayKey, gatewayObject,
  invalidGatewayUrl, isGatewayUrl,
  normalizeImagePng, readGatewayJson, redactGatewayText as redact, unexpectedGatewayResponse, type OpenAiImageInput
} from '@bowerbird/pipeline-kit'

export const NANO_BANANA_API_REVISION = '2026-05-20'
/** The model has no pixel sizes: 14 aspect ratios × 4 size tiers. */
export const NANO_BANANA_ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'] as const
export const NANO_BANANA_RES = ['1k', '2k', '4k', '8k'] as const
/** The form's `complexity` is this model's `thinking_level`. */
export const NANO_BANANA_THINKING: Record<string, string> = { low: 'minimal', medium: 'medium', high: 'high' }
/** Inline input images may add up to about 14 MB; larger ones need the Files API, which is not wired up. */
export const NANO_BANANA_INLINE_MAX = 14 * 1024 * 1024
const INPUT_MIMES = ['image/png', 'image/jpeg', 'image/webp']
/** Parameters of the other models that this one does not have. Left out of the request and reported, never sent. */
const FOREIGN_PARAMS = ['size', 'quality', 'moderation', 'outputFormat', 'outputCompression', 'frameCount', 'frameDurationMs',
  'inputFidelity', 'negativePrompt', 'cfg', 'seed', 'refWeights', 'denoise'] as const

export function isNanoBanana3(model: string): boolean {
  return /^(models\/)?gemini-nano-banana-3$/i.test(model.trim())
}

/**
 * How much of the model's picture to keep around the mask when pasting a masked edit back (ADR-110). Measured on a
 * 1024² picture with a 320² mask: within 8 px of the mask the model changed pixels by 44 on average (it redraws the
 * rim so the new part joins up), 9–32 px out by 5.7, and beyond 32 px by under 1 with none above 8. So the first
 * 8 px are kept whole, the next 24 fade out, and past 32 px the original is restored exactly. Scaled by the long
 * edge; other resolutions have not been measured.
 */
export function nanoBananaMaskMargin(width: number, height: number): { solidPx: number; fadePx: number } {
  const k = Math.max(width, height) / 1024
  const solidPx = Math.round(8 * k)
  return { solidPx, fadePx: Math.max(0, Math.round(32 * k) - solidPx) }
}

export interface NanoBananaParams {
  aspect?: string
  res?: string
  background?: string
  complexity?: string
}

export interface NanoBananaPlanInput {
  baseUrl: string
  model: string
  prompt: string
  inputs: OpenAiImageInput[]
  /** Alpha cut-out mask over the first input (alpha 0 = redraw), as the canvas exports it. */
  mask?: Uint8Array
  params: NanoBananaParams & Record<string, unknown>
  /** The art-type preset: its default size gives the default aspect ratio. */
  preset?: { id?: string; label: string; defaultSize: string }
}

export interface NanoBananaPlan {
  url: string
  aspect?: string
  imageSize?: string
  thinkingLevel?: string
  /** The background sent. None next to a mask, whatever was asked for. */
  background?: string
  /** Parameters given but not sent: those this model does not have, and `aspect` and `background` when a mask is given. */
  ignored: string[]
  /** The same, in words for the person looking at the result. */
  notes: string[]
  /**
   * The request as it will be sent, without the key and with image data replaced by a note. Reads no input file,
   * except the base picture of a masked edit, which is checked for transparency.
   */
  preview: { url: string; method: 'POST'; headers: Record<string, string>; body: Record<string, unknown>; ignoredParams?: string[] }
  /** Reads the input files and returns the real request body. */
  buildBody(): Promise<Record<string, unknown>>
}

function aspectOfSize(size: string): string | undefined {
  const m = /^(\d+)x(\d+)$/.exec(size)
  if (!m) return undefined
  const w = Number(m[1]), h = Number(m[2])
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  const g = gcd(w, h)
  return g ? `${w / g}:${h / g}` : undefined
}

function inputMime(inp: OpenAiImageInput): string {
  const mime = inp.mime === 'image/jpg' ? 'image/jpeg' : inp.mime
  if (!mime || !INPUT_MIMES.includes(mime)) throw new LocalizedError(materializeMessage(msg`输入图仅支持 png / jpg / webp：${inp.name}`))
  return mime
}

async function inputBytes(inp: OpenAiImageInput): Promise<Uint8Array> {
  if (inp.bytes) return inp.bytes
  if (inp.path && fs.existsSync(inp.path)) return fs.promises.readFile(inp.path)
  throw new LocalizedError(materializeMessage(msg`找不到输入图文件：${inp.name}`))
}

/** Validate the parameters and lay out the request. Throws on anything the model cannot do; changes nothing silently. */
export async function planNanoBanana(req: NanoBananaPlanInput): Promise<NanoBananaPlan> {
  const base = req.baseUrl.trim().replace(/\/+$/, '')
  if (!isGatewayUrl(base)) throw new LocalizedError(invalidGatewayUrl)
  const url = `${base}/interactions`
  const p = req.params
  const all = joinMessages(NANO_BANANA_ASPECTS, msg`、`)

  // Aspect ratio: the one given, else the art type's. A masked edit sends none: the result has to match its base image.
  let aspect = p.aspect && p.aspect !== 'auto' ? String(p.aspect).trim() : undefined
  if (aspect && !(NANO_BANANA_ASPECTS as readonly string[]).includes(aspect)) {
    throw new LocalizedError(materializeMessage(msg`${req.model} 没有 ${aspect} 这个画幅，只有 ${all}`))
  }
  if (!aspect && req.preset && !req.mask) {
    aspect = aspectOfSize(req.preset.defaultSize)
    if (aspect && !(NANO_BANANA_ASPECTS as readonly string[]).includes(aspect)) {
      const label = req.preset.id === 'panorama' ? msg`2:1 全景图` : req.preset.label
      throw new LocalizedError(materializeMessage(msg`美术类型「${label}」的默认画幅是 ${aspect}，${req.model} 没有这个画幅（只有 ${all}）。请另选一个画幅，或换用 GPT-Image 模型`))
    }
  }
  // An aspect ratio picked by hand has no say next to a mask either; that is told, not passed over.
  const droppedAspect = req.mask ? aspect : undefined
  if (req.mask) aspect = undefined

  const res = p.res ? String(p.res).trim().toLowerCase() : undefined
  if (res && !(NANO_BANANA_RES as readonly string[]).includes(res)) throw new LocalizedError(materializeMessage(msg`清晰度只能是 ${NANO_BANANA_RES.join(' / ')}（收到 "${p.res}"）`))
  const imageSize = res?.toUpperCase()

  let background = p.background && p.background !== 'auto' ? String(p.background) : undefined
  if (background && background !== 'opaque' && background !== 'transparent') throw new LocalizedError(materializeMessage(msg`背景只能是 auto / opaque / transparent（收到 "${p.background}"）`))
  // Next to a mask no background is sent. Called with a real key, `transparent` there came back fully opaque and took
  // twice as long; the only form known to work is none at all, and the result is as opaque as its base picture.
  const droppedBackground = req.mask ? background : undefined
  if (req.mask) background = undefined

  let thinkingLevel: string | undefined
  if (p.complexity) {
    thinkingLevel = NANO_BANANA_THINKING[String(p.complexity)]
    if (!thinkingLevel) throw new LocalizedError(materializeMessage(msg`复杂度只能是 low / medium / high（收到 "${p.complexity}"）`))
  }

  const foreign = FOREIGN_PARAMS.filter(key => {
    const value = p[key]
    return value !== undefined && value !== '' && value !== 'auto' && !(key === 'outputFormat' && value === 'png')
  })
  const ignored = [...foreign, ...(droppedAspect ? ['aspect'] : []), ...(droppedBackground ? ['background'] : [])]
  const notes = [
    ...(foreign.length ? [`已忽略 ${req.model} 没有的参数：${foreign.join('、')}`] : []),
    ...(droppedAspect ? [`带遮罩时画幅跟底图走，没有采用所选的 ${droppedAspect}`] : []),
    ...(droppedBackground === 'transparent' ? ['带遮罩时出不了透明底：结果和底图一样是不透明的，没有发透明背景这个参数'] : [])
  ]

  for (const inp of req.inputs) inputMime(inp)
  let binaryMask: Awaited<ReturnType<typeof alphaMaskToBinaryMask>> | undefined
  if (req.mask) {
    if (!req.inputs.length) throw new LocalizedError(materializeMessage(msg`遮罩局部编辑需要一张底图`))
    // The canvas mask is transparent where painted; this model wants white there and black where the picture is kept.
    binaryMask = await alphaMaskToBinaryMask(req.mask)
    if (!binaryMask.selected) throw new LocalizedError(materializeMessage(msg`遮罩上没有涂抹任何区域，至少要涂一处`))
    // The API answers a base picture with transparent pixels with a bare "invalid argument" (called with a real key:
    // an opaque alpha channel is fine, clear pixels are not). Refused here, before anything is sent or paid for.
    // A picture with half-clear pixels only was never tried against the API; it is refused the same, and told so.
    const base = req.inputs[0]!
    const alpha = await countTransparentPixels(await inputBytes(base))
    if (alpha.nonOpaque) {
      const share = alpha.nonOpaque / alpha.total * 100
      const percent = share < 0.1 ? msg`不到 0.1` : share.toFixed(1)
      const reason = alpha.clear
        ? msg`实测接口遇到带透明像素的底图会直接拒绝，而且不说原因。`
        : msg`实测接口遇到带全透明像素的底图会直接拒绝，而且不说原因；只有半透明像素的没有测过，这里同样不发。`
      throw new LocalizedError(materializeMessage(
        msg`底图「${base.name}」有透明或半透明的像素（${percent}%），${req.model} 的遮罩局部编辑只接受完全不透明的底图：${reason}请先在别的工具里给这张图垫上不透明的底色再改；带遮罩改出来的图也不会是透明底`
      ))
    }
  }

  // The format is always stated: left out, an opaque picture comes back as JPEG.
  const responseFormat: Record<string, string> = { type: 'image', mime_type: 'image/png' }
  if (aspect) responseFormat.aspect_ratio = aspect
  if (imageSize) responseFormat.image_size = imageSize
  if (background) responseFormat.background = background

  const annotated = (role: 'base_image' | 'mask') => ({ annotations: [{ type: 'image_metadata', reference_type: role }] })
  // Order: the picture to change, its mask, the references, then the words.
  const body = (images: Array<Record<string, unknown>>) => ({
    model: req.model.trim().replace(/^models\//i, ''),
    input: [...images, { type: 'text', text: req.prompt }],
    response_format: responseFormat,
    ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
    store: false
  })

  const previewImages: Array<Record<string, unknown>> = []
  req.inputs.forEach((inp, i) => {
    const isBase = Boolean(binaryMask) && i === 0
    previewImages.push({
      type: 'image', mime_type: isBase ? 'image/png' : inputMime(inp), data: `<图${i + 1} ${inp.name} 的 base64，已省略>`,
      ...(isBase ? annotated('base_image') : {})
    })
    if (isBase) {
      const share = (binaryMask!.selected / (binaryMask!.width * binaryMask!.height) * 100).toFixed(1)
      previewImages.push({
        type: 'image', mime_type: 'image/png',
        data: `<黑白遮罩 ${binaryMask!.width}x${binaryMask!.height} 的 base64，已省略：白处重画，占 ${share}%>`,
        ...annotated('mask')
      })
    }
  })

  return {
    url,
    ...(aspect ? { aspect } : {}),
    ...(imageSize ? { imageSize } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(background ? { background } : {}),
    ignored,
    notes,
    preview: {
      url,
      method: 'POST',
      headers: { 'x-goog-api-key': '<本机密钥，不显示>', 'Content-Type': 'application/json', 'Api-Revision': NANO_BANANA_API_REVISION },
      body: body(previewImages),
      ...(ignored.length ? { ignoredParams: ignored } : {})
    },
    async buildBody() {
      const images: Array<Record<string, unknown>> = []
      let total = 0
      for (const [i, inp] of req.inputs.entries()) {
        let bytes = await inputBytes(inp)
        let mime = inputMime(inp)
        const isBase = Boolean(binaryMask) && i === 0
        // The mask was painted over the upright picture: send the base upright and lossless so the two line up.
        // A PNG goes through this too: it can carry an orientation tag just like a photo.
        if (isBase) { bytes = await normalizeImagePng(bytes); mime = 'image/png' }
        total += bytes.byteLength
        images.push({ type: 'image', mime_type: mime, data: Buffer.from(bytes).toString('base64'), ...(isBase ? annotated('base_image') : {}) })
        if (isBase) {
          total += binaryMask!.png.byteLength
          images.push({ type: 'image', mime_type: 'image/png', data: Buffer.from(binaryMask!.png).toString('base64'), ...annotated('mask') })
        }
      }
      if (total > NANO_BANANA_INLINE_MAX) {
        throw new LocalizedError(materializeMessage(msg`输入图合计 ${(total / 1048576).toFixed(1)} MB，超过 ${req.model} 的内联上限 14 MB；请缩小或少连几张`))
      }
      return body(images)
    }
  }
}

export interface NanoBananaResult {
  /** `(无)` with `store: false`: the reply has no id and the response has no request id header. */
  requestId: string
  images: Array<{ bytes: Uint8Array; mime: string }>
  /** What the model said besides the pictures. */
  text: string
  usage?: Record<string, unknown>
  retries: number
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new LocalizedError(materializeMessage(msg`任务已取消`))); return }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(t); reject(new LocalizedError(materializeMessage(msg`任务已取消`))) }
  signal?.addEventListener('abort', onAbort, { once: true })
})

const INTERACTION_FAILURES = new Set(['failed', 'incomplete', 'cancelled', 'requires_action'])

/** Only a provider enum may explain a refusal. Keep model prose and echoed keys out of both locales. */
export function geminiNoImage(status: number, key: string, fields: {
  blockReason?: unknown
  finishReasons?: unknown[]
  interactionStatus?: unknown
}, hasOutputArray = true): LocalizedError {
  const { blockReason, finishReasons, interactionStatus } = fields
  const isReason = (v: unknown): v is string =>
    typeof v === 'string' && /^[A-Z][A-Z_]{0,39}$/.test(v) && redact(v, key) === v
  let reason: string | undefined
  if (typeof interactionStatus === 'string' && INTERACTION_FAILURES.has(interactionStatus)) {
    if (redact(interactionStatus, key) === interactionStatus) reason = interactionStatus
  } else if (isReason(blockReason)) {
    reason = blockReason
  } else {
    reason = finishReasons?.find((v): v is string => v !== 'STOP' && v !== 'FINISH_REASON_UNSPECIFIED' && isReason(v))
  }
  if (!hasOutputArray && !reason) return new LocalizedError(unexpectedGatewayResponse(status))
  return new LocalizedError(materializeMessage(reason
    ? msg`Gemini 接口没有返回图片（HTTP ${status}，原因 ${reason}）`
    : msg`Gemini 接口没有返回图片（HTTP ${status}）`))
}

/**
 * One call. A reply may carry several pictures (layers, several cut-outs): all of them are returned. Rate limits and
 * server errors are retried up to three times (2 s, 4 s, 8 s); anything that needs the request changed is not, and the
 * API's own error text is passed on. The key never appears in an error.
 */
export async function callNanoBanana(req: {
  url: string
  apiKey: string
  body: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  maxRetries?: number
  retryDelayMs?: number
  fetch?: typeof fetch
}): Promise<NanoBananaResult> {
  const apiKey = gatewayKey(req.apiKey)
  if (!apiKey) throw new LocalizedError(materializeMessage(msg`尚未配置 Gemini API Key`))
  if (!isGatewayUrl(req.url)) throw new LocalizedError(invalidGatewayUrl)
  const f = req.fetch ?? globalThis.fetch.bind(globalThis)
  const payload = JSON.stringify(req.body)
  const maxRetries = req.maxRetries ?? 3
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(req.timeoutMs ?? 5 * 60_000)
    let res: Response
    try {
      res = await f(req.url, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', 'Api-Revision': NANO_BANANA_API_REVISION },
        body: payload,
        signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout
      })
    } catch (e) {
      if (req.signal?.aborted) throw gatewayError(e, apiKey)
      if (timeout.aborted) throw new LocalizedError(materializeMessage(msg`调用 Gemini 接口超时，没有等到结果`))
      const cause = (e as { cause?: { code?: string; message?: string } } | null)?.cause
      const host = redact(new URL(req.url).host, apiKey)
      const reason = gatewayError(cause?.code ?? cause?.message ?? e, apiKey).message
      throw new LocalizedError(materializeMessage(msg`无法连接 Gemini 接口（${host}）：${reason}`))
    }
    const headerId = res.headers.get('x-request-id')
    const reply = await readGatewayJson(res, apiKey)
    const err = gatewayObject(reply?.error)
    if (!res.ok || err) {
      const transient = (res.status === 429 && err?.code !== 'insufficient_quota' && err?.code !== 'quota_exceeded') || res.status >= 500
      if (transient && attempt < maxRetries) {
        await sleep((req.retryDelayMs ?? 2000) * 2 ** attempt, req.signal)
        continue
      }
      const detail = gatewayDetail('gemini', reply, apiKey)
      if (!detail) throw new LocalizedError(unexpectedGatewayResponse(res.status))
      const id = headerId ? msg`（request id: ${redact(headerId, apiKey)}）` : ''
      throw new LocalizedError(boundedGatewayMessage(materializeMessage(msg`Gemini HTTP ${res.status}${id}：${detail}`)))
    }

    const json = reply as {
      id?: string
      status?: unknown
      steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; mime_type?: string; text?: string }> }>
      usage?: Record<string, unknown>
    } | undefined
    if (!Array.isArray(json?.steps)) throw geminiNoImage(res.status, apiKey, { interactionStatus: json?.status }, false)
    // Only final model outputs count. Model-generated text is not a gateway error description.
    const out = json.steps.flatMap(s => s?.type === 'model_output' && Array.isArray(s.content) ? s.content : [])
    const images = out.filter(c => c?.type === 'image' && typeof c.data === 'string' && c.data)
      .map(c => ({ bytes: new Uint8Array(Buffer.from(c.data!, 'base64')), mime: c.mime_type ?? 'image/png' }))
    if (!images.length) throw geminiNoImage(res.status, apiKey, { interactionStatus: json.status })
    const text = out.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n')
    const requestId = redact(typeof json.id === 'string' ? json.id : headerId ?? '(无)', apiKey)
    return { requestId, images, text, ...(json.usage ? { usage: json.usage } : {}), retries: attempt }
  }
}
