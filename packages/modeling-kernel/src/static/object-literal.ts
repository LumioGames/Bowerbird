/**
 * Walking bracketed lists and object literals over the tokens of scan.ts, for the static reader: which keys an object
 * literal sets, and what each key ends up as the way JavaScript evaluates the literal (the last entry wins; a spread
 * or a computed key may set anything). Brackets are matched once up front, so every walk skips nested groups in one
 * step and reading stays linear however deep the nesting. Never throws; an unclosed bracket runs to the end.
 */
import { numberValue, scan, stringValue } from './scan.js'
import type { Token } from './scan.js'

/** A scanned source: its text, its tokens and where each bracket closes. */
export interface Scanned {
  readonly src: string
  readonly toks: readonly Token[]
  /** For each opening bracket (`(`, `[`, `{`, template head), the index of its closer, toks.length if none; else -1. */
  readonly close: Int32Array
}

export type Entry =
  /** `key: value`; the value is the tokens [value, valueEnd). */
  | { readonly kind: 'property'; readonly key: string; readonly value: number; readonly valueEnd: number }
  /** A method, accessor or shorthand entry: the key is known, its value cannot be read without running the source. */
  | { readonly kind: 'opaque'; readonly key: string }
  /** A spread or a computed key: it may set any key. */
  | { readonly kind: 'any' }

export interface ObjectLiteral {
  readonly entries: readonly Entry[]
}

export function isPunct(t: Token | undefined, ch: string): boolean {
  return t !== undefined && t.kind === 'punct' && t.text === ch
}

export function isIdent(t: Token | undefined, name: string): boolean {
  return t !== undefined && t.kind === 'ident' && t.text === name
}

function opens(t: Token): boolean {
  return t.kind === 'template-head' || (t.kind === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{'))
}

function closes(t: Token): boolean {
  return t.kind === 'template-tail' || (t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}'))
}

/** Scans the text and matches its brackets (any closer closes the innermost open bracket, whatever its kind). */
export function prepare(src: string): Scanned {
  const toks = scan(src)
  const n = toks.length
  const close = new Int32Array(n).fill(-1)
  const open: number[] = []
  for (let i = 0; i < n; i++) {
    const t = toks[i]!
    if (opens(t)) {
      close[i] = n
      open.push(i)
    } else if (closes(t)) {
      const o = open.pop()
      if (o !== undefined) close[o] = i
    }
  }
  return { src, toks, close }
}

/**
 * From i, the index of the first `,` outside any brackets, or of the first closer that has no opener after i (the
 * end of the enclosing list); toks.length when there is neither.
 */
export function listItemEnd(s: Scanned, i: number): number {
  const { toks, close } = s
  const n = toks.length
  while (i < n) {
    const t = toks[i]!
    if (opens(t)) { i = close[i]! + 1; continue }
    if (closes(t) || isPunct(t, ',')) return i
    i++
  }
  return n
}

/** The text of a property key: an identifier, a quoted string or a number; null for anything else. */
function keyText(s: Scanned, t: Token | undefined): string | null {
  if (t === undefined) return null
  if (t.kind === 'ident') return t.text
  if (t.kind === 'string') return stringValue(s.src, t)
  if (t.kind === 'number') {
    const v = numberValue(s.src, t)
    return v === null ? null : String(v)
  }
  return null
}

/** One entry of an object literal, the tokens [b, e); null when it is none of the forms an object literal allows. */
function readEntry(s: Scanned, b: number, e: number): Entry | null {
  const toks = s.toks
  const t0 = toks[b]!
  if (isPunct(t0, '.') && isPunct(toks[b + 1], '.') && isPunct(toks[b + 2], '.')) return { kind: 'any' }
  let k = b
  let method = false
  // get x() {}, set x(v) {}, async x() {}, async *x() {}
  if (t0.kind === 'ident' && (t0.text === 'get' || t0.text === 'set' || t0.text === 'async') && b + 1 < e) {
    const t1 = toks[b + 1]!
    if (t1.kind !== 'punct' || t1.text === '[' || t1.text === '*') { k = b + 1; method = true }
  }
  if (isPunct(toks[k], '*') && k + 1 < e) { k++; method = true }
  if (isPunct(toks[k], '[')) return { kind: 'any' }
  const key = keyText(s, toks[k])
  if (key === null) return null
  if (method || k + 1 >= e) return { kind: 'opaque', key }             // shorthand `{ key }` when nothing follows
  const after = toks[k + 1]
  if (isPunct(after, ':')) return { kind: 'property', key, value: k + 2, valueEnd: e }
  if (isPunct(after, '(') || isPunct(after, '<')) return { kind: 'opaque', key }
  return null
}

/** The entries of the object literal whose `{` is at toks[open]. */
export function readObject(s: Scanned, open: number): ObjectLiteral {
  const entries: Entry[] = []
  const n = s.toks.length
  let i = open + 1
  while (i < n) {
    if (isPunct(s.toks[i], ',')) { i++; continue }
    const e = listItemEnd(s, i)
    if (e === i) break                                                    // the closing `}` (or a stray closer)
    const entry = readEntry(s, i, e)
    if (entry !== null) entries.push(entry)
    if (!isPunct(s.toks[e], ',')) break
    i = e + 1
  }
  return { entries }
}

/**
 * What `key` ends up as: the last entry that sets it, an 'any' entry when a spread or computed key comes after that
 * (it may or may not be overwritten), or 'absent' when nothing sets it.
 */
export function lookup(obj: ObjectLiteral, key: string): Entry | 'absent' {
  let found: Entry | 'absent' = 'absent'
  for (const entry of obj.entries) {
    if (entry.kind === 'any' || entry.key === key) found = entry
  }
  return found
}

/**
 * When the value tokens [v, ve) are exactly an object literal (optionally followed by `as const`), the index of its
 * `{`; otherwise -1.
 */
export function objectValue(s: Scanned, v: number, ve: number): number {
  if (!isPunct(s.toks[v], '{')) return -1
  const close = s.close[v]!
  if (close === ve - 1) return v
  if (close === ve - 3 && isIdent(s.toks[close + 1], 'as') && isIdent(s.toks[close + 2], 'const')) return v
  return -1
}
