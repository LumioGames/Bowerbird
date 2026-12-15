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
import { gatewayError, redactGatewayText } from './gateway-text.js'
import fs from 'node:fs'
import path from 'node:path'
import { joinMessages, materializeMessage, type LocalizedMessage, type MessageTemplate } from '@bowerbird/schema'

/** The host reads errorI18n structurally. The kit depends on schema only, without the plugin SDK. */
export class GenerationError extends Error {
  readonly errorI18n: LocalizedMessage
  constructor(...args: [source: string, en: string] | [message: LocalizedMessage]) {
    const message = args.length === 1 ? args[0] : { source: args[0], translations: { en: args[1] } }
    super(message.source)
    this.errorI18n = message
  }
}

/** Keep the gateway's own explanation as data. Never include a whole JSON response or echo the API key. */
export async function gatewayFailureMessage(summary: MessageTemplate, reply: unknown, key: string): Promise<LocalizedMessage> {
  if (reply instanceof Response) {
    const raw = await reply.text().catch(() => '')
    try { reply = JSON.parse(raw) } catch { reply = raw }
  }
  if (reply && typeof reply === 'object') {
    const { message, msg, error } = reply as Record<string, unknown>
    const reason = error && typeof error === 'object' && 'message' in error ? error.message : error
    reply = [reason, message, msg].find(v => typeof v === 'string' && v.length > 0)
  }
  const message = typeof reply === 'string' && reply ? joinMessages([summary, reply]) : materializeMessage(summary)
  return {
    source: redactGatewayText(message.source, key),
    translations: Object.fromEntries(Object.entries(message.translations).map(([locale, text]) => [locale, redactGatewayText(text, key)]))
  }
}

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
  if (!long) throw new GenerationError(`分辨率档位必须是 1k / 2k / 4k（收到 "${res}"）`, `“${res}” is not a supported resolution. Choose 1k, 2k or 4k.`)
  const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(aspect.trim())
  if (!m) throw new GenerationError(`画幅比例格式应为 宽:高（如 16:9，收到 "${aspect}"）`, `“${aspect}” is not a valid aspect ratio. Use width:height, such as 16:9.`)
  const aw = Number(m[1]), ah = Number(m[2])
  if (!aw || !ah || aw <= 0 || ah <= 0) throw new GenerationError(`画幅比例无效：${aspect}`, `“${aspect}” is an invalid aspect ratio.`)
  const r = aw / ah
  const round = (x: number) => Math.max(OPENAI_IMAGE_LIMITS.step, Math.round(x / OPENAI_IMAGE_LIMITS.step) * OPENAI_IMAGE_LIMITS.step)
  const [w, h] = r >= 1 ? [long, round(long / r)] : [round(long * r), long]
  return `${w}x${h}`
}

export type SizeValidationResult = {
  normalized?: string
  width?: number
  height?: number
  pixels?: number
  experimental?: boolean
} & (
  | { ok: true; error?: never; errorI18n?: never }
  | { ok: false; error: string; errorI18n: LocalizedMessage }
)

function invalidSize(source: string, en: string): SizeValidationResult {
  return { ok: false, error: source, errorI18n: { source, translations: { en } } }
}

