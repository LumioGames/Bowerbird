/**
 * Reading a model source (`*.model.ts`) without running it (modeling-plugin.md「源的写法」, ADR-122): whether it is a
 * model source, its name and parameters, the other sources it imports and the data files it names, and writing a
 * parameter's default back. Pure functions over the text, used by the server (recognition, relations) and the web
 * shell (finding references, writing parameters back). Nothing here throws; what cannot be read is null or empty.
 */
import { isIdent, isPunct, listItemEnd, lookup, objectValue, prepare, readObject } from './object-literal.js'
import type { Entry, Scanned } from './object-literal.js'
import { numberValue, stringValue } from './scan.js'
import type { Token } from './scan.js'

export interface SourceInfo {
  readonly isModelSource: boolean        // 有一句从 'bowerbird:modeling' 引入的 import
  readonly hasDefaultModel: boolean      // 有 export default defineModel(
  readonly name: string | null           // defineModel({ name: '…' }) 写成字符串字面量时
  readonly params: Readonly<Record<string, { readonly default: number; readonly min: number; readonly max: number }>> | null
                                         // params 每一项的 default、min、max 都是数字字面量时；否则 null；没写 params 时是 {}
  readonly imports: readonly string[]    // 引入别的源的说明符，照原样，如 './legs.model.ts'
  readonly files: readonly string[]      // 点名的数据文件，照原样：importGlb('…', '…') 的第二个参数、colorMap: '…'、normalMap: '…'
}

type ParamRange = { readonly default: number; readonly min: number; readonly max: number }

const KERNEL = 'bowerbird:modeling'
/** Material keys whose value names a texture file. */
const MAP_KEYS: ReadonlySet<string> = new Set(['colorMap', 'normalMap'])

function isRelative(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../')
}

/** A string literal's value: a closed quoted string or a template literal without substitutions. */
function literal(s: Scanned, t: Token | undefined): string | null {
  return t === undefined ? null : stringValue(s.src, t)
}

/**
 * The module specifier of the import declaration or re-export (`export … from`) whose keyword is at toks[i], or null
 * when the keyword starts something else (`import(…)`, `import.meta`, `export const`, a key named import). Clauses
 * that are left unclosed (`import { a from './a.model.ts'`) still give their specifier. A clause ends at the next
 * `import` or `export`, so the clauses scanned never overlap.
 */
function moduleSpecifier(s: Scanned, i: number): string | null {
  const toks = s.toks
  const isImport = toks[i]!.text === 'import'
  const first = toks[i + 1]
  if (first === undefined) return null
  if (isImport && first.kind === 'string') return literal(s, first)     // import '…'
  if (isImport) {
    if (first.kind !== 'ident' && !isPunct(first, '{') && !isPunct(first, '*')) return null
  } else {
    const head = isIdent(first, 'type') ? toks[i + 2] : first
    if (!isPunct(head, '{') && !isPunct(head, '*')) return null       // export const …, export default …
  }
  let braces = 0
  for (let j = i + 1, n = toks.length; j < n; j++) {
    const t = toks[j]!
    if (t.kind === 'ident') {
      if (t.text === 'from' && toks[j + 1]?.kind === 'string') return literal(s, toks[j + 1])
      if (t.text === 'import' || t.text === 'export') return null
      continue
    }
    if (t.kind === 'punct') {
      if (t.text === '{') braces++
      else if (t.text === '}') braces--
      else if (t.text !== ',' && t.text !== '*') return null
      continue
    }
    if (t.kind === 'string' && braces > 0) continue                        // import { 'a name' as a }
    return null
  }
  return null
}

/** For `export default defineModel(` (or `ns.defineModel(`) at toks[i], the index of the `(`; otherwise -1. */
function defaultModelCall(toks: readonly Token[], i: number): number {
  if (!isIdent(toks[i], 'export') || !isIdent(toks[i + 1], 'default') || isPunct(toks[i - 1], '.')) return -1
  let k = i + 2
  if (toks[k]?.kind === 'ident' && isPunct(toks[k + 1], '.')) k += 2
  return isIdent(toks[k], 'defineModel') && isPunct(toks[k + 1], '(') ? k + 1 : -1
}

