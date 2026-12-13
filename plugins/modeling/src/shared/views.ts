/**
 * The four views of a turnaround sheet (ADR-019, ADR-124) as the server and the browser both read them: each view's
 * screen axes in model space, and where each view's cell lies in a picture, in pixels. The same as three-kit's
 * `viewBasis` and `cellsOf` (web/lib/turnaround.ts, which only the browser can load); web/reference/__tests__/basis.test.ts
 * holds the two side by side. Pure: no node, no DOM.
 */
import type { Vec3 } from '@bowerbird/modeling-kernel/contract'

export type SheetViewKey = 'front' | 'side' | 'back' | 'top'

/** The views in the order they are listed and reported. */
export const SHEET_VIEWS: readonly SheetViewKey[] = ['front', 'side', 'back', 'top']

/** x, y of the top-left corner and the size, in pixels. */
export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Screen right and up of each view's camera, in model axes (+Y up, the front faces +Z): front looks from +Z, side from
 * +X, back from −Z, top from above with −Z (the back) at the top of the picture.
 */
export const VIEW_BASIS: Record<SheetViewKey, { right: Vec3; up: Vec3 }> = {
  front: { right: [1, 0, 0], up: [0, 1, 0] },
  side: { right: [0, 0, -1], up: [0, 1, 0] },
  back: { right: [-1, 0, 0], up: [0, 1, 0] },
  top: { right: [1, 0, 0], up: [0, 0, -1] }
}

function isView(k: string): k is SheetViewKey {
  return (SHEET_VIEWS as readonly string[]).includes(k)
}

/**
 * Each view's cell in whole pixels. The grid lists its cells left to right, top to bottom; a cell that names no view
 * is skipped, and a view named twice keeps its first cell (like `cellsOf`). Column `c` runs from
 * `round(c · width / cols)` up to the next column's start, so the cells tile the picture with no gap and no overlap
 * (the pixels `trimCell` scans for the same cell).
 */
export function gridCells(image: { width: number; height: number }, grid: { rows: number; cols: number; cells: string[] }): Partial<Record<SheetViewKey, Rect>> {
  const out: Partial<Record<SheetViewKey, Rect>> = {}
  if (!(grid.rows > 0 && grid.cols > 0)) return out
  grid.cells.forEach((k, i) => {
    if (i >= grid.rows * grid.cols || !isView(k) || out[k]) return
    const r = Math.floor(i / grid.cols), c = i % grid.cols
    const x = Math.round((c * image.width) / grid.cols), x1 = Math.round(((c + 1) * image.width) / grid.cols)
    const y = Math.round((r * image.height) / grid.rows), y1 = Math.round(((r + 1) * image.height) / grid.rows)
    out[k] = { x, y, w: x1 - x, h: y1 - y }
  })
  return out
}
