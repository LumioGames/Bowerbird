/**
 * The grid's cells in pixels, measuring an ID sheet (background, figure, parts, pixels off the list) and turning what
 * was measured into boxes in metres, on small pictures drawn by program (paint.ts).
 */
import { describe, expect, it } from 'vitest'
import type { PartEntry } from '../parts.js'
import { measureSheet } from '../sheet-measure.js'
import { partBoxes } from '../to-meters.js'
import { VIEW_BASIS, gridCells } from '../views.js'
import { blank, fillRect, hex, paintSheet, type SheetBox } from './paint.js'

const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }

describe('VIEW_BASIS', () => {
  it('front: right +X, up +Y; side: right −Z, up +Y; back: right −X, up +Y; top: right +X, up −Z', () => {
    expect(VIEW_BASIS).toEqual({
      front: { right: [1, 0, 0], up: [0, 1, 0] },
      side: { right: [0, 0, -1], up: [0, 1, 0] },
      back: { right: [-1, 0, 0], up: [0, 1, 0] },
      top: { right: [1, 0, 0], up: [0, 0, -1] }
    })
  })
})

describe('gridCells', () => {
  it('cells in pixels, left to right, top to bottom', () => {
    expect(gridCells({ width: 400, height: 300 }, GRID)).toEqual({
      front: { x: 0, y: 0, w: 200, h: 150 },
      side: { x: 200, y: 0, w: 200, h: 150 },
      back: { x: 0, y: 150, w: 200, h: 150 },
      top: { x: 200, y: 150, w: 200, h: 150 }
    })
  })

  it('a size the grid does not divide: whole pixels, no gaps, no overlaps', () => {
    const c = gridCells({ width: 401, height: 301 }, { rows: 1, cols: 3, cells: ['front', 'side', 'top'] })
    expect(c.front).toEqual({ x: 0, y: 0, w: 134, h: 301 })
    expect(c.side).toEqual({ x: 134, y: 0, w: 133, h: 301 })
    expect(c.top).toEqual({ x: 267, y: 0, w: 134, h: 301 })
  })

  it('cells that are not a view are skipped; a view listed twice keeps its first cell', () => {
    expect(gridCells({ width: 300, height: 100 }, { rows: 1, cols: 3, cells: ['', 'front', 'front'] })).toEqual({ front: { x: 100, y: 0, w: 100, h: 100 } })
    expect(gridCells({ width: 300, height: 100 }, { rows: 1, cols: 3, cells: ['left', 'x', ''] })).toEqual({})
  })
})

const RED = hex('#E53935'), GREEN = hex('#43A047'), BLUE = hex('#1E88E5')
const PARTS: PartEntry[] = [
  { color: '#E53935', name: 'body', material: 'wood' },
  { color: '#43A047', name: 'lid.top', material: 'wood' },
  { color: '#1E88E5', name: 'lid.knob', material: 'iron' }
]
/** A chest 0.8 × 0.6 × 0.5 m: body, a lid on it, a knob at the front of the lid. */
const CHEST: SheetBox[] = [
  { color: RED, min: [-0.4, 0, -0.25], max: [0.4, 0.4, 0.25] },
  { color: GREEN, min: [-0.4, 0.4, -0.25], max: [0.4, 0.55, 0.25] },
  { color: BLUE, min: [-0.05, 0.55, 0.1], max: [0.05, 0.6, 0.2] }
]
const TARGET = { w: 0.8, h: 0.6, d: 0.5 }
/** 200 px a cell, 200 px a metre: the figure is 160 × 120 px in front, ground at 180 px. */
const chest = () => paintSheet({ grid: GRID, cell: 200, ppm: 200, boxes: CHEST })