/** The second argument of the call whose `(` is at toks[open], when it is a string literal on its own. */
function secondStringArgument(s: Scanned, open: number): string | null {
  const toks = s.toks
  const comma = listItemEnd(s, open + 1)
  if (!isPunct(toks[comma], ',') || comma === open + 1) return null
  const after = toks[comma + 2]
  if (!isPunct(after, ',') && !isPunct(after, ')')) return null
  return literal(s, toks[comma + 1])
}

/** For a `colorMap` / `normalMap` key at toks[i], its value when that is a string literal on its own. */
function mapFile(s: Scanned, i: number): string | null {
  const toks = s.toks
  if (!isPunct(toks[i - 1], '{') && !isPunct(toks[i - 1], ',')) return null
  if (!isPunct(toks[i + 1], ':')) return null
  const after = toks[i + 3]
  if (!isPunct(after, ',') && !isPunct(after, '}')) return null
  return literal(s, toks[i + 2])
}

/** A numeric literal value, optionally negated: `-` (with any space or comment after it) and a number token. */
interface NumericLiteral {
  readonly value: number
  readonly minus: Token | null
  readonly number: Token
}

function numericLiteral(s: Scanned, v: number, ve: number): NumericLiteral | null {
  const t = s.toks[v]
  if (t === undefined) return null
  if (ve - v === 1) {
    const value = numberValue(s.src, t)
    return value === null ? null : { value, minus: null, number: t }
  }
  const num = s.toks[v + 1]
  if (ve - v === 2 && isPunct(t, '-') && num !== undefined) {
    const value = numberValue(s.src, num)
    return value === null ? null : { value: -value, minus: t, number: num }
  }
  return null
}

/** The `{` of an entry's value when the entry is `key: { … }`; -1 otherwise. */
function objectOf(s: Scanned, entry: Entry | 'absent'): number {
  return entry !== 'absent' && entry.kind === 'property' ? objectValue(s, entry.value, entry.valueEnd) : -1
}

function numberOf(s: Scanned, entry: Entry | 'absent'): NumericLiteral | null {
  return entry !== 'absent' && entry.kind === 'property' ? numericLiteral(s, entry.value, entry.valueEnd) : null
}

function readName(s: Scanned, entry: Entry | 'absent'): string | null {
  if (entry === 'absent' || entry.kind !== 'property' || entry.valueEnd - entry.value !== 1) return null
  return literal(s, s.toks[entry.value])
}

function readParams(s: Scanned, entry: Entry | 'absent'): Record<string, ParamRange> | null {
  if (entry === 'absent') return {}
  const open = objectOf(s, entry)
  if (open < 0) return null
  const items = new Map<string, number>()                                 // a key given twice keeps its first place
  for (const item of readObject(s, open).entries) {
    if (item.kind !== 'property') return null
    const body = objectValue(s, item.value, item.valueEnd)
    if (body < 0) return null
    items.set(item.key, body)
  }
  const out: Array<[string, ParamRange]> = []
  for (const [key, body] of items) {
    const range = readObject(s, body)
    const def = numberOf(s, lookup(range, 'default'))
    const min = numberOf(s, lookup(range, 'min'))
    const max = numberOf(s, lookup(range, 'max'))
    if (def === null || min === null || max === null) return null
    out.push([key, { default: def.value, min: min.value, max: max.value }])
  }
  return Object.fromEntries(out)                                          // own keys even for a param named __proto__
}

/** The index of the `(` of the first `export default defineModel(`; -1 when there is none. */
function findDefaultModel(toks: readonly Token[]): number {
  for (let i = 0, n = toks.length; i < n; i++) {
    if (toks[i]!.kind === 'ident' && toks[i]!.text === 'export') {
      const call = defaultModelCall(toks, i)
      if (call >= 0) return call
    }
  }
  return -1
}