export function validateOpenAiImageSize(size: string, opts: { format?: string } = {}): SizeValidationResult {
  const s = size.trim().toLowerCase()
  if (!s || s === 'auto') return { ok: true, normalized: 'auto' }
  const m = /^(\d+)\s*[x×]\s*(\d+)$/.exec(s)
  if (!m) return invalidSize(`尺寸格式应为 宽x高（如 1536x1024）或 auto，收到 "${size}"`, `“${size}” is not a valid size. Enter width × height (e.g. 1536x1024) or auto.`)
  const w = Number(m[1]), h = Number(m[2])
  if (!w || !h) return invalidSize(`尺寸必须为正整数：${size}`, `The width and height in ${size} must be positive integers.`)
  const sizeText = `${w}x${h}`
  const { step, maxEdge, minPixels, maxPixels, maxRatio } = OPENAI_IMAGE_LIMITS
  if (w % step !== 0 || h % step !== 0) return invalidSize(`尺寸 ${w}x${h} 的宽高必须为 ${step} 的倍数`, `The width and height in ${sizeText} must be multiples of ${step}.`)
  if (opts.format === 'gif') {
    if (Math.max(w, h) > maxEdge) return invalidSize(`GIF 每帧单边不得超过 ${maxEdge}`, `Neither side of a GIF frame can exceed ${maxEdge} pixels.`)
    return { ok: true, normalized: `${w}x${h}`, width: w, height: h, pixels: w * h }
  }
  if (Math.max(w, h) > maxEdge) return invalidSize(`尺寸 ${w}x${h} 单边不得超过 ${maxEdge}`, `The image size is ${sizeText}. Neither side can exceed ${maxEdge} pixels.`)
  if (Math.max(w, h) / Math.min(w, h) > maxRatio) return invalidSize(`尺寸 ${w}x${h} 宽高比须在 1:3 至 3:1 之间`, `The aspect ratio of ${sizeText} must be between 1:3 and 3:1.`)
  const px = w * h
  if (px < minPixels || px > maxPixels) {
    return invalidSize(`尺寸 ${w}x${h} 总像素 ${px.toLocaleString()} 须在 ${minPixels.toLocaleString()} 至 ${maxPixels.toLocaleString()}（4K 上限）之间`, `The image size ${sizeText} has ${px.toLocaleString()} pixels. Use between ${minPixels.toLocaleString()} and ${maxPixels.toLocaleString()} pixels (4K).`)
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
  readonly errorI18n?: LocalizedMessage
  constructor(
    message: string | LocalizedMessage,
    readonly status: number,
    readonly requestId: string,
    readonly code?: string,
    readonly moderationDetails?: unknown
  ) {
    super(typeof message === 'string' ? message : message.source)
    if (typeof message !== 'string') this.errorI18n = message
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
  if (!found) throw new GenerationError(`输入图仅支持 png / jpg / webp：${inp.name || inp.path}`, `Use a PNG, JPEG or WebP image for “${inp.name || inp.path}”.`)
  return found
}

async function toBlob(inp: OpenAiImageInput): Promise<Blob> {
  const type = resolveMime(inp)
  if (inp.bytes) return new Blob([inp.bytes as BlobPart], { type })
  if (inp.path) {
    if (!fs.existsSync(inp.path)) throw new GenerationError(`找不到输入图文件：${inp.path}`, `Could not find the input image “${inp.path}”.`)
    return fs.openAsBlob(inp.path, { type })
  }
  throw new GenerationError(`输入图缺少文件内容：${inp.name}`, `The input image “${inp.name}” has no file data.`)
}

export function validateAndBuildFields(req: OpenAiImagesRequest): {
  url: string
  endpoint: 'generations' | 'edits'
  fields: Record<string, unknown>
} {
  const baseUrl = (req.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new GenerationError(`baseUrl 必须以 http:// 或 https:// 开头：${baseUrl}`, `The base URL must start with http:// or https://. Received “${baseUrl}”.`)
  const model = req.model.trim()
  if (!model) throw new GenerationError('模型名称不能为空', 'Enter a model name.')
  const prompt = req.prompt.trim()
  if (!prompt) throw new GenerationError('提示词不能为空', 'Enter a prompt.')

  const inputs = req.inputs ?? []
  const editing = inputs.length > 0
  const endpoint: 'generations' | 'edits' = editing ? 'edits' : 'generations'
  const format = req.outputFormat ?? 'png'

  if (!OPENAI_OUTPUT_FORMATS.includes(format)) {
    throw new GenerationError(`output_format 仅支持 ${OPENAI_OUTPUT_FORMATS.join('/')}`, `Only ${OPENAI_OUTPUT_FORMATS.join('/')} are supported for output_format.`)
  }
  if ((req.mask || req.markup) && !editing) {
    throw new GenerationError('mask / markup 只能与输入图编辑（images.edit）一起使用', 'Masks and markup require an input image (images.edit).')
  }
  if (req.markup && req.mask) throw new GenerationError('mask 与 markup 只能提供一个', 'Choose either a mask or a markup layer.')
  if (req.markup && !isGptImage26(model)) throw new GenerationError('此模型不支持 markup PNG', 'This model does not support PNG markup.')
  if (isGptImage15(model) && (format === 'gif' || (req.size && !['auto', '1024x1024', '1536x1024', '1024x1536'].includes(req.size)))) {
    throw new GenerationError('gpt-image-1.5 需要预设尺寸和 PNG、JPEG 或 WebP 格式', 'For gpt-image-1.5, choose a preset size and use PNG, JPEG or WebP.')
  }
  if (req.background === 'transparent' && format !== 'png' && format !== 'webp') {
    throw new GenerationError('透明背景（transparent）仅支持 png 或 webp 输出格式', 'A transparent background requires PNG or WebP output.')
  }
  if (req.outputCompression !== undefined && format !== 'jpeg' && format !== 'webp') {
    throw new GenerationError('output_compression 仅适用于 jpeg 与 webp 格式', 'Output compression is available only for JPEG and WebP.')
  }
  if (req.outputCompression !== undefined && (!Number.isInteger(req.outputCompression) || req.outputCompression < 0 || req.outputCompression > 100)) {
    throw new GenerationError('output_compression 必须为 0–100 的整数', 'Enter a whole number from 0 to 100 for output compression.')
  }
  if ((req.frameCount !== undefined || req.frameDurationMs !== undefined) && format !== 'gif') {
    throw new GenerationError('frame_count 与 frame_duration_ms 仅适用于 gif 格式', 'Frame count and frame interval are available only for GIF.')
  }
  if (req.frameCount !== undefined && (!Number.isInteger(req.frameCount) || req.frameCount < 2 || req.frameCount > 16)) {
    throw new GenerationError('GIF 帧数 frame_count 须为 2–16 的整数', 'Enter a whole number from 2 to 16 for the GIF frame count.')
  }
  if (req.frameDurationMs !== undefined && (!Number.isInteger(req.frameDurationMs) || req.frameDurationMs < 20 || req.frameDurationMs > 2000)) {
    throw new GenerationError('GIF 帧间隔 frame_duration_ms 须为 20–2000 的整数', 'Enter a whole number from 20 to 2000 ms for the GIF frame interval.')
  }

  let size: string | undefined
  if (req.size && req.size !== 'auto') {
    const ck = validateOpenAiImageSize(req.size, { format })
    if (!ck.ok) throw new GenerationError(ck.errorI18n)
    size = ck.normalized
  }

  if (req.quality) {
    const allowed = isGptImage25Or26(model) ? GPT_IMAGE_26_QUALITIES : GPT_IMAGE_15_QUALITIES
    if (!(allowed as readonly string[]).includes(req.quality)) {
      throw new GenerationError(`模型 ${model} 的 quality 仅支持 ${allowed.join('/')}`, `For ${model}, quality must be one of ${allowed.join('/')}.`)
    }
  }
  if (req.complexity && isGptImage26(model)) {
    if (!(GPT_IMAGE_26_COMPLEXITIES as readonly string[]).includes(req.complexity)) {
      throw new GenerationError(`complexity 仅支持 ${GPT_IMAGE_26_COMPLEXITIES.join('/')}`, `Choose one of ${GPT_IMAGE_26_COMPLEXITIES.join('/')} for complexity.`)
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
  if (signal?.aborted) { reject(new GenerationError('任务已取消', 'Job cancelled.')); return }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(t); reject(new GenerationError('任务已取消', 'Job cancelled.')) }
  signal?.addEventListener('abort', onAbort, { once: true })
})

export async function callOpenAiImages(req: OpenAiImagesRequest): Promise<OpenAiImagesResult> {
  const apiKey = req.apiKey.trim()
  if (!apiKey) throw new GenerationError('尚未配置 API Key，请在「设置 → 插件」配置后重试', 'Set an API key in Settings → Plugins and try again.')
  const { url, endpoint, fields } = validateAndBuildFields(req)
  const baseUrl = (req.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  if (baseUrl === DEFAULT_OPENAI_BASE_URL && !apiKey.startsWith('sk-')) {
    throw new GenerationError('OpenAI 官方地址的 API Key 应以 sk- 开头', 'The API key for the official OpenAI endpoint must start with sk-.')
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
    const res = await f(url, { method: 'POST', headers, body, signal }).catch(e => { throw gatewayError(e, apiKey) })
    const rawId = res.headers.get('x-request-id')
    const headerId = rawId === null ? null : redactGatewayText(rawId, apiKey)
    const requestId = headerId ?? '(无)'
    const requestLabel = headerId === null ? 'no request ID' : `request ID ${headerId}`
    const responseMessage = (source: string, en: string): LocalizedMessage => ({
      source: redactGatewayText(source, apiKey),
      translations: { en: redactGatewayText(en, apiKey) }
    })

    if (res.ok) {
      const json = await res.json().catch(e => { throw gatewayError(e, apiKey) }) as {
        data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>
        usage?: Record<string, unknown>
      }
      if (!json.data?.length) throw new OpenAiImagesError(responseMessage(
        `接口未返回图片（request id: ${requestId}）`, `The API returned no image (${requestLabel}).`
      ), res.status, requestId)
      const images: OpenAiImagesResult['images'] = []
      for (const [i, item] of json.data.entries()) {
        if (item.b64_json) {
          images.push({
            bytes: new Uint8Array(Buffer.from(item.b64_json, 'base64')),
            ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {})
          })
        } else if (item.url) {
          const dl = await f(item.url, { signal }).catch(e => { throw gatewayError(e, apiKey) })
          if (!dl.ok) throw new OpenAiImagesError(responseMessage(
            `下载第 ${i + 1} 张返回图失败（HTTP ${dl.status}）`, `Could not download image #${i + 1} (HTTP ${dl.status}).`
          ), dl.status, requestId)
          images.push({
            bytes: new Uint8Array(await dl.arrayBuffer()),
            ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {})
          })
        } else {
          throw new OpenAiImagesError(responseMessage(
            `第 ${i + 1} 张响应缺少 b64_json 或 url（request id: ${requestId}）`, `Image #${i + 1} has neither b64_json nor a URL (${requestLabel}).`
          ), res.status, requestId)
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
    const detail = errObj.message ? `${errObj.type ?? ''} ${errObj.code ?? ''}: ${errObj.message}`.trim() : text
    // Structured error fields can also be logged separately from the formatted message.
    const moderation = errObj.moderation_details === undefined ? undefined
      : JSON.parse(JSON.stringify(errObj.moderation_details), (name, value) =>
        typeof value === 'string' ? redactGatewayText(value, apiKey, name) : value)
    const mod = moderation ? ` | moderation_details: ${JSON.stringify(moderation)}` : ''
    throw new OpenAiImagesError(
      responseMessage(`HTTP ${res.status}（request id: ${requestId}）${detail}${mod}`, `HTTP ${res.status} (${requestLabel}). ${detail}${mod}`),
      res.status,
      requestId,
      typeof errObj.code === 'string' ? redactGatewayText(errObj.code, apiKey) : errObj.code,
      moderation
    )
  }
}
