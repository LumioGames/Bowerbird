/**
 * compareParts (modeling-plugin.md「设计稿」逐件对照): a model drawn in its parts-list colours against the ID map, view by
 * view, part by part, on pictures drawn by program (shared/__tests__/paint.ts) — the ID map at 200 px a metre in a
 * 2 × 2 grid, the model's ID pictures (the `render` the caller wires to renderView) at 400 px a metre. Four cases: the
 * model and the map agree; one part is a tenth taller; the source has a part the list does not; the list has a part
 * the source does not.
 */
import { describe, expect, it, vi } from 'vitest'
import type { AssetDetail, ViewGrid } from '@bowerbird/schema'
import type { BuiltModel, BuiltNode } from '@bowerbird/modeling-kernel/contract'
import { measureSheet } from '../../../shared/sheet-measure.js'
import type { PartEntry } from '../../../shared/parts.js'
import type { SheetViewKey } from '../../../shared/views.js'
import { hex, paintSheet, type SheetBox } from '../../../shared/__tests__/paint.js'
import { boxMesh, translation } from '../../agent/__tests__/fixtures'
import { compareParts } from '../compare'
import { keepPixels } from '../pixels'
import type { Reference } from '../load'

type V3 = [number, number, number]
interface Box { path: string; min: V3; max: V3 }

const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
const LIST: PartEntry[] = [
  { color: '#D9482B', name: 'base', material: 'oak' },
  { color: '#2B6FD9', name: 'lid.board', material: 'oak' },
  { color: '#3FA34D', name: 'lid.handle', material: 'steel' }
]
const TARGET = { w: 0.6, h: 0.5, d: 0.4 }

/** A chest: a base, a lid board on it, a handle on the lid. 0.6 × 0.5 × 0.4 m. */
const CHEST: Box[] = [
  { path: 'base', min: [-0.3, 0, -0.2], max: [0.3, 0.3, 0.2] },
  { path: 'lid.board', min: [-0.3, 0.3, -0.2], max: [0.3, 0.45, 0.2] },
  { path: 'lid.handle', min: [-0.1, 0.45, -0.05], max: [0.1, 0.5, 0.05] }
]
/** A lock on the front of the base, sticking out 5 cm. */
const LOCK: Box = { path: 'lock', min: [-0.05, 0.2, 0.2], max: [0.05, 0.25, 0.25] }

/** The model of these boxes: the groups their names say, each box a part placed by its node. */
function modelOf(boxes: Box[]): BuiltModel {
  const nodes: BuiltNode[] = [{ name: 'chest', path: 'chest', parent: null, kind: 'group', matrix: translation(0, 0, 0), mesh: null, material: null, joint: null }]
  for (const b of boxes) {
    const segs = b.path.split('.')
    let parent = 0
    if (segs.length > 1) {
      const g = segs[0]!
      let gi = nodes.findIndex(n => n.path === g)
      if (gi < 0) { nodes.push({ name: g, path: g, parent: 0, kind: 'group', matrix: translation(0, 0, 0), mesh: null, material: null, joint: null }); gi = nodes.length - 1 }
      parent = gi
    }
    const c = [0, 1, 2].map(i => (b.min[i]! + b.max[i]!) / 2) as V3
    const s = [0, 1, 2].map(i => b.max[i]! - b.min[i]!) as V3
    nodes.push({ name: segs.at(-1)!, path: b.path, parent, kind: 'part', matrix: translation(...c), mesh: boxMesh(...s), material: null, joint: null })
  }
  const min = [0, 1, 2].map(i => Math.min(...boxes.map(b => b.min[i]!))) as V3
  const max = [0, 1, 2].map(i => Math.max(...boxes.map(b => b.max[i]!))) as V3
  return { name: 'chest', params: {}, nodes, materials: [], images: [], bounds: { min, max } }
}

/** The ID map of these boxes in the list's colours (a box the list does not name is left out). */
function idMapOf(boxes: Box[], list: PartEntry[], grid = GRID, target: Reference['target'] = TARGET): Reference {
  const colour = new Map(list.map(p => [p.name, p.color]))
  const painted: SheetBox[] = boxes.filter(b => colour.has(b.path)).map(b => ({ color: hex(colour.get(b.path)!), min: b.min, max: b.max }))
  const img = paintSheet({ grid, cell: 300, ppm: 200, boxes: painted, bg: [236, 236, 236] })
  const image = { width: img.width, height: img.height } as ImageBitmap
  keepPixels(image, img)
  const sheet = {
    asset: { id: 'idmap', path: 'modeling/sheet/chest_idmap.png' } as AssetDetail,
    image,
    grid: { rows: grid.rows, cols: grid.cols, cells: grid.cells.map(c => c || null) } as ViewGrid,
    measure: measureSheet(img, grid, list)
  }
  return { target, turnaround: null, idMap: { ...sheet, parts: list, problems: [] } }
}

/** The caller's `render`: the model's boxes drawn as renderView's `shading: 'id'` draws them, 400 px a metre. */
function renderer(boxes: Box[]) {
  const calls: Array<{ view: SheetViewKey; idColors: Record<string, string> }> = []
  const render = vi.fn(async (view: SheetViewKey, idColors: Record<string, string>) => {
    calls.push({ view, idColors })
    const painted: SheetBox[] = boxes.map((b, i) => ({ color: hex(idColors[b.path] ?? ['#E6194B', '#911EB4'][i % 2]!), min: b.min, max: b.max }))
    const img = paintSheet({ grid: { rows: 1, cols: 1, cells: [view] }, cell: 600, ppm: 400, boxes: painted, bg: [0, 0, 0] })
    // transparent where nothing is drawn, as the ID pass leaves it
    for (let i = 0; i < img.rgba.length; i += 4) if (!img.rgba[i] && !img.rgba[i + 1] && !img.rgba[i + 2]) img.rgba[i + 3] = 0
    return { width: img.width, height: img.height, rgba: new Uint8ClampedArray(img.rgba) }
  })
  return { render, calls }
}

