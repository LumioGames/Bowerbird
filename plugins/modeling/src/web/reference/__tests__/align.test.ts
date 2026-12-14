/**
 * Lining a sheet up with a model (align.ts): the sheet's figure to the target size per axis (or to the model's height),
 * the model's box on the 3D view's picture as its camera places it, the sheet laid so the two bottom centres meet.
 */
import { describe, expect, it } from 'vitest'
import { boxOnPicture, boxSpan, partsNamed, placeSheet, sheetCell, sheetOnPicture, targetSpan } from '../align'

const BOX = { min: [-0.3, 0, -0.2] as [number, number, number], max: [0.3, 0.5, 0.2] as [number, number, number] }

describe('align', () => {
  it('the target and a box across and up in each view', () => {
    const t = { w: 0.6, h: 0.5, d: 0.4 }
    expect(['front', 'side', 'back', 'top'].map(v => targetSpan(v as 'front', t))).toEqual([
      { across: 0.6, up: 0.5 }, { across: 0.4, up: 0.5 }, { across: 0.6, up: 0.5 }, { across: 0.6, up: 0.4 }
    ])
    expect(boxSpan('side', BOX)).toEqual({ across: 0.4, up: 0.5 })
  })

  it('the sheet\'s figure in metres: per axis to the target, else to the model\'s height; nothing to scale by: null', () => {
    const fig = { x: 10, y: 20, w: 120, h: 100 }
    expect(placeSheet('front', fig, { w: 0.6, h: 0.5, d: 0.4 }, { across: 9, up: 9 })).toEqual({ figure: fig, sx: 0.005, sy: 0.005 })
    expect(placeSheet('side', fig, { w: 0.6, h: 0.5, d: 0.4 }, { across: 9, up: 9 })).toEqual({ figure: fig, sx: 0.4 / 120, sy: 0.005 })
    expect(placeSheet('front', fig, null, { across: 0.6, up: 1 })).toEqual({ figure: fig, sx: 0.01, sy: 0.01 })
    expect(placeSheet('front', fig, null, { across: 1.2, up: 0 })).toEqual({ figure: fig, sx: 0.01, sy: 0.01 })
    expect(placeSheet('front', null, null, { across: 1, up: 1 })).toBeNull()
    expect(placeSheet('front', fig, null, { across: 0, up: 0 })).toBeNull()
  })

  it('the model\'s box on the picture: centred on the framing centre at its pixels a metre', () => {
    // framed on the box itself: centred
    expect(boxOnPicture(BOX, [0, 0.25, 0], 'front', 1000, 800, 1000)).toEqual({ x: 200, y: 150, w: 600, h: 500 })
    // the side view looks along −x: right is −z
    expect(boxOnPicture({ min: [0, 0, 0], max: [1, 1, 2] }, [0.5, 0.5, 1], 'side', 400, 400, 100)).toEqual({ x: 100, y: 150, w: 200, h: 100 })
    // framed on a part above: the box sits lower
    expect(boxOnPicture(BOX, [0, 0.45, 0], 'front', 1000, 800, 1000).y).toBeCloseTo(350)
  })

  it('the sheet on the picture: the figure\'s bottom centre on the box\'s, at the sheet\'s metres a pixel', () => {
    const placed = { figure: { x: 10, y: 20, w: 120, h: 100 }, sx: 0.005, sy: 0.005 }
    const at = sheetOnPicture(placed, { x: 200, y: 150, w: 600, h: 500 }, 1000)
    expect(at.kx).toBeCloseTo(5)
    expect(at.ky).toBeCloseTo(5)
    // the figure's corners land on the box's
    expect(at.x0 + 10 * at.kx).toBeCloseTo(200)
    expect(at.x0 + 130 * at.kx).toBeCloseTo(800)
    expect(at.y0 + 20 * at.ky).toBeCloseTo(150)
    expect(at.y0 + 120 * at.ky).toBeCloseTo(650)
  })

  it('what `only` names: the part, or every part under a group of that name; a sheet\'s cell only when it has a figure', () => {
    const nodes = [
      { path: '', parent: null, kind: 'group' },
      { path: 'lid', parent: 0, kind: 'group' },
      { path: 'lid.board', parent: 1, kind: 'part' },
      { path: 'lid.handle', parent: 1, kind: 'part' },
      { path: 'base', parent: 0, kind: 'part' }
    ]
    expect([...partsNamed(nodes, 'lid')]).toEqual(['lid.board', 'lid.handle'])
    expect([...partsNamed(nodes, 'base')]).toEqual(['base'])
    expect([...partsNamed(nodes, 'nothing')]).toEqual([])
    const cell = { x: 0, y: 0, w: 10, h: 10 }
    const measure = { views: { front: { cell, figure: { x: 1, y: 1, w: 2, h: 2 }, parts: {}, unlisted: 0, figurePixels: 4 }, side: { cell, figure: null, parts: {}, unlisted: 0, figurePixels: 0 } } }
    expect(sheetCell({ measure }, 'front')).toEqual({ cell, figure: { x: 1, y: 1, w: 2, h: 2 } })
    expect(sheetCell({ measure }, 'side')).toBeNull()
    expect(sheetCell({ measure }, 'top')).toBeNull()
    expect(sheetCell(null, 'front')).toBeNull()
  })
})
