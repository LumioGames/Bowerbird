/**
 * writeGlb: a hand-built BuiltModel — two parts, a hinge, an anchor, one 2×2 PNG — written as GLB and read back with
 * three-kit's reader (the same one the model plugin's probe uses), then the JSON and the BIN chunk checked by hand.
 */
import { describe, expect, it } from 'vitest'
import { gltfInfo, readGltfContainer } from '@bowerbird/three-kit/shared/gltf'
import type { Box3, BuiltImage, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode, Vec3 } from '../../contract.js'
import { IDENTITY, partNodes, worldBounds } from '../../contract-util.js'
import { writeGlb } from '../write.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any

/** A 2×2 RGB PNG (red, green / blue, white), 75 bytes — not a multiple of 4, so the view after it needs padding. */
const PNG_2X2 = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR42mP4z8DAAMIM/4EAAB/uBfvxq7p3AAAAAElFTkSuQmCC'), c => c.charCodeAt(0))

const translate = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]

/** A box of `size` around `center`: 4 vertices and 2 triangles per side, so 24 vertices and 12 triangles. */
function boxMesh(size: Vec3, center: Vec3): BuiltMesh {
  const half = size.map(v => v / 2)
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [], triFace: number[] = []
  const names = [['right', 'left'], ['top', 'bottom'], ['front', 'back']]
  let face = 0
  for (let a = 0; a < 3; a++) {
    for (const s of [1, -1]) {
      const b = (a + 1) % 3, c = (a + 2) % 3
      const first = positions.length / 3
      for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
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
    faces: names.flat().map((n, i) => ({ names: [n], step: i })),
    edges: new Float32Array(0),
    edgeNames: []
  }
}

function node(over: Partial<BuiltNode> & Pick<BuiltNode, 'name' | 'kind'>): BuiltNode {
  return { path: over.name, parent: null, matrix: IDENTITY, mesh: null, material: null, joint: null, ...over }
}

function material(over: Partial<BuiltMaterial> & Pick<BuiltMaterial, 'name'>): BuiltMaterial {
  return { color: '#8c8c8c', roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: true, ...over }
}

function unionBounds(model: Omit<BuiltModel, 'bounds'>): Box3 {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const i of partNodes(model as BuiltModel)) {
    const b = worldBounds(model as BuiltModel, i)
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, b.min[k]!); max[k] = Math.max(max[k]!, b.max[k]!) }
  }
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] }
}

function withBounds(model: Omit<BuiltModel, 'bounds'>): BuiltModel {
  return { ...model, bounds: unionBounds(model) }
}

/**
 * chest (group)
 * ├─ base (part, 木头): a 0.6 × 0.45 × 0.4 box, off centre
 * ├─ hinge (joint, hinge about +X, 0 to 1.9): moved to (0, 0.45, -0.2)
 * │  └─ lid (part, brass, 2×2 PNG as colour and normal map): moved to (0, 0.03, 0.2) inside the hinge
 * └─ handle (anchor): at (0, 0.5, 0.3)
 */
function chest(): BuiltModel {
  const nodes: BuiltNode[] = [
    node({ name: 'chest', kind: 'group' }),
    node({ name: 'base', kind: 'part', parent: 0, mesh: boxMesh([0.6, 0.45, 0.4], [0.01, 0.225, -0.02]), material: 0 }),
    node({ name: 'hinge', kind: 'joint', parent: 0, matrix: translate(0, 0.45, -0.2), joint: { kind: 'hinge', axis: [1, 0, 0], range: [0, 1.9] } }),
    node({ name: 'lid', path: 'hinge.lid', kind: 'part', parent: 2, matrix: translate(0, 0.03, 0.2), mesh: boxMesh([0.62, 0.06, 0.42], [0, 0, 0]), material: 1 }),
    node({ name: 'handle', kind: 'anchor', parent: 0, matrix: translate(0, 0.5, 0.3) })
  ]
  const images: BuiltImage[] = [{ path: 'textures/brass.png', mime: 'image/png', data: PNG_2X2.slice() }]
  return withBounds({
    name: 'chest',
    params: { height: 0.45 },
    nodes,
    materials: [
      material({ name: '木头', color: '#8c8c8c', roughness: 0.8, metallic: 0, defined: false }),
      material({ name: 'brass', color: '#b5a642', roughness: 0.35, metallic: 1, colorImage: 0, normalImage: 0 })
    ],
    images
  })
}

