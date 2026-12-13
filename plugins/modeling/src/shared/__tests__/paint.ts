/**
 * Small pictures drawn by program for the sheet tests: a plain background with coloured blocks, and an ID sheet of
 * axis-aligned boxes drawn orthographically into the cells of a grid. The projection here is written out by hand
 * (not taken from views.ts), so the tests check VIEW_BASIS instead of agreeing with it.
 */

export type RGB = readonly [number, number, number]
export interface Raster { width: number; height: number; rgba: Uint8Array }
type V3 = readonly [number, number, number]

export function hex(c: string): RGB {
  const n = parseInt(c.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function blank(width: number, height: number, bg: RGB = [255, 255, 255], alpha = 255): Raster {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) rgba.set([bg[0], bg[1], bg[2], alpha], i * 4)
  return { width, height, rgba }
}

/** Fill whole pixels `x .. x+w-1`, `y .. y+h-1`, clipped to the picture. */
export function fillRect(img: Raster, x: number, y: number, w: number, h: number, color: RGB, alpha = 255): void {
  for (let j = Math.max(0, y); j < Math.min(img.height, y + h); j++) {
    for (let i = Math.max(0, x); i < Math.min(img.width, x + w); i++) img.rgba.set([color[0], color[1], color[2], alpha], (j * img.width + i) * 4)
  }
}

export interface SheetBox { color: RGB; min: V3; max: V3 }
export interface PaintOptions {
  grid: { rows: number; cols: number; cells: string[] }
  /** Cell size in pixels (square cells). */
  cell: number
  /** Pixels per metre. */
  ppm: number
  boxes: SheetBox[]
  bg?: RGB
  /** Where the ground line sits in a front / side / back cell, from the cell's top, in pixels (default 0.9 × cell). */
  ground?: number
}

/**
 * Per view: screen right `u` and up `v` of a model point, and how near it is to the camera (larger = nearer).
 * front looks from +Z, side from +X, back from −Z, top from +Y with −Z up.
 */
const PROJECT: Record<string, (p: V3) => { u: number; v: number; near: number }> = {
  front: p => ({ u: p[0], v: p[1], near: p[2] }),
  side: p => ({ u: -p[2], v: p[1], near: p[0] }),
  back: p => ({ u: -p[0], v: p[1], near: -p[2] }),
  top: p => ({ u: p[0], v: -p[2], near: p[1] })
}

export function paintSheet(o: PaintOptions): Raster {
  const img = blank(o.grid.cols * o.cell, o.grid.rows * o.cell, o.bg)
  const ground = o.ground ?? Math.round(o.cell * 0.9)
  o.grid.cells.forEach((view, i) => {
    const project = PROJECT[view]
    if (!project) return
    const cx = (i % o.grid.cols) * o.cell, cy = Math.floor(i / o.grid.cols) * o.cell
    const drawn = o.boxes.map(b => {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, near = -Infinity
      for (let k = 0; k < 8; k++) {
        const q = project([k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]])
        u0 = Math.min(u0, q.u); u1 = Math.max(u1, q.u); v0 = Math.min(v0, q.v); v1 = Math.max(v1, q.v); near = Math.max(near, q.near)
      }
      return { color: b.color, u0, u1, v0, v1, near }
    }).sort((a, b) => a.near - b.near) // far first, near painted over it
    const base = view === 'top' ? o.cell / 2 : ground
    for (const d of drawn) {
      const x0 = Math.round(cx + o.cell / 2 + d.u0 * o.ppm), x1 = Math.round(cx + o.cell / 2 + d.u1 * o.ppm)
      const y0 = Math.round(cy + base - d.v1 * o.ppm), y1 = Math.round(cy + base - d.v0 * o.ppm)
      fillRect(img, x0, y0, x1 - x0, y1 - y0, d.color)
    }
  })
  return img
}
