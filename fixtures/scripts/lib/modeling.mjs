// The modeling sample: the model sources kept with the modeling kernel (packages/modeling-kernel/fixtures/*.model.ts)
// — the stool from modeling-plugin.md, one that never finishes, one that tries to get out of the sandbox, one that
// imports a base mesh — placed under `modeling/`, read as they are; the base mesh imported.model.ts reads,
// `modeling/base.glb` (baseGlb, written byte by byte here); and a design sheet under `modeling/sheet/` (sheetFiles): a
// design object, a turnaround and an ID map with its parts list, drawn by program, each with its `.bmeta`.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { contentHash, iso, uuidv7 } from './util.mjs'

const SOURCES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/modeling-kernel/fixtures')

/**
 * `[library-relative path, bytes][]`: one per `*.model.ts` in name order, then `modeling/base.glb` (baseGlb), then
 * the design sheet (sheetFiles, each `.bmeta` before its file).
 */
export function modelingFiles() {
  return [
    ...fs.readdirSync(SOURCES)
      .filter(name => name.endsWith('.model.ts'))
      .sort()
      .map(name => [`modeling/${name}`, new Uint8Array(fs.readFileSync(path.join(SOURCES, name)))]),
    ['modeling/base.glb', baseGlb()],
    ...sheetFiles()
  ]
}

/* ───────────── the base mesh ───────────── */

/**
 * `modeling/base.glb`, the base mesh of packages/modeling-kernel/fixtures/imported.model.ts, written byte by byte (no
 * three, no build): two nodes with meshes, Body first (a 0.4 × 1 × 0.4 box standing on the ground, with a loose
 * triangle high above it in the same mesh) then Handle (a 0.05 × 0.3 × 0.05 box beside it). Normals on both; one
 * material each (a name, a base colour, roughness, metalness); no textures, skins or animations. The same bytes every
 * time.
 */
export function baseGlb() {
  /** A box of `size` around `center`: 4 vertices and 2 triangles per side, normals outward. */
  const box = (size, center) => {
    const positions = [], normals = [], indices = []
    for (let a = 0; a < 3; a++) {
      for (const s of [1, -1]) {
        const b = (a + 1) % 3, c = (a + 2) % 3, first = positions.length / 3
        const corners = s > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, 1]] : [[-1, -1], [-1, 1], [1, 1], [1, -1]]
        for (const [du, dv] of corners) {
          const p = [0, 0, 0], n = [0, 0, 0]
          p[a] = center[a] + s * size[a] / 2
          p[b] = center[b] + du * size[b] / 2
          p[c] = center[c] + dv * size[c] / 2
          n[a] = s
          positions.push(...p)
          normals.push(...n)
        }
        indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
      }
    }
    return { positions, normals, indices }
  }
  const join = (...meshes) => {
    const out = { positions: [], normals: [], indices: [] }
    for (const m of meshes) {
      const base = out.positions.length / 3
      out.positions.push(...m.positions)
      out.normals.push(...m.normals)
      out.indices.push(...m.indices.map(i => i + base))
    }
    return out
  }
  const shard = { positions: [0, 3, 0, 0.1, 3, 0, 0, 3.1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] }
  const meshes = [join(box([0.4, 1, 0.4], [0, 0.5, 0]), shard), box([0.05, 0.3, 0.05], [0.3, 0.6, 0])]

  // BIN: per mesh positions (float32), normals (float32), indices (uint16), each view 4-byte aligned.
  const chunks = [], bufferViews = [], accessors = []
  let length = 0
  const view = (bytes, target) => {
    const pad = (4 - (bytes.length % 4)) % 4
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, target })
    chunks.push(bytes, new Uint8Array(pad))
    length += bytes.length + pad
    return bufferViews.length - 1
  }
  /** '#rrggbb' as a linear RGBA base colour, 6 decimals. */
  const linear = hex => [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return Math.round((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * 1e6) / 1e6
  }).concat(1)
  const f32 = values => new Uint8Array(Float32Array.from(values).buffer)
  const range = values => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    const v = Float32Array.from(values)
    for (let i = 0; i < v.length; i++) { min[i % 3] = Math.min(min[i % 3], v[i]); max[i % 3] = Math.max(max[i % 3], v[i]) }
    return { min, max }
  }
  const gltfMeshes = meshes.map((m, i) => {
    const count = m.positions.length / 3
    accessors.push({ bufferView: view(f32(m.positions), 34962), componentType: 5126, count, type: 'VEC3', ...range(m.positions) })
    const position = accessors.length - 1
    accessors.push({ bufferView: view(f32(m.normals), 34962), componentType: 5126, count, type: 'VEC3' })
    const normal = accessors.length - 1
    accessors.push({ bufferView: view(new Uint8Array(Uint16Array.from(m.indices).buffer), 34963), componentType: 5123, count: m.indices.length, type: 'SCALAR' })
    return { primitives: [{ attributes: { POSITION: position, NORMAL: normal }, indices: accessors.length - 1, material: i, mode: 4 }] }
  })
  const json = {
    asset: { version: '2.0', generator: 'Bowerbird fixtures generator' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: [0, 1] }],
    nodes: [{ name: 'Body', mesh: 0 }, { name: 'Handle', mesh: 1 }],
    meshes: gltfMeshes,
    materials: [
      { name: 'paint', pbrMetallicRoughness: { baseColorFactor: linear('#336699'), roughnessFactor: 0.5, metallicFactor: 0 } },
      { name: 'steel', pbrMetallicRoughness: { baseColorFactor: linear('#8c8c8c'), roughnessFactor: 0.8, metallicFactor: 1 } }
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }]
  }

  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = (text.length + 3) & ~3
  const total = 12 + 8 + jsonLength + 8 + length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)          // glTF
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLength, true)
  dv.setUint32(16, 0x4e4f534a, true)         // JSON
  out.set(text, 20)
  out.fill(0x20, 20 + text.length, 20 + jsonLength)
  dv.setUint32(20 + jsonLength, length, true)
  dv.setUint32(24 + jsonLength, 0x004e4942, true) // BIN
  let at = 28 + jsonLength
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