/** The model as one part under the root, with the given mesh. */
function single(mesh: BuiltMesh): BuiltModel {
  return withBounds({
    name: 'single',
    params: {},
    nodes: [node({ name: 'root', kind: 'group' }), node({ name: 'body', kind: 'part', parent: 0, mesh, material: 0 })],
    materials: [material({ name: 'm' })],
    images: []
  })
}

/** A strip of `count` vertices: triangle k is (k, k+1, k+2), so the last vertex is used. */
function stripMesh(count: number): BuiltMesh {
  const positions = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (i % 1000) * 0.001
    positions[i * 3 + 1] = Math.floor(i / 1000) * 0.002
    positions[i * 3 + 2] = (i % 7) * 0.01 - 0.03
    normals[i * 3 + 2] = 1
    uvs[i * 2] = (i % 1000) / 1000
    uvs[i * 2 + 1] = Math.floor(i / 1000) / 100
  }
  const tris = count - 2
  const indices = new Uint32Array(tris * 3)
  for (let k = 0; k < tris; k++) { indices[k * 3] = k; indices[k * 3 + 1] = k + 1; indices[k * 3 + 2] = k + 2 }
  return { positions, normals, uvs, indices, triFace: new Uint32Array(tris), faces: [{ names: [], step: -1 }], edges: new Float32Array(0), edgeNames: [] }
}

/** The JSON, the whole BIN chunk, and a view's bytes (copied, so typed arrays over them are aligned). */
async function open(bytes: Uint8Array): Promise<{ json: Json; bin: Uint8Array | null; view(i: number): Uint8Array }> {
  const c = await readGltfContainer(bytes)
  const bin = c.bin ? await c.bin.read(0, c.bin.size) : null
  return {
    json: c.json,
    bin,
    view(i: number) {
      const v = c.json.bufferViews[i]
      return bin!.slice(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)
    }
  }
}

/** Chunks as written: [type, length, start of data]. */
function chunks(bytes: Uint8Array): Array<{ type: number; length: number; start: number }> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: Array<{ type: number; length: number; start: number }> = []
  for (let o = 12; o + 8 <= bytes.length;) {
    const length = dv.getUint32(o, true)
    out.push({ type: dv.getUint32(o + 4, true), length, start: o + 8 })
    o += 8 + length
  }
  return out
}

const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

function accessorData(file: { json: Json; view(i: number): Uint8Array }, index: number): Float32Array | Uint16Array | Uint32Array {
  const a = file.json.accessors[index]
  const bytes = file.view(a.bufferView)
  if (a.componentType === 5126) return new Float32Array(bytes.buffer)
  if (a.componentType === 5123) return new Uint16Array(bytes.buffer)
  if (a.componentType === 5125) return new Uint32Array(bytes.buffer)
  throw new Error(`unexpected componentType ${a.componentType}`)
}

function meshBox(mesh: BuiltMesh): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, mesh.positions[i + k]!); max[k] = Math.max(max[k]!, mesh.positions[i + k]!) }
  }
  return { min, max }
}

/** Same length, same numbers (cheaper than toEqual on arrays of a few hundred thousand). */
function sameValues(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

describe('writeGlb: the same input gives the same bytes', () => {
  it('writes the same bytes twice, and for a model built again from scratch', () => {
    const model = chest()
    const a = writeGlb(model)
    const b = writeGlb(model)
    const c = writeGlb(chest())
    expect(a).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true)
    expect(Buffer.from(c).equals(Buffer.from(a))).toBe(true)
  })

  it('does not change the model it was given', () => {
    const model = chest()
    const before = JSON.stringify(model, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v))
    writeGlb(model)
    expect(JSON.stringify(model, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v))).toBe(before)
  })
})

