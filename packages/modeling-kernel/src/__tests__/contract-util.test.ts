/**
 * contract-util: column-major 4×4 matrices, a node's matrix in model space, and the model-space box of a part's mesh.
 * The numbers are worked out by hand: a parent turned 90° about Y and moved, a child moved inside it.
 */
import { describe, expect, it } from 'vitest'
import type { BuiltMesh, BuiltModel, BuiltNode, Vec3 } from '../contract.js'
import { IDENTITY, multiply, partNodes, transformPoint, worldBounds, worldMatrix } from '../contract-util.js'

/** Column-major translation. */
const translate = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
/** Column-major rotation of `deg` degrees about +Y (right-handed: +X turns towards −Z). */
function rotateY(deg: number): number[] {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r), s = Math.sin(r)
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]
}

/** A box mesh with corners at ±hx, ±hy, ±hz (only the corners matter for bounds). */
function boxMesh(hx: number, hy: number, hz: number): BuiltMesh {
  const positions: number[] = []
  for (const x of [-hx, hx]) for (const y of [-hy, hy]) for (const z of [-hz, hz]) positions.push(x, y, z)
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    uvs: new Float32Array((positions.length / 3) * 2),
    indices: new Uint32Array(0),
    triFace: new Uint32Array(0),
    faces: [],
    edges: new Float32Array(0),
    edgeNames: []
  }
}

function node(over: Partial<BuiltNode> & Pick<BuiltNode, 'name' | 'kind'>): BuiltNode {
  return { path: over.name, parent: null, matrix: IDENTITY, mesh: null, material: null, joint: null, ...over }
}

/**
 * root (group, identity)
 * └─ arm (group): turned 90° about Y, then moved to (1, 2, 0)
 *    ├─ hand (part): moved to (0, 0, 3) inside arm, a 2 × 1 × 0.5 box
 *    └─ tip (anchor): at arm's origin
 * └─ base (part): at the origin, a 1 × 1 × 1 box
 */
function sample(): BuiltModel {
  const arm = multiply(translate(1, 2, 0), rotateY(90))
  const nodes: BuiltNode[] = [
    node({ name: 'root', kind: 'group' }),
    node({ name: 'arm', kind: 'group', parent: 0, matrix: arm }),
    node({ name: 'hand', path: 'arm.hand', kind: 'part', parent: 1, matrix: translate(0, 0, 3), mesh: boxMesh(1, 0.5, 0.25), material: 0 }),
    node({ name: 'tip', path: 'arm.tip', kind: 'anchor', parent: 1 }),
    node({ name: 'base', kind: 'part', parent: 0, mesh: boxMesh(0.5, 0.5, 0.5), material: 0 })
  ]
  return {
    name: 'sample',
    params: {},
    nodes,
    materials: [{ name: 'm', color: '#8c8c8c', roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: false }],
    images: [],
    bounds: { min: [0, 0, 0], max: [0, 0, 0] }
  }
}

function expectVec(actual: Vec3, expected: Vec3): void {
  expect(actual).toHaveLength(3)
  for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 6)
}

describe('IDENTITY and multiply', () => {
  it('IDENTITY is the column-major identity', () => {
    expect([...IDENTITY]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  })
  it('multiplying by IDENTITY changes nothing, on either side', () => {
    const m = multiply(translate(1, 2, 3), rotateY(30))
    expect(multiply(IDENTITY, m)).toEqual(m)
    expect(multiply(m, IDENTITY)).toEqual(m)
  })
  it('a × b applies b first, then a (column-major)', () => {
    // move then turn: (1,0,0) → (2,0,0) → turned 90° about Y → (0,0,−2)
    expectVec(transformPoint(multiply(rotateY(90), translate(1, 0, 0)), [1, 0, 0]), [0, 0, -2])
    // turn then move: (1,0,0) → (0,0,−1) → (1,0,−1)
    expectVec(transformPoint(multiply(translate(1, 0, 0), rotateY(90)), [1, 0, 0]), [1, 0, -1])
  })
  it('returns a fresh array of 16 numbers', () => {
    const out = multiply(IDENTITY, IDENTITY)
    expect(out).toHaveLength(16)
    expect(out).not.toBe(IDENTITY)
  })
})

describe('transformPoint', () => {
  it('moves and turns a point', () => {
    expectVec(transformPoint(translate(1, 2, 3), [1, 1, 1]), [2, 3, 4])
    expectVec(transformPoint(rotateY(90), [0, 0, 1]), [1, 0, 0])
    expectVec(transformPoint(IDENTITY, [0.25, -4, 7]), [0.25, -4, 7])
  })
})

describe('worldMatrix', () => {
  it('the parent: turned 90° about Y and moved to (1, 2, 0)', () => {
    const m = worldMatrix(sample(), 1)
    expectVec(transformPoint(m, [0, 0, 0]), [1, 2, 0])
    // (0,0,3) turned 90° about Y is (3,0,0), then moved: (4,2,0)
    expectVec(transformPoint(m, [0, 0, 3]), [4, 2, 0])
    // (1,0,0) turned is (0,0,−1), moved: (1,2,−1)
    expectVec(transformPoint(m, [1, 0, 0]), [1, 2, -1])
  })
  it('the child: its own move inside the turned, moved parent', () => {
    const m = worldMatrix(sample(), 2)
    // its origin is the parent's (0,0,3)
    expectVec(transformPoint(m, [0, 0, 0]), [4, 2, 0])
    // (1, 0.5, 0) in the child → (1, 0.5, 3) in arm → turned (3, 0.5, −1) → moved (4, 2.5, −1)
    expectVec(transformPoint(m, [1, 0.5, 0]), [4, 2.5, -1])
  })
  it('the root is its own matrix', () => {
    expect(worldMatrix(sample(), 0)).toEqual([...IDENTITY])
  })
  it('names the index when there is no such node', () => {
    expect(() => worldMatrix(sample(), 9)).toThrow(/9/)
  })
})

describe('partNodes', () => {
  it('lists the parts in the order they appear', () => {
    expect(partNodes(sample())).toEqual([2, 4])
  })
})

describe('worldBounds', () => {
  it('a box turned 90° about Y: its width and depth swap', () => {
    // hand: ±1 × ±0.5 × ±0.25 around (0,0,3) in arm; turned 90°: x ← z, z ← −x; arm's (0,0,3) is (4,2,0)
    const b = worldBounds(sample(), 2)
    expectVec(b.min, [3.75, 1.5, -1])
    expectVec(b.max, [4.25, 2.5, 1])
  })
  it('a part at the origin keeps its own box', () => {
    const b = worldBounds(sample(), 4)
    expectVec(b.min, [-0.5, -0.5, -0.5])
    expectVec(b.max, [0.5, 0.5, 0.5])
  })
  it('a node without a mesh has no box: says which node', () => {
    expect(() => worldBounds(sample(), 1)).toThrow(/arm/)
  })
})
