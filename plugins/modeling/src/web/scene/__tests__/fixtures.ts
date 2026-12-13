/**
 * Hand-built models for the scene tests: axis-aligned boxes whose six faces and twelve edges carry names, placed by
 * their node matrices — no kernel, no sandbox.
 */
import type { BuiltFace, BuiltMesh, BuiltModel, BuiltNode, Vec3 } from '@bowerbird/modeling-kernel/contract'

type P = [number, number, number]

/** The faces in the order their triangles come: 0 front (+z), 1 back, 2 right (+x), 3 left, 4 top (+y), 5 bottom. */
export const FACE_NAMES = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const

/**
 * A box of size `sx × sy × sz` around the origin: 24 vertices (four a face, so every face has its own normal), 12
 * triangles wound counter-clockwise seen from outside, one face each in `faces`, and the twelve edges named after
 * the two faces they join (`front|top` …). Face `k` was made by step `stepBase + k`.
 */
export function boxMesh(sx: number, sy: number, sz: number, stepBase = 0): BuiltMesh {
  const x = sx / 2, y = sy / 2, z = sz / 2
  const sides: Array<{ n: P; c: [P, P, P, P] }> = [
    { n: [0, 0, 1], c: [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]] },
    { n: [0, 0, -1], c: [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]] },
    { n: [1, 0, 0], c: [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]] },
    { n: [-1, 0, 0], c: [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]] },
    { n: [0, 1, 0], c: [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]] },
    { n: [0, -1, 0], c: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]] }
  ]
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [], triFace: number[] = []
  const faces: BuiltFace[] = []
  sides.forEach((s, k) => {
    const base = k * 4
    for (const p of s.c) { positions.push(...p); normals.push(...s.n) }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1)
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    triFace.push(k, k)
    faces.push({ names: [FACE_NAMES[k]!], step: stepBase + k })
  })
  const edgeList: Array<[string, P, P]> = [
    ['front|top', [-x, y, z], [x, y, z]],
    ['front|bottom', [-x, -y, z], [x, -y, z]],
    ['front|left', [-x, -y, z], [-x, y, z]],
    ['front|right', [x, -y, z], [x, y, z]],
    ['back|top', [-x, y, -z], [x, y, -z]],
    ['back|bottom', [-x, -y, -z], [x, -y, -z]],
    ['back|left', [-x, -y, -z], [-x, y, -z]],
    ['back|right', [x, -y, -z], [x, y, -z]],
    ['top|left', [-x, y, -z], [-x, y, z]],
    ['top|right', [x, y, -z], [x, y, z]],
    ['bottom|left', [-x, -y, -z], [-x, -y, z]],
    ['bottom|right', [x, -y, -z], [x, -y, z]]
  ]
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    triFace: new Uint32Array(triFace),
    faces,
    edges: new Float32Array(edgeList.flatMap(([, a, b]) => [...a, ...b])),
    edgeNames: edgeList.map(([n]) => [n])
  }
}

/** Column-major translation. */
export function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
}

const IDENTITY = translation(0, 0, 0)

export function part(name: string, path: string, parent: number, matrix: number[], mesh: BuiltMesh, material: number | null = 0): BuiltNode {
  return { name, path, parent, kind: 'part', matrix, mesh, material, joint: null }
}

/**
 * Two 0.6 m cubes side by side: `a` centred at x = −0.5, `b` at x = +0.5 (so the model spans −0.8 … 0.8 in x and
 * −0.3 … 0.3 in y and z, with a 0.4 m gap in the middle).
 */
export function twoParts(): BuiltModel {
  const min: Vec3 = [-0.8, -0.3, -0.3], max: Vec3 = [0.8, 0.3, 0.3]
  return {
    name: 'pair',
    params: {},
    nodes: [
      { name: 'pair', path: '', parent: null, kind: 'group', matrix: IDENTITY, mesh: null, material: null, joint: null },
      part('a', 'a', 0, translation(-0.5, 0, 0), boxMesh(0.6, 0.6, 0.6, 0)),
      part('b', 'b', 0, translation(0.5, 0, 0), boxMesh(0.6, 0.6, 0.6, 10), 1)
    ],
    materials: [
      { name: 'wood', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true },
      { name: 'steel', color: '#9aa3ad', roughness: 0.3, metallic: 1, colorImage: null, normalImage: null, defined: true }
    ],
    images: [],
    bounds: { min, max }
  }
}

/** A group `lid` holding a part `lid.band` above a part `base`, for paths and visibility. */
export function nested(): BuiltModel {
  return {
    name: 'box',
    params: {},
    nodes: [
      { name: 'box', path: '', parent: null, kind: 'group', matrix: IDENTITY, mesh: null, material: null, joint: null },
      part('base', 'base', 0, translation(0, 0.1, 0), boxMesh(0.4, 0.2, 0.4)),
      { name: 'lid', path: 'lid', parent: 0, kind: 'group', matrix: translation(0, 0.25, 0), mesh: null, material: null, joint: null },
      part('band', 'lid.band', 2, translation(0, 0, 0), boxMesh(0.42, 0.1, 0.42), null)
    ],
    materials: [{ name: 'paint', color: '#336699', roughness: 0.5, metallic: 0, colorImage: null, normalImage: null, defined: true }],
    images: [],
    bounds: { min: [-0.21, 0, -0.21], max: [0.21, 0.3, 0.21] }
  }
}