describe('writeGlb: the container', () => {
  it('has the GLB header, a JSON chunk padded with spaces and a BIN chunk padded with zeros; every length a multiple of 4', async () => {
    const bytes = writeGlb(chest())
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('glTF')
    expect(dv.getUint32(4, true)).toBe(2)
    expect(dv.getUint32(8, true)).toBe(bytes.length)
    expect(bytes.length % 4).toBe(0)

    const [json, bin, ...rest] = chunks(bytes)
    expect(rest).toEqual([])
    expect(json!.type).toBe(CHUNK_JSON)
    expect(json!.length % 4).toBe(0)
    const text = bytes.subarray(json!.start, json!.start + json!.length)
    const end = text.lastIndexOf(0x7d) + 1 // the closing brace
    expect(text.length - end).toBeLessThan(4)
    expect([...text.subarray(end)].every(b => b === 0x20)).toBe(true)

    expect(bin!.type).toBe(CHUNK_BIN)
    expect(bin!.length % 4).toBe(0)
    expect(bin!.start + bin!.length).toBe(bytes.length)
    const { json: doc } = await open(bytes)
    const used = doc.buffers[0].byteLength
    expect(bin!.length - used).toBeGreaterThanOrEqual(0)
    expect(bin!.length - used).toBeLessThan(4)
    expect([...bytes.subarray(bin!.start + used, bin!.start + bin!.length)].every(b => b === 0)).toBe(true)
  })

  it('starts every buffer view on a 4-byte boundary, the gaps between them zero', async () => {
    const { json, bin } = await open(writeGlb(chest()))
    let end = 0
    for (const v of json.bufferViews) {
      expect(v.buffer).toBe(0)
      expect(v.byteOffset % 4).toBe(0)
      expect(v.byteOffset).toBeGreaterThanOrEqual(end)
      expect([...bin!.subarray(end, v.byteOffset)].every(b => b === 0)).toBe(true)
      end = v.byteOffset + v.byteLength
    }
    expect(json.buffers).toEqual([{ byteLength: end }])
  })

  it('writes the asset, one scene whose root is nodes[0]', async () => {
    const { json } = await open(writeGlb(chest()))
    expect(json.asset).toEqual({ version: '2.0', generator: 'Bowerbird modeling' })
    expect(json.scene).toBe(0)
    expect(json.scenes).toEqual([{ nodes: [0] }])
  })

  it('writes a model that is only a root as JSON alone: no buffers, no BIN chunk', async () => {
    const bytes = writeGlb({ name: 'empty', params: {}, nodes: [node({ name: 'empty', kind: 'group' })], materials: [], images: [], bounds: { min: [0, 0, 0], max: [0, 0, 0] } })
    expect(bytes.length % 4).toBe(0)
    expect(chunks(bytes).map(c => c.type)).toEqual([CHUNK_JSON])
    const { json, bin } = await open(bytes)
    expect(bin).toBeNull()
    expect(json.nodes).toEqual([{ name: 'empty' }])
    for (const k of ['meshes', 'materials', 'textures', 'images', 'accessors', 'bufferViews', 'buffers', 'extensionsUsed']) expect(json[k]).toBeUndefined()
  })
})

