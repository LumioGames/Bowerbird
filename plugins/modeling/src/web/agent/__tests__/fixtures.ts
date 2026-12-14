/**
 * Hand-built models for the agent tests: axis-aligned boxes placed by their node matrices — no kernel, no sandbox.
 * `furniture()`: a seat on a leg, a peg pushed through the seat, a lamp in the air.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { BuiltFace, BuiltMesh, BuiltModel, BuiltNode, RunOutcome, StepRecord } from '@bowerbird/modeling-kernel/contract'

type P = [number, number, number]

/** The faces in the order their triangles come. */
export const FACE_NAMES = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const

/** A closed box of `sx × sy × sz` around the origin: four vertices and one named face a side, no edges. */
export function boxMesh(sx: number, sy: number, sz: number, step = 0): BuiltMesh {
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
    faces.push({ names: [FACE_NAMES[k]!], step })
  })
  return {
    positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices), triFace: new Uint32Array(triFace), faces,
    edges: new Float32Array(0), edgeNames: []
  }
}

/** Column-major translation. */
export function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
}

export function part(name: string, at: P, size: P, material: number | null, step = 0): BuiltNode {
  return { name, path: name, parent: 0, kind: 'part', matrix: translation(...at), mesh: boxMesh(...size, step), material, joint: null }
}

export const OAK = { name: 'oak', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true } as const

/**
 * seat 0.4 × 0.04 × 0.4 on top of leg 0.04 × 0.43 × 0.04 (they touch at y = 0.43); peg 0.02 × 0.1 × 0.02 pushed
 * through the seat at x = 0.15; lamp, a 0.1 m cube, in the air at (1, 1, 0). Seat and peg are oak, leg and lamp have
 * no material. The whole spans x −0.2 … 1.05, y 0 … 1.05, z −0.2 … 0.2.
 */
export function furniture(): BuiltModel {
  return {
    name: 'stool',
    params: { height: 0.45 },
    nodes: [
      { name: 'stool', path: 'stool', parent: null, kind: 'group', matrix: translation(0, 0, 0), mesh: null, material: null, joint: null },
      part('seat', [0, 0.45, 0], [0.4, 0.04, 0.4], 0, 0),
      part('leg', [0, 0.215, 0], [0.04, 0.43, 0.04], null, 1),
      part('peg', [0.15, 0.45, 0], [0.02, 0.1, 0.02], 0, 2),
      part('lamp', [1, 1, 0], [0.1, 0.1, 0.1], null, 3)
    ],
    materials: [OAK],
    images: [],
    bounds: { min: [-0.2, 0, -0.2], max: [1.05, 1.05, 0.2] }
  }
}

/** `n` cubes in a row, 0.1 m apart, named p00, p01 … */
export function row(n: number): BuiltModel {
  const nodes: BuiltNode[] = [{ name: 'row', path: 'row', parent: null, kind: 'group', matrix: translation(0, 0, 0), mesh: null, material: null, joint: null }]
  for (let i = 0; i < n; i++) nodes.push(part(`p${String(i).padStart(2, '0')}`, [i * 0.2, 0.05, 0], [0.1, 0.1, 0.1], null))
  return { name: 'row', params: {}, nodes, materials: [], images: [], bounds: { min: [-0.05, 0, -0.05], max: [(n - 1) * 0.2 + 0.05, 0.1, 0.05] } }
}

export const SOURCE = 'furniture/stool.model.ts'

export const STEPS: StepRecord[] = [
  { index: 0, op: 'box', label: "box('seat', 0.4, 0.04, 0.4)", site: { file: SOURCE, line: 8, column: 14 }, parts: ['seat'] },
  { index: 1, op: 'box', label: "box('leg', 0.04, 0.43, 0.04)", site: { file: SOURCE, line: 9, column: 15 }, parts: ['leg'] },
  { index: 2, op: 'box', label: "box('peg', 0.02, 0.1, 0.02)", site: { file: SOURCE, line: 10, column: 15 }, parts: ['peg'] },
  { index: 3, op: 'box', label: "box('lamp', 0.1, 0.1, 0.1)", site: null, parts: ['lamp'] }
]

export function ok(model: BuiltModel = furniture(), warnings: string[] = []): Extract<RunOutcome, { ok: true }> {
  return { ok: true, model, steps: STEPS, paramsSpec: { height: { default: 0.45, min: 0.3, max: 0.6 } }, warnings, ms: 42 }
}

export function asset(over: Partial<AssetDetail> = {}): AssetDetail {
  return {
    id: '01a2705e-c6aa-774b-bdae-e2cf95b491c5',
    name: 'stool.model.ts',
    path: SOURCE,
    format: 'model-source',
    plugin: 'bowerbird.modeling',
    hash: 'a'.repeat(64),
    tech: { hasModel: true, params: 1, imports: 0 },
    targetSize: null,
    ...over
  } as AssetDetail
}

/** A Blob's bytes (jsdom's Blob has no `arrayBuffer` / `text`). */
export function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

export const textOf = async (blob: Blob): Promise<string> => new TextDecoder().decode(await bytesOf(blob))
