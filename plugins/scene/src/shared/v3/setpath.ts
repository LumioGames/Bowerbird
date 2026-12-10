/** Small pieces copied from version 2 (plugins/model/src/shared/scene/format.ts, lookdev/format.ts) so this folder has no cross-package imports. */
import type { SetValue } from './types.js'

export type SetPathSegment = { key: string } | { index: number }

const HEX = /^#[0-9a-f]{6}$/i
export function isColor(v: unknown): v is string { return typeof v === 'string' && HEX.test(v) }

/** `post.steps[1].params.x` → segments. Returns the reason (Chinese) when the writing is wrong, else the segments. */
export function parseSetPath(path: unknown): SetPathSegment[] | string {
  if (typeof path !== 'string' || !path) return '路径是空的'
  const out: SetPathSegment[] = []
  let i = 0
  let fail: string | null = null
  const key = (): void => {
    let j = i
    while (j < path.length && path[j] !== '.' && path[j] !== '[' && path[j] !== ']') j++
    if (j === i) { fail = i === 0 ? '路径要以名字开头' : `第 ${i + 1} 个字符处缺名字`; return }
    out.push({ key: path.slice(i, j) })
    i = j
  }
  key()
  while (!fail && i < path.length) {
    const c = path[i]
    if (c === '.') { i++; key(); continue }
    if (c === '[') {
      const close = path.indexOf(']', i)
      if (close < 0) return `第 ${i + 1} 个字符的 "[" 没有闭合`
      const inner = path.slice(i + 1, close)
      if (!/^\d+$/.test(inner)) return `"[${inner}]" 不是 [0] 这样的下标`
      out.push({ index: Number(inner) })
      i = close + 1
      continue
    }
    return `第 ${i + 1} 个字符处不该有 "${c}"`
  }
  return fail ?? out
}

/** One path in a canonical spelling, to tell whether two tracks change the same value. */
export function pathKey(segs: SetPathSegment[]): string {
  return segs.map(s => ('index' in s ? `[${s.index}]` : `.${s.key}`)).join('')
}

/** `number`, `boolean`, `#RRGGBB`, `number[3]` */
export function shapeOf(v: SetValue): string {
  return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : typeof v === 'string' ? '#RRGGBB' : `number[${v.length}]`
}

export function isSetValue(v: unknown): v is SetValue {
  if (typeof v === 'number') return Number.isFinite(v)
  if (typeof v === 'boolean') return true
  if (typeof v === 'string') return isColor(v)
  return Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'number' && Number.isFinite(x))
}
