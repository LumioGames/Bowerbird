/**
 * What a sheet measured in pixels, in metres (ADR-124): each view's figure is fitted to the design object's target
 * size — front and back: width to w, height to h; side: width to d, height to h; top: width to w, height to d — and
 * each part's pixel box becomes an interval on the two model axes the view shows (VIEW_BASIS). The model stands on
 * the ground (Y from the figure's bottom edge) and is centred left–right and front–back (X and Z from the figure's
 * centre). Pure: no node, no DOM.
 */
import type { Box3, Vec3 } from '@bowerbird/modeling-kernel/contract'
import type { SheetMeasure } from './sheet-measure.js'
import { SHEET_VIEWS, VIEW_BASIS, type Rect, type SheetViewKey } from './views.js'

type Target = { w: number; h: number; d: number }

/** The target's size along a model axis: X is the width, Y the height, Z the depth. */
const sizeOf = (t: Target, axis: number): number => (axis === 0 ? t.w : axis === 1 ? t.h : t.d)
/** The model axis a basis vector lies on, and which way. */
const axisOf = (v: Vec3): { axis: number; sign: number } => {
  const axis = v.findIndex(c => c !== 0)
  return { axis, sign: Math.sign(v[axis]!) }
}
const noNegZero = (v: number): number => v + 0

/** The two intervals (model axis, low, high) a part's pixel box covers in one view. */
function intervals(view: SheetViewKey, figure: Rect, part: Rect, target: Target): Array<{ axis: number; lo: number; hi: number }> {
  const { right, up } = VIEW_BASIS[view]
  const h = axisOf(right), v = axisOf(up)
  // across: from the figure's centre, right positive
  const sx = sizeOf(target, h.axis) / figure.w
  const cx = figure.x + figure.w / 2
  const u0 = (part.x - cx) * sx, u1 = (part.x + part.w - cx) * sx
  // up: from the figure's bottom edge when up is Y (the ground); from its middle when up lies in the ground plane
  const sy = sizeOf(target, v.axis) / figure.h
  const base = v.axis === 1 ? figure.y + figure.h : figure.y + figure.h / 2
  const v0 = (base - (part.y + part.h)) * sy, v1 = (base - part.y) * sy
  const span = (axis: number, sign: number, a: number, b: number) => ({ axis, lo: noNegZero(Math.min(sign * a, sign * b)), hi: noNegZero(Math.max(sign * a, sign * b)) })
  return [span(h.axis, h.sign, u0, u1), span(v.axis, v.sign, v0, v1)]
}

/**
 * Each part seen in any view: its box in metres when all three axes were measured (each axis takes the widest extent
 * any view saw: a part partly hidden behind another shows less of itself, never more), the views it was measured in
 * (`from`) and the views of the sheet it could not be measured in (`missing`), in the order front, side, back, top.
 */
export function partBoxes(measure: SheetMeasure, target: { w: number; h: number; d: number }): Record<string, { box: Box3 | null; from: SheetViewKey[]; missing: SheetViewKey[] }> {
  const names: string[] = []
  for (const key of SHEET_VIEWS) for (const n of Object.keys(measure.views[key]?.parts ?? {})) if (!names.includes(n)) names.push(n)
  const out: Record<string, { box: Box3 | null; from: SheetViewKey[]; missing: SheetViewKey[] }> = {}
  for (const name of names) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    const from: SheetViewKey[] = [], missing: SheetViewKey[] = []
    for (const key of SHEET_VIEWS) {
      const v = measure.views[key]
      if (!v) continue
      const r = v.parts[name]
      if (!r || !v.figure || v.figure.w <= 0 || v.figure.h <= 0) { missing.push(key); continue }
      from.push(key)
      for (const s of intervals(key, v.figure, r, target)) {
        lo[s.axis] = Math.min(lo[s.axis]!, s.lo)
        hi[s.axis] = Math.max(hi[s.axis]!, s.hi)
      }
    }
    const whole = lo.every(Number.isFinite) && hi.every(Number.isFinite)
    out[name] = { box: whole ? { min: [lo[0]!, lo[1]!, lo[2]!], max: [hi[0]!, hi[1]!, hi[2]!] } : null, from, missing }
  }
  return out
}
