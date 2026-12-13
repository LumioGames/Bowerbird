/**
 * The sheet (V1): 3:2, the four orthographic views in a 2 × 2 grid on the left (front, side / back, top), the
 * perspective view in a column on the right; the cells tile the picture. The ruler's marks fall on round metres.
 */
import { describe, expect, it } from 'vitest'
import { rulerMarks, sheetLayout, SHEET_CELLS, type Cell } from '../layout'
import { frameOf } from '../framing'

function covers(cells: Record<string, Cell>, W: number, H: number): void {
  const list = Object.values(cells)
  expect(list.reduce((s, c) => s + c.w * c.h, 0)).toBe(W * H)
  for (const c of list) {
    expect(c.x).toBeGreaterThanOrEqual(0)
    expect(c.y).toBeGreaterThanOrEqual(0)
    expect(c.x + c.w).toBeLessThanOrEqual(W)
    expect(c.y + c.h).toBeLessThanOrEqual(H)
    expect(Number.isInteger(c.x) && Number.isInteger(c.y) && Number.isInteger(c.w) && Number.isInteger(c.h)).toBe(true)
  }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i]!, b = list[j]!
    const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
    expect(overlap).toBe(0)
  }
}

describe('sheetLayout', () => {
  it('1536 × 1024: four 512 px squares on the left, a 512 × 1024 column on the right', () => {
    const cells = sheetLayout(1536, 1024)
    expect(cells.front).toEqual({ x: 0, y: 0, w: 512, h: 512 })
    expect(cells.side).toEqual({ x: 512, y: 0, w: 512, h: 512 })
    expect(cells.back).toEqual({ x: 0, y: 512, w: 512, h: 512 })
    expect(cells.top).toEqual({ x: 512, y: 512, w: 512, h: 512 })
    expect(cells.persp).toEqual({ x: 1024, y: 0, w: 512, h: 1024 })
    expect(Object.keys(cells).sort()).toEqual([...SHEET_CELLS].sort())
    covers(cells, 1536, 1024)
  })

  it('any size is tiled exactly, odd ones too', () => {
    for (const [W, H] of [[1536, 1024], [1001, 667], [300, 200], [7, 5], [1200, 1200]] as const) covers(sheetLayout(W, H), W, H)
  })
})

describe('rulerMarks', () => {
  it('front view: marks along x at the bottom and y at the left, on round metres, where the camera puts them', () => {
    const box = frameOf({ min: [-0.4, 0, -0.25], max: [0.4, 1.2, 0.25] })
    const W = 600, H = 400, ppm = 200
    const r = rulerMarks(box.bounds, 'front', W, H, ppm)
    expect(r.axisX).toBe('x')
    expect(r.axisY).toBe('y')
    expect(r.step).toBeGreaterThan(0)
    const majors = r.x.filter(m => m.label !== null)
    expect(majors.length).toBeGreaterThanOrEqual(2)
    for (const m of majors) {
      const v = Number(m.label)
      expect(Math.abs(v / r.step - Math.round(v / r.step))).toBeLessThan(1e-6)
      // world x = v sits at W/2 + (v − 0) · ppm (the box is centred on x = 0)
      expect(m.px).toBeCloseTo(W / 2 + v * ppm, 6)
    }
    for (const m of r.y.filter(m => m.label !== null)) {
      const v = Number(m.label)
      // world y = v at H/2 − (v − 0.6) · ppm (the box is centred on y = 0.6)
      expect(m.px).toBeCloseTo(H / 2 - (v - 0.6) * ppm, 6)
    }
    // the overall size lines: the box's width and height in this view
    expect(r.dims.width).toBeCloseTo(0.8, 9)
    expect(r.dims.height).toBeCloseTo(1.2, 9)
    expect(r.dims.x1 - r.dims.x0).toBeCloseTo(0.8 * ppm, 6)
    expect(r.dims.y1 - r.dims.y0).toBeCloseTo(1.2 * ppm, 6)
  })

  it('side view: screen right is −z, so the numbers along the bottom are z and fall to the right', () => {
    const box = frameOf({ min: [-0.4, 0, -0.25], max: [0.4, 1.2, 0.25] })
    const r = rulerMarks(box.bounds, 'side', 400, 400, 300)
    expect(r.axisX).toBe('z')
    const majors = r.x.filter(m => m.label !== null)
    const sorted = [...majors].sort((a, b) => a.px - b.px)
    expect(Number(sorted[0]!.label)).toBeGreaterThan(Number(sorted[sorted.length - 1]!.label))
    expect(r.dims.width).toBeCloseTo(0.5, 9)
  })
})
