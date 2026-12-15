import { joinMessages, type LocalizedMessage, type MessageTemplate } from '@bowerbird/schema'

const MASK = '[redacted]'
const INPUT_LIMIT = 8000
const FIELD_LIMIT = 500
const MESSAGE_LIMIT = 2000

/** Settings may come from older or hand-edited profiles. Never coerce objects to credentials. */
export function gatewayKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const CREDENTIAL_WORDS = new Set([
  'key', 'token', 'jwt', 'secret', 'password', 'passwd', 'pwd', 'signature', 'sig', 'sign', 'credential',
  'auth', 'authorization', 'session', 'cookie', 'hmac',
  'apikey', 'authkey', 'accesskey', 'secretkey', 'authtoken', 'accesstoken', 'sessionid'
])

function lastWord(name: string): string {
  // Both lowerCamelCase and acronym boundaries (APIKey) can start the last word.
  const word = name.split(/[-_.]|(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).at(-1)!
  return word.toLowerCase().replace(/s$/, '')
}

export function isCredentialName(name: string): boolean {
  return CREDENTIAL_WORDS.has(lastWord(name))
}

function keyVariants(key: string): string[] {
  if (key.length < 8) return []
  const json = JSON.stringify(key).slice(1, -1)
  const bytes = Buffer.from(key)
  const hex = bytes.toString('hex')
  const variants = new Set([key, key.toUpperCase(), key.toLowerCase(), json, json.replaceAll('/', '\\/'),
    bytes.toString('base64'), bytes.toString('base64url'), hex, hex.toUpperCase()])
  // A malformed UTF-16 key must not turn error reporting into another exception.
  try {
    const encoded = encodeURIComponent(key)
    variants.add(encoded)
    variants.add(encoded.replace(/%[0-9A-F]{2}/g, escape => escape.toLowerCase()))
    variants.add(encoded.replaceAll('%20', '+').replace(/[!'()~]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase()))
  } catch { /* no URL representation */ }
  return [...variants].sort((a, b) => b.length - a.length)
}

// Companion fields on either side of a credential in a signed URL are sensitive too.
function hasCredential(query: string): boolean {
  if (!/=|%3d/i.test(query)) return false
  for (const pair of query.split(/&amp;|&|\\u0026|;|%26|%3b|%3f|%23/i)) {
    const eq = pair.search(/=|%3d/i)
    if (eq < 1) continue
    const name = pair.slice(0, eq).replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (isCredentialName(name)) return true
  }
  return false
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

function redactQueries(text: string): string {
  if (!/=|%3d/i.test(text)) return text
  const marker = /[?#]|%3f|%23/gi
  const segment = /[^\s?#"'<>）)，。；！？]+/y
  let out = '', last = 0
  while (marker.test(text)) {
    const start = marker.lastIndex
    let end = start
    // A quote after '=' starts a value. Other quotes close the surrounding URL.
    segment.lastIndex = start
    while (segment.test(text)) {
      end = segment.lastIndex
      if (text[end] !== '"' && text[end] !== "'") break
      const quoteStart = text[end - 1] === '\\' ? end - 1 : end
      if (text[quoteStart - 1] !== '=') break
      const quote = text.slice(quoteStart, end + 1)
      end = Math.min(text.length, quotedEnd(text, end + 1, quote) + quote.length)
      segment.lastIndex = end
    }
    marker.lastIndex = end
    if (!hasCredential(text.slice(start, end))) continue
    out += text.slice(last, start) + MASK
    last = end
  }
  return out + text.slice(last)
}

// Start only at a name boundary. Even a long run with no separator is scanned once.
function redactAssignments(text: string): string {
  if (!/=|--|["']/.test(text)) return text
  const pairs = /(?:\\u0026|(?<![\w.-]))(?:(\\["']|["'])?([\w.-]+)\1\s*(=>|[:=])\s*|(--[\w.-]+)[ \t]+)/g
  const scheme = /(?:basic|bearer|key|apikey|bot|token|oauth|negotiate|digest|aws4-hmac-sha256)\s+/iy
  const value = /[^\s&;"'<>，。；）)]+/y
  let out = '', last = 0
  for (let m; (m = pairs.exec(text));) {
    if (!isCredentialName(m[2] ?? m[4]!)) continue
    let start = pairs.lastIndex
    const quote = /^\\?["']/.exec(text.slice(start, start + 2))?.[0]
    // A bare colon can introduce an explanation. Only quoted fields are machine syntax here.
    if (m[3] === ':' && !(m[1] && quote)) continue
    let end: number
    if (quote) {
      start += quote.length
      end = quotedEnd(text, start, quote)
    } else {
      scheme.lastIndex = start
      value.lastIndex = scheme.test(text) ? scheme.lastIndex : start
      if (!value.test(text)) continue
      end = value.lastIndex
    }
    if (m[4] && !looksLikeCredential(text.slice(start, end), m[4])) continue
    out += text.slice(last, start) + MASK
    last = end
    pairs.lastIndex = end
  }
  return out + text.slice(last)
}

const FILE_SUFFIX = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|svg|avif|exr|hdr|psd|tga|dds|ktx2?|glb|gltf|fbx|obj|stl|ply|blend|usd[acz]?|uasset|mp[34]|wav|ogg|webm|mov|zip|tar|gz|json|ya?ml|txt|log|pdf|csv|html?|js|ts|py)\.?$/i

function looksLikeCredential(token: string, name: string, scheme?: string): boolean {
  if (token.includes('/') || FILE_SUFFIX.test(token) || /^\d{4}-\d\d-\d\dT\d\d:\d\d/i.test(token)) return false
  if (/^(?:password|passwd|pwd|secret)$/.test(lastWord(name))) return token.length >= 8 && /[^a-z]/i.test(token)
  if (token.length < 16) return false
  if (/\d/.test(token)) return true
  // A Basic user:password pair may encode entirely as letters, even with a long password.
  if (scheme?.toLowerCase() === 'basic') return /^[\w+/=-]+$/.test(token) && Buffer.from(token, 'base64').includes(':')
  return (scheme?.toLowerCase() === 'bearer' || /^(?:authorization|x-api-key)$/i.test(name)) &&
    /^[a-zA-Z]{24,}$/.test(token) && /[a-z]/.test(token) && /[A-Z]/.test(token)
}

function redactProse(text: string): string {
  if (!/:|bearer|basic|token/i.test(text)) return text
  const lead = /(?<![\w.-])(?:([\w.-]+)[ \t]*:\s*|(bearer|basic|token)(?:\s+|%20|\+)|(-u|--user)[ \t]+)/gi
  const scheme = /(bearer|basic|key|apikey|bot|token|oauth|negotiate)(?:\s+|%20|\+)/iy
  const token = /[\w.~+/:$@!%#=*-]+/y
  const login = /[\w.~+/$@!%#=*-]*:[\w.~+/$@!%#=*:-]+/y
  let out = '', last = 0
  for (let m; (m = lead.exec(text));) {
    if (m[1] && !isCredentialName(m[1])) continue
    let start = lead.lastIndex
    if (text[start] === '[' || text[start] === '"' || text[start] === "'") start++
    scheme.lastIndex = start
    const auth = m[1] ? scheme.exec(text) : null
    if (auth) start = scheme.lastIndex
    const value = m[3] ? login : token
    value.lastIndex = start
    const raw = value.exec(text)?.[0]
    if (!raw) continue
    lead.lastIndex = value.lastIndex // Never rescan a run of colon-separated tokens.
    if (!looksLikeCredential(raw, m[1] ?? '', auth?.[1] ?? m[2])) continue
    out += text.slice(last, start) + MASK
    last = value.lastIndex
  }
  return out + text.slice(last)
}

function redactPrivateKeys(text: string): string {
  const begin = /-----BEGIN ([A-Z0-9 ]{0,32}PRIVATE KEY)-----/g
  let out = '', last = 0
  for (let match; (match = begin.exec(text));) {
    out += text.slice(last, match.index) + MASK
    const end = '-----END ' + match[1] + '-----'
    const at = text.indexOf(end, begin.lastIndex)
    if (at < 0) return out // The input bound may have cut off the end marker.
    last = begin.lastIndex = at + end.length
  }
  return out + text.slice(last)
}

function redactLiterals(text: string): string {
  return text
    .replace(/(?<![\p{L}\p{N}_-])(?:(?:sk-|sk_live_|sk_test_|rk_live_|tsk_|tcli_|gsk_|hf_|r8_|xox[bp]-|glpat-|github_pat_|gh[ps]_|nvapi-)([\w*-]{20,})|(?:AIza|ya29\.)([\w-]{20,})|(?:AKIA|ASIA)([A-Z0-9]{16}))/gu,
      (match, token, google, aws) => /\d/.test(token ?? google ?? aws) ? MASK : match)
    .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+\.\s*[\w+/=\\-]+/g, MASK)
    .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+/g, MASK)
}

/** Only for display. The request always uses the original URL and credentials. */
export function redactGatewayText(text: string, configuredKey: unknown = '', field = ''): string {
  if (isCredentialName(field)) return MASK
  const key = typeof configuredKey === 'string' ? configuredKey : ''
  const variants = keyVariants(key)
  const exact = (s: string) => {
    for (const secret of variants) s = s.replaceAll(secret, MASK)
    if (key.length >= 12 && (s.includes('...') || s.includes('…'))) {
      s = s.replace(/([^\s"'<>]{8,64})(?:\.\.\.|…)/g, (match, prefix) => key.startsWith(prefix) ? MASK : match)
    }
    return s
  }
  let input = text.slice(0, INPUT_LIMIT)
  // A bare Base64 echo can overlap part of Basic's encoded user:password pair. Handle
  // that container first so neither the username nor the padding survives a partial match.
  if (variants.length && /basic/i.test(input)) {
    input = input.replace(/(\bbasic\s+)([\w+/=-]+)/gi, (match, prefix, data) =>
      Buffer.from(data, 'base64').includes(key) ? prefix + MASK : match)
  }
  // Pattern matches can split a configured key at punctuation. Match the whole key first.
  input = exact(input)
  if (text.length > INPUT_LIMIT) {
    // A long token earlier in the field can collapse to one mask and bring the cut into view.
    // Drop the unfinished word, bounding the backward scan even for unbroken input.
    const limit = Math.min(input.length, 512)
    let cut = 0
    while (cut < limit && !/\s/.test(input.at(-1 - cut)!)) cut++
    // A configured key may span whitespace or extend beyond that window.
    for (const secret of variants) {
      for (let n = Math.min(input.length, secret.length - 1); n > cut; n--) {
        if (input.endsWith(secret.slice(0, n))) { cut = n; break }
      }
    }
    if (cut) input = input.slice(0, -cut) + MASK
  }
  const safe = redactPrivateKeys(input)
    .replace(/((?<![\w.-])cookie[ \t]*:[ \t]*)[^\r\n]*/gi, '$1' + MASK)
    .replace(/\/\/[^\s/:?#@"'<>]*:[^\s/?#"'<>]*@/g, '//' + MASK + '@')
  const assigned = redactAssignments(redactQueries(safe))
  return exact(redactProse(redactLiterals(assigned))).slice(0, FIELD_LIMIT)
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

/** A complete MCP endpoint can carry a query. A base URL will have paths appended to it. */
export function isMcpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return /^https?:\/\/[^\s#]+$/i.test(value) && !url.username && !url.password
  } catch { return false }
}

export function isGatewayUrl(value: string): boolean {
  return isMcpUrl(value) && !value.includes('?')
}

export const invalidMcpUrl: LocalizedMessage = {
  source: 'MCP 地址无效：需要 http:// 或 https:// 开头，且不带账号密码或片段',
  translations: { en: 'Use an HTTP or HTTPS MCP URL without a username, password or fragment.' }
}

export const invalidGatewayUrl: LocalizedMessage = {
  source: '网关地址无效：需要 http:// 或 https:// 开头，且不带账号密码、查询串或片段',
  translations: { en: 'Use an HTTP or HTTPS gateway URL without a username, password, query string or fragment.' }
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
export async function readGatewayValue(response: Response, key: string): Promise<unknown> {
  const text = await response.text().catch(e => { throw gatewayError(e, key) })
  try { return JSON.parse(text) } catch { return undefined }
}

export async function readGatewayJson(response: Response, key: string): Promise<Record<string, unknown> | undefined> {
  return gatewayObject(await readGatewayValue(response, key))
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
