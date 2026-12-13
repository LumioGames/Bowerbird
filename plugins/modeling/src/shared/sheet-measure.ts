/**
 * Measuring a turnaround sheet in pixels (ADR-124): in each view's cell, the background, the figure drawn on it, and
 * — for an ID map — where each listed part's flat colour lies. Pixels in a colour the list does not have are counted,
 * not guessed. The figure is found by the same rule as three-kit's `trimCell` (the image viewer's turnaround grid),
 * so the server and the browser frame the same figure on the same picture. Pure: no node, no DOM.
 */
import type { PartEntry } from './parts.js'
import { SHEET_VIEWS, gridCells, type Rect, type SheetViewKey } from './views.js'

export interface SheetMeasure {
  views: Partial<Record<SheetViewKey, {
    /** The view's cell. */
    cell: Rect
    /** Bounding box of the pixels that differ from the cell's background; null for a blank cell. */
    figure: Rect | null
    /** Bounding box of each listed part's pixels in this cell, by the part's full name; parts not seen are absent. */
    parts: Record<string, Rect>
    /** Figure pixels whose colour is farther than the tolerance from every listed colour. */
    unlisted: number
    /** How many pixels the figure has (not its box's area). */
    figurePixels: number
  }>>
}

/** Default colour tolerance: straight-line distance in RGB (0–255 a channel). */
export const DEFAULT_COLOR_TOLERANCE = 24
/**
 * How far (largest difference in any of R, G, B, A) a pixel must be from the background to be part of the figure,
 * and how close two corners must be to agree: `trimCell`'s default.
 */
export const FIGURE_TOLERANCE = 28

type Pixels = ArrayLike<number>

const channelDiff = (d: Pixels, p: number, q: number): number =>
  Math.max(Math.abs(d[p]! - d[q]!), Math.abs(d[p + 1]! - d[q + 1]!), Math.abs(d[p + 2]! - d[q + 2]!), Math.abs(d[p + 3]! - d[q + 3]!))

/**
 * Offset of the background pixel: the corner colour most of the cell's four corners agree on, each corner stepped in
 * up to 2 px so a grid line on the border is not taken for the paper (ties: the first corner, top-left).
 */
function backgroundAt(d: Pixels, width: number, x0: number, y0: number, x1: number, y1: number): number {
  const ix = Math.min(2, Math.floor((x1 - x0) / 4)), iy = Math.min(2, Math.floor((y1 - y0) / 4))
  const corners = [[x0 + ix, y0 + iy], [x1 - ix, y0 + iy], [x0 + ix, y1 - iy], [x1 - ix, y1 - iy]].map(([x, y]) => (y! * width + x!) * 4)
  let bg = corners[0]!, best = -1
  for (const c of corners) {
    const n = corners.filter(o => channelDiff(d, c, o) <= FIGURE_TOLERANCE).length
    if (n > best) { best = n; bg = c }
  }
  return bg
}

function parseColor(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

interface Box { x0: number; y0: number; x1: number; y1: number }
const grow = (b: Box | undefined, x: number, y: number): Box => {
  if (!b) return { x0: x, y0: y, x1: x, y1: y }
  if (x < b.x0) b.x0 = x
  if (x > b.x1) b.x1 = x
  if (y < b.y0) b.y0 = y
  if (y > b.y1) b.y1 = y
  return b
}
const rectOf = (b: Box): Rect => ({ x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 })

export function measureSheet(
  image: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray },
  grid: { rows: number; cols: number; cells: string[] },
  parts: PartEntry[],
  opts?: { colorTolerance?: number }
): SheetMeasure {
  const { width, height, rgba: d } = image
  const tol = opts?.colorTolerance ?? DEFAULT_COLOR_TOLERANCE
  const tol2 = tol * tol
  const colors = parts.map(p => parseColor(p.color))
  // an ID map has few colours: remember which part (or -1, none) each colour went to
  const nearest = new Map<number, number>()
  const partOf = (r: number, g: number, b: number): number => {
    const key = (r << 16) | (g << 8) | b
    let hit = nearest.get(key)
    if (hit === undefined) {
      hit = -1
      let best = Infinity
      colors.forEach(([pr, pg, pb], i) => {
        const dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
        if (dist < best) { best = dist; hit = i }
      })
      if (best > tol2) hit = -1
      nearest.set(key, hit)
    }
    return hit
  }

  const cells = gridCells({ width, height }, grid)
  const views: SheetMeasure['views'] = {}
  for (const key of SHEET_VIEWS) {
    const cell = cells[key]
    if (!cell) continue
    const x0 = Math.max(0, cell.x), y0 = Math.max(0, cell.y)
    const x1 = Math.min(width - 1, cell.x + cell.w - 1), y1 = Math.min(height - 1, cell.y + cell.h - 1)
    if (x1 < x0 || y1 < y0) { views[key] = { cell, figure: null, parts: {}, unlisted: 0, figurePixels: 0 }; continue }
    const bg = backgroundAt(d, width, x0, y0, x1, y1)
    let figure: Box | undefined
    const boxes: Array<Box | undefined> = colors.map(() => undefined)
    let unlisted = 0, figurePixels = 0
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = (y * width + x) * 4
        if (channelDiff(d, p, bg) <= FIGURE_TOLERANCE) continue
        figurePixels++
        figure = grow(figure, x, y)
        const i = partOf(d[p]!, d[p + 1]!, d[p + 2]!)
        if (i < 0) unlisted++
        else boxes[i] = grow(boxes[i], x, y)
      }
    }
    const found: Record<string, Rect> = {}
    boxes.forEach((b, i) => { if (b) found[parts[i]!.name] = rectOf(b) })
    views[key] = { cell, figure: figure ? rectOf(figure) : null, parts: found, unlisted, figurePixels }
  }
  return { views }
}
