import { createApiClient, BowerbirdApiError, localeChain, matchLocale, type ApiClient, type ErrorCode } from '@bowerbird/schema'
import { currentActor } from './actor'
import { getLocale, t } from './i18n'
import { storedMessage } from './stored-message'

/**
 * The shell talks only to the public HTTP API, same as agents (ADR-011).
 * `setApiFetch` swaps the transport (development fixtures, tests); production never calls it.
 */
let transport: typeof fetch | null = null
export function setApiFetch(f: typeof fetch | null): void { transport = f }
/** A stand-in transport is installed (development fixtures, tests): XHR uploads go through it instead. */
export function hasApiTransport(): boolean { return transport != null }
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  headers.set('Accept-Language', getLocale())
  try {
    return await (transport ?? globalThis.fetch.bind(globalThis))(input, { ...init, headers })
  } catch (e) {
    // Direct apiFetch callers also need the offline message. Leave cancellation to the caller.
    if (e instanceof Error && e.name === 'AbortError') throw e
    throw new BowerbirdApiError(0, 'network', e instanceof Error ? e.message : String(e))
  }
}

const options = { baseUrl: '', actor: currentActor, fetch: apiFetch as typeof fetch }
const client = createApiClient(options)

// The shared JSON client only retains Content-Language for non-2xx responses. Apply and batch also return
// coded errors inside a successful response. Keep the header per request, without changing the response data.
const itemLanguages = new WeakMap<object, string>()
async function withItemLanguage<T extends { failed: object[] } | { results: { error?: object }[] }>(send: (api: ApiClient) => Promise<T>): Promise<T> {
  let language: string | null = null
  const result = await send(createApiClient({ ...options, fetch: async (input, init) => {
    const res = await apiFetch(input, init)
    language = res.headers.get('Content-Language')
    return res
  } }))
  if (language) {
    if ('failed' in result) for (const failure of result.failed) itemLanguages.set(failure, language)
    else for (const row of result.results) if (row.error) itemLanguages.set(row.error, language)
  }
  return result
}

export const api: ApiClient = {
  ...client,
  assets: {
    ...client.assets,
    apply: (...args) => withItemLanguage(c => c.assets.apply(...args)),
    batch: (...args) => withItemLanguage(c => c.assets.batch(...args))
  }
}
export type { ApiClient } from '@bowerbird/schema'
export { BowerbirdApiError }

// A missing header means a legacy server, whose messages were written in Chinese.
export function serverMessage(e: { code?: string; message: string; contentLanguage?: string | null }): string {
  // Issue resolution failures carry the server's sentence without a separate error code.
  if (!e.code || 'messageI18n' in e || 'errorI18n' in e) return storedMessage(e, 'error') ?? storedMessage(e, 'message')
  const locale = getLocale()
  const header = e.contentLanguage ?? itemLanguages.get(e)
  if (!header && locale === 'zh-CN') return e.message
  const language = header && matchLocale([header])
  if (language && localeChain(locale).includes(language) && e.message.trim()) return e.message
  const key = `err.code.${e.code}`
  const s = t(key)
  return s === key ? e.message : s
}

/** A user-facing sentence for a failed request (network → the offline sentence). */
export function errorText(e: unknown, pluginId?: string): string {
  if (e instanceof BowerbirdApiError) return e.code === 'network' ? t('err.network') : serverMessage(e)
  if (e && typeof e === 'object') return storedMessage(e, 'error', pluginId) ?? storedMessage(e, 'message', pluginId) ?? String(e)
  return String(e)
}

/** XHR and iframe downloads receive the same JSON error envelope as fetch. */
export function responseErrorText(text: string, fallback: string, contentLanguage?: string | null): string {
  try {
    const { error } = JSON.parse(text) as { error?: { code?: ErrorCode; message?: string } }
    if (typeof error?.message === 'string') return serverMessage({ code: error.code ?? 'internal', message: error.message, contentLanguage })
  } catch { /* plain text */ }
  return fallback
}
