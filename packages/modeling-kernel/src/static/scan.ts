/**
 * A small scanner for TypeScript model sources (modeling-plugin.md「源的写法」), so that the server and the web shell
 * can read a source without running it. It knows comments, quoted strings, template literals (with `${}` nested to
 * any depth), regular expressions, numbers, identifiers and punctuators — enough to find import declarations and to
 * walk object literals; it is not a parser and does not check the grammar.
 *
 * It never throws. Where the text is broken it recovers as close as it can: an unterminated string or regular
 * expression ends at the end of its line, an unterminated block comment or template literal at the end of the text.
 * Offsets are UTF-16 code units, the same as `String.prototype.slice`.
 */

export type TokenKind =
  | 'ident'           // an identifier or a keyword
  | 'punct'           // one punctuator character: `=>` is two tokens, `...` three
  | 'string'          // '…' or "…"
  | 'template'        // a template literal without substitutions: `…`
  | 'template-head'   // `…${
  | 'template-middle' // }…${
  | 'template-tail'   // }…`
  | 'number'
  | 'regex'

export interface Token {
  readonly kind: TokenKind
  /** Offset of the token's first character. */
  readonly start: number
  /** Offset just past the token's last character. */
  readonly end: number
  /** For `ident` and `punct`, the token's text; '' for the other kinds (see stringValue, numberValue). */
  readonly text: string
  /** Whether a string, template part or regular expression found its closing delimiter; true for the other kinds. */
  readonly closed: boolean
}

// ASCII character classes
const ID_START = 1
const ID_PART = 2
const DIGIT = 4
const SPACE = 8
const CLASS = new Uint8Array(128)
for (let c = 0; c < 128; c++) {
  const ch = String.fromCharCode(c)
  if (/[A-Za-z_$]/.test(ch)) CLASS[c] = ID_START | ID_PART
  else if (/\d/.test(ch)) CLASS[c] = DIGIT | ID_PART
  else if (c === 9 || c === 10 || c === 11 || c === 12 || c === 13 || c === 32) CLASS[c] = SPACE
}

const U_ID_START = /^\p{ID_Start}$/u
const U_ID_PART = /^[\p{ID_Continue}\u200c\u200d]$/u
const U_SPACE = /^[\p{Zs}\ufeff\u2028\u2029]$/u

/** Keywords after which a `/` starts a regular expression rather than a division. */
const BEFORE_EXPRESSION = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'extends'
])

const SLASH = 47
const STAR = 42
const BACKSLASH = 92
const BACKTICK = 96
const DOLLAR = 36
const OPEN_BRACE = 123
const CLOSE_BRACE = 125

function isLineEnd(c: number): boolean {
  return c === 10 || c === 13 || c === 0x2028 || c === 0x2029
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57
}

function lineEnd(src: string, i: number): number {
  const n = src.length
  while (i < n && !isLineEnd(src.charCodeAt(i))) i++
  return i
}

/** How many UTF-16 units the identifier character at i takes (2 for an astral one); 0 when it is not one. */
function idPartWidth(src: string, i: number): number {
  const c = src.charCodeAt(i)
  if (c < 128) return (CLASS[c]! & ID_PART) !== 0 ? 1 : 0
  if (Number.isNaN(c)) return 0
  const ch = String.fromCodePoint(src.codePointAt(i)!)
  return U_ID_PART.test(ch) ? ch.length : 0
}

function identEnd(src: string, i: number): number {
  for (;;) {
    const w = idPartWidth(src, i)
    if (w === 0) return i
    i += w
  }
}

/** End of a numeric literal starting at i; swallows letters and digits stuck to it, so `1n` or `3in` stay one token. */
function numberEnd(src: string, i: number): number {
  const n = src.length
  const digits = (j: number, hex: boolean): number => {
    for (;;) {
      const c = src.charCodeAt(j)
      if (isDigit(c) || c === 95 || (hex && ((c >= 65 && c <= 70) || (c >= 97 && c <= 102)))) j++
      else return j
    }
  }
  const c0 = src.charCodeAt(i)
  const c1 = src.charCodeAt(i + 1) | 0x20
  if (c0 === 48 && (c1 === 0x78 || c1 === 0x6f || c1 === 0x62)) {        // 0x 0o 0b
    i = digits(i + 2, c1 === 0x78)
  } else {
    i = digits(i, false)
    if (src.charCodeAt(i) === 46) i = digits(i + 1, false)                // .
    if ((src.charCodeAt(i) | 0x20) === 0x65) {                           // e E
      let j = i + 1
      const s = src.charCodeAt(j)
      if (s === 43 || s === 45) j++                                       // + -
      if (isDigit(src.charCodeAt(j))) i = digits(j, false)
    }
  }
  return i < n ? identEnd(src, i) : i
}

