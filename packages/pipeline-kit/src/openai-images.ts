/**
 * OpenAI Images API client (`POST /images/generations` & `POST /images/edits`) for GPT-Image 2.6 / 1.5 and
 * compatible gateways (e.g. `https://api.openai.com/v1`, `https://api.lumio.games/v1`).
 *
 * Incorporates verified production rules from the official OpenAI docs and the image generation workflow of an in-house game project:
 * - Models: `gpt-image-2.6-sunburst` (base/detail), `gpt-image-2.6-flare` (fast), `gpt-image-1.5`
 * - 2.6 omits `input_fidelity` (always high fidelity) and has no per-image `role` API field
 * - Static size rules: multiples of 16, aspect ratio 1:3..3:1, max edge 3840, total pixels 655,360..8,294,400 (4K)
 * - GIF size rules: positive multiples of 16 (no static min-pixel/ratio floor); `frame_count` 2..16, `frame_duration_ms` 20..2000
 * - 5-minute timeout, max concurrency 3, exponential backoff retry (2s/4s/8s) ONLY on 429 (non-quota) and 5xx
 */
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const OPENAI_IMAGE_LIMITS = {
  step: 16,
  maxEdge: 3840,
  minPixels: 655_360,
  maxPixels: 8_294_400,
  maxRatio: 3
} as const

export const RES_LONG_EDGE: Record<'1k' | '2k' | '4k', number> = {
  '1k': 1024,
  '2k': 2048,
  '4k': 3840
}

export const GPT_IMAGE_26_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const GPT_IMAGE_15_QUALITIES = ['auto', 'low', 'medium', 'high'] as const
export const GPT_IMAGE_26_COMPLEXITIES = ['low', 'medium', 'high'] as const
export const OPENAI_BACKGROUNDS = ['auto', 'opaque', 'transparent'] as const
export const OPENAI_OUTPUT_FORMATS = ['png', 'jpeg', 'webp', 'gif'] as const

export function isGptImage26(model: string): boolean {
  return /^gpt-image-2\.6/i.test(model.trim())
}

export function isGptImage25Or26(model: string): boolean {
  return /^gpt-image-2\.[56]/i.test(model.trim())
}

export function isGptImage15(model: string): boolean {
  return /^gpt-image-1(\.5)?$/i.test(model.trim())
}

export function resolveSizeFromResAspect(res: '1k' | '2k' | '4k', aspect: string): string {
  const long = RES_LONG_EDGE[res]
  if (!long) throw new Error(`分辨率档位必须是 1k / 2k / 4k（收到 "${res}"）`)
  const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(aspect.trim())
  if (!m) throw new Error(`画幅比例格式应为 宽:高（如 16:9，收到 "${aspect}"）`)
  const aw = Number(m[1]), ah = Number(m[2])
  if (!aw || !ah || aw <= 0 || ah <= 0) throw new Error(`画幅比例无效：${aspect}`)
  const r = aw / ah
  const round = (x: number) => Math.max(OPENAI_IMAGE_LIMITS.step, Math.round(x / OPENAI_IMAGE_LIMITS.step) * OPENAI_IMAGE_LIMITS.step)
  const [w, h] = r >= 1 ? [long, round(long / r)] : [round(long * r), long]
  return `${w}x${h}`
}

export interface SizeValidationResult {
  ok: boolean
  normalized?: string
  width?: number
  height?: number
  pixels?: number
  experimental?: boolean
  error?: string
}

export function validateOpenAiImageSize(size: string, opts: { format?: string } = {}): SizeValidationResult {
  const s = size.trim().toLowerCase()
  if (!s || s === 'auto') return { ok: true, normalized: 'auto' }
  const m = /^(\d+)\s*[x×]\s*(\d+)$/.exec(s)
  if (!m) return { ok: false, error: `尺寸格式应为 宽x高（如 1536x1024）或 auto，收到 "${size}"` }
  const w = Number(m[1]), h = Number(m[2])
  if (!w || !h) return { ok: false, error: `尺寸必须为正整数：${size}` }
  const { step, maxEdge, minPixels, maxPixels, maxRatio } = OPENAI_IMAGE_LIMITS
  if (w % step !== 0 || h % step !== 0) return { ok: false, error: `尺寸 ${w}x${h} 的宽高必须为 ${step} 的倍数` }
  if (opts.format === 'gif') {
    if (Math.max(w, h) > maxEdge) return { ok: false, error: `GIF 每帧单边不得超过 ${maxEdge}` }
    return { ok: true, normalized: `${w}x${h}`, width: w, height: h, pixels: w * h }
  }
  if (Math.max(w, h) > maxEdge) return { ok: false, error: `尺寸 ${w}x${h} 单边不得超过 ${maxEdge}` }
  if (Math.max(w, h) / Math.min(w, h) > maxRatio) return { ok: false, error: `尺寸 ${w}x${h} 宽高比须在 1:3 至 3:1 之间` }
  const px = w * h
  if (px < minPixels || px > maxPixels) {
    return { ok: false, error: `尺寸 ${w}x${h} 总像素 ${px.toLocaleString()} 须在 ${minPixels.toLocaleString()} 至 ${maxPixels.toLocaleString()}（4K 上限）之间` }
  }
  return { ok: true, normalized: `${w}x${h}`, width: w, height: h, pixels: px, experimental: px > 2560 * 1440 }
}

