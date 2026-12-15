import { joinMessages, type LocalizedMessage, type MessageTemplate } from '@bowerbird/schema'

const MASK = '[redacted]'
const INPUT_LIMIT = 8000
const FIELD_LIMIT = 500
const MESSAGE_LIMIT = 2000

const headers = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'xauthtoken',
  'apikey', 'xapikey', 'xgoogapikey', 'xtripoapikey', 'subscriptionkey', 'ocpapimsubscriptionkey'
])
const sensitive = new Set([
  ...headers, 'key', 'privatekey', 'token', 'accesstoken', 'idtoken', 'authtoken', 'refreshtoken', 'securitytoken',
  'secret', 'clientsecret', 'password', 'sig', 'signature', 'credential', 'jwt',
  'xamzsignature', 'xamzcredential', 'xamzsecuritytoken', 'xgoogsignature', 'xgoogcredential', 'xgoogsecuritytoken',
  'googleaccessid', 'awsaccesskeyid', 'keypairid', 'xosssignature', 'xosscredential', 'ossaccesskeyid',
  'qsignature', 'qak', 'xtossignature', 'xtoscredential'
])
const normalize = (name: string) => name.replace(/[-_]/g, '').toLowerCase()

function keyVariants(key: string): string[] {
  if (!key) return []
  const json = JSON.stringify(key).slice(1, -1)
  const variants = new Set([key, json, json.replaceAll('/', '\\/')])
  if (key.length >= 12) variants.add(key.toUpperCase())
  // A malformed UTF-16 key must not turn error reporting into another exception.
  try {
    const encoded = encodeURIComponent(key)
    variants.add(encoded)
    variants.add(encoded.replace(/%[0-9A-F]{2}/g, escape => escape.toLowerCase()))
    variants.add(encoded.replaceAll('%20', '+').replace(/[!'()~]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase()))
  } catch { /* no URL representation */ }
  return [...variants].sort((a, b) => b.length - a.length)
}

// A signed URL can carry companion credentials on either side of the signature. Scan each
// segment once, including HTML, JSON and percent-encoded delimiters, and drop the whole query.
function redactQuery(match: string, marker: string, query: string): string {
  for (const pair of query.split(/&amp;|&|\\u0026|;|%26|%3b|%3f|%23/i)) {
    const eq = pair.search(/=|%3d/i)
    if (eq < 1) continue
    const name = normalize(pair.slice(0, eq).replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))))
    if (name === 'key' && pair === 'key=value') continue // literal documentation placeholder
    if (sensitive.has(name) || name === 'policy' || name === 'code') return marker + MASK
  }
  return match
}

/** Skip a quoted value as a unit, including JSON strings embedded in another error string. */
function quotedEnd(text: string, start: number, quote: string): number {
  // A quote inside a JSON string is preceded by an odd number of backslashes.
  // One level deeper, a delimiter has 1 (mod 4) and an embedded quote has 3.
  let slashes = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') { slashes++; continue }
    if (text[i] === quote.at(-1) && slashes % (2 * quote.length) === quote.length - 1) return i - quote.length + 1
    slashes = 0
  }
  return text.length
}

