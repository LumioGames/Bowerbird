/**
 * Base meshes for the import tests: small BuiltModels written with writeGlb (the files are made here, not kept in the
 * repository), and a way to change a GLB's JSON chunk (to add skins, animations, compression extensions, TRS nodes…).
 */
import type { BuiltImage, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode, Vec3 } from '../../contract.js'
import { IDENTITY } from '../../contract-util.js'
import { writeGlb } from '../../glb/write.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any

/** A 2×2 RGB PNG (red, green / blue, white), 75 bytes. */
export const PNG_2X2 = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR42mP4z8DAAMIM/4EAAB/uBfvxq7p3AAAAAElFTkSuQmCC'), c => c.charCodeAt(0))

export const translate = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]

/** A box of `size` around `center`: 4 vertices and 2 triangles per side (24 vertices, 12 triangles), normals outward. */
export function boxMesh(size: Vec3, center: Vec3 = [0, 0, 0]): BuiltMesh {
  const half = size.map(v => v / 2)
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [], triFace: number[] = []
  let face = 0
  for (let a = 0; a < 3; a++) {
    for (const s of [1, -1]) {
      const b = (a + 1) % 3, c = (a + 2) % 3
      const first = positions.length / 3
      const corners = s > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, 1]] : [[-1, -1], [-1, 1], [1, 1], [1, -1]]
      for (const [du, dv] of corners as [number, number][]) {
        const p = [0, 0, 0]
        p[a] = center[a]! + s * half[a]!
        p[b] = center[b]! + du * half[b]!
        p[c] = center[c]! + dv * half[c]!
        positions.push(...p)
        const n = [0, 0, 0]
        n[a] = s
        normals.push(...n)
        uvs.push((du + 1) / 2, (dv + 1) / 2)
      }
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
      triFace.push(face, face)
      face++
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    triFace: new Uint32Array(triFace),
    faces: Array.from({ length: face }, (_, i) => ({ names: ['side'], step: i })),
    edges: new Float32Array(0),
    edgeNames: []
  }
}

/** Several meshes as one (the vertices of each after the ones before). */
export function joinMeshes(...meshes: BuiltMesh[]): BuiltMesh {
  const cat = (key: 'positions' | 'normals' | 'uvs'): Float32Array => {
    const out = new Float32Array(meshes.reduce((n, m) => n + m[key].length, 0))
    let at = 0
    for (const m of meshes) { out.set(m[key], at); at += m[key].length }
    return out
  }
  const indices: number[] = []
  const triFace: number[] = []
  const faces: BuiltMesh['faces'][number][] = []
  let base = 0
  for (const m of meshes) {
    for (const i of m.indices) indices.push(i + base)
    for (const f of m.triFace) triFace.push(f + faces.length)
    faces.push(...m.faces)
    base += m.positions.length / 3
  }
  return { positions: cat('positions'), normals: cat('normals'), uvs: cat('uvs'), indices: new Uint32Array(indices), triFace: new Uint32Array(triFace), faces, edges: new Float32Array(0), edgeNames: [] }
}

export function mat(name: string, over: Partial<BuiltMaterial> = {}): BuiltMaterial {
  return { name, color: '#8c8c8c', roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: true, ...over }
}

export interface PartSpec {
  readonly name: string
  readonly mesh?: BuiltMesh | null
  readonly matrix?: readonly number[]
  readonly material?: number | null
  /** Index in the parts list of the parent part; the root when not given. */
  readonly parent?: number
}

/** A model: a root group named `root`, then the parts in the order given (each under the root, or under `parent`). */
export function modelOf(parts: readonly PartSpec[], opts: { root?: string; materials?: BuiltMaterial[]; images?: BuiltImage[] } = {}): BuiltModel {
  const root: BuiltNode = { name: opts.root ?? 'root', path: opts.root ?? 'root', parent: null, kind: 'group', matrix: IDENTITY, mesh: null, material: null, joint: null }
  const nodes: BuiltNode[] = [root]
  for (const p of parts) {
    const parent = p.parent === undefined ? 0 : p.parent + 1
    nodes.push({
      name: p.name,
      path: p.name,
      parent,
      kind: p.mesh === null ? 'group' : 'part',
      matrix: p.matrix ?? IDENTITY,
      mesh: p.mesh === undefined ? boxMesh([1, 1, 1]) : p.mesh,
      material: p.material ?? null,
      joint: null
    })
  }
  return { name: root.name, params: {}, nodes, materials: opts.materials ?? [], images: opts.images ?? [], bounds: { min: [0, 0, 0], max: [0, 0, 0] } }
}

export function glbOf(parts: readonly PartSpec[], opts: { root?: string; materials?: BuiltMaterial[]; images?: BuiltImage[] } = {}): Uint8Array {
  return writeGlb(modelOf(parts, opts))
}

/** The JSON chunk and the BIN chunk of a GLB. */
export function splitGlb(bytes: Uint8Array): { json: Json; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const jsonLength = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  const at = 20 + jsonLength
  const bin = at + 8 <= bytes.length ? bytes.subarray(at + 8, at + 8 + dv.getUint32(at, true)) : new Uint8Array(0)
  return { json, bin }
}

/** A GLB from a JSON document and a BIN chunk. */
export function packGlb(json: Json, bin: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = (text.length + 3) & ~3
  const binLength = (bin.length + 3) & ~3
  const total = 12 + 8 + jsonLength + (bin.length > 0 ? 8 + binLength : 0)
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLength, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(text, 20)
  out.fill(0x20, 20 + text.length, 20 + jsonLength)
  if (bin.length > 0) {
    const at = 20 + jsonLength
    dv.setUint32(at, binLength, true)
    dv.setUint32(at + 4, 0x004e4942, true)
    out.set(bin, at + 8)
  }
  return out
}

/** The GLB with its JSON changed by `edit` (the BIN chunk kept). */
export function patchGlb(bytes: Uint8Array, edit: (json: Json) => void): Uint8Array {
  const { json, bin } = splitGlb(bytes)
  edit(json)
  return packGlb(json, bin)
}

/** A copy of `bytes` the test can hand to a run without sharing the buffer. */
export function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes)
}