export interface OpenAiImageInput {
  /** Absolute file path on disk OR raw bytes + filename. */
  path?: string
  bytes?: Uint8Array
  name: string
  mime?: string
}

export interface OpenAiImagesRequest {
  baseUrl?: string
  apiKey: string
  model: string
  prompt: string
  size?: string
  quality?: string
  complexity?: string
  background?: 'auto' | 'opaque' | 'transparent'
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif'
  outputCompression?: number
  moderation?: 'auto' | 'low'
  inputFidelity?: 'high' | 'low'
  n?: number
  frameCount?: number
  frameDurationMs?: number
  /** Input reference/edit images (triggers `/images/edits`). */
  inputs?: OpenAiImageInput[]
  /** Alpha-channel mask PNG (edits only). */
  mask?: OpenAiImageInput
  /** Transparent PNG markup overlay same size as first input image (2.6 edits only). */
  markup?: OpenAiImageInput
  /** Explicit controls for an OpenAI-compatible diffusion gateway. */
  diffusion?: { cfg_scale?: number; seed?: number; negative_prompt?: string; denoise?: number; ref_weights?: unknown[] }
  timeoutMs?: number
  maxRetries?: number
  signal?: AbortSignal
  fetch?: typeof fetch
}

export interface OpenAiImagesDryRun {
  url: string
  endpoint: 'generations' | 'edits'
  fields: Record<string, unknown>
  inputCount: number
  hasMask: boolean
  hasMarkup: boolean
}

export interface OpenAiImagesResult {
  endpoint: 'generations' | 'edits'
  requestId: string
  images: Array<{ bytes: Uint8Array; revisedPrompt?: string }>
  usage?: Record<string, unknown>
  retries: number
}

export class OpenAiImagesError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly requestId: string,
    readonly code?: string,
    readonly moderationDetails?: unknown
  ) {
    super(message)
    this.name = 'OpenAiImagesError'
  }
}

const INPUT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

function resolveMime(inp: OpenAiImageInput): string {
  if (inp.mime && Object.values(INPUT_MIME).includes(inp.mime)) return inp.mime
  const ext = path.extname(inp.name || inp.path || '').toLowerCase()
  const found = INPUT_MIME[ext]
  if (!found) throw new Error(`输入图仅支持 png / jpg / webp：${inp.name || inp.path}`)
  return found
}

async function toBlob(inp: OpenAiImageInput): Promise<Blob> {
  const type = resolveMime(inp)
  if (inp.bytes) return new Blob([inp.bytes as BlobPart], { type })
  if (inp.path) {
    if (!fs.existsSync(inp.path)) throw new Error(`找不到输入图文件：${inp.path}`)
    return fs.openAsBlob(inp.path, { type })
  }
  throw new Error(`输入图缺少文件内容：${inp.name}`)
}

