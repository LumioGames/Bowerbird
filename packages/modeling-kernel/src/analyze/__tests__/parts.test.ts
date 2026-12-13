/**
 * The part checks on hand-built boxes: statistics in model space, parts that touch nothing (floating) and parts that
 * go into each other (intersecting). Boxes are 10 cm unless said otherwise; the default tolerance is 1 mm.
 */
import { describe, expect, it } from 'vitest'
import { floatingParts, intersectingParts, partStats } from '../parts.js'
import type { BuiltMesh, BuiltModel } from '../../contract.js'
import { multiply } from '../../contract-util.js'
import {
  bake, box, cylinder, group, material, MeshBuilder, modelOf, moveAll, part, partsOf, pocketBlock, rotate, rotateY, scale, translate,
  type P
} from './meshes.js'

/** The 10 cm box standing on the ground, centred on the y axis. */
const lower = (): ReturnType<typeof box> => box([-0.05, 0, -0.05], [0.05, 0.1, 0.05])
/** A 10 cm box whose bottom is at height y. */
const upperAt = (y: number): ReturnType<typeof box> => box([-0.05, y, -0.05], [0.05, y + 0.1, 0.05])

describe('partStats', () => {
  it('lists every part in model space, by full name, with its material, faces and triangles', () => {
    const model = modelOf(
      [
        part('seat', box([-0.2, 0.43, -0.2], [0.2, 0.45, 0.2]), { material: 0 }),
        group('lid', { matrix: translate(0, 1, 0) }),
        part('lid.band', box([-0.1, 0, -0.1], [0.1, 0.02, 0.1], 3), { parent: 2, matrix: translate(0.5, 0, 0), material: 1 }),
        part('leg', box([-0.02, 0, -0.02], [0.02, 0.43, 0.02])),
        { ...group('tip'), kind: 'anchor' }
      ],
      [material('oak'), material('brass')]
    )
    const stats = partStats(model)
    expect(stats.map(s => s.path)).toEqual(['leg', 'lid.band', 'seat'])
    const [leg, band, seat] = stats
    expect(leg).toMatchObject({ material: null, faces: 6, triangles: 12 })
    expect(seat).toMatchObject({ material: 'oak', faces: 6, triangles: 12 })
    expect(band).toMatchObject({ material: 'brass', faces: 6, triangles: 6 * 3 * 3 * 2 })
    // lid.band: its own box, moved 0.5 along x inside lid, which is 1 up
    expect(band!.bounds.min[0]).toBeCloseTo(0.4, 6)
    expect(band!.bounds.min[1]).toBeCloseTo(1, 6)
    expect(band!.bounds.max[0]).toBeCloseTo(0.6, 6)
    expect(band!.bounds.max[1]).toBeCloseTo(1.02, 6)
    expect(seat!.bounds.min[1]).toBeCloseTo(0.43, 6)
    expect(seat!.bounds.max[2]).toBeCloseTo(0.2, 6)
  })

  it('counts faces as the mesh lists them, not as triangles', () => {
    const m = new MeshBuilder()
    const top = m.face('top')
    m.quad(top, [0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], 4)
    const [s] = partStats(partsOf({ sheet: m.mesh() }))
    expect(s).toMatchObject({ path: 'sheet', faces: 1, triangles: 32 })
  })

  it('a part with an empty mesh is listed with no faces, its box shrunk to where the part sits', () => {
    const empty = new MeshBuilder().mesh()
    const [s] = partStats(modelOf([part('ghost', empty, { matrix: translate(1, 2, 3) })]))
    expect(s).toMatchObject({ path: 'ghost', faces: 0, triangles: 0, bounds: { min: [1, 2, 3], max: [1, 2, 3] } })
  })

  it('says which part points at a material the model does not have', () => {
    const model = modelOf([part('seat', lower(), { material: 2 })], [material('oak')])
    expect(() => partStats(model)).toThrow(/seat.*材质/)
  })
})