describe('measureSheet', () => {
  it('per view: the cell, the figure, each part\'s box, pixels off the list and the figure\'s pixel count', () => {
    const m = measureSheet(chest(), GRID, PARTS)
    expect(Object.keys(m.views)).toEqual(['front', 'side', 'back', 'top'])
    const front = m.views.front!
    expect(front.cell).toEqual({ x: 0, y: 0, w: 200, h: 200 })
    expect(front.figure).toEqual({ x: 20, y: 60, w: 160, h: 120 })
    expect(front.parts).toEqual({
      body: { x: 20, y: 100, w: 160, h: 80 },
      'lid.top': { x: 20, y: 70, w: 160, h: 30 },
      'lid.knob': { x: 90, y: 60, w: 20, h: 10 }
    })
    expect(front.unlisted).toBe(0)
    expect(front.figurePixels).toBe(160 * 80 + 160 * 30 + 20 * 10)
    // side: depth across, the knob towards the front (+Z) is on the left (right is −Z)
    expect(m.views.side!.figure).toEqual({ x: 200 + 50, y: 60, w: 100, h: 120 })
    expect(m.views.side!.parts['lid.knob']).toEqual({ x: 200 + 60, y: 60, w: 20, h: 10 })
    // top: the lid hides the body; the knob sits towards the bottom of the cell (+Z is down)
    const top = m.views.top!
    expect(top.cell).toEqual({ x: 200, y: 200, w: 200, h: 200 })
    expect(top.figure).toEqual({ x: 220, y: 250, w: 160, h: 100 })
    expect(Object.keys(top.parts).sort()).toEqual(['lid.knob', 'lid.top'])
    expect(top.parts['lid.knob']).toEqual({ x: 290, y: 320, w: 20, h: 20 })
  })

  it('a colour near a listed one counts as it (Euclidean RGB, default 24); farther off is off the list', () => {
    const img = blank(100, 100)
    fillRect(img, 10, 10, 20, 20, [RED[0] - 10, RED[1] + 10, RED[2] + 10]) // √300 ≈ 17 away
    fillRect(img, 40, 40, 10, 10, [RED[0] - 20, RED[1] + 20, RED[2]]) // √800 ≈ 28 away
    const grid = { rows: 1, cols: 1, cells: ['front'] }
    const m = measureSheet(img, grid, PARTS)
    expect(m.views.front!.parts).toEqual({ body: { x: 10, y: 10, w: 20, h: 20 } })
    expect(m.views.front!.unlisted).toBe(100)
    expect(m.views.front!.figurePixels).toBe(500)
    expect(m.views.front!.figure).toEqual({ x: 10, y: 10, w: 40, h: 40 })
    const wide = measureSheet(img, grid, PARTS, { colorTolerance: 30 })
    expect(wide.views.front!.parts.body).toEqual({ x: 10, y: 10, w: 40, h: 40 })
    expect(wide.views.front!.unlisted).toBe(0)
  })

  it('the background is the colour most corners agree on, so a mark in one corner is part of the figure', () => {
    const img = blank(100, 100, [240, 240, 240])
    fillRect(img, 0, 0, 5, 5, [0, 0, 0])
    fillRect(img, 30, 40, 20, 30, GREEN)
    const m = measureSheet(img, { rows: 1, cols: 1, cells: ['side'] }, PARTS)
    expect(m.views.side!.figure).toEqual({ x: 0, y: 0, w: 50, h: 70 })
    expect(m.views.side!.parts).toEqual({ 'lid.top': { x: 30, y: 40, w: 20, h: 30 } })
    expect(m.views.side!.unlisted).toBe(25)
  })

  it('a blank cell has no figure; without a parts list every figure pixel is off the list', () => {
    const img = blank(200, 100)
    fillRect(img, 120, 20, 10, 10, BLUE)
    const m = measureSheet(img, { rows: 1, cols: 2, cells: ['front', 'side'] }, [])
    expect(m.views.front).toEqual({ cell: { x: 0, y: 0, w: 100, h: 100 }, figure: null, parts: {}, unlisted: 0, figurePixels: 0 })
    expect(m.views.side!.figure).toEqual({ x: 120, y: 20, w: 10, h: 10 })
    expect(m.views.side!.unlisted).toBe(100)
  })
})