/** End of a quoted string starting at i (the quote), and whether it was closed. */
function stringEnd(src: string, i: number, quote: number): [number, boolean] {
  const n = src.length
  let j = i + 1
  while (j < n) {
    const c = src.charCodeAt(j)
    if (c === quote) return [j + 1, true]
    if (c === BACKSLASH) {
      j += src.charCodeAt(j + 1) === 13 && src.charCodeAt(j + 2) === 10 ? 3 : 2
      continue
    }
    if (c === 10 || c === 13) return [j, false]
    j++
  }
  return [n, false]
}

/** End of a regular expression starting at i (the slash), or -1 when it does not close on its line. */
function regexEnd(src: string, i: number): number {
  const n = src.length
  let j = i + 1
  let inClass = false
  while (j < n) {
    const c = src.charCodeAt(j)
    if (isLineEnd(c)) return -1
    if (c === BACKSLASH) {
      if (j + 1 >= n || isLineEnd(src.charCodeAt(j + 1))) return -1
      j += 2
      continue
    }
    if (c === 91) inClass = true                                          // [
    else if (c === 93) inClass = false                                    // ]
    else if (c === SLASH && !inClass) return identEnd(src, j + 1)         // flags
    j++
  }
  return -1
}

/** Scans template characters from i up to and including the closing backtick or the next `${`. */
function templateEnd(src: string, i: number): [end: number, substitution: boolean, closed: boolean] {
  const n = src.length
  let j = i
  while (j < n) {
    const c = src.charCodeAt(j)
    if (c === BACKTICK) return [j + 1, false, true]
    if (c === BACKSLASH) { j += 2; continue }
    if (c === DOLLAR && src.charCodeAt(j + 1) === OPEN_BRACE) return [j + 2, true, true]
    j++
  }
  return [n, false, false]
}

function endsExpression(t: Token | undefined): boolean {
  if (t === undefined) return false
  switch (t.kind) {
    case 'number': case 'string': case 'template': case 'template-tail': case 'regex': return true
    case 'ident': return !BEFORE_EXPRESSION.has(t.text)
    case 'punct': return t.text === ')' || t.text === ']' || t.text === '}'
    default: return false
  }
}

/** Whether a `/` after these tokens starts a regular expression (true) or is a division (false). */
function regexAllowed(out: readonly Token[]): boolean {
  const n = out.length
  const prev = out[n - 1]
  if (prev === undefined) return true
  if (prev.kind === 'punct') {
    const p2 = out[n - 2]
    // `a++ / b`: a postfix increment or decrement ends an expression
    if ((prev.text === '+' || prev.text === '-') && p2 !== undefined && p2.kind === 'punct' && p2.text === prev.text && p2.end === prev.start) {
      return !endsExpression(out[n - 3])
    }
    // `a! / b`: TypeScript's non-null assertion, written right after the expression
    if (prev.text === '!' && p2 !== undefined && p2.end === prev.start && endsExpression(p2)) return false
  }
  return !endsExpression(prev)
}

export function scan(src: string): Token[] {
  const out: Token[] = []
  const n = src.length
  /** One entry per open `{` (false) or `${` (true), so a `}` knows whether it resumes a template. */
  const braces: boolean[] = []
  let i = 0
  if (src.charCodeAt(0) === 0xfeff) i = 1
  if (src.startsWith('#!', i)) i = lineEnd(src, i)

  const template = (start: number, from: number, opening: boolean): number => {
    const [end, substitution, closed] = templateEnd(src, from)
    const kind: TokenKind = opening ? (substitution ? 'template-head' : 'template') : (substitution ? 'template-middle' : 'template-tail')
    out.push({ kind, start, end, text: '', closed })
    if (substitution) braces.push(true)
    return end
  }

  while (i < n) {
    const c = src.charCodeAt(i)
    if (c < 128) {
      const cls = CLASS[c]!
      if ((cls & SPACE) !== 0) { i++; continue }
      if ((cls & ID_START) !== 0) {
        const end = identEnd(src, i + 1)
        out.push({ kind: 'ident', start: i, end, text: src.slice(i, end), closed: true })
        i = end
        continue
      }
      if ((cls & DIGIT) !== 0 || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
        const end = numberEnd(src, i)
        out.push({ kind: 'number', start: i, end, text: '', closed: true })
        i = end
        continue
      }
      switch (c) {
        case SLASH: {
          const d = src.charCodeAt(i + 1)
          if (d === SLASH) { i = lineEnd(src, i + 2); continue }
          if (d === STAR) {
            const e = src.indexOf('*/', i + 2)
            i = e < 0 ? n : e + 2
            continue
          }
          if (regexAllowed(out)) {
            const end = regexEnd(src, i)
            if (end > 0) {
              out.push({ kind: 'regex', start: i, end, text: '', closed: true })
              i = end
              continue
            }
          }
          break
        }
        case 39: case 34: {                                              // ' "
          const [end, closed] = stringEnd(src, i, c)
          out.push({ kind: 'string', start: i, end, text: '', closed })
          i = end
          continue
        }
        case BACKTICK:
          i = template(i, i + 1, true)
          continue
        case OPEN_BRACE:
          braces.push(false)
          break
        case CLOSE_BRACE:
          if (braces.pop() === true) {
            i = template(i, i + 1, false)
            continue
          }
          break
      }
      out.push({ kind: 'punct', start: i, end: i + 1, text: src[i]!, closed: true })
      i++
      continue
    }
    // non-ASCII
    const cp = src.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    if (U_SPACE.test(ch)) { i += ch.length; continue }
    if (U_ID_START.test(ch)) {
      const end = identEnd(src, i + ch.length)
      out.push({ kind: 'ident', start: i, end, text: src.slice(i, end), closed: true })
      i = end
      continue
    }
    out.push({ kind: 'punct', start: i, end: i + ch.length, text: ch, closed: true })
    i += ch.length
  }
  return out
}

