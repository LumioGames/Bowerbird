/**
 * The part-by-part comparison (modeling-plugin.md「设计稿」逐件对照): for front, side, back and top, the model drawn in
 * its parts-list colours (`render`, wired by the caller to renderView's `shading: 'id'`) against that view's cell of the
 * ID map, lined up as the model viewer lines a model up with a turnaround (align.ts: target size, bottom edges and
 * centres). Each part the list and the source both have is measured in each view both pictures show it in: the offset
 * of its box's centre and the difference of its width and height (metres, and per cent of the map's), and how much
 * of its outline the two share (pixels in common over pixels in either, counted on the map's pixels). Parts only one
 * side has are named. A view the map has no figure in is not drawn and not in the result.
 */
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import { DEFAULT_COLOR_TOLERANCE, FIGURE_TOLERANCE, measureSheet } from '../../shared/sheet-measure'
import { SHEET_VIEWS, type Rect, type SheetViewKey } from '../../shared/views'
import { boxSpan, placeModel, placeSheet, spanOf, toMetres, toPixel, type Placed } from './align'
import type { Reference } from './load'
import { pixelsOf, type Picture } from './pixels'

export interface PartDelta { dx: number; dy: number; dw: number; dh: number; dwPercent: number; dhPercent: number; iou: number }
export interface PartCompare {
  parts: Record<string, Partial<Record<SheetViewKey, PartDelta>>>
  missingInSource: string[]
  missingInSheet: string[]
}

export type IdRender = (view: SheetViewKey, idColors: Record<string, string>) => Promise<{ width: number; height: number; rgba: Uint8ClampedArray }>

/** How close a pixel of the model's ID picture must be to a part's colour: they are written exactly, read back exactly. */
const RENDER_TOLERANCE = 3

const r4 = (n: number): number => { const r = Math.round(n * 1e4) / 1e4; return r === 0 ? 0 : r }
const r1 = (n: number): number => { const r = Math.round(n * 10) / 10; return r === 0 ? 0 : r }
const r3 = (n: number): number => { const r = Math.round(n * 1000) / 1000; return r === 0 ? 0 : r }

function rgbOf(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const channelDiff = (d: ArrayLike<number>, p: number, q: number): number =>
  Math.max(Math.abs(d[p]! - d[q]!), Math.abs(d[p + 1]! - d[q + 1]!), Math.abs(d[p + 2]! - d[q + 2]!), Math.abs(d[p + 3]! - d[q + 3]!))

/** The background pixel of a cell, by the rule sheet-measure.ts uses: the corner colour most corners agree on. */
function backgroundAt(d: ArrayLike<number>, width: number, cell: Rect): number {
  const x0 = cell.x, y0 = cell.y, x1 = cell.x + cell.w - 1, y1 = cell.y + cell.h - 1
  const ix = Math.min(2, Math.floor((x1 - x0) / 4)), iy = Math.min(2, Math.floor((y1 - y0) / 4))
  const corners = [[x0 + ix, y0 + iy], [x1 - ix, y0 + iy], [x0 + ix, y1 - iy], [x1 - ix, y1 - iy]].map(([x, y]) => (y! * width + x!) * 4)
  let bg = corners[0]!, best = -1
  for (const c of corners) {
    const n = corners.filter(o => channelDiff(d, c, o) <= FIGURE_TOLERANCE).length
    if (n > best) { best = n; bg = c }
  }
  return bg
}

/**
 * Which listed colour a pixel is (the nearest within `tolerance`, straight-line RGB, as `measureSheet` decides), or −1;
 * pixels within FIGURE_TOLERANCE of the cell's background are none.
 */
function classifier(pic: Picture, cell: Rect, colors: ReadonlyArray<[number, number, number]>, tolerance: number): (x: number, y: number) => number {
  const d = pic.rgba
  const bg = backgroundAt(d, pic.width, cell)
  const tol2 = tolerance * tolerance
  const memo = new Map<number, number>()
  const x1 = cell.x + cell.w, y1 = cell.y + cell.h
  return (x, y) => {
    if (x < cell.x || y < cell.y || x >= x1 || y >= y1 || x >= pic.width || y >= pic.height) return -1
    const p = (y * pic.width + x) * 4
    if (channelDiff(d, p, bg) <= FIGURE_TOLERANCE) return -1
    const key = (d[p]! << 16) | (d[p + 1]! << 8) | d[p + 2]!
    let hit = memo.get(key)
    if (hit === undefined) {
      hit = -1
      let best = Infinity
      colors.forEach(([r, g, b], i) => {
        const dist = (d[p]! - r) ** 2 + (d[p + 1]! - g) ** 2 + (d[p + 2]! - b) ** 2
        if (dist < best) { best = dist; hit = i }
      })
      if (best > tol2) hit = -1
      memo.set(key, hit)
    }
    return hit
  }
}

interface Side { placed: Placed; box: Rect; is: (x: number, y: number) => boolean }

/**
 * Pixels the part covers in both over pixels it covers in either, counted on the map's pixel grid: each of the map's
 * pixels (its centre) in either box is looked up in the model's picture at the same place in metres.
 */
function overlap(sheet: Side, model: Side): number {
  const m = spanOf(model.placed, model.box)
  // the model's box on the map's pixels
  const a = toPixel(sheet.placed, m.x0, m.y1), b = toPixel(sheet.placed, m.x1, m.y0)
  const x0 = Math.floor(Math.min(sheet.box.x, a.x)), x1 = Math.ceil(Math.max(sheet.box.x + sheet.box.w, b.x))
  const y0 = Math.floor(Math.min(sheet.box.y, a.y)), y1 = Math.ceil(Math.max(sheet.box.y + sheet.box.h, b.y))
  let both = 0, either = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const inSheet = sheet.is(x, y)
      const { u, v } = toMetres(sheet.placed, x + 0.5, y + 0.5)
      const q = toPixel(model.placed, u, v)
      const inModel = model.is(Math.floor(q.x), Math.floor(q.y))
      if (inSheet && inModel) both++
      if (inSheet || inModel) either++
    }
  }
  return either ? both / either : 0
}