const SAME = { dx: 0, dy: 0, dw: 0, dh: 0, dwPercent: 0, dhPercent: 0, iou: 1 }

describe('compareParts', () => {
  it('the model and the ID map agree: every part in every view it shows in is on the spot, overlap 1', async () => {
    const { render, calls } = renderer(CHEST)
    const r = await compareParts(modelOf(CHEST), idMapOf(CHEST, LIST), render)
    expect(r).toEqual({
      parts: {
        // the base is under the lid seen from the top, on the map and in the model
        base: { front: SAME, side: SAME, back: SAME },
        'lid.board': { front: SAME, side: SAME, back: SAME, top: SAME },
        'lid.handle': { front: SAME, side: SAME, back: SAME, top: SAME }
      },
      missingInSource: [],
      missingInSheet: []
    })
    expect(calls.map(c => c.view)).toEqual(['front', 'side', 'back', 'top'])
    expect(calls[0]!.idColors).toEqual({ base: '#D9482B', 'lid.board': '#2B6FD9', 'lid.handle': '#3FA34D' })
  })

  it('without a target size: the map is scaled to the model\'s height in each view, and still agrees', async () => {
    const r = await compareParts(modelOf(CHEST), idMapOf(CHEST, LIST, GRID, null), renderer(CHEST).render)
    expect(r.parts['lid.handle']).toEqual({ front: SAME, side: SAME, back: SAME, top: SAME })
    expect(r.parts.base).toEqual({ front: SAME, side: SAME, back: SAME })
  })

  it('the handle a tenth taller in the model: +10 % in height where its height shows, its centre half that higher', async () => {
    const taller = CHEST.map(b => (b.path === 'lid.handle' ? { ...b, max: [0.1, 0.505, 0.05] as V3 } : b))
    const r = await compareParts(modelOf(taller), idMapOf(CHEST, LIST), renderer(taller).render)
    const off = { dx: 0, dy: 0.0025, dw: 0, dh: 0.005, dwPercent: 0, dhPercent: 10, iou: 0.909 }
    expect(r.parts['lid.handle']).toEqual({ front: off, side: off, back: off, top: SAME })
    // the other parts are measured in metres against the target size: the taller handle moves none of them
    expect(r.parts['lid.board']).toEqual({ front: SAME, side: SAME, back: SAME, top: SAME })
    expect(r.parts.base).toEqual({ front: SAME, side: SAME, back: SAME })
  })

  it('a part in the source the list does not have: named in missingInSheet, drawn over what it hides, not compared', async () => {
    const model = [...CHEST, LOCK]
    const { render, calls } = renderer(model)
    const r = await compareParts(modelOf(model), idMapOf(CHEST, LIST), render)
    expect(r.missingInSheet).toEqual(['lock'])
    expect(r.missingInSource).toEqual([])
    expect(Object.keys(r.parts)).toEqual(['base', 'lid.board', 'lid.handle'])
    // from the front the lock covers 0.1 × 0.05 of the base's 0.6 × 0.3: its box is the same, its outline 1/36 less
    expect(r.parts.base!.front).toEqual({ ...SAME, iou: 0.972 })
    // from the side the model is 5 cm deeper than the map: bottom edges and centres lined up, the base sits 2.5 cm off
    expect(r.parts.base!.side).toMatchObject({ dx: 0.025, dy: 0, dw: 0, dh: 0 })
    expect(calls[0]!.idColors).toEqual({ base: '#D9482B', 'lid.board': '#2B6FD9', 'lid.handle': '#3FA34D' })
  })

  it('a part in the list the source does not have: named in missingInSource, not compared', async () => {
    const list = [...LIST, { color: '#F2C94C', name: 'lock' }]
    const r = await compareParts(modelOf(CHEST), idMapOf([...CHEST, LOCK], list, GRID, { w: 0.6, h: 0.5, d: 0.45 }), renderer(CHEST).render)
    expect(r.missingInSource).toEqual(['lock'])
    expect(r.missingInSheet).toEqual([])
    expect(Object.keys(r.parts)).toEqual(['base', 'lid.board', 'lid.handle'])
    // the map's base has the lock in front of it, the model's does not
    expect(r.parts.base!.front).toEqual({ ...SAME, iou: 0.972 })
    expect(r.parts['lid.handle']!.front).toEqual(SAME)
  })

  it('only the views the map has and draws in are rendered; no ID map: nothing compared, nothing rendered', async () => {
    const grid = { rows: 1, cols: 3, cells: ['front', 'side', ''] }
    const { render, calls } = renderer(CHEST)
    const r = await compareParts(modelOf(CHEST), idMapOf(CHEST, LIST, grid), render)
    expect(calls.map(c => c.view)).toEqual(['front', 'side'])
    expect(r.parts['lid.board']).toEqual({ front: SAME, side: SAME })

    const none = renderer(CHEST)
    const turnaroundOnly: Reference = { target: TARGET, turnaround: idMapOf(CHEST, LIST).idMap, idMap: null }
    expect(await compareParts(modelOf(CHEST), turnaroundOnly, none.render)).toEqual({ parts: {}, missingInSource: [], missingInSheet: [] })
    expect(none.render).not.toHaveBeenCalled()
  })
})
