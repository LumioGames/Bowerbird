/**
 * The pieces the part checks are built from: distances between points, segments and triangles; a triangle cut down
 * to what lies over another and behind it, and the points of it to test for depth; and a part's triangles in model
 * space with its near and inside tests.
 */
import { describe, expect, it } from 'vitest'
import { Soup } from '../soup.js'
import { clipToPrism, depthSamples, partBehind, pointTriDist2, segSegDist2, trianglesWithin } from '../triangle.js'
import { box, modelOf, part, partsOf, pocketBlock, scale } from './meshes.js'

const tri = (...p: number[]): Float64Array => new Float64Array(p)
/** The right triangle (0,0,0), (1,0,0), (0,1,0), facing +z. */
const T = tri(0, 0, 0, 1, 0, 0, 0, 1, 0)

describe('pointTriDist2', () => {
  it('measures to the inside, an edge or a corner, whichever is nearest', () => {
    expect(pointTriDist2(0.25, 0.25, 2, T)).toBeCloseTo(4, 12) // above the inside
    expect(pointTriDist2(0.5, -1, 0, T)).toBeCloseTo(1, 12) // beside the bottom edge
    expect(pointTriDist2(1, 1, 0, T)).toBeCloseTo(0.5, 12) // beside the long edge
    expect(pointTriDist2(-1, -1, 1, T)).toBeCloseTo(3, 12) // past the corner at the origin
    expect(pointTriDist2(2, 0, 0, T)).toBeCloseTo(1, 12) // past the corner at (1,0,0)
    expect(pointTriDist2(0, 1, 0, T)).toBe(0) // on a corner
  })
})

describe('segSegDist2', () => {
  it('finds the closest points of skew, parallel and crossing segments', () => {
    const s = tri(0, 0, 0, 1, 0, 0, 0, 0, 0)
    expect(segSegDist2(s, 0, 1, tri(0.5, -1, 1, 0.5, 1, 1, 0, 0, 0), 0, 1)).toBeCloseTo(1, 12) // skew, 1 apart
    expect(segSegDist2(s, 0, 1, tri(0.2, 0.3, 0, 0.8, 0.3, 0, 0, 0, 0), 0, 1)).toBeCloseTo(0.09, 12) // parallel
    expect(segSegDist2(s, 0, 1, tri(0.5, -1, 0, 0.5, 1, 0, 0, 0, 0), 0, 1)).toBeCloseTo(0, 12) // crossing
    expect(segSegDist2(s, 0, 1, tri(3, 0, 0, 4, 0, 0, 0, 0, 0), 0, 1)).toBeCloseTo(4, 12) // in line, end to end
  })
})

describe('trianglesWithin', () => {
  it('counts an edge passing through the other triangle as touching, though no corner or edge comes near', () => {
    const big = tri(-10, -10, 0, 10, -10, 0, 0, 10, 0)
    const through = tri(0, 0, -5, 0, 0.1, 5, 0.1, 0, 5)
    expect(trianglesWithin(through, big, 0)).toBe(true)
    expect(trianglesWithin(big, through, 0)).toBe(true)
  })

  it('tells a 2 mm gap from contact within 1 mm and 3 mm', () => {
    const lifted = tri(0, 0, 0.002, 1, 0, 0.002, 0, 1, 0.002)
    expect(trianglesWithin(T, lifted, 0.001)).toBe(false)
    expect(trianglesWithin(T, lifted, 0.003)).toBe(true)
  })

  it('a small triangle lying inside a large one in the same plane touches it', () => {
    expect(trianglesWithin(tri(0.1, 0.1, 0, 0.2, 0.1, 0, 0.1, 0.2, 0), T, 0)).toBe(true)
  })
})

