/**
 * Where things go in a picture (V1), pure: the cells of the sheet, and the ruler's marks and the overall size lines of
 * an orthographic view, in pixels. Drawing them is `overlay.ts`.
 */
import type * as THREE from 'three'
import { viewBasis } from '@bowerbird/three-kit/web/lib/turnaround'
import { extentOf, type OrthoKey, type ViewKey } from './framing'

/** A rectangle in pixels, from the top-left. */
export interface Cell { x: number; y: number; w: number; h: number }

/** The sheet's cells: the orthographic views in reading order (as three-kit's summary sheet), then the perspective. */
export const SHEET_CELLS: readonly ViewKey[] = ['front', 'side', 'back', 'top', 'persp']

/**
 * The sheet of a `W × H` picture (meant to be 3:2): the left two thirds a 2 × 2 grid — front, side on top; back, top
 * below — and the right third one tall cell for the perspective view. Whole pixels; the cells tile the picture.
 */
export function sheetLayout(W: number, H: number): Record<ViewKey, Cell> {
  W = Math.max(1, Math.round(W)); H = Math.max(1, Math.round(H))
  const left = Math.round((W * 2) / 3)
  const x1 = Math.floor(left / 2), y1 = Math.floor(H / 2)
  return {
    front: { x: 0, y: 0, w: x1, h: y1 },
    side: { x: x1, y: 0, w: left - x1, h: y1 },
    back: { x: 0, y: y1, w: x1, h: H - y1 },
    top: { x: x1, y: y1, w: left - x1, h: H - y1 },
    persp: { x: left, y: 0, w: W - left, h: H }
  }
}

/** A mark on a ruler: its place along the edge in pixels; major marks carry the value in metres. */
export interface Mark { px: number; label: string | null }

export interface RulerMarks {
  /** The model axis along the bottom edge (screen right) and the left edge (screen up). */
  axisX: 'x' | 'y' | 'z'
  axisY: 'x' | 'y' | 'z'
  /** Metres between labelled marks. */
  step: number
  /** Marks along the bottom (x in pixels) and the left edge (y in pixels). */
  x: Mark[]
  y: Mark[]
  /** The framed box on screen (pixels) and its size in this view (metres): the overall size lines. */
  dims: { x0: number; x1: number; y0: number; y1: number; width: number; height: number }
}

/** Labelled marks at least this far apart (pixels). */
const MAJOR_PX = 64
/** Unlabelled marks between them only when at least this far apart. */
const MINOR_PX = 6

/** The smallest of 1, 2, 5 × 10ⁿ metres that is at least `min` metres. */
export function niceStep(min: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(min, 1e-9))))
  for (const m of [1, 2, 5, 10]) if (m * p >= min * (1 - 1e-9)) return m * p
  return 10 * p
}

/** Metres as the ruler writes them: as many decimals as the step needs, never `-0`. */
export function rulerLabel(v: number, step: number): string {
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9))
  const s = v.toFixed(decimals)
  return Number(s) === 0 ? (0).toFixed(decimals) : s
}

/** Metres as the overall size lines write them: three decimals (millimetres). */
export function sizeLabel(v: number): string { return `${v.toFixed(3)} m` }

function axisOf(v: readonly [number, number, number]): { axis: 'x' | 'y' | 'z'; sign: number } {
  const i = [0, 1, 2].reduce((best, k) => (Math.abs(v[k]!) > Math.abs(v[best]!) ? k : best), 0)
  return { axis: (['x', 'y', 'z'] as const)[i]!, sign: Math.sign(v[i]!) || 1 }
}

/**
 * The ruler of an orthographic view framed on `box` (centred on it, as `orthoCamera` does) at `ppm` pixels a metre in
 * a `W × H` picture: marks along the bottom edge for the model axis that points right on screen and along the left
 * edge for the one that points up, at round metres (the model's own coordinates, so a view looking along −z counts
 * down), and where the overall size lines go.
 */
export function rulerMarks(box: THREE.Box3, key: OrthoKey, W: number, H: number, ppm: number): RulerMarks {
  const { right, up } = viewBasis(key)
  const c = box.getCenter(box.min.clone())
  const cr = c.x * right[0] + c.y * right[1] + c.z * right[2]
  const cu = c.x * up[0] + c.y * up[1] + c.z * up[2]
  const ax = axisOf(right), ay = axisOf(up)
  const step = niceStep(MAJOR_PX / ppm)
  const minor = (step / 5) * ppm >= MINOR_PX ? step / 5 : (step / 2) * ppm >= MINOR_PX ? step / 2 : step
  const per = Math.round(step / minor)
  const marks = (sign: number, centre: number, half: number, toPx: (u: number) => number): Mark[] => {
    const a = sign * (centre - half), b = sign * (centre + half)
    const lo = Math.min(a, b), hi = Math.max(a, b)
    const out: Mark[] = []
    for (let k = Math.ceil(lo / minor - 1e-9); k <= Math.floor(hi / minor + 1e-9); k++) {
      const v = k * minor
      out.push({ px: toPx(sign * v), label: k % per === 0 ? rulerLabel(v, step) : null })
    }
    return out
  }
  const e = extentOf(box, key)
  return {
    axisX: ax.axis, axisY: ay.axis, step,
    x: marks(ax.sign, cr, W / 2 / ppm, u => W / 2 + (u - cr) * ppm),
    y: marks(ay.sign, cu, H / 2 / ppm, u => H / 2 - (u - cu) * ppm),
    dims: {
      x0: W / 2 + (e.nx - cr) * ppm, x1: W / 2 + (e.xx - cr) * ppm,
      y0: H / 2 - (e.xy - cu) * ppm, y1: H / 2 - (e.ny - cu) * ppm,
      width: e.xx - e.nx, height: e.xy - e.ny
    }
  }
}