export function validateAndBuildFields(req: OpenAiImagesRequest): {
  url: string
  endpoint: 'generations' | 'edits'
  fields: Record<string, unknown>
} {
  const baseUrl = (req.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error(`baseUrl 必须以 http:// 或 https:// 开头：${baseUrl}`)
  const model = req.model.trim()
  if (!model) throw new Error('模型名称不能为空')
  const prompt = req.prompt.trim()
  if (!prompt) throw new Error('提示词不能为空')

  const inputs = req.inputs ?? []
  const editing = inputs.length > 0
  const endpoint: 'generations' | 'edits' = editing ? 'edits' : 'generations'
  const format = req.outputFormat ?? 'png'

  if (!OPENAI_OUTPUT_FORMATS.includes(format)) {
    throw new Error(`output_format 仅支持 ${OPENAI_OUTPUT_FORMATS.join('/')}`)
  }
  if ((req.mask || req.markup) && !editing) {
    throw new Error('mask / markup 只能与输入图编辑（images.edit）一起使用')
  }
  if (req.markup && req.mask) throw new Error('mask 与 markup 只能提供一个')
  if (req.markup && !isGptImage26(model)) throw new Error('此模型不支持 markup PNG')
  if (isGptImage15(model) && (format === 'gif' || (req.size && !['auto', '1024x1024', '1536x1024', '1024x1536'].includes(req.size)))) {
    throw new Error('gpt-image-1.5 需要预设尺寸和 PNG、JPEG 或 WebP 格式')
  }
  if (req.background === 'transparent' && format !== 'png' && format !== 'webp') {
    throw new Error('透明背景（transparent）仅支持 png 或 webp 输出格式')
  }
  if (req.outputCompression !== undefined && format !== 'jpeg' && format !== 'webp') {
    throw new Error('output_compression 仅适用于 jpeg 与 webp 格式')
  }
  if (req.outputCompression !== undefined && (!Number.isInteger(req.outputCompression) || req.outputCompression < 0 || req.outputCompression > 100)) {
    throw new Error('output_compression 必须为 0–100 的整数')
  }
  if ((req.frameCount !== undefined || req.frameDurationMs !== undefined) && format !== 'gif') {
    throw new Error('frame_count 与 frame_duration_ms 仅适用于 gif 格式')
  }
  if (req.frameCount !== undefined && (!Number.isInteger(req.frameCount) || req.frameCount < 2 || req.frameCount > 16)) {
    throw new Error('GIF 帧数 frame_count 须为 2–16 的整数')
  }
  if (req.frameDurationMs !== undefined && (!Number.isInteger(req.frameDurationMs) || req.frameDurationMs < 20 || req.frameDurationMs > 2000)) {
    throw new Error('GIF 帧间隔 frame_duration_ms 须为 20–2000 的整数')
  }

  let size: string | undefined
  if (req.size && req.size !== 'auto') {
    const ck = validateOpenAiImageSize(req.size, { format })
    if (!ck.ok) throw new Error(ck.error!)
    size = ck.normalized
  }

  if (req.quality) {
    const allowed = isGptImage25Or26(model) ? GPT_IMAGE_26_QUALITIES : GPT_IMAGE_15_QUALITIES
    if (!(allowed as readonly string[]).includes(req.quality)) {
      throw new Error(`模型 ${model} 的 quality 仅支持 ${allowed.join('/')}`)
    }
  }
  if (req.complexity && isGptImage26(model)) {
    if (!(GPT_IMAGE_26_COMPLEXITIES as readonly string[]).includes(req.complexity)) {
      throw new Error(`complexity 仅支持 ${GPT_IMAGE_26_COMPLEXITIES.join('/')}`)
    }
  }

  const fields: Record<string, unknown> = { model, prompt }
  if (req.quality) fields.quality = req.quality
  if (req.complexity && isGptImage26(model)) fields.complexity = req.complexity
  if (size) fields.size = size
  if (req.background) fields.background = req.background
  if (req.moderation) fields.moderation = req.moderation
  if (req.n !== undefined && req.n >= 1) fields.n = Math.floor(req.n)
  if (format !== 'png') fields.output_format = format
  if (req.outputCompression !== undefined && (format === 'jpeg' || format === 'webp')) {
    fields.output_compression = req.outputCompression
  }
  if (format === 'gif') {
    if (req.frameCount !== undefined) fields.frame_count = req.frameCount
    if (req.frameDurationMs !== undefined) fields.frame_duration_ms = req.frameDurationMs
  }
  // Official OpenAI docs: omit input_fidelity on 2.6; only gpt-image-1.5 supports high/low on edits.
  if (editing && isGptImage15(model) && req.inputFidelity) {
    fields.input_fidelity = req.inputFidelity
  }

  for (const [key, value] of Object.entries(req.diffusion ?? {})) {
    if (value !== undefined) fields[key] = value
  }
  return { url: `${baseUrl}/images/${endpoint}`, endpoint, fields }
}

export function previewOpenAiImagesRequest(req: OpenAiImagesRequest): OpenAiImagesDryRun {
  const { url, endpoint, fields } = validateAndBuildFields(req)
  return {
    url,
    endpoint,
    fields,
    inputCount: (req.inputs ?? []).length,
    hasMask: Boolean(req.mask),
    hasMarkup: Boolean(req.markup)
  }
}

/** Simple concurrency limiter (default max 3 in-flight requests per gateway/batch). */
export class ConcurrencyPool {
  private active = 0
  private readonly queue: Array<() => void> = []
  constructor(private readonly max = 3) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>(r => this.queue.push(r))
    this.active++
    try { return await fn() }
    finally {
      this.active--
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new Error('任务已取消')); return }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(t); reject(new Error('任务已取消')) }
  signal?.addEventListener('abort', onAbort, { once: true })
})