describe('writeGlb: nodes', () => {
  it('has one node per BuiltNode in the same order, named by its own name, children from the parents', async () => {
    const model = chest()
    const { json } = await open(writeGlb(model))
    expect(json.nodes.map((n: Json) => n.name)).toEqual(['chest', 'base', 'hinge', 'lid', 'handle'])
    const parent = new Map<number, number>()
    json.nodes.forEach((n: Json, i: number) => (n.children ?? []).forEach((c: number) => parent.set(c, i)))
    expect(model.nodes.map((_, i) => parent.get(i) ?? null)).toEqual(model.nodes.map(n => n.parent))
    expect(json.nodes[0].children).toEqual([1, 2, 4])
    expect(json.nodes[2].children).toEqual([3])
    expect(json.nodes[1].children).toBeUndefined()
  })

  it('writes the matrix as given, and none for the identity', async () => {
    const model = chest()
    const { json } = await open(writeGlb(model))
    expect(json.nodes[0].matrix).toBeUndefined()
    expect(json.nodes[1].matrix).toBeUndefined()
    expect(json.nodes[2].matrix).toEqual(model.nodes[2]!.matrix)
    expect(json.nodes[3].matrix).toEqual(model.nodes[3]!.matrix)
    expect(json.nodes[4].matrix).toEqual(model.nodes[4]!.matrix)
    for (const n of json.nodes) expect(n.translation ?? n.rotation ?? n.scale).toBeUndefined()
  })

  it('puts the joint and the anchor in extras, and nothing on groups and parts', async () => {
    const { json } = await open(writeGlb(chest()))
    expect(json.nodes[2].extras).toEqual({ bowerbird: { joint: { kind: 'hinge', axis: [1, 0, 0], range: [0, 1.9] } } })
    expect(json.nodes[4].extras).toEqual({ bowerbird: { anchor: true } })
    expect(json.nodes[0].extras).toBeUndefined()
    expect(json.nodes[1].extras).toBeUndefined()
    expect(json.nodes[3].extras).toBeUndefined()
  })

  it('writes a slide joint the same way', async () => {
    const model = chest()
    const nodes = model.nodes.map((n, i) => (i === 2 ? { ...n, joint: { kind: 'slide' as const, axis: [0, 0, -1] as Vec3, range: [-0.1, 0.25] as const } } : n))
    const { json } = await open(writeGlb({ ...model, nodes }))
    expect(json.nodes[2].extras).toEqual({ bowerbird: { joint: { kind: 'slide', axis: [0, 0, -1], range: [-0.1, 0.25] } } })
  })

  it('gives only parts a mesh', async () => {
    const { json } = await open(writeGlb(chest()))
    expect(json.nodes.map((n: Json) => n.mesh)).toEqual([undefined, 0, undefined, 1, undefined])
    expect(json.meshes).toHaveLength(2)
  })
})