export function readSourceInfo(text: string): SourceInfo {
  const s = prepare(text)
  const toks = s.toks
  let isModelSource = false
  const imports = new Set<string>()
  const files = new Set<string>()
  const addFile = (f: string | null): void => { if (f !== null && f !== '') files.add(f) }

  for (let i = 0, n = toks.length; i < n; i++) {
    const t = toks[i]!
    if (t.kind === 'string') {
      if (isPunct(toks[i + 1], ':')) {                                     // 'colorMap': '…'
        const key = stringValue(text, t)
        if (key !== null && MAP_KEYS.has(key)) addFile(mapFile(s, i))
      }
      continue
    }
    if (t.kind !== 'ident') continue
    switch (t.text) {
      case 'import':
      case 'export': {
        if (isPunct(toks[i - 1], '.')) break                              // x.import
        const spec = moduleSpecifier(s, i)
        if (spec === KERNEL) { if (t.text === 'import') isModelSource = true }
        else if (spec !== null && isRelative(spec)) imports.add(spec)
        break
      }
      case 'importGlb':
        if (isPunct(toks[i + 1], '(')) addFile(secondStringArgument(s, i + 1))
        break
      default:
        if (MAP_KEYS.has(t.text)) addFile(mapFile(s, i))
    }
  }

  const model = findDefaultModel(toks)
  let name: string | null = null
  let params: Record<string, ParamRange> | null = null
  if (model >= 0 && isPunct(toks[model + 1], '{')) {
    const obj = readObject(s, model + 1)
    name = readName(s, lookup(obj, 'name'))
    params = readParams(s, lookup(obj, 'params'))
  }
  return { isModelSource, hasDefaultModel: model >= 0, name, params, imports: [...imports], files: [...files] }
}

/** A scheme such as `bowerbird:`, `https:` or a drive letter `C:`. */
const SCHEME = /^[A-Za-z][A-Za-z\d+.-]*:/

/** 把源里写的相对路径变成资产库里的路径（POSIX）；跑出资产库根的返回 null。 */
export function resolveSourcePath(fromPath: string, spec: string): string | null {
  if (spec === '' || spec.startsWith('/') || spec.includes('\\') || SCHEME.test(spec)) return null
  const folder = fromPath.split('/')
  folder.pop()                                                            // the source's own file name
  const parts: string[] = []
  for (const seg of [...folder, ...spec.split('/')]) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length === 0 ? null : parts.join('/')
}

/** 把 params.<name>.default 的数字字面量换成 value，其余字节不动；那里不是一个数字字面量时返回 null。 */
export function setParamDefault(text: string, name: string, value: number): string | null {
  if (!Number.isFinite(value)) return null
  const s = prepare(text)
  const model = findDefaultModel(s.toks)
  if (model < 0 || !isPunct(s.toks[model + 1], '{')) return null
  const params = objectOf(s, lookup(readObject(s, model + 1), 'params'))
  if (params < 0) return null
  const item = objectOf(s, lookup(readObject(s, params), name))
  if (item < 0) return null
  const lit = numberOf(s, lookup(readObject(s, item), 'default'))
  if (lit === null) return null

  const digits = String(Math.abs(value))                                  // shortest round-trip decimal; -0 is written 0
  const { minus, number: num } = lit
  if ((value < 0) === (minus !== null)) return text.slice(0, num.start) + digits + text.slice(num.end)
  if (minus === null) return text.slice(0, num.start) + '-' + digits + text.slice(num.end)
  // the sign goes: drop the minus, and the space between it and the number when there is nothing else
  const between = text.slice(minus.end, num.start)
  return text.slice(0, minus.start) + (/^\s*$/.test(between) ? '' : between) + digits + text.slice(num.end)
}