const HEX_DIGITS = /^[\da-fA-F]+$/

/** Applies the escapes of a string or template literal body; null when an escape is not allowed in a module. */
function cook(raw: string, template: boolean): string | null {
  if (!raw.includes('\\') && !(template && raw.includes('\r'))) return raw
  let out = ''
  const n = raw.length
  for (let i = 0; i < n; i++) {
    const c = raw[i]!
    if (template && c === '\r') {
      out += '\n'
      if (raw[i + 1] === '\n') i++
      continue
    }
    if (c !== '\\') { out += c; continue }
    const d = raw[++i]
    switch (d) {
      case undefined: return null
      case 'n': out += '\n'; break
      case 't': out += '\t'; break
      case 'r': out += '\r'; break
      case 'b': out += '\b'; break
      case 'f': out += '\f'; break
      case 'v': out += '\v'; break
      case '0':
        if (/\d/.test(raw[i + 1] ?? '')) return null                      // legacy octal
        out += '\0'
        break
      case 'x': {
        const h = raw.slice(i + 1, i + 3)
        if (h.length !== 2 || !HEX_DIGITS.test(h)) return null
        out += String.fromCharCode(parseInt(h, 16))
        i += 2
        break
      }
      case 'u': {
        let h: string
        if (raw[i + 1] === '{') {
          const close = raw.indexOf('}', i + 2)
          if (close < 0) return null
          h = raw.slice(i + 2, close)
          i = close
        } else {
          h = raw.slice(i + 1, i + 5)
          if (h.length !== 4) return null
          i += 4
        }
        if (!HEX_DIGITS.test(h)) return null
        const cp = parseInt(h, 16)
        if (cp > 0x10ffff) return null
        out += String.fromCodePoint(cp)
        break
      }
      case '\r':
        if (raw[i + 1] === '\n') i++
        break
      case '\n': case '\u2028': case '\u2029':
        break                                                             // line continuation
      default:
        if (d >= '1' && d <= '9') return null                             // legacy octal, \8, \9
        out += d
    }
  }
  return out
}

/**
 * The value of a closed quoted string, or of a closed template literal without substitutions; null for any other
 * token, and for a literal with an escape a module does not allow.
 */
export function stringValue(src: string, tok: Token): string | null {
  if (!tok.closed || (tok.kind !== 'string' && tok.kind !== 'template')) return null
  return cook(src.slice(tok.start + 1, tok.end - 1), tok.kind === 'template')
}

const DECIMAL = /^(?:(?:0|[1-9](?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/
const NON_DECIMAL = /^0(?:[xX][\da-fA-F](?:_?[\da-fA-F])*|[oO][0-7](?:_?[0-7])*|[bB][01](?:_?[01])*)$/

/**
 * The value of a numeric literal token: decimal (with `.5`, `5.`, exponents and `_` separators), `0x`, `0o` or `0b`.
 * Null for anything else, including BigInt literals and the legacy octal forms a module does not allow (`017`).
 */
export function numberValue(src: string, tok: Token): number | null {
  if (tok.kind !== 'number') return null
  const raw = src.slice(tok.start, tok.end)
  if (!DECIMAL.test(raw) && !NON_DECIMAL.test(raw)) return null
  return Number(raw.replaceAll('_', ''))
}