describe('floatingParts and intersectingParts', () => {
  it('two boxes sharing a face: neither floats, they do not intersect', () => {
    const model = partsOf({ a: lower(), b: upperAt(0.1) })
    expect(floatingParts(model)).toEqual([])
    expect(intersectingParts(model)).toEqual([])
  })

  it('a smaller box, or one hanging over the edge, standing on another: touching, not intersecting', () => {
    for (const top of [box([-0.03, 0.1, -0.03], [0.03, 0.16, 0.03]), box([0, 0.1, 0], [0.1, 0.2, 0.1]), box([-0.08, 0.1, -0.08], [0.08, 0.2, 0.08])]) {
      const model = partsOf({ a: lower(), b: top })
      expect(floatingParts(model)).toEqual([])
      expect(intersectingParts(model)).toEqual([])
    }
  })

  it('1 cm apart: both float; within the tolerance they touch', () => {
    const apart = partsOf({ b: upperAt(0.11), a: lower() })
    expect(floatingParts(apart)).toEqual(['a', 'b'])
    expect(intersectingParts(apart)).toEqual([])
    expect(floatingParts(apart, { tolerance: 0.02 })).toEqual([])
    expect(floatingParts(partsOf({ a: lower(), b: upperAt(0.1005) }))).toEqual([])
  })

  it('pressed 5 mm into each other: intersecting; 0.5 mm is within the tolerance', () => {
    const deep = partsOf({ a: lower(), b: upperAt(0.095) })
    expect(intersectingParts(deep)).toEqual([['a', 'b']])
    expect(floatingParts(deep)).toEqual([])
    const shallow = partsOf({ a: lower(), b: upperAt(0.0995) })
    expect(intersectingParts(shallow)).toEqual([])
    expect(intersectingParts(shallow, { tolerance: 0.0001 })).toEqual([['a', 'b']])
  })

  it('a small box wholly inside a big one: intersecting, and not floating', () => {
    const model = partsOf({ small: box([-0.02, 0.05, -0.02], [0.02, 0.09, 0.02]), big: box([-0.1, 0, -0.1], [0.1, 0.2, 0.1]) })
    expect(intersectingParts(model)).toEqual([['big', 'small']])
    expect(floatingParts(model)).toEqual([])
  })

  it('three boxes in a row, the middle one touching both: none floats; move the last 1 cm away and it does', () => {
    const row = (gap: number) => partsOf({
      a: box([0, 0, 0], [0.1, 0.1, 0.1]),
      b: box([0.1, 0, 0], [0.2, 0.1, 0.1]),
      c: box([0.2 + gap, 0, 0], [0.3 + gap, 0.1, 0.1])
    })
    expect(floatingParts(row(0))).toEqual([])
    expect(intersectingParts(row(0))).toEqual([])
    expect(floatingParts(row(0.01))).toEqual(['c'])
  })

  it('a square peg in a slightly larger pocket, 2 mm clear on four sides, standing on the floor: touching, not intersecting', () => {
    const block = pocketBlock(0.06, 0.08, 0.02, 0.03)
    const peg = (lift: number) => box([-0.018, 0.03 + lift, -0.018], [0.018, 0.13 + lift, 0.018])
    const seated = partsOf({ block, peg: peg(0) })
    expect(floatingParts(seated)).toEqual([])
    expect(intersectingParts(seated)).toEqual([])
    // lifted off the floor, the 2 mm on every side is more than the tolerance
    const lifted = partsOf({ block, peg: peg(0.01) })
    expect(floatingParts(lifted)).toEqual(['block', 'peg'])
    expect(intersectingParts(lifted)).toEqual([])
  })

  it('two beams crossing through each other, no corner of either inside the other: intersecting', () => {
    const model = partsOf({ a: box([-0.2, 0, -0.02], [0.2, 0.04, 0.02]), b: box([-0.02, -0.01, -0.2], [0.02, 0.05, 0.2]) })
    expect(intersectingParts(model)).toEqual([['a', 'b']])
    expect(floatingParts(model)).toEqual([])
  })

  it('a part copied onto the same place: intersecting', () => {
    expect(intersectingParts(partsOf({ a: lower(), b: lower() }))).toEqual([['a', 'b']])
  })

  it('two round bars crossing with 0.5 mm overlap: touching, intersecting only below that tolerance', () => {
    const model = partsOf({
      a: cylinder('x', [0, 0, 0], 0.05, 0.4, 64),
      b: cylinder('z', [0, -0.0995, 0], 0.05, 0.4, 64)
    })
    expect(floatingParts(model)).toEqual([])
    expect(intersectingParts(model)).toEqual([])
    expect(intersectingParts(model, { tolerance: 0.0001 })).toEqual([['a', 'b']])
  })

  it('checks in model space: a part moved through its group, or turned, counts where it ends up', () => {
    const pressed = modelOf([
      part('base', lower()),
      group('lid', { matrix: translate(0, 0.095, 0) }),
      part('lid.top', lower(), { parent: 2 })
    ])
    expect(intersectingParts(pressed)).toEqual([['base', 'lid.top']])
    const lifted = modelOf([
      part('base', lower()),
      group('lid', { matrix: translate(0, 0.11, 0) }),
      part('lid.top', lower(), { parent: 2 })
    ])
    expect(floatingParts(lifted)).toEqual(['base', 'lid.top'])
    expect(intersectingParts(lifted)).toEqual([])
    // b lies beside a in its own space; turned 90° about y it crosses a
    const turned = modelOf([
      part('a', box([-0.2, 0, -0.02], [0.2, 0.04, 0.02])),
      part('b', box([-0.2, -0.01, 0.05], [0.2, 0.05, 0.09]), { matrix: rotateY(90) })
    ])
    expect(intersectingParts(turned)).toEqual([['a', 'b']])
    expect(floatingParts(turned)).toEqual([])
  })

  it('a mirrored part, or a mesh wound inside out, is still solid on the inside', () => {
    const big = (): ReturnType<typeof box> => box([-0.05, 0, -0.05], [0.05, 0.1, 0.05])
    const smallAt = (y: number) => box([-0.03, y, -0.03], [0.03, y + 0.1, 0.03])
    const mirrored = (y: number) => modelOf([part('base', big(), { matrix: scale(-1, 1, 1) }), part('top', smallAt(y))])
    expect(intersectingParts(mirrored(0.0995))).toEqual([])
    expect(intersectingParts(mirrored(0.095))).toEqual([['base', 'top']])
    expect(floatingParts(mirrored(0.1))).toEqual([])
    const insideOut = (y: number) => partsOf({ base: box([-0.05, 0, -0.05], [0.05, 0.1, 0.05], 1, true), top: smallAt(y) })
    expect(intersectingParts(insideOut(0.0995))).toEqual([])
    expect(intersectingParts(insideOut(0.095))).toEqual([['base', 'top']])
  })

  it('an open part (a lone sheet, a cup without a lid) has no inside', () => {
    const sheet = (a: P, b: P, c: P, d: P, out: P) => { const m = new MeshBuilder(); m.quad(m.face('sheet'), a, b, c, d, out, 2); return m.mesh() }
    const cup = (): BuiltMesh => {
      const m = new MeshBuilder()
      const [x0, y0, z0, x1, y1, z1] = [-0.05, 0, -0.05, 0.05, 0.1, 0.05]
      m.quad(m.face('left'), [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0])
      m.quad(m.face('right'), [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0])
      m.quad(m.face('bottom'), [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0])
      m.quad(m.face('back'), [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1])
      m.quad(m.face('front'), [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1])
      return m.mesh()
    }
    // a label lying on the top face, facing up like it
    const label = partsOf({ box: lower(), label: sheet([-0.03, 0.1, -0.03], [0.03, 0.1, -0.03], [0.03, 0.1, 0.03], [-0.03, 0.1, 0.03], [0, 1, 0]) })
    expect(floatingParts(label)).toEqual([])
    expect(intersectingParts(label)).toEqual([])
    // a fin standing on the top face, then pushed 5 cm into the box
    const fin = (y: number) => partsOf({ box: lower(), fin: sheet([-0.03, y, 0], [0.03, y, 0], [0.03, y + 0.1, 0], [-0.03, y + 0.1, 0], [0, 0, 1]) })
    expect(floatingParts(fin(0.1))).toEqual([])
    expect(intersectingParts(fin(0.1))).toEqual([])
    expect(intersectingParts(fin(0.05))).toEqual([['box', 'fin']])
    // a cup's hollow is not inside it: a block held in it touches nothing; set on its floor, it touches
    const inCup = (y: number) => partsOf({ cup: cup(), block: box([-0.02, y, -0.02], [0.02, y + 0.04, 0.02]) })
    expect(floatingParts(inCup(0.03))).toEqual(['block', 'cup'])
    expect(intersectingParts(inCup(0.03))).toEqual([])
    expect(floatingParts(inCup(0))).toEqual([])
    expect(intersectingParts(inCup(0))).toEqual([])
    // two sheets crossing touch, and do not intersect
    const crossed = partsOf({
      a: sheet([-0.1, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0], [-0.1, 0.1, 0], [0, 0, 1]),
      b: sheet([0, 0, -0.1], [0, 0, 0.1], [0, 0.1, 0.1], [0, 0.1, -0.1], [1, 0, 0])
    })
    expect(floatingParts(crossed)).toEqual([])
    expect(intersectingParts(crossed)).toEqual([])
  })

  it('one part alone floats against nothing; parts without triangles are left out', () => {
    expect(floatingParts(partsOf({ only: lower() }))).toEqual([])
    expect(floatingParts(partsOf({ only: lower(), ghost: new MeshBuilder().mesh() }))).toEqual([])
    expect(floatingParts(modelOf([part('only', lower()), part('none', null)]))).toEqual([])
  })

  it('sorts by full name and gives the same answer whatever order the nodes come in', () => {
    const meshes: Record<string, ReturnType<typeof box>> = {
      zeta: box([0, 0, 0], [0.1, 0.1, 0.1]),
      alpha: box([0.095, 0, 0], [0.195, 0.1, 0.1]),
      mid: box([0.5, 0, 0], [0.6, 0.1, 0.1]),
      'mid.x': box([0.55, 0.05, 0.05], [0.58, 0.08, 0.08]),
      far: box([2, 0, 0], [2.1, 0.1, 0.1])
    }
    const forward = partsOf(meshes)
    const backward = partsOf(Object.fromEntries(Object.entries(meshes).reverse()))
    for (const model of [forward, backward]) {
      expect(floatingParts(model)).toEqual(['far'])
      expect(intersectingParts(model)).toEqual([['alpha', 'zeta'], ['mid', 'mid.x']])
      expect(partStats(model).map(s => s.path)).toEqual(['alpha', 'far', 'mid', 'mid.x', 'zeta'])
    }
  })

  it('refuses a tolerance that is not a number of metres', () => {
    const model = partsOf({ a: lower(), b: upperAt(0.1) })
    for (const tolerance of [-0.001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => floatingParts(model, { tolerance })).toThrow(/floatingParts.*tolerance/)
      expect(() => intersectingParts(model, { tolerance })).toThrow(/intersectingParts.*tolerance/)
    }
    expect(floatingParts(model, { tolerance: 0 })).toEqual([])
  })

  describe('the same answers with the whole model turned and moved, parts placed by their own matrices or baked into the corners', () => {
    /** A 10 cm box centred on its own origin, so where it ends up comes from its matrix alone. */
    const centred = (n = 1) => box([-0.05, -0.05, -0.05], [0.05, 0.05, 0.05], n)
    const cases: Array<{ name: string; model: () => BuiltModel; floating: string[]; intersecting: Array<[string, string]> }> = [
      { name: 'sharing a face', model: () => modelOf([part('a', lower()), part('b', centred(), { matrix: translate(0, 0.15, 0) })]), floating: [], intersecting: [] },
      { name: 'sharing a face, dense', model: () => modelOf([part('a', box([-0.05, 0, -0.05], [0.05, 0.1, 0.05], 4)), part('b', centred(5), { matrix: translate(0, 0.15, 0) })]), floating: [], intersecting: [] },
      {
        name: 'three in a row',
        model: () => modelOf([0, 1, 2].map(k => part('abc'[k]!, centred(k + 1), { matrix: translate(0.05 + 0.1 * k, 0.05, 0.05) }))),
        floating: [],
        intersecting: []
      },
      { name: '1 cm apart', model: () => partsOf({ a: lower(), b: upperAt(0.11) }), floating: ['a', 'b'], intersecting: [] },
      { name: 'pressed 0.5 mm', model: () => modelOf([part('a', lower()), part('b', centred(), { matrix: translate(0, 0.1495, 0) })]), floating: [], intersecting: [] },
      { name: 'pressed 5 mm', model: () => modelOf([part('a', lower()), part('b', centred(), { matrix: translate(0, 0.145, 0) })]), floating: [], intersecting: [['a', 'b']] },
      { name: 'overlapping 5 mm sideways', model: () => modelOf([part('a', centred()), part('b', centred(), { matrix: translate(0.095, 0, 0) })]), floating: [], intersecting: [['a', 'b']] },
      { name: 'small inside big', model: () => partsOf({ small: box([-0.02, 0.05, -0.02], [0.02, 0.09, 0.02]), big: box([-0.1, 0, -0.1], [0.1, 0.2, 0.1]) }), floating: [], intersecting: [['big', 'small']] },
      { name: 'copied onto the same place', model: () => modelOf([part('a', centred()), part('b', centred(3))]), floating: [], intersecting: [['a', 'b']] },
      {
        name: 'peg seated in the pocket',
        model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 2), peg: box([-0.018, 0.03, -0.018], [0.018, 0.13, 0.018], 3) }),
        floating: [],
        intersecting: []
      },
      {
        name: 'peg fitting the pocket exactly',
        model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 2), peg: box([-0.02, 0.03, -0.02], [0.02, 0.13, 0.02], 3) }),
        floating: [],
        intersecting: []
      },
      {
        name: 'peg 0.5 mm too wide for the pocket',
        model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 2), peg: box([-0.0205, 0.03, -0.0205], [0.0205, 0.13, 0.0205], 3) }),
        floating: [],
        intersecting: []
      },
      {
        name: 'peg 2 mm too wide for the pocket',
        model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 2), peg: box([-0.022, 0.03, -0.022], [0.022, 0.13, 0.022], 3) }),
        floating: [],
        intersecting: [['block', 'peg']]
      },
      {
        name: 'peg lifted in the pocket',
        model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 2), peg: box([-0.018, 0.04, -0.018], [0.018, 0.14, 0.018], 3) }),
        floating: ['block', 'peg'],
        intersecting: []
      },
      { name: 'beams crossing', model: () => partsOf({ a: box([-0.2, 0, -0.02], [0.2, 0.04, 0.02]), b: box([-0.02, -0.01, -0.2], [0.02, 0.05, 0.2]) }), floating: [], intersecting: [['a', 'b']] },
      {
        name: 'a box turned 45° standing on another',
        model: () => modelOf([part('a', lower()), part('b', centred(), { matrix: multiply(translate(0, 0.15, 0), rotateY(45)) })]),
        floating: [],
        intersecting: []
      },
      {
        name: 'a box turned 45° pressed 5 mm into another',
        model: () => modelOf([part('a', lower()), part('b', centred(), { matrix: multiply(translate(0, 0.145, 0), rotateY(45)) })]),
        floating: [],
        intersecting: [['a', 'b']]
      },
      {
        name: 'round bars crossing with 0.5 mm overlap',
        model: () => partsOf({ a: cylinder('x', [0, 0, 0], 0.05, 0.4, 48, 3), b: cylinder('z', [0, -0.0995, 0], 0.05, 0.4, 48, 3) }),
        floating: [],
        intersecting: []
      }
    ]
    const away = multiply(translate(10, -3, 5), rotate(1, 2, 3, 37))
    /** Turns about odd axes, up to 100 m from the origin, where a single-precision corner is good to about 8 µm. */
    const turns = [
      multiply(translate(0.3, 1.2, -0.7), rotate(0.2, -1, 0.4, 151)),
      multiply(translate(-42, 7, 13), rotate(-3, 1, 1, 263)),
      multiply(translate(97, -9, -88), rotate(1, 0.01, -0.5, 12.5)),
      multiply(translate(5, 0, 5), rotate(0, 1, 0, 90))
    ]
    for (const c of cases) {
      it(c.name, () => {
        for (const model of [c.model(), moveAll(c.model(), away), ...turns.map(m => bake(moveAll(c.model(), m)))]) {
          expect(floatingParts(model)).toEqual(c.floating)
          expect(intersectingParts(model)).toEqual(c.intersecting)
        }
      })
    }
  })
})