/* ───────────── the design sheet ───────────── */

const SHEET = 'modeling/sheet'
/** When the sheet was made (fixed, so the same input gives the same bytes). */
const MADE = Date.UTC(2026, 11, 1, 9, 0, 0)
const BY = 'user:fixture'
/** The design object's target size (metres): 宽 × 高 × 深. */
const TARGET = { w: 0.6, h: 0.5, d: 0.4 }
/**
 * A chest of three boxes (metres; y up, the front facing +z): the base, the lid's board on it and a handle on the
 * board. Each its own colour on the ID map (the parts list) and on the turnaround (wood and brass).
 */
const PARTS = [
  { name: 'base', material: 'oak', id: '#D9482B', look: [138, 90, 43], min: [-0.3, 0, -0.2], max: [0.3, 0.3, 0.2] },
  { name: 'lid.board', material: 'oak', id: '#2B6FD9', look: [166, 112, 58], min: [-0.3, 0.3, -0.2], max: [0.3, 0.45, 0.2] },
  { name: 'lid.handle', material: 'brass', id: '#3FA34D', look: [201, 162, 39], min: [-0.1, 0.45, -0.05], max: [0.1, 0.5, 0.05] }
]
/** 2 × 2 cells of 384 px; 480 px a metre; light grey paper. */
const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
const CELL = 384
const PPM = 480
const PAPER = [236, 236, 236]
/** Screen right and up of each view in model axes, and the axis (and sign) that comes nearer the eye. */
const BASIS = {
  front: { right: [1, 0, 0], up: [0, 1, 0], near: [0, 0, 1] },
  side: { right: [0, 0, -1], up: [0, 1, 0], near: [1, 0, 0] },
  back: { right: [-1, 0, 0], up: [0, 1, 0], near: [0, 0, -1] },
  top: { right: [1, 0, 0], up: [0, 0, -1], near: [0, 1, 0] }
}

const dot = (v, p) => v[0] * p[0] + v[1] * p[1] + v[2] * p[2]
const span = (v, b) => { const a = dot(v, b.min), c = dot(v, b.max); return [Math.min(a, c), Math.max(a, c)] }
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

/**
 * The sheet as RGBA: in each cell the parts as flat boxes, the far ones first. The model's x = 0 is the cell's
 * middle; its ground is 0.9 of the way down (the top view: its middle on the cell's).
 */
