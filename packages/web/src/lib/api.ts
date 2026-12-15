import { createApiClient, BowerbirdApiError, localeChain, matchLocale, type ErrorCode } from '@bowerbird/schema'
import { currentActor } from './actor'
import { getLocale, t } from './i18n'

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

export const api = createApiClient({ baseUrl: '', actor: currentActor, fetch: apiFetch as typeof fetch })
export type { ApiClient } from '@bowerbird/schema'
export { BowerbirdApiError }

// A missing header means a legacy server, whose messages were written in Chinese.
export function serverMessage(e: { code: string; message: string; contentLanguage?: string | null }): string {
  const locale = getLocale()
  if (!e.contentLanguage && locale === 'zh-CN') return e.message
  const language = e.contentLanguage && matchLocale([e.contentLanguage])
  if (language && localeChain(locale).includes(language) && e.message.trim()) return e.message
  const key = `err.code.${e.code}`
  const s = t(key)
  return s === key ? e.message : s
}

/** A user-facing sentence for a failed request (network → the offline sentence). */
export function errorText(e: unknown): string {
  if (e instanceof BowerbirdApiError) return e.code === 'network' ? t('err.network') : serverMessage(e)
  return e instanceof Error ? e.message : String(e)
}

/** XHR and iframe downloads receive the same JSON error envelope as fetch. */
export function responseErrorText(text: string, fallback: string, contentLanguage?: string | null): string {
  try {
    const { error } = JSON.parse(text) as { error?: { code?: ErrorCode; message?: string } }
    if (typeof error?.message === 'string') return serverMessage({ code: error.code ?? 'internal', message: error.message, contentLanguage })
  } catch { /* plain text */ }
  return fallback
}