describe('partBoxes', () => {
  it('each part in metres: the figure fits the target, origin at the bottom centre, X and Z centred', () => {
    const boxes = partBoxes(measureSheet(chest(), GRID, PARTS), TARGET)
    expect(Object.keys(boxes).sort()).toEqual(['body', 'lid.knob', 'lid.top'])
    const close = (name: string, min: readonly number[], max: readonly number[]) => {
      const b = boxes[name]!.box!
      for (let i = 0; i < 3; i++) {
        expect(b.min[i]).toBeCloseTo(min[i]!, 9)
        expect(b.max[i]).toBeCloseTo(max[i]!, 9)
      }
    }
    for (const [i, name] of ['body', 'lid.top', 'lid.knob'].entries()) close(name, CHEST[i]!.min, CHEST[i]!.max)
    expect(boxes.body!.from).toEqual(['front', 'side', 'back'])
    expect(boxes.body!.missing).toEqual(['top'])
    expect(boxes['lid.knob']!.from).toEqual(['front', 'side', 'back', 'top'])
    expect(boxes['lid.knob']!.missing).toEqual([])
  })

  it('scale per view: front and back width to w, side width to d, top height to d; heights to h', () => {
    // the same chest drawn twice as big in the side view only still measures the same depth
    const front = paintSheet({ grid: { rows: 1, cols: 1, cells: ['front'] }, cell: 400, ppm: 200, boxes: CHEST })
    const side = paintSheet({ grid: { rows: 1, cols: 1, cells: ['side'] }, cell: 400, ppm: 400, boxes: CHEST })
    const img = blank(800, 400)
    for (let y = 0; y < 400; y++) {
      img.rgba.set(front.rgba.subarray(y * 1600, (y + 1) * 1600), y * 3200)
      img.rgba.set(side.rgba.subarray(y * 1600, (y + 1) * 1600), y * 3200 + 1600)
    }
    const m = measureSheet(img, { rows: 1, cols: 2, cells: ['front', 'side'] }, PARTS)
    expect(m.views.front!.figure!.h).toBe(120)
    expect(m.views.side!.figure!.w).toBe(200)
    expect(m.views.side!.figure!.h).toBe(240)
    const knob = partBoxes(m, TARGET)['lid.knob']!
    expect(knob.box!.min[2]).toBeCloseTo(0.1, 9)
    expect(knob.box!.max[2]).toBeCloseTo(0.2, 9)
    expect(knob.box!.max[1]).toBeCloseTo(0.6, 9)
  })

  it('a part seen in one view only has no box; it says where it was missing', () => {
    const img = blank(200, 100)
    fillRect(img, 10, 10, 80, 80, RED)
    fillRect(img, 40, 20, 10, 10, BLUE)
    fillRect(img, 110, 10, 80, 80, RED)
    const m = measureSheet(img, { rows: 1, cols: 2, cells: ['front', 'side'] }, PARTS)
    const b = partBoxes(m, TARGET)
    expect(b.body!.box).not.toBeNull()
    expect(b['lid.knob']).toEqual({ box: null, from: ['front'], missing: ['side'] })
    expect(b['lid.top']).toBeUndefined()
  })

  it('a part hidden in part in one view takes the widest extent any view saw', () => {
    // the knob is behind the lid in the back view's left half: back sees less of it, front sees it all
    const boxes: SheetBox[] = [
      { color: RED, min: [-0.4, 0, -0.25], max: [0.4, 0.5, 0.25] },
      { color: BLUE, min: [-0.1, 0.3, 0.25], max: [0.1, 0.6, 0.3] }
    ]
    const img = paintSheet({ grid: GRID, cell: 200, ppm: 200, boxes })
    const knob = partBoxes(measureSheet(img, GRID, PARTS), { w: 0.8, h: 0.6, d: 0.55 })['lid.knob']!
    expect(knob.box!.min[1]).toBeCloseTo(0.3, 9)
    expect(knob.box!.max[1]).toBeCloseTo(0.6, 9)
  })
})