function paint(colorOf) {
  const W = GRID.cols * CELL, H = GRID.rows * CELL
  const rgba = new Uint8Array(W * H * 4)
  for (let i = 0; i < W * H; i++) rgba.set([...PAPER, 255], i * 4)
  GRID.cells.forEach((view, k) => {
    const b = BASIS[view]
    const x0 = (k % GRID.cols) * CELL, y0 = Math.floor(k / GRID.cols) * CELL
    const cx = x0 + CELL / 2
    const all = { min: [0, 1, 2].map(i => Math.min(...PARTS.map(p => p.min[i]))), max: [0, 1, 2].map(i => Math.max(...PARTS.map(p => p.max[i]))) }
    const [ulo, uhi] = span(b.up, all)
    // the bottom of the figure: the ground, or (top view) so the figure's middle is the cell's
    const base = view === 'top' ? y0 + CELL / 2 + ((uhi - ulo) / 2) * PPM : y0 + Math.round(CELL * 0.9)
    const order = [...PARTS].sort((p, q) => span(b.near, p)[1] - span(b.near, q)[1])
    for (const p of order) {
      const [r0, r1] = span(b.right, p), [u0, u1] = span(b.up, p)
      const px0 = Math.round(cx + r0 * PPM), px1 = Math.round(cx + r1 * PPM)
      const py0 = Math.round(base - (u1 - ulo) * PPM), py1 = Math.round(base - (u0 - ulo) * PPM)
      const c = colorOf(p)
      for (let y = py0; y < py1; y++) for (let x = px0; x < px1; x++) rgba.set([...c, 255], (y * W + x) * 4)
    }
  })
  return { width: W, height: H, rgba }
}

/** RGBA as a PNG (8-bit RGBA, no filter), written in one go. */
function png({ width, height, rgba }) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1)
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]))
}

/** A `.bmeta` in the kernel's key order (packages/schema `BMETA_KEY_ORDER`), two-space indent. */
function bmeta(m) {
  const order = ['bb', 'id', 'hash', 'stage', 'tags', 'description', 'fields', 'auto', 'relations', 'review', 'versions', 'auxiliary', 'bundle', 'thumbnail', 'views', 'provenance', 'created', 'modified']
  const out = {}
  for (const k of order) if (m[k] !== undefined) out[k] = m[k]
  return new TextEncoder().encode(JSON.stringify(out, null, 2) + '\n')
}

const DESIGN_MD = `---
size: ${TARGET.w} × ${TARGET.h} × ${TARGET.d} m
---
# 小木箱

建模插件的设计稿样例：一个底箱、一块箱盖板、盖板上一个提手。四视图和 ID 图在同一个文件夹里，ID 图的部件清单写在它的自定义字段里。
`

/**
 * The design sheet under `modeling/sheet/`: the design object `chest.md` (front matter `size:`), the turnaround
 * `chest_turnaround.png` and the ID map `chest_idmap.png` (2 × 2: front, side, back, top), each with its `.bmeta`
 * written before it (so a scan never sees a picture without its grid). The pictures belong to the design object; the
 * ID map carries the parts list (`fields['bowerbird-modeling'].parts`) and a source relation to the turnaround (role
 * `turnaround`), as the blockout (`bb create bowerbird.modeling:blockout --input id-map=…`) reads them.
 * `[library-relative path, bytes][]`; the same every time.
 */
export function sheetFiles() {
  const design = new TextEncoder().encode(DESIGN_MD)
  const turnaround = png(paint(p => p.look))
  const idMap = png(paint(p => rgb(p.id)))
  const id = key => uuidv7(MADE, `modeling:sheet:${key}`)
  const ids = { design: id('chest.md'), turnaround: id('chest_turnaround.png'), idMap: id('chest_idmap.png') }
  const created = { at: iso(MADE), by: BY }
  const views = { rows: GRID.rows, cols: GRID.cols, cells: GRID.cells.slice() }
  const meta = {
    design: bmeta({ bb: 1, id: ids.design, hash: contentHash(design), stage: 'reference', created }),
    turnaround: bmeta({
      bb: 1, id: ids.turnaround, hash: contentHash(turnaround), stage: 'reference',
      relations: [{ type: 'belongs', to: ids.design }], views, created
    }),
    idMap: bmeta({
      bb: 1, id: ids.idMap, hash: contentHash(idMap), stage: 'reference',
      fields: { 'bowerbird-modeling': { parts: PARTS.map(p => ({ color: p.id, name: p.name, material: p.material })) } },
      relations: [{ type: 'belongs', to: ids.design }, { type: 'source', to: ids.turnaround, toHash: contentHash(turnaround), role: 'turnaround' }],
      views, created
    })
  }
  return [
    [`${SHEET}/chest.md.bmeta`, meta.design], [`${SHEET}/chest.md`, design],
    [`${SHEET}/chest_turnaround.png.bmeta`, meta.turnaround], [`${SHEET}/chest_turnaround.png`, turnaround],
    [`${SHEET}/chest_idmap.png.bmeta`, meta.idMap], [`${SHEET}/chest_idmap.png`, idMap]
  ]
}