describe('writeGlb: meshes', () => {
  it('writes each part as one triangle primitive with POSITION, NORMAL, TEXCOORD_0, indices and its material', async () => {
    const { json } = await open(writeGlb(chest()))
    for (const [m, mat] of [[0, 0], [1, 1]] as const) {
      expect(json.meshes[m].primitives).toHaveLength(1)
      const p = json.meshes[m].primitives[0]
      expect(Object.keys(p.attributes)).toEqual(['POSITION', 'NORMAL', 'TEXCOORD_0'])
      expect(p.material).toBe(mat)
      expect(p.mode ?? 4).toBe(4)
      const pos = json.accessors[p.attributes.POSITION]
      expect(pos).toMatchObject({ componentType: 5126, type: 'VEC3', count: 24 })
      expect(json.accessors[p.attributes.NORMAL]).toMatchObject({ componentType: 5126, type: 'VEC3', count: 24 })
      expect(json.accessors[p.attributes.TEXCOORD_0]).toMatchObject({ componentType: 5126, type: 'VEC2', count: 24 })
      expect(json.accessors[p.indices]).toMatchObject({ componentType: 5123, type: 'SCALAR', count: 36 })
      expect(json.bufferViews[pos.bufferView].target).toBe(34962)
      expect(json.bufferViews[json.accessors[p.indices].bufferView].target).toBe(34963)
    }
  })

  it('gives POSITION a min and max equal to the box around the mesh', async () => {
    const model = chest()
    const { json } = await open(writeGlb(model))
    for (const [m, n] of [[0, 1], [1, 3]] as const) {
      const pos = json.accessors[json.meshes[m].primitives[0].attributes.POSITION]
      expect({ min: pos.min, max: pos.max }).toEqual(meshBox(model.nodes[n]!.mesh!))
    }
  })

  it('writes the vertex data and the indices as they are', async () => {
    const model = chest()
    const file = await open(writeGlb(model))
    for (const [m, n] of [[0, 1], [1, 3]] as const) {
      const mesh = model.nodes[n]!.mesh!
      const p = file.json.meshes[m].primitives[0]
      expect(accessorData(file, p.attributes.POSITION)).toEqual(mesh.positions)
      expect(accessorData(file, p.attributes.NORMAL)).toEqual(mesh.normals)
      expect(accessorData(file, p.attributes.TEXCOORD_0)).toEqual(mesh.uvs)
      expect(Array.from(accessorData(file, p.indices))).toEqual(Array.from(mesh.indices))
    }
  })

  it('uses 32-bit indices for a mesh of 70000 vertices', async () => {
    const mesh = stripMesh(70000)
    const bytes = writeGlb(single(mesh))
    expect(bytes.length % 4).toBe(0)
    const file = await open(bytes)
    const p = file.json.meshes[0].primitives[0]
    expect(file.json.accessors[p.indices]).toMatchObject({ componentType: 5125, count: mesh.indices.length })
    const indices = accessorData(file, p.indices)
    expect(indices).toBeInstanceOf(Uint32Array)
    expect(sameValues(indices, mesh.indices)).toBe(true)
    expect(file.json.accessors[p.attributes.POSITION].count).toBe(70000)
    expect(sameValues(accessorData(file, p.attributes.POSITION), mesh.positions)).toBe(true)
  })

  it('uses 16-bit indices up to 65535 vertices and 32-bit from 65536', async () => {
    for (const [count, componentType] of [[65535, 5123], [65536, 5125]] as const) {
      const mesh = stripMesh(count)
      const file = await open(writeGlb(single(mesh)))
      const p = file.json.meshes[0].primitives[0]
      expect(file.json.accessors[p.indices].componentType).toBe(componentType)
      expect(sameValues(accessorData(file, p.indices), mesh.indices)).toBe(true)
    }
  })

  it('reads back through the model plugin\'s summary: counts, bounds, materials, the 2×2 texture and what it is for', async () => {
    const model = chest()
    const bytes = writeGlb(model)
    const info = await gltfInfo(await readGltfContainer(bytes), async () => null)
    expect(info).toMatchObject({ binary: true, triangles: 24, vertices: 48, meshes: 2, materials: 2, textures: 1, maxTextureSize: 2, hasUV: true, hasNormals: true, missingBuffers: [] })
    expect(info.materialNames).toEqual(['木头', 'brass'])
    expect(info.images[0]).toMatchObject({ embedded: true, width: 2, height: 2, use: '基础色 · 法线' })
    for (let k = 0; k < 3; k++) {
      expect(info.bounds!.min[k]).toBeCloseTo(model.bounds.min[k]!, 6)
      expect(info.bounds!.max[k]).toBeCloseTo(model.bounds.max[k]!, 6)
    }
  })
})

