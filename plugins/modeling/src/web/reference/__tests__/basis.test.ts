/**
 * The shared sheet code (src/shared) against the image viewer's turnaround code in three-kit, which the browser side
 * already draws with: the same screen axes per view, the same cells, the same figure on the same picture. Both
 * measure one sheet, so an overlay drawn from one lines up with numbers taken from the other.
 */
import { describe, expect, it } from 'vitest'
import { cellsOf, trimCell, viewBasis, type ViewKey } from '@bowerbird/three-kit/web/lib/turnaround'
import { measureSheet } from '../../../shared/sheet-measure.js'
import { VIEW_BASIS, gridCells, type SheetViewKey } from '../../../shared/views.js'
import { blank, fillRect, hex } from '../../../shared/__tests__/paint.js'

const KEYS: SheetViewKey[] = ['front', 'side', 'back', 'top']

/** A small sheet: grey paper, a figure per cell, a grid line through the middle, a label in one corner. */
function sheet(width: number, height: number) {
  const img = blank(width, height, [236, 236, 236])
  fillRect(img, Math.floor(width / 2), 0, 1, height, [120, 120, 120])
  fillRect(img, 0, Math.floor(height / 2), width, 1, [120, 120, 120])
  fillRect(img, 1, 1, 6, 3, [20, 20, 20])
  fillRect(img, 12, 20, 25, 18, hex('#E53935'))
  fillRect(img, 20, 10, 5, 10, hex('#1E88E5'))
  fillRect(img, Math.floor(width / 2) + 8, 14, 9, 22, hex('#E53935'))
  fillRect(img, 9, Math.floor(height / 2) + 6, 30, 17, hex('#43A047'))
  // either side of the figure threshold (28 in any channel): 25 off is paper, 32 off is drawn
  fillRect(img, 3, Math.floor(height / 2) + 30, 4, 4, [211, 236, 236])
  fillRect(img, 41, Math.floor(height / 2) + 4, 3, 3, [204, 236, 236])
  fillRect(img, Math.floor(width / 2) + 15, Math.floor(height / 2) + 11, 14, 3, [220, 225, 236]) // faint: within 28 of the paper
  fillRect(img, Math.floor(width / 2) + 12, Math.floor(height / 2) + 15, 20, 12, hex('#E53935'), 128)
  return img
}

describe('shared sheet code against three-kit turnaround', () => {
  it('VIEW_BASIS equals viewBasis for every view', () => {
    for (const k of KEYS) expect(VIEW_BASIS[k], k).toEqual(viewBasis(k as ViewKey))
  })

  it('gridCells equals cellsOf scaled to the picture', () => {
    const grids = [
      { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] },
      { rows: 1, cols: 4, cells: ['top', 'back', 'side', 'front'] },
      { rows: 2, cols: 3, cells: ['front', null, 'side', 'back', 'front', 'top'] }
    ]
    for (const g of grids) {
      const cells = cellsOf(g as Parameters<typeof cellsOf>[0])!
      const width = 480, height = 240
      const px = gridCells({ width, height }, { ...g, cells: g.cells.map(c => c ?? '') })
      expect(Object.keys(px).sort()).toEqual(Object.keys(cells).sort())
      for (const [k, c] of Object.entries(cells)) {
        expect(px[k as SheetViewKey], k).toEqual({ x: c.x * width, y: c.y * height, w: c.w * width, h: c.h * height })
      }
    }
  })

  it('figure equals trimCell on the same picture', () => {
    for (const [width, height] of [[96, 80], [97, 81]] as const) {
      const img = sheet(width, height)
      const grid = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
      const m = measureSheet(img, grid, [{ color: '#E53935', name: 'body' }, { color: '#1E88E5', name: 'knob' }, { color: '#43A047', name: 'lid' }])
      const cells = cellsOf({ rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] })!
      for (const k of KEYS) {
        const f = m.views[k]!.figure
        const t = trimCell(img.rgba, width, height, cells[k]!)
        expect(f ? { x: f.x / width, y: f.y / height, w: f.w / width, h: f.h / height } : null, `${k} ${width}×${height}`).toEqual(t)
      }
    }
  })

  it('a blank cell: both find nothing', () => {
    const img = blank(40, 40)
    const m = measureSheet(img, { rows: 1, cols: 1, cells: ['front'] }, [])
    expect(m.views.front!.figure).toBeNull()
    expect(trimCell(img.rgba, 40, 40, cellsOf({ rows: 1, cols: 1, cells: ['front'] })!.front!)).toBeNull()
  })
})