export async function callOpenAiImages(req: OpenAiImagesRequest): Promise<OpenAiImagesResult> {
  const apiKey = req.apiKey.trim()
  if (!apiKey) throw new Error('尚未配置 API Key，请在「设置 → 插件」配置后重试')
  const { url, endpoint, fields } = validateAndBuildFields(req)
  const baseUrl = (req.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  if (baseUrl === DEFAULT_OPENAI_BASE_URL && !apiKey.startsWith('sk-')) {
    throw new Error('OpenAI 官方地址的 API Key 应以 sk- 开头')
  }

  const f = req.fetch ?? globalThis.fetch.bind(globalThis)
  const timeoutMs = req.timeoutMs ?? 5 * 60_000
  const maxRetries = req.maxRetries ?? 3
  const inputs = req.inputs ?? []

  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` }
    let body: BodyInit
    if (endpoint === 'generations') {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(fields)
    } else {
      const form = new FormData()
      for (const [k, v] of Object.entries(fields)) {
        form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
      }
      if (inputs.length === 1) {
        form.append('image', await toBlob(inputs[0]!), path.basename(inputs[0]!.name || 'input.png'))
      } else {
        for (const inp of inputs) {
          form.append('image[]', await toBlob(inp), path.basename(inp.name || 'input.png'))
        }
      }
      if (req.mask) form.append('mask', await toBlob(req.mask), path.basename(req.mask.name || 'mask.png'))
      if (req.markup) form.append('markup', await toBlob(req.markup), path.basename(req.markup.name || 'markup.png'))
      body = form
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = req.signal ? AbortSignal.any([req.signal, timeoutSignal]) : timeoutSignal
    const res = await f(url, { method: 'POST', headers, body, signal })
    const requestId = res.headers.get('x-request-id') ?? '(无)'

    if (res.ok) {
      const json = await res.json() as {
        data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>
        usage?: Record<string, unknown>
      }
      if (!json.data?.length) throw new OpenAiImagesError(`接口未返回图片（request id: ${requestId}）`, res.status, requestId)
      const images: OpenAiImagesResult['images'] = []
      for (const [i, item] of json.data.entries()) {
        if (item.b64_json) {
          images.push({
            bytes: new Uint8Array(Buffer.from(item.b64_json, 'base64')),
            ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {})
          })
        } else if (item.url) {
          const dl = await f(item.url, { signal })
          if (!dl.ok) throw new OpenAiImagesError(`下载第 ${i + 1} 张返回图失败（HTTP ${dl.status}）`, dl.status, requestId)
          images.push({
            bytes: new Uint8Array(await dl.arrayBuffer()),
            ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {})
          })
        } else {
          throw new OpenAiImagesError(`第 ${i + 1} 张响应缺少 b64_json 或 url（request id: ${requestId}）`, res.status, requestId)
        }
      }
      return { endpoint, requestId, images, ...(json.usage ? { usage: json.usage } : {}), retries: attempt }
    }

    const text = await res.text()
    let errObj: { type?: string; code?: string; message?: string; moderation_details?: unknown } = {}
    try { errObj = (JSON.parse(text) as { error?: typeof errObj }).error ?? {} } catch { /* raw text */ }

    const transient = (res.status === 429 && errObj.code !== 'insufficient_quota') || res.status >= 500
    if (transient && attempt < maxRetries) {
      await sleep(2000 * 2 ** attempt, req.signal)
      continue
    }
    const detail = errObj.message ? `${errObj.type ?? ''} ${errObj.code ?? ''}: ${errObj.message}`.trim() : text.slice(0, 500)
    const mod = errObj.moderation_details ? ` | moderation_details: ${JSON.stringify(errObj.moderation_details)}` : ''
    throw new OpenAiImagesError(
      `HTTP ${res.status}（request id: ${requestId}）${detail}${mod}`.replaceAll(apiKey, '[redacted]'),
      res.status,
      requestId,
      errObj.code,
      errObj.moderation_details
    )
  }
}