describe('writeGlb: materials and images', () => {
  it('writes the name, the colour turned from sRGB to linear with alpha 1, roughness and metallic', async () => {
    const { json } = await open(writeGlb(chest()))
    expect(json.materials.map((m: Json) => m.name)).toEqual(['木头', 'brass'])
    const expected = [[0x8c, 0x8c, 0x8c], [0xb5, 0xa6, 0x42]]
    json.materials.forEach((m: Json, i: number) => {
      const f = m.pbrMetallicRoughness.baseColorFactor
      expect(f).toHaveLength(4)
      expected[i]!.forEach((c, k) => expect(f[k]).toBeCloseTo(srgbToLinear(c / 255), 6))
      expect(f[3]).toBe(1)
    })
    expect(json.materials[0].pbrMetallicRoughness).toMatchObject({ roughnessFactor: 0.8, metallicFactor: 0 })
    expect(json.materials[1].pbrMetallicRoughness).toMatchObject({ roughnessFactor: 0.35, metallicFactor: 1 })
  })

  it('turns black and white into exactly 0 and 1', async () => {
    const model = chest()
    const materials = [material({ name: 'black', color: '#000000' }), material({ name: 'white', color: '#FFFFFF' })]
    const { json } = await open(writeGlb({ ...model, materials, images: [] , nodes: model.nodes.map(n => (n.kind === 'part' ? { ...n, material: 0 } : n)) }))
    expect(json.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([0, 0, 0, 1])
    expect(json.materials[1].pbrMetallicRoughness.baseColorFactor).toEqual([1, 1, 1, 1])
  })

  it('rounds the linear colour far from a rounding edge, so every engine writes the same digits', () => {
    // writeGlb rounds each channel to 6 decimals; Math.pow may differ by an ulp between engines, which can only
    // change the rounded digits when the exact value sits within that ulp of a half — none of the 256 do.
    for (let c = 0; c < 256; c++) {
      const scaled = srgbToLinear(c / 255) * 1e6
      expect(Math.abs(scaled - Math.floor(scaled) - 0.5)).toBeGreaterThan(1e-6)
    }
  })

  it('packs the image bytes into the BIN chunk and points the colour and normal textures at it', async () => {
    const file = await open(writeGlb(chest()))
    const { json } = file
    const brass = json.materials[1]
    expect(brass.pbrMetallicRoughness.baseColorTexture).toEqual({ index: 0 })
    expect(brass.normalTexture).toEqual({ index: 0 })
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeUndefined()
    expect(json.materials[0].normalTexture).toBeUndefined()
    expect(json.textures).toEqual([{ source: 0 }])
    expect(json.images).toHaveLength(1)
    expect(json.images[0].mimeType).toBe('image/png')
    expect(json.images[0].uri).toBeUndefined()
    expect(file.view(json.images[0].bufferView)).toEqual(PNG_2X2)
    expect(json.bufferViews[json.images[0].bufferView].target).toBeUndefined()
    expect(json.extensionsUsed).toBeUndefined()
  })

  it('writes a WebP image through EXT_texture_webp, marked as used and required', async () => {
    const model = chest()
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
    const file = await open(writeGlb({ ...model, images: [{ path: 'textures/brass.webp', mime: 'image/webp', data: webp }] }))
    expect(file.json.extensionsUsed).toEqual(['EXT_texture_webp'])
    expect(file.json.extensionsRequired).toEqual(['EXT_texture_webp'])
    expect(file.json.textures).toEqual([{ extensions: { EXT_texture_webp: { source: 0 } } }])
    expect(file.json.images[0].mimeType).toBe('image/webp')
    expect(file.view(file.json.images[0].bufferView)).toEqual(webp)
  })

  it('leaves the material off a part that has none', async () => {
    const model = chest()
    const nodes = model.nodes.map((n, i) => (i === 1 ? { ...n, material: null } : n))
    const { json } = await open(writeGlb({ ...model, nodes }))
    expect(json.meshes[0].primitives[0].material).toBeUndefined()
    expect(json.meshes[1].primitives[0].material).toBe(1)
  })
})

describe('writeGlb: parts without triangles', () => {
  it('writes a part whose mesh is empty as a node without a mesh, keeping the order and names', async () => {
    const model = chest()
    const empty = { ...boxMesh([1, 1, 1], [0, 0, 0]), positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0), triFace: new Uint32Array(0) }
    const nodes = model.nodes.map((n, i) => (i === 1 ? { ...n, mesh: empty } : n))
    const { json } = await open(writeGlb({ ...model, nodes }))
    expect(json.nodes.map((n: Json) => n.name)).toEqual(['chest', 'base', 'hinge', 'lid', 'handle'])
    expect(json.nodes.map((n: Json) => n.mesh)).toEqual([undefined, undefined, undefined, 0, undefined])
    expect(json.meshes).toHaveLength(1)
  })
})