function redactAssignments(text: string): string {
  const pairs = /(?:\\u0026|(?<![\w-]))([\w-]{1,48})(\\?["'])?[ \t]*([:=])[ \t]*/g
  const scheme = /\s*(?:basic|bearer|key|apikey|bot|token|oauth|negotiate|digest|aws4-hmac-sha256)\s+/iy
  const line = /(?:[^\r\n\\]|\\(?![rn]))*/y
  const value = /[^\s&;"'<>，。；）)]+/y
  let out = '', last = 0
  for (let m; (m = pairs.exec(text));) {
    const name = normalize(m[1]!)
    const colon = m[3] === ':'
    if (!sensitive.has(name) && (colon || (name !== 'code' && name !== 'policy'))) continue
    let start = pairs.lastIndex
    let end: number
    const quote = /^\\?["']/.exec(text.slice(start, start + 2))?.[0]
    if (colon && !m[2] && headers.has(name)) {
      // A header may have several quoted values or a scheme folded onto a second line.
      scheme.lastIndex = start
      line.lastIndex = name.endsWith('authorization') && scheme.test(text) ? scheme.lastIndex : start
      line.exec(text)
      end = line.lastIndex
      const description = text.slice(start, end)
      if (/^(?:header is missing|missing or malformed)[.!]?$/i.test(description)) continue
      if (/^it has no quota\b/i.test(description) && /\bcheck your $/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue
    } else if (quote) {
      start += quote.length
      end = quotedEnd(text, start, quote)
    } else {
      scheme.lastIndex = start
      value.lastIndex = scheme.test(text) ? scheme.lastIndex : start
      const raw = value.exec(text)?.[0]
      if (!raw) continue
      if (name === 'key' && (raw === 'value' || (text[m.index - 1] === '？' && /^\p{Script=Han}$/u.test(raw)))) continue
      // A short noun in a prompt can describe the subject rather than assign a credential.
      if (colon && !m[2] && (name === 'token' || name === 'signature') && /^[a-z]{1,8},?$/i.test(raw)
        && /^prompt:\s/i.test(text)) continue
      end = value.lastIndex
    }
    out += text.slice(last, start) + MASK
    last = end
    pairs.lastIndex = end
  }
  return out + text.slice(last)
}

/** Only for display. The request always uses the original URL and credentials. */
export function redactGatewayText(text: string, key = '', field = ''): string {
  if (sensitive.has(normalize(field))) return MASK
  const variants = keyVariants(key)
  const exact = (s: string) => {
    for (const secret of variants) s = s.replaceAll(secret, MASK)
    if (key.length >= 12 && (s.includes('...') || s.includes('…'))) {
      s = s.replace(/([^\s"'<>]{8,64})(?:\.\.\.|…)/g, (match, prefix) => key.startsWith(prefix) ? MASK : match)
    }
    return s
  }
  // Pattern matches can split a configured key at punctuation. Match the whole key first.
  let input = exact(text.slice(0, INPUT_LIMIT))
  if (text.length > INPUT_LIMIT) {
    // A long token earlier in the field can collapse to one mask and bring the cut into view.
    // Remove any prefix of a configured key left at that boundary, without reading past it.
    let cut = 0
    for (const secret of variants) {
      for (let n = Math.min(input.length, secret.length - 1); n > cut; n--) {
        if (input.endsWith(secret.slice(0, n))) { cut = n; break }
      }
    }
    if (cut) input = input.slice(0, -cut) + MASK
  }
  const safe = input.replace(/\/\/[^\s/:?#@"'<>]*:[^\s/?#"'<>]*@/g, '//' + MASK + '@')
  return exact(redactAssignments(safe)
    .replace(/([?#]|%3f|%23)([^\s?#"'<>）)，。；！？]+)/gi, redactQuery)
    .replace(/(\bbearer\s+["']?)([\w.~+/:$@!%#=-]+)/gi, (match, prefix, token) =>
      token.length >= 16 || /[^a-z]/i.test(token) ? prefix + MASK : match)
    .replace(/(\b(?:token|basic)\s+)[\w+/=-]{16,}/gi, '$1' + MASK)
    .replace(/\b(?:sk[-_]|tsk_|tcli_|ghp_)[\w*-]{12,}|AIza[\w-]{16,}|\bAKIA[A-Z0-9]{16}|\bya29\.[\w-]{12,}/gi, MASK)
    .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+(?:\.\s*(?:[\w+/=-]|\\\/)+)?/g, MASK))
    .slice(0, FIELD_LIMIT)
}

/** Do not retain a raw cause, stack or SDK response on an otherwise innocuous error. */
export function gatewayError(error: unknown, key: string): Error {
  const message = error instanceof Error ? error.message : String(error)
  const clean = new Error(redactGatewayText(message, key))
  if (error instanceof Error) {
    clean.name = redactGatewayText(error.name, key)
    if ('code' in error && (typeof error.code === 'string' || typeof error.code === 'number')) {
      Object.assign(clean, { code: typeof error.code === 'string' ? redactGatewayText(error.code, key) : error.code })
    }
  }
  return clean
}

/** A custom fetch can throw while constructing the request, before it returns a promise. */
export async function fetchGateway(url: string, init: RequestInit, key: string, request = globalThis.fetch): Promise<Response> {
  try { return await request(url, init) }
  catch (e) { throw gatewayError(e, key) }
}

export function isGatewayUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return /^https?:\/\/\S+$/i.test(value) && !url.username && !url.password
  } catch { return false }
}

export const invalidGatewayUrl: LocalizedMessage = {
  source: '网关地址无效：需要 http:// 或 https:// 开头，且不带账号密码',
  translations: { en: 'Use an HTTP or HTTPS gateway URL without a username or password.' }
}

export function unexpectedGatewayResponse(status: number): LocalizedMessage {
  return {
    source: `网关返回的格式不符合预期（HTTP ${status}）`,
    translations: { en: `The gateway returned an unexpected response format (HTTP ${status}).` }
  }
}

export function gatewayObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Never let JSON.parse put excerpts of a proxy page into an exception. */
export async function readGatewayJson(response: Response, key: string): Promise<Record<string, unknown> | undefined> {
  const text = await response.text().catch(e => { throw gatewayError(e, key) })
  try { return gatewayObject(JSON.parse(text)) } catch { return undefined }
}

export type GatewayProtocol = 'openai' | 'gemini' | 'tripo'

/** Only these scalar fields describe a gateway failure. The raw code is used separately for retry decisions. */
export function gatewayDetail(protocol: GatewayProtocol, reply: unknown, key: string): string {
  const obj = gatewayObject(reply)
  const err = protocol === 'tripo' ? obj : gatewayObject(obj?.error)
  if (!err) return ''
  const field = (v: unknown) => typeof v === 'string' ? redactGatewayText(v, key) : ''
  const code = protocol === 'gemini' ? '' : typeof err.code === 'number' ? field(String(err.code)) : field(err.code)
  const labels = protocol === 'gemini' ? [field(err.status)] : protocol === 'openai' ? [field(err.type), code] : [code]
  return [labels.filter(Boolean).join(' '), field(err.message)].filter(Boolean).join(': ')
}

/** Cap each completed translation independently, after redacting each external field. */
export function boundedGatewayMessage(message: LocalizedMessage): LocalizedMessage {
  const bound = (s: string) => s.slice(0, MESSAGE_LIMIT)
  return {
    source: bound(message.source),
    translations: Object.fromEntries(Object.entries(message.translations).map(([locale, text]) => [locale, bound(text)]))
  }
}

export function gatewayFailureMessage(
  summary: MessageTemplate, reply: unknown, key: string, protocol: GatewayProtocol | 'mcp', httpStatus?: number
): LocalizedMessage {
  const parts: Array<MessageTemplate | string> = [summary]
  if (protocol === 'mcp') {
    // Only text blocks of a failed tool call are eligible, never structuredContent or binary data.
    let remaining = MESSAGE_LIMIT
    for (const item of Array.isArray(reply) ? reply : []) {
      if (item?.type !== 'text' || typeof item.text !== 'string' || !item.text) continue
      const text = redactGatewayText(item.text, key)
      parts.push(text)
      remaining -= text.length + 1
      if (remaining <= 0) break
    }
  } else {
    const detail = gatewayDetail(protocol, reply, key)
    if (detail) parts.push(detail)
    else if (httpStatus !== undefined) return unexpectedGatewayResponse(httpStatus)
  }
  return boundedGatewayMessage(joinMessages(parts))
}
