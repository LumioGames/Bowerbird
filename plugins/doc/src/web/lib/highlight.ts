/**
 * A small syntax highlighter for the source and config formats the viewer shows as plain text (ADR-093): the
 * C-like shader languages (GLSL, HLSL, WGSL, ShaderLab, Godot shaders), YAML, TOML, INI and XML. It marks comments,
 * strings, numbers, keywords, types, keys, sections, tags and attributes — enough to read a file, not a parser.
 *
 * Runs on untrusted files in the page: every scanner goes through a line once, left to right, with `indexOf` and
 * single-character steps (no pattern with nested or adjacent unbounded quantifiers), so the work stays linear.
 * State that crosses lines (a block comment, a multi-line string, an open tag) is carried as a short string. Pure.
 */
import type { CodeLang } from '../../shared/text.js'

export type TokenType = 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'key' | 'section' | 'tag' | 'attr' | 'meta'
/** A run of text and what it is; null = plain. */
export type Token = [type: TokenType | null, text: string]

/** Lines longer than this are shown without colours (a minified file is not read line by line anyway). */
export const MAX_LINE = 4000
/** Files longer than this (in characters) are shown without colours. */
export const MAX_HIGHLIGHT = 1024 * 1024

class Out {
  readonly tokens: Token[] = []
  push(type: TokenType | null, text: string): void {
    if (!text) return
    const last = this.tokens[this.tokens.length - 1]
    if (last && last[0] === type) last[1] += text
    else this.tokens.push([type, text])
  }
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t'
const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'
const isWordStart = (c: string | undefined) => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_')
const isWord = (c: string | undefined) => isWordStart(c) || isDigit(c)

/** End of a quoted string that opens at `i` (index after the closing quote, or the line's end). */
function stringEnd(line: string, i: number, backslash: boolean): number {
  const q = line[i]
  let k = i + 1
  while (k < line.length && line[k] !== q) { if (backslash && line[k] === '\\') k++; k++ }
  return Math.min(line.length, k + 1)
}

/* ───────────── C-like shader languages ───────────── */

const C_KEYWORDS = new Set((
  'if else for while do switch case default break continue return discard struct const uniform varying attribute in out inout ' +
  'layout precision highp mediump lowp flat smooth noperspective centroid invariant precise true false static inline extern ' +
  'cbuffer tbuffer register typedef namespace technique pass packoffset nointerpolation ' +
  // WGSL
  'fn let var loop continuing override alias enable requires const_assert ' +
  // Godot shaders
  'shader_type render_mode group_uniforms ' +
  // ShaderLab
  'Shader SubShader Pass Properties Tags Fallback LOD CGPROGRAM ENDCG CGINCLUDE HLSLPROGRAM ENDHLSL HLSLINCLUDE'
).split(' '))

/** Built-in types by family (an identifier is at most 40 characters when it gets here). */
const C_TYPE = new RegExp('^(?:' + [
  'void|bool|int|uint|float|double|half|fixed',
  '[biud]?vec[234]|d?mat[234](?:x[234])?',
  '(?:bool|int|uint|float|double|half|fixed|min16float|min10float|min16int|min12int|min16uint)[1-4](?:x[1-4])?',
  '[iu]?sampler(?:1D|2D|3D|Cube|2DRect|1DArray|2DArray|CubeArray|Buffer|2DMS|2DMSArray)?(?:Shadow)?',
  '[iu]?image(?:1D|2D|3D|Cube|2DArray)',
  '(?:RW)?Texture(?:1D|2D|3D|Cube)(?:Array|MS)?|(?:RW)?(?:Structured)?Buffer|SamplerState|SamplerComparisonState',
  'sampler_comparison|[iuf](?:8|16|32|64)|vec[234][fiuh]|mat[234]x[234][fh]',
  'texture_(?:1d|2d|2d_array|3d|cube|cube_array|multisampled_2d|depth_2d|depth_cube|storage_2d)'
].join('|') + ')$')

function cLine(line: string, state: string, out: Out): string {
  const n = line.length
  let i = 0
  if (state === 'comment') {
    const e = line.indexOf('*/')
    if (e < 0) { out.push('comment', line); return 'comment' }
    out.push('comment', line.slice(0, e + 2))
    i = e + 2
  } else {
    // a preprocessor line: `#include`, `#  define` …
    let j = 0
    while (isSpace(line[j])) j++
    if (line[j] === '#') {
      let k = j + 1
      while (isSpace(line[k])) k++
      while (isWord(line[k])) k++
      out.push(null, line.slice(0, j))
      out.push('meta', line.slice(j, k))
      i = k
    }
  }
  while (i < n) {
    const c = line[i]!
    if (c === '/' && line[i + 1] === '/') { out.push('comment', line.slice(i)); return '' }
    if (c === '/' && line[i + 1] === '*') {
      const e = line.indexOf('*/', i + 2)
      if (e < 0) { out.push('comment', line.slice(i)); return 'comment' }
      out.push('comment', line.slice(i, e + 2))
      i = e + 2
      continue
    }
    if (c === '"') { const k = stringEnd(line, i, true); out.push('string', line.slice(i, k)); i = k; continue }
    if (isDigit(c) || (c === '.' && isDigit(line[i + 1]))) {
      const hex = c === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')
      let k = i + 1
      while (k < n) {
        const d = line[k]!
        if (isWord(d) || d === '.') { k++; continue }
        if (!hex && (d === '+' || d === '-') && (line[k - 1] === 'e' || line[k - 1] === 'E')) { k++; continue }
        break
      }
      out.push('number', line.slice(i, k))
      i = k
      continue
    }
    if (isWordStart(c)) {
      let k = i + 1
      while (isWord(line[k])) k++
      const w = line.slice(i, k)
      out.push(C_KEYWORDS.has(w) ? 'keyword' : w.length <= 40 && C_TYPE.test(w) ? 'type' : null, w)
      i = k
      continue
    }
    let k = i + 1
    while (k < n) {
      const d = line[k]!
      if (d === '/' || d === '"' || d === '.' || isWord(d)) break
      k++
    }
    out.push(null, line.slice(i, k))
    i = k
  }
  return ''
}

/* ───────────── scalars of YAML, TOML and INI ───────────── */

const WORDS_YAML = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~'])
const WORDS_TOML = new Set(['true', 'false'])
const WORDS_INI = new Set(['true', 'false', 'yes', 'no', 'on', 'off'])
const NUMBER = /^[-+]?(?:0x[0-9a-fA-F_]{1,32}|0o[0-7_]{1,32}|0b[01_]{1,64}|\d[\d_]{0,40}(?:\.\d[\d_]{0,40})?(?:[eE][-+]?\d{1,6})?|\.?inf|\.?nan)$/i
const DATE = /^\d{4}-\d{2}-\d{2}(?:[Tt][\d:.]{1,20}(?:[Zz]|[-+]\d{2}:\d{2})?)?$/

/** A bare word of a value: a boolean-like word, a number or a date, or plain text. */
function scalarType(word: string, words: Set<string>): TokenType | null {
  if (word.length > 64) return null
  if (words.has(word.toLowerCase())) return 'keyword'
  return NUMBER.test(word) || DATE.test(word) ? 'number' : null
}

/* ───────────── YAML ───────────── */

/** Index of the `:` that ends a block-mapping key starting at `i`, or -1. */
function yamlKeyEnd(line: string, i: number): number {
  const n = line.length
  let k = i
  const c = line[i]
  if (c === '{' || c === '[' || c === '#' || c === '&' || c === '*' || c === '!' || c === '|' || c === '>') return -1
  if (c === '"' || c === "'") k = stringEnd(line, i, c === '"')
  for (; k < n; k++) {
    const d = line[k]
    if (d === ':' && (k + 1 === n || isSpace(line[k + 1]))) return k
    if (d === '#' && isSpace(line[k - 1])) return -1
  }
  return -1
}

function yamlValue(line: string, from: number, out: Out): void {
  const n = line.length
  let i = from
  while (i < n) {
    const c = line[i]!
    if (isSpace(c)) { let k = i + 1; while (isSpace(line[k])) k++; out.push(null, line.slice(i, k)); i = k; continue }
    if (c === '#' && (i === 0 || isSpace(line[i - 1]))) { out.push('comment', line.slice(i)); return }
    if (c === '"' || c === "'") { const k = stringEnd(line, i, c === '"'); out.push('string', line.slice(i, k)); i = k; continue }
    if (c === '&' || c === '*' || c === '!') {
      let k = i + 1
      while (k < n && !isSpace(line[k]) && line[k] !== ',' && line[k] !== ']' && line[k] !== '}') k++
      out.push(k > i + 1 ? 'meta' : null, line.slice(i, k))
      i = k
      continue
    }
    if (c === ',' || c === '[' || c === ']' || c === '{' || c === '}') { out.push(null, c); i++; continue }
    // a plain scalar: up to a comment, a flow separator or the line's end
    let k = i + 1
    while (k < n) {
      const d = line[k]!
      if (d === ',' || d === ']' || d === '}' || (d === '#' && isSpace(line[k - 1]))) break
      k++
    }
    const run = line.slice(i, k), word = run.trimEnd()
    out.push(scalarType(word, WORDS_YAML), word)
    out.push(null, run.slice(word.length))
    i = k
  }
}

function yamlLine(line: string, out: Out): void {
  const n = line.length
  let i = 0
  if ((line.startsWith('---') || line.startsWith('...')) && (n === 3 || isSpace(line[3]))) { out.push('meta', line.slice(0, 3)); i = 3 }
  let j = i
  for (;;) {
    while (isSpace(line[j])) j++
    if (line[j] === '-' && (j + 1 === n || isSpace(line[j + 1]))) { j++; continue }
    break
  }
  out.push(null, line.slice(i, j))
  i = j
  if (i >= n) return
  const colon = yamlKeyEnd(line, i)
  if (colon >= 0) {
    out.push('key', line.slice(i, colon))
    out.push(null, ':')
    i = colon + 1
  }
  yamlValue(line, i, out)
}

/* ───────────── TOML and INI ───────────── */

function confValue(line: string, from: number, toml: boolean, out: Out): string {
  const n = line.length
  const words = toml ? WORDS_TOML : WORDS_INI
  let i = from
  while (i < n) {
    const c = line[i]!
    if (isSpace(c)) { let k = i + 1; while (isSpace(line[k])) k++; out.push(null, line.slice(i, k)); i = k; continue }
    if (c === '#' && (toml || i === 0 || isSpace(line[i - 1]))) { out.push('comment', line.slice(i)); return '' }
    if (c === ';' && !toml && (i === 0 || isSpace(line[i - 1]))) { out.push('comment', line.slice(i)); return '' }
    if (c === '"' || c === "'") {
      const triple = toml && line[i + 1] === c && line[i + 2] === c ? c + c + c : ''
      if (triple) {
        const e = line.indexOf(triple, i + 3)
        if (e < 0) { out.push('string', line.slice(i)); return triple }
        out.push('string', line.slice(i, e + 3))
        i = e + 3
        continue
      }
      const k = stringEnd(line, i, c === '"')
      out.push('string', line.slice(i, k))
      i = k
      continue
    }
    if (c === ',' || c === '[' || c === ']' || c === '{' || c === '}' || c === '=') { out.push(null, c); i++; continue }
    let k = i + 1
    while (k < n) {
      const d = line[k]!
      if (isSpace(d) || d === ',' || d === ']' || d === '}' || d === '#' || d === '"' || d === "'" || d === '=') break
      k++
    }
    const word = line.slice(i, k)
    out.push(scalarType(word, words), word)
    i = k
  }
  return ''
}

/** Index of the `=` that ends the key of a `key = value` line, or -1. */
function confKeyEnd(line: string, i: number): number {
  for (let k = i; k < line.length; k++) {
    const c = line[k]
    if (c === '=') return k
    if (c === '"' || c === "'") { k = stringEnd(line, k, c === '"') - 1; continue }
    if (c === '#') return -1
  }
  return -1
}

function confLine(line: string, state: string, toml: boolean, out: Out): string {
  const n = line.length
  let i = 0
  if (state) {
    // inside a TOML multi-line string
    const e = line.indexOf(state)
    if (e < 0) { out.push('string', line); return state }
    out.push('string', line.slice(0, e + 3))
    return confValue(line, e + 3, toml, out)
  }
  while (isSpace(line[i])) i++
  out.push(null, line.slice(0, i))
  if (i >= n) return ''
  const c = line[i]
  if (c === '#' || (c === ';' && !toml)) { out.push('comment', line.slice(i)); return '' }
  if (c === '[') {
    let e = line.lastIndexOf(']')
    const hash = line.indexOf('#', i)
    if (hash >= 0 && hash < e) e = line.lastIndexOf(']', hash)
    if (e > i) {
      out.push('section', line.slice(i, e + 1))
      return confValue(line, e + 1, toml, out)
    }
  }
  const eq = confKeyEnd(line, i)
  if (eq >= 0) {
    const key = line.slice(i, eq), trimmed = key.trimEnd()
    out.push('key', trimmed)
    out.push(null, key.slice(trimmed.length) + '=')
    i = eq + 1
  }
  return confValue(line, i, toml, out)
}

/* ───────────── XML ───────────── */

function xmlLine(line: string, start: string, out: Out): string {
  const n = line.length
  let state = start
  let i = 0
  /** Read up to and including `close`; stay in `state` when the line ends first. */
  const until = (close: string, type: TokenType | null): boolean => {
    const e = line.indexOf(close, i)
    if (e < 0) { out.push(type, line.slice(i)); i = n; return false }
    out.push(type, line.slice(i, e + close.length))
    i = e + close.length
    return true
  }
  while (i < n) {
    if (state === 'comment') { if (until('-->', 'comment')) state = ''; continue }
    if (state === 'proc') { if (until('?>', 'meta')) state = ''; continue }
    if (state === 'decl') { if (until('>', 'meta')) state = ''; continue }
    if (state === 'cdata') {
      const e = line.indexOf(']]>', i)
      if (e < 0) { out.push(null, line.slice(i)); i = n; continue }
      out.push(null, line.slice(i, e))
      out.push('meta', ']]>')
      i = e + 3
      state = ''
      continue
    }
    if (state === 'attr"' || state === "attr'") { if (until(state[4]!, 'string')) state = 'tag'; continue }
    if (state === 'tag') {
      const c = line[i]!
      if (isSpace(c)) { let k = i + 1; while (isSpace(line[k])) k++; out.push(null, line.slice(i, k)); i = k; continue }
      if (c === '>') { out.push(null, c); i++; state = ''; continue }
      if (c === '"' || c === "'") { out.push('string', c); i++; state = 'attr' + c; continue }
      if (c === '=' || c === '/' || c === '?') { out.push(null, c); i++; continue }
      let k = i + 1
      while (k < n) {
        const d = line[k]!
        if (isSpace(d) || d === '=' || d === '>' || d === '/' || d === '"' || d === "'") break
        k++
      }
      out.push('attr', line.slice(i, k))
      i = k
      continue
    }
    // text
    const lt = line.indexOf('<', i)
    if (lt < 0) { out.push(null, line.slice(i)); i = n; continue }
    out.push(null, line.slice(i, lt))
    i = lt
    if (line.startsWith('<!--', i)) { out.push('comment', '<!--'); i += 4; state = 'comment'; continue }
    if (line.startsWith('<![CDATA[', i)) { out.push('meta', '<![CDATA['); i += 9; state = 'cdata'; continue }
    if (line[i + 1] === '?') { out.push('meta', '<?'); i += 2; state = 'proc'; continue }
    if (line[i + 1] === '!') { out.push('meta', '<!'); i += 2; state = 'decl'; continue }
    let k = i + 1
    if (line[k] === '/') k++
    const nameAt = k
    while (k < n) {
      const d = line[k]!
      if (isSpace(d) || d === '>' || d === '/' || d === '<' || d === '"' || d === "'" || d === '=') break
      k++
    }
    if (k === nameAt) { out.push(null, line.slice(i, nameAt)); i = nameAt; continue } // a lone `<`
    out.push(null, line.slice(i, nameAt))
    out.push('tag', line.slice(nameAt, k))
    i = k
    state = 'tag'
  }
  return state
}

/* ───────────── entry ───────────── */

/** One line's tokens and the state the next line starts in. */
export function tokenizeLine(lang: CodeLang, line: string, state = ''): { tokens: Token[]; state: string } {
  if (lang === 'plain' || line.length > MAX_LINE) return { tokens: line ? [[null, line]] : [], state }
  const out = new Out()
  let next = ''
  if (lang === 'c') next = cLine(line, state, out)
  else if (lang === 'yaml') yamlLine(line, out)
  else if (lang === 'toml' || lang === 'ini') next = confLine(line, state, lang === 'toml', out)
  else next = xmlLine(line, state, out)
  return { tokens: out.tokens, state: next }
}

/** Tokens of every line, or null when the file is shown without colours (`plain`, or too long). */
export function highlightLines(lang: CodeLang, lines: readonly string[], chars: number): Token[][] | null {
  if (lang === 'plain' || chars > MAX_HIGHLIGHT) return null
  const out: Token[][] = []
  let state = ''
  for (const l of lines) {
    const r = tokenizeLine(lang, l, state)
    out.push(r.tokens)
    state = r.state
  }
  return out
}
