/**
 * Lining a design sheet up with a model in one orthographic view (modeling-plugin.md「设计稿」「编辑器 · 参考图」), the
 * way the model viewer's「模型对照四视图」does (three-kit `orthoFit`): bottom edges and centres aligned. The sheet's
 * figure in the view's cell is scaled to the design object's target size, across and up separately (as the blockout
 * measures it, shared/to-meters.ts); without a target size it is scaled to the model's own height in that view (its
 * width when it has no height), the same both ways. Lengths here are metres across (screen right) and up (screen up)
 * from the figure's bottom centre. Pure: no DOM, no three.js.
 */
import type { Box3 } from '@bowerbird/modeling-kernel/contract'
import { VIEW_BASIS, type Rect, type SheetViewKey } from '../../shared/views'
import type { Sheet } from './load'

export interface Target { w: number; h: number; d: number }

/** Metres a pixel, across and up, and the figure they are measured from. */
export interface Placed { figure: Rect; sx: number; sy: number }

/** An extent in metres from a figure's bottom centre: across `x0..x1`, up `y0..y1`. */
export interface Span { x0: number; x1: number; y0: number; y1: number }

const axisOf = (v: readonly number[]): number => v.findIndex(c => c !== 0)
const along = (t: Target, axis: number): number => (axis === 0 ? t.w : axis === 1 ? t.h : t.d)

/** The target's size across and up in a view: front and back w × h, side d × h, top w × d. */
export function targetSpan(view: SheetViewKey, t: Target): { across: number; up: number } {
  const { right, up } = VIEW_BASIS[view]
  return { across: along(t, axisOf(right)), up: along(t, axisOf(up)) }
}

/** The size of a box across and up in a view. */
export function boxSpan(view: SheetViewKey, box: Box3): { across: number; up: number } {
  const { right, up } = VIEW_BASIS[view]
  const a = axisOf(right), u = axisOf(up)
  return { across: box.max[a]! - box.min[a]!, up: box.max[u]! - box.min[u]! }
}

/**
 * How the sheet's figure in a view becomes metres: to the target size when there is one, else to `model` (the
 * model's size in that view) by its height, or by its width when it has no height. Null when nothing fits: no figure
 * (or an empty one), or no target and a model of no size.
 */
export function placeSheet(view: SheetViewKey, figure: Rect | null | undefined, target: Target | null, model: { across: number; up: number }): Placed | null {
  if (!figure || !(figure.w > 0) || !(figure.h > 0)) return null
  if (target) {
    const s = targetSpan(view, target)
    if (!(s.across > 0) || !(s.up > 0)) return null
    return { figure, sx: s.across / figure.w, sy: s.up / figure.h }
  }
  const k = model.up > 0 ? model.up / figure.h : model.across > 0 ? model.across / figure.w : 0
  return k > 0 ? { figure, sx: k, sy: k } : null
}

/** How a picture of the model in a view becomes metres: its figure is the model's box seen from there. */
export function placeModel(view: SheetViewKey, figure: Rect | null | undefined, bounds: Box3): Placed | null {
  if (!figure || !(figure.w > 0) || !(figure.h > 0)) return null
  const s = boxSpan(view, bounds)
  if (!(s.across > 0) || !(s.up > 0)) return null
  return { figure, sx: s.across / figure.w, sy: s.up / figure.h }
}

/** A pixel rectangle as metres from its figure's bottom centre. */
export function spanOf(p: Placed, r: Rect): Span {
  const cx = p.figure.x + p.figure.w / 2, base = p.figure.y + p.figure.h
  return { x0: (r.x - cx) * p.sx, x1: (r.x + r.w - cx) * p.sx, y0: (base - (r.y + r.h)) * p.sy, y1: (base - r.y) * p.sy }
}

/** A point of the picture (pixels) as metres from its figure's bottom centre. */
export function toMetres(p: Placed, x: number, y: number): { u: number; v: number } {
  return { u: (x - (p.figure.x + p.figure.w / 2)) * p.sx, v: (p.figure.y + p.figure.h - y) * p.sy }
}

/** Metres from the figure's bottom centre as a point of the picture (pixels). */
export function toPixel(p: Placed, u: number, v: number): { x: number; y: number } {
  return { x: p.figure.x + p.figure.w / 2 + u / p.sx, y: p.figure.y + p.figure.h - v / p.sy }
}

/**
 * Where a sheet goes on a picture of the model: the sheet's pixel (x, y) lands at (`x0 + x · kx`, `y0 + y · ky`).
 * `model` is where the model's box lies in that picture (pixels) and `ppm` its pixels a metre: the sheet's figure
 * bottom centre goes on the model's, at the sheet's metres a pixel.
 */
export function sheetOnPicture(sheet: Placed, model: Rect, ppm: number): { x0: number; y0: number; kx: number; ky: number } {
  const kx = sheet.sx * ppm, ky = sheet.sy * ppm
  const f = sheet.figure
  return { kx, ky, x0: model.x + model.w / 2 - (f.x + f.w / 2) * kx, y0: model.y + model.h - (f.y + f.h) * ky }
}

/** The parts `only` names (a part, or a group: every part under it, as the 3D view's `only` takes it). */
export function partsNamed(nodes: ReadonlyArray<{ path: string; parent: number | null; kind: string }>, only: string): Set<string> {
  const out = new Set<string>()
  nodes.forEach(n => {
    if (n.kind !== 'part') return
    let hit = n.path === only
    for (let up = n.parent; !hit && up !== null; up = nodes[up]?.parent ?? null) {
      const a = nodes[up]
      if (!a) break
      if (a.kind !== 'part' && a.path === only) hit = true
    }
    if (hit) out.add(n.path)
  })
  return out
}

/**
 * Where `bounds` lies (pixels) in a `W × H` orthographic picture of `view` centred on `centre` at `ppm` pixels a
 * metre — as the 3D view's camera (scene/framing.ts `orthoCamera`) and its rulers (`rulerMarks`) place it.
 */
export function boxOnPicture(bounds: Box3, centre: readonly [number, number, number], view: SheetViewKey, W: number, H: number, ppm: number): Rect {
  const { right, up } = VIEW_BASIS[view]
  const dot = (v: readonly number[], p: readonly number[]) => v[0]! * p[0]! + v[1]! * p[1]! + v[2]! * p[2]!
  const ext = (v: readonly number[]) => {
    const a = dot(v, bounds.min), b = dot(v, bounds.max)
    // the basis is along the axes: the box's projection is the two ends
    return [Math.min(a, b), Math.max(a, b)] as const
  }
  const [nx, xx] = ext(right), [ny, xy] = ext(up)
  const cr = dot(right, centre), cu = dot(up, centre)
  return { x: W / 2 + (nx - cr) * ppm, y: H / 2 - (xy - cu) * ppm, w: (xx - nx) * ppm, h: (xy - ny) * ppm }
}

/** The cell of `view` on `sheet`: null when the sheet has no such cell or nothing is drawn in it. */
export function sheetCell(sheet: Pick<Sheet, 'measure'> | null | undefined, view: SheetViewKey): { cell: Rect; figure: Rect } | null {
  const v = sheet?.measure.views[view]
  return v?.figure ? { cell: v.cell, figure: v.figure } : null
}
