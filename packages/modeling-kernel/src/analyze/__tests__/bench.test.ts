/**
 * Timing for the part checks: two parts of at least 20 000 triangles each are checked in under 2 s — statistics,
 * floating and intersecting together, the first call timed so the budget covers a cold start. The cases are the ones
 * that do the most work: large faces lying on each other, a peg that comes near the pocket walls everywhere but
 * touches nothing (no early way out), a peg pressed into the walls all round by less than the tolerance (many
 * crossing triangles, each one checked for depth), and two round bars that cross with less overlap than the
 * tolerance.
 */
import { describe, expect, it } from 'vitest'
import type { BuiltModel } from '../../contract.js'
import { floatingParts, intersectingParts, partStats } from '../parts.js'
import { box, cylinder, partsOf, pocketBlock } from './meshes.js'

const BUDGET_MS = 2000
const TRIANGLES = 20_000

function check(model: BuiltModel) {
  const t0 = performance.now()
  const stats = partStats(model)
  const floating = floatingParts(model)
  const intersecting = intersectingParts(model)
  return { ms: performance.now() - t0, stats, floating, intersecting }
}

const cases: Array<{ name: string; model: () => BuiltModel; floating: string[]; intersecting: Array<[string, string]> }> = [
  {
    name: 'two dense boxes, one standing on the other',
    model: () => partsOf({ a: box([-0.5, 0, -0.5], [0.5, 1, 0.5], 41), b: box([-0.5, 1, -0.5], [0.5, 2, 0.5], 41) }),
    floating: [],
    intersecting: []
  },
  {
    name: 'a dense peg held 1 cm off the floor of a dense pocket, 2 mm clear on every side',
    model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 27), peg: box([-0.018, 0.04, -0.018], [0.018, 0.14, 0.018], 41) }),
    floating: ['block', 'peg'],
    intersecting: []
  },
  {
    name: 'a dense peg 0.5 mm too wide for a dense pocket, pressed in all round',
    model: () => partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03, 27), peg: box([-0.0205, 0.03, -0.0205], [0.0205, 0.13, 0.0205], 41) }),
    floating: [],
    intersecting: []
  },
  {
    name: 'two dense round bars crossing with 0.5 mm overlap',
    model: () => partsOf({ a: cylinder('x', [0, 0, 0], 0.05, 0.4, 100, 99), b: cylinder('z', [0, -0.0995, 0], 0.05, 0.4, 100, 99) }),
    floating: [],
    intersecting: []
  },
  {
    name: 'two dense boxes pressed 5 mm into each other',
    model: () => partsOf({ a: box([-0.5, 0, -0.5], [0.5, 1, 0.5], 41), b: box([-0.3, 0.995, -0.3], [0.3, 1.995, 0.3], 41) }),
    floating: [],
    intersecting: [['a', 'b']]
  }
]

describe('part checks timing', () => {
  for (const c of cases) {
    it(`${c.name}: done in under ${BUDGET_MS} ms`, () => {
      const model = c.model()
      const r = check(model)
      expect(r.stats).toHaveLength(2)
      for (const s of r.stats) expect(s.triangles).toBeGreaterThanOrEqual(TRIANGLES)
      expect(r.floating).toEqual(c.floating)
      expect(r.intersecting).toEqual(c.intersecting)
      expect(r.ms).toBeLessThan(BUDGET_MS)
    })
  }
})