describe('clipToPrism, partBehind and depthSamples', () => {
  const out = new Float64Array(27)
  const deepest = (p: Float64Array, n: number) => Math.max(...Array.from({ length: n }, (_, k) => -p[k * 3 + 2]!))

  it('keeps the part of a that lies over b', () => {
    // a upright in the plane x = 0.25, running from y = -1 to y = 2 and z = -1 to 1: over T only where 0 ≤ y ≤ 0.75
    const a = tri(0.25, -1, -1, 0.25, 2, -1, 0.25, 0.5, 1)
    const n = clipToPrism(a, T, out)
    expect(n).toBeGreaterThanOrEqual(3)
    for (let k = 0; k < n; k++) {
      expect(out[k * 3]).toBeCloseTo(0.25, 12)
      expect(out[k * 3 + 1]!).toBeGreaterThanOrEqual(-1e-12)
      expect(out[k * 3 + 1]!).toBeLessThanOrEqual(0.75 + 1e-12)
    }
  })

  it('leaves out a face that only lies on one of the upright planes', () => {
    const onWall = tri(0, 0, -1, 0, 1, -1, 0, 0.5, 1) // the plane x = 0 stands on T's edge from (0,1,0) to (0,0,0)
    expect(clipToPrism(onWall, T, out)).toBeGreaterThan(0)
    expect(clipToPrism(onWall, T, out, 1e-6)).toBe(0)
  })

  it('gives the part of a that crosses b and goes behind it, and nothing when a only stands on b or never reaches it', () => {
    const crossing = tri(0.2, 0.1, -0.005, 0.3, 0.1, -0.005, 0.25, 0.2, 0.5)
    const n = partBehind(crossing, T, 0, 0, 1, 0, 1e-9, out)
    expect(n).toBeGreaterThanOrEqual(3)
    expect(deepest(out, n)).toBeCloseTo(0.005, 9)
    expect(partBehind(tri(0.2, 0.1, 0, 0.3, 0.1, 0, 0.25, 0.2, 0.5), T, 0, 0, 1, 0, 1e-9, out)).toBe(0) // standing on b
    expect(partBehind(tri(0.2, 0.1, -0.1, 0.3, 0.1, -0.1, 0.25, 0.2, -0.2), T, 0, 0, 1, 0, 1e-9, out)).toBe(0) // wholly behind
    expect(partBehind(crossing, T, 0, 0, 1, 0.01, 1e-9, out)).toBe(0) // never 1 cm behind
  })

  it('samples the deepest corner, then lines at depths halving towards the floor, three points on each', () => {
    // a square 1 deep behind the plane z = 0 (facing +z), from z = 0 down to z = -1
    const square = new Float64Array([0, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1])
    const pts = new Float64Array(3 * 64)
    const count = depthSamples(square, 4, 0, 0, 1, 0, 0.1, pts)
    expect((count - 1) % 3).toBe(0)
    expect(-pts[2]!).toBeCloseTo(1, 12)
    const depths = Array.from({ length: count }, (_, k) => -pts[k * 3 + 2]!)
    expect(depths.slice(1, 4)).toEqual([0.55, 0.55, 0.55].map(d => expect.closeTo(d, 12)))
    expect(depths.slice(4, 7)).toEqual([0.325, 0.325, 0.325].map(d => expect.closeTo(d, 12)))
    expect(Math.min(...depths)).toBeGreaterThan(0.1)
    expect(Math.min(...depths)).toBeLessThan(0.1 + 0.1 / 4 * 2)
    // across the square: a sixth, a half and five sixths of the way
    const across = [1, 2, 3].map(k => +pts[k * 3]!.toFixed(12)).sort()
    expect(across).toEqual([1 / 6, 1 / 2, 5 / 6].map(x => +x.toFixed(12)))
    expect(depthSamples(square, 4, 0, 0, 1, 0, 1, pts)).toBe(0)
  })
})

describe('Soup', () => {
  it('moves the corners into model space and drops triangles without area', () => {
    const mesh = box([0, 0, 0], [1, 1, 1])
    const withSliver = { ...mesh, indices: new Uint32Array([...mesh.indices, 0, 0, 1]), triFace: new Uint32Array([...mesh.triFace, 0]) }
    const s = Soup.of(modelOf([part('cube', withSliver, { matrix: scale(2, 1, 1) })]), 1)!
    expect(s.count).toBe(12)
    expect(Array.from(s.lo)).toEqual([0, 0, 0])
    expect(Array.from(s.hi)).toEqual([2, 1, 1])
  })

  it('has nothing for a part without a mesh, and names the part whose triangle points past its corners', () => {
    expect(Soup.of(modelOf([part('none', null)]), 1)).toBeNull()
    const mesh = box([0, 0, 0], [1, 1, 1])
    const broken = { ...mesh, indices: new Uint32Array([...mesh.indices, 0, 1, 999]) }
    expect(() => Soup.of(partsOf({ broken }), 1)).toThrow(/broken.*999/)
  })

  it('knows inside from outside, through a pocket and for a mesh wound inside out', () => {
    for (const inward of [false, true]) {
      const s = Soup.of(partsOf({ cube: box([0, 0, 0], [1, 1, 1], 2, inward) }), 1)!
      expect(s.contains(0.5, 0.5, 0.5)).toBe(true)
      expect(s.contains(0.1, 0.9, 0.3)).toBe(true)
      expect(s.contains(1.5, 0.5, 0.5)).toBe(false)
      expect(s.contains(0.5, -0.2, 0.5)).toBe(false)
    }
    const block = Soup.of(partsOf({ block: pocketBlock(0.06, 0.08, 0.02, 0.03) }), 1)!
    expect(block.contains(0, 0.05, 0)).toBe(false) // in the pocket
    expect(block.contains(0, 0.01, 0)).toBe(true) // under the pocket floor
    expect(block.contains(0.04, 0.05, 0.04)).toBe(true) // beside the pocket
    expect(block.contains(0, 0.1, 0)).toBe(false) // above the block
  })

  it('finds a triangle within a distance of a point', () => {
    const s = Soup.of(partsOf({ cube: box([0, 0, 0], [1, 1, 1], 3) }), 1)!
    expect(s.near(0.5, 0.5, 1.002, 0.001)).toBe(false)
    expect(s.near(0.5, 0.5, 1.002, 0.003)).toBe(true)
    expect(s.near(0.5, 0.5, 0.5, 0.49)).toBe(false)
    expect(s.near(0.5, 0.5, 0.5, 0.51)).toBe(true)
  })
})
