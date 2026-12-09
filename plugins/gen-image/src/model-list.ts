/**
 * The model list a gateway itself reports (ADR-111), so model names are picked, not typed.
 *
 * - Google: `GET {baseUrl}/models?pageSize=200`, `x-goog-api-key`, `{ models: [{ name: "models/<id>" }], nextPageToken? }`
 *   (called with a real key on 2026-12-08).
 * - OpenAI and compatible gateways: `GET {baseUrl}/models`, `Authorization: Bearer`, `{ data: [{ id }] }`, one page
 *   (called with a real key against the team's compatible gateway on 2026-12-08; api.openai.com itself only checked
 *   against the official reference).
 *
 * Neither list says what a model can do, so image models are told apart by name: a guess, which is why the rest of
 * the list is returned too. A failure is reported as it is; nothing falls back to a built-in list.
 */
import type { ImageGatewayProfile } from './schema.js'

/** Names that image models carry. Text, embedding, audio and video models do not match. */
const IMAGE_MODEL_NAME = /image|imagen|nano-banana|dall-e|flux|sdxl|sd3|stable-diffusion|seedream|kolors|ideogram|recraft|midjourney/i
const MAX_PAGES = 20

export interface ModelListResult {
  ok: boolean
  message: string
  status?: number
  /** Models that look like image models, in the gateway's order. */
  models?: string[]
  /** Everything else the gateway listed. */
  others?: string[]
}

export function looksLikeImageModel(id: string): boolean {
  return IMAGE_MODEL_NAME.test(id)
}

export async function listGatewayModels(
  profile: ImageGatewayProfile,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<ModelListResult> {
  const apiKey = (profile.apiKey ?? '').trim()
  const redact = (text: string) => (apiKey ? text.replaceAll(apiKey, '[redacted]') : text)
  const google = profile.protocol === 'google-gemini'
  let base: URL
  try {
    base = new URL(profile.baseUrl.trim().replace(/\/+$/, '') + '/models')
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error()
  } catch {
    return { ok: false, message: '网关地址无效：需要 http:// 或 https:// 开头，且不带账号密码' }
  }
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis)
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 20_000)
  const ids: string[] = []
  let cutShort = false
  try {
    let pageToken: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(base)
      if (google) {
        url.searchParams.set('pageSize', '200')
        if (pageToken) url.searchParams.set('pageToken', pageToken)
      }
      const res = await f(url, {
        headers: google ? { 'x-goog-api-key': apiKey } : { Authorization: 'Bearer ' + apiKey },
        signal
      })
      const text = await res.text()
      let json: {
        models?: Array<{ name?: string }>
        data?: Array<{ id?: string }>
        nextPageToken?: string
        error?: { message?: string; code?: string | number; status?: string; type?: string }
      } | null = null
      try { json = JSON.parse(text) } catch { /* reported below */ }
      if (!res.ok) {
        const err = json?.error
        const label = [err?.type ?? err?.status, err?.code].filter(v => v !== undefined && v !== '').join(' ')
        // The key is taken out of the whole text before it is cut: a cut through the middle of a key would leave most of it.
        const detail = err?.message ? `${label ? `${label}: ` : ''}${err.message}` : redact(text).slice(0, 300)
        return { ok: false, status: res.status, message: redact(`拉取模型清单失败：HTTP ${res.status}${detail ? `，${detail}` : ''}`) }
      }
      const items = google ? json?.models : json?.data
      if (!Array.isArray(items)) {
        return { ok: false, status: res.status, message: `拉取模型清单失败：${base.host} 的回应里没有模型清单（${google ? 'models' : 'data'} 字段）` }
      }
      for (const item of items) {
        const raw = google ? (item as { name?: string }).name : (item as { id?: string }).id
        const id = typeof raw === 'string' ? raw.trim().replace(/^models\//, '') : ''
        if (id && !ids.includes(id)) ids.push(id)
      }
      pageToken = google && typeof json?.nextPageToken === 'string' && json.nextPageToken ? json.nextPageToken : undefined
      if (!pageToken) break
      if (page === MAX_PAGES - 1) cutShort = true
    }
  } catch (e) {
    if (signal.aborted) return { ok: false, message: `拉取模型清单失败：${base.host} 在限定时间内没有回应` }
    const cause = (e as { cause?: { code?: string; message?: string } }).cause
    return { ok: false, message: redact(`拉取模型清单失败：无法连接 ${base.host}（${cause?.code ?? cause?.message ?? (e as Error).message}）`) }
  }
  if (!ids.length) return { ok: false, message: `拉取模型清单失败：${base.host} 返回的清单是空的` }
  const models = ids.filter(looksLikeImageModel)
  const others = ids.filter(id => !looksLikeImageModel(id))
  return {
    ok: true,
    models,
    others,
    message: (models.length
      ? `拉到 ${models.length} 个出图模型（后端共列出 ${ids.length} 个模型）`
      : `后端列出了 ${ids.length} 个模型，但按名字没有认出出图模型；可以从完整清单里点选，或手动填写`)
      + (cutShort ? `；清单超过 ${MAX_PAGES} 页，后面的没有读` : '')
  }
}