describe('writeGlb: what it refuses, in a sentence that names the place', () => {
  const model = chest()
  const withNode = (i: number, over: Partial<BuiltNode>): BuiltModel => ({ ...model, nodes: model.nodes.map((n, k) => (k === i ? { ...n, ...over } : n)) })
  const withMesh = (over: Partial<BuiltMesh>): BuiltModel => withNode(3, { mesh: { ...model.nodes[3]!.mesh!, ...over } })

  it('a model without nodes', () => {
    expect(() => writeGlb({ ...model, nodes: [] })).toThrow(/模型 chest 没有节点/)
  })

  it('a root with a parent, a second root, a parent listed after its child', () => {
    expect(() => writeGlb(withNode(0, { parent: 1 }))).toThrow(/chest.*第 0 个节点是根/)
    expect(() => writeGlb(withNode(4, { parent: null }))).toThrow(/handle.*没有父节点/)
    expect(() => writeGlb(withNode(1, { parent: 3 }))).toThrow(/base.*父节点.*排在它前面/)
  })

  it('a matrix that is not 16 finite numbers', () => {
    expect(() => writeGlb(withNode(2, { matrix: [1, 0, 0] }))).toThrow(/hinge.*矩阵/)
    expect(() => writeGlb(withNode(2, { matrix: translate(0, Number.NaN, 0) }))).toThrow(/hinge.*矩阵/)
  })

  it('a joint node without its joint', () => {
    expect(() => writeGlb(withNode(2, { joint: null }))).toThrow(/hinge.*转轴/)
  })

  it('vertex arrays that do not match, an index past the last vertex, a position that is not a number', () => {
    expect(() => writeGlb(withMesh({ normals: new Float32Array(3) }))).toThrow(/hinge\.lid.*法线/)
    expect(() => writeGlb(withMesh({ uvs: new Float32Array(2) }))).toThrow(/hinge\.lid.*UV/)
    expect(() => writeGlb(withMesh({ indices: new Uint32Array([0, 1]) }))).toThrow(/hinge\.lid.*下标/)
    expect(() => writeGlb(withMesh({ indices: new Uint32Array([0, 1, 24]) }))).toThrow(/hinge\.lid.*24.*顶点只有 24 个/)
    const positions = model.nodes[3]!.mesh!.positions.slice()
    positions[4] = Number.NaN
    expect(() => writeGlb(withMesh({ positions }))).toThrow(/hinge\.lid.*第 1 个顶点/)
  })

  it('a material or an image that is not there', () => {
    expect(() => writeGlb(withNode(3, { material: 5 }))).toThrow(/hinge\.lid.*材质.*5/)
    expect(() => writeGlb({ ...model, materials: [model.materials[0]!, { ...model.materials[1]!, colorImage: 3 }] })).toThrow(/brass.*底色贴图是第 3 张图片/)
  })

  it('a colour that is not #rrggbb, roughness or metallic outside 0 to 1', () => {
    expect(() => writeGlb({ ...model, materials: [{ ...model.materials[0]!, color: 'brown' }, model.materials[1]!] })).toThrow(/木头.*颜色.*brown/)
    expect(() => writeGlb({ ...model, materials: [{ ...model.materials[0]!, roughness: 1.2 }, model.materials[1]!] })).toThrow(/木头.*粗糙度.*1\.2/)
    expect(() => writeGlb({ ...model, materials: [{ ...model.materials[0]!, metallic: -1 }, model.materials[1]!] })).toThrow(/木头.*金属度/)
  })

  it('an image that is empty or of a type glTF cannot carry', () => {
    expect(() => writeGlb({ ...model, images: [{ ...model.images[0]!, data: new Uint8Array(0) }] })).toThrow(/textures\/brass\.png.*空/)
    expect(() => writeGlb({ ...model, images: [{ ...model.images[0]!, mime: 'image/gif' as 'image/png' }] })).toThrow(/textures\/brass\.png.*image\/gif/)
  })
})