function delta(sheet: Side, model: Side): PartDelta {
  const s = spanOf(sheet.placed, sheet.box), m = spanOf(model.placed, model.box)
  const sw = s.x1 - s.x0, sh = s.y1 - s.y0, mw = m.x1 - m.x0, mh = m.y1 - m.y0
  return {
    dx: r4((m.x0 + m.x1) / 2 - (s.x0 + s.x1) / 2),
    dy: r4((m.y0 + m.y1) / 2 - (s.y0 + s.y1) / 2),
    dw: r4(mw - sw),
    dh: r4(mh - sh),
    dwPercent: r1(sw > 0 ? ((mw - sw) / sw) * 100 : 0),
    dhPercent: r1(sh > 0 ? ((mh - sh) / sh) * 100 : 0),
    iou: r3(overlap(sheet, model))
  }
}

export async function compareParts(model: BuiltModel, ref: Reference, render: IdRender): Promise<PartCompare> {
  const idMap = ref.idMap
  if (!idMap) return { parts: {}, missingInSource: [], missingInSheet: [] }
  const modelParts: string[] = []
  for (const n of model.nodes) if (n.kind === 'part' && !modelParts.includes(n.path)) modelParts.push(n.path)
  const inModel = new Set(modelParts), inList = new Set(idMap.parts.map(p => p.name))
  const both = idMap.parts.filter(p => inModel.has(p.name))
  const out: PartCompare = {
    parts: Object.fromEntries(both.map(p => [p.name, {}])),
    missingInSource: idMap.parts.filter(p => !inModel.has(p.name)).map(p => p.name),
    missingInSheet: modelParts.filter(n => !inList.has(n))
  }
  if (!both.length) return out

  const idColors = Object.fromEntries(both.map(p => [p.name, p.color]))
  // every listed colour, so a pixel of a part the source does not have is never taken for one it does
  const colors = idMap.parts.map(p => rgbOf(p.color))
  const sheetPixels = pixelsOf(idMap.image)
  for (const view of SHEET_VIEWS) {
    const cell = idMap.measure.views[view]
    if (!cell?.figure) continue
    const sheetPlaced = placeSheet(view, cell.figure, ref.target, boxSpan(view, model.bounds))
    if (!sheetPlaced) continue
    const drawn = await render(view, idColors)
    const whole = { x: 0, y: 0, w: drawn.width, h: drawn.height }
    const mine = measureSheet(drawn, { rows: 1, cols: 1, cells: [view] }, both, { colorTolerance: RENDER_TOLERANCE }).views[view]
    const modelPlaced = placeModel(view, mine?.figure, model.bounds)
    if (!mine || !modelPlaced) continue
    const onSheet = classifier(sheetPixels, cell.cell, colors, DEFAULT_COLOR_TOLERANCE)
    const onModel = classifier(drawn, whole, colors, RENDER_TOLERANCE)
    for (const p of both) {
      const i = idMap.parts.indexOf(p)
      const s = cell.parts[p.name], m = mine.parts[p.name]
      if (!s || !m) continue
      out.parts[p.name]![view] = delta(
        { placed: sheetPlaced, box: s, is: (x, y) => onSheet(x, y) === i },
        { placed: modelPlaced, box: m, is: (x, y) => onModel(x, y) === i }
      )
    }
  }
  return out
}
