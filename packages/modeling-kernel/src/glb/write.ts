/**
 * writeGlb: a built model (contract.ts) as a glTF 2.0 binary file — the product a model source makes (ADR-121).
 *
 * - One glTF node per BuiltNode, in the same order, named by the node's own name; its matrix as given, none for the
 *   identity. One scene, whose root is nodes[0].
 * - A part with triangles: one mesh of one triangle primitive — POSITION (with min and max), NORMAL, TEXCOORD_0 and
 *   indices, 16-bit while the mesh has fewer than 65536 vertices, 32-bit from there. A part without triangles is a
 *   node without a mesh, so the names and the order stay.
 * - Materials: metallic-roughness, the colour turned from sRGB to linear (alpha 1); colour and normal maps point at
 *   the model's images, whose bytes are packed into the BIN chunk (WebP through EXT_texture_webp).
 * - Joints and anchors are marked in the node's extras under `bowerbird`.
 *
 * The same model gives the same bytes: keys are written in a fixed order, nothing depends on the time, the JSON chunk
 * is padded with spaces and the BIN chunk with zeros. ECMAScript and TextEncoder only (env.d.ts).
 */
import type { BuiltImage, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode } from '../contract.js'
import { IDENTITY } from '../contract-util.js'
import { putLittleEndian, type Numbers } from './bytes.js'

type JsonValue = string | number | boolean | JsonValue[] | JsonObject
interface JsonObject { [key: string]: JsonValue }

const GLB_MAGIC = 0x46546c67 // 'glTF'
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'
const FLOAT = 5126
const UNSIGNED_SHORT = 5123
const UNSIGNED_INT = 5125
const ARRAY_BUFFER = 34962
const ELEMENT_ARRAY_BUFFER = 34963
/** A mesh with fewer vertices than this has 16-bit indices (glTF forbids 65535 itself, the restart value). */
const SHORT_INDEX_VERTICES = 65536
const GENERATOR = 'Bowerbird modeling'
const IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp']
const EXT_WEBP = 'EXT_texture_webp'

const align4 = (n: number): number => (n + 3) & ~3

/** The BIN chunk being laid out: buffer views, each starting on a 4-byte boundary, and the arrays that fill them. */
class Binary {
  readonly views: JsonObject[] = []
  readonly pieces: Array<{ readonly at: number; readonly data: Numbers }> = []
  length = 0

  /** A buffer view over `data`; its index. */
  view(data: Numbers, target?: number): number {
    const at = align4(this.length)
    const view: JsonObject = { buffer: 0, byteOffset: at, byteLength: data.byteLength }
    if (target !== undefined) view.target = target
    this.pieces.push({ at, data })
    this.length = at + data.byteLength
    return this.views.push(view) - 1
  }
}

interface Out {
  readonly bin: Binary
  readonly accessors: JsonObject[]
  readonly meshes: JsonObject[]
}

/** Write `model` as a GLB file. Throws a sentence naming the node, part, material or image when the model is not well formed. */
export function writeGlb(model: BuiltModel): Uint8Array {
  const out: Out = { bin: new Binary(), accessors: [], meshes: [] }
  const nodes = writeNodes(model, out)
  const materials = model.materials.map(m => writeMaterial(model, m))
  const textures: JsonObject[] = []
  const images: JsonObject[] = []
  let webp = false
  model.images.forEach((img, i) => {
    checkImage(model, img)
    images.push({ bufferView: out.bin.view(img.data), mimeType: img.mime })
    if (img.mime === 'image/webp') {
      webp = true
      textures.push({ extensions: { [EXT_WEBP]: { source: i } } })
    } else textures.push({ source: i })
  })

  const gltf: JsonObject = { asset: { version: '2.0', generator: GENERATOR } }
  if (webp) {
    gltf.extensionsUsed = [EXT_WEBP]
    gltf.extensionsRequired = [EXT_WEBP]
  }
  gltf.scene = 0
  gltf.scenes = [{ nodes: [0] }]
  gltf.nodes = nodes
  if (out.meshes.length) gltf.meshes = out.meshes
  if (materials.length) gltf.materials = materials
  if (textures.length) gltf.textures = textures
  if (images.length) gltf.images = images
  if (out.accessors.length) gltf.accessors = out.accessors
  if (out.bin.views.length) gltf.bufferViews = out.bin.views
  if (out.bin.length) gltf.buffers = [{ byteLength: out.bin.length }]
  return container(new TextEncoder().encode(JSON.stringify(gltf)), out.bin)
}

/* ───────────── container ───────────── */

function container(json: Uint8Array, bin: Binary): Uint8Array {
  const jsonLength = align4(json.length)
  const binLength = align4(bin.length)
  const total = 12 + 8 + jsonLength + (bin.length > 0 ? 8 + binLength : 0)
  const bytes = new Uint8Array(total) // zero-filled: the BIN padding and the gaps between views
  const dv = new DataView(bytes.buffer)
  dv.setUint32(0, GLB_MAGIC, true)
  dv.setUint32(4, GLB_VERSION, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLength, true)
  dv.setUint32(16, CHUNK_JSON, true)
  bytes.set(json, 20)
  bytes.fill(0x20, 20 + json.length, 20 + jsonLength)
  if (bin.length > 0) {
    const at = 20 + jsonLength
    dv.setUint32(at, binLength, true)
    dv.setUint32(at + 4, CHUNK_BIN, true)
    for (const p of bin.pieces) putLittleEndian(bytes, at + 8 + p.at, p.data)
  }
  return bytes
}

/* ───────────── nodes ───────────── */

function writeNodes(model: BuiltModel, out: Out): JsonObject[] {
  const all = model.nodes
  if (all.length === 0) throw new Error(`模型 ${model.name} 没有节点：第 0 个节点是根，至少要有它`)
  const children: number[][] = all.map(() => [])
  all.forEach((n, i) => {
    if (i === 0) {
      if (n.parent !== null) throw new Error(`模型 ${model.name} 的第 0 个节点是根，不能有父节点：节点 ${n.path} 的父节点是第 ${n.parent} 个`)
      return
    }
    if (n.parent === null) throw new Error(`模型 ${model.name} 的节点 ${n.path} 没有父节点：只有第 0 个节点是根，其余的都要挂在它下面`)
    if (!Number.isInteger(n.parent) || n.parent < 0 || n.parent >= i) {
      throw new Error(`模型 ${model.name} 的节点 ${n.path}（第 ${i} 个）的父节点是第 ${n.parent} 个：父节点要排在它前面`)
    }
    children[n.parent]!.push(i)
  })
  return all.map((n, i) => writeNode(model, n, children[i]!, out))
}

function writeNode(model: BuiltModel, n: BuiltNode, children: number[], out: Out): JsonObject {
  const node: JsonObject = { name: n.name }
  if (children.length) node.children = children
  if (n.matrix.length !== 16 || !n.matrix.every(Number.isFinite)) {
    throw new Error(`模型 ${model.name} 的节点 ${n.path} 的矩阵要是 16 个有限的数，现在是 [${n.matrix.join(', ')}]`)
  }
  if (!n.matrix.every((v, k) => v === IDENTITY[k])) node.matrix = [...n.matrix]
  if (n.kind === 'part') {
    if (n.material !== null && !(Number.isInteger(n.material) && n.material >= 0 && n.material < model.materials.length)) {
      throw new Error(`模型 ${model.name} 的部件 ${n.path} 用的材质是第 ${n.material} 个，可模型只有 ${model.materials.length} 个材质`)
    }
    const mesh = n.mesh ? writeMesh(model, n.path, n.mesh, n.material, out) : null
    if (mesh !== null) node.mesh = mesh
  } else if (n.kind === 'joint') {
    const j = n.joint
    if (!j) throw new Error(`模型 ${model.name} 的节点 ${n.path} 是转轴，却没有转轴的类型、轴向和范围`)
    if (![...j.axis, ...j.range].every(Number.isFinite)) {
      throw new Error(`模型 ${model.name} 的转轴 ${n.path} 的轴向和范围要是有限的数，现在轴向是 [${j.axis.join(', ')}]，范围是 [${j.range.join(', ')}]`)
    }
    node.extras = { bowerbird: { joint: { kind: j.kind, axis: [...j.axis], range: [...j.range] } } }
  } else if (n.kind === 'anchor') {
    node.extras = { bowerbird: { anchor: true } }
  }
  return node
}

/* ───────────── meshes ───────────── */

/** The part's mesh as glTF mesh; its index, or null when it has no triangles. */
function writeMesh(model: BuiltModel, path: string, mesh: BuiltMesh, material: number | null, out: Out): number | null {
  const where = `模型 ${model.name} 的部件 ${path}`
  const pos = mesh.positions
  if (pos.length % 3 !== 0) throw new Error(`${where} 的顶点坐标有 ${pos.length} 个数，不是 3 的倍数：每个顶点 3 个数`)
  const count = pos.length / 3
  if (mesh.normals.length !== count * 3) throw new Error(`${where} 的法线有 ${mesh.normals.length} 个数，应该是顶点数 × 3 = ${count * 3} 个`)
  if (mesh.uvs.length !== count * 2) throw new Error(`${where} 的 UV 有 ${mesh.uvs.length} 个数，应该是顶点数 × 2 = ${count * 2} 个`)
  const idx = mesh.indices
  if (idx.length % 3 !== 0) throw new Error(`${where} 的下标有 ${idx.length} 个，不是 3 的倍数：每个三角形 3 个下标`)
  if (idx.length === 0) return null
  for (let i = 0; i < idx.length; i++) {
    if (idx[i]! >= count) throw new Error(`${where} 的下标里第 ${i} 个是 ${idx[i]}，可顶点只有 ${count} 个（下标从 0 到 ${count - 1}）`)
  }

  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const x = pos[i + k]!
      if (!Number.isFinite(x)) throw new Error(`${where} 的第 ${i / 3} 个顶点的坐标不是有限的数（${x}）`)
      if (x < min[k]!) min[k] = x
      if (x > max[k]!) max[k] = x
    }
  }

  const { bin, accessors } = out
  /** An accessor over a new buffer view of `data`; its index. Called in the order the views are laid out. */
  const accessor = (data: Numbers, target: number, componentType: number, n: number, type: string, bounds?: { min: number[]; max: number[] }): number => {
    const a: JsonObject = { bufferView: bin.view(data, target), componentType, count: n, type }
    if (bounds) {
      a.min = bounds.min
      a.max = bounds.max
    }
    return accessors.push(a) - 1
  }
  const short = count < SHORT_INDEX_VERTICES
  const primitive: JsonObject = {
    attributes: {
      POSITION: accessor(pos, ARRAY_BUFFER, FLOAT, count, 'VEC3', { min, max }),
      NORMAL: accessor(mesh.normals, ARRAY_BUFFER, FLOAT, count, 'VEC3'),
      TEXCOORD_0: accessor(mesh.uvs, ARRAY_BUFFER, FLOAT, count, 'VEC2')
    },
    indices: accessor(short ? new Uint16Array(idx) : idx, ELEMENT_ARRAY_BUFFER, short ? UNSIGNED_SHORT : UNSIGNED_INT, idx.length, 'SCALAR')
  }
  if (material !== null) primitive.material = material
  return out.meshes.push({ primitives: [primitive] }) - 1
}

/* ───────────── materials and images ───────────── */

/** An 8-bit sRGB channel as linear, rounded to 6 decimals so that every engine's Math.pow writes the same digits. */
function srgbToLinear(c8: number): number {
  const c = c8 / 255
  const v = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  return Math.round(v * 1e6) / 1e6
}

function writeMaterial(model: BuiltModel, m: BuiltMaterial): JsonObject {
  const where = `模型 ${model.name} 的材质 ${m.name}`
  const hex = /^#([0-9a-f]{6})$/i.exec(m.color)
  if (!hex) throw new Error(`${where} 的颜色是 ${m.color}，要写成 #rrggbb`)
  const rgb = parseInt(hex[1]!, 16)
  for (const [label, v] of [['粗糙度', m.roughness], ['金属度', m.metallic]] as const) {
    if (!(v >= 0 && v <= 1)) throw new Error(`${where} 的${label}是 ${v}，要在 0 到 1 之间`)
  }
  const texture = (image: number, label: string): JsonObject => {
    if (!(Number.isInteger(image) && image >= 0 && image < model.images.length)) {
      throw new Error(`${where} 的${label}是第 ${image} 张图片，可模型只有 ${model.images.length} 张图片`)
    }
    return { index: image } // textures and images share indices: texture i shows image i
  }
  const pbr: JsonObject = { baseColorFactor: [srgbToLinear((rgb >> 16) & 255), srgbToLinear((rgb >> 8) & 255), srgbToLinear(rgb & 255), 1] }
  if (m.colorImage !== null) pbr.baseColorTexture = texture(m.colorImage, '底色贴图')
  pbr.metallicFactor = m.metallic
  pbr.roughnessFactor = m.roughness
  const out: JsonObject = { name: m.name, pbrMetallicRoughness: pbr }
  if (m.normalImage !== null) out.normalTexture = texture(m.normalImage, '法线贴图')
  return out
}

function checkImage(model: BuiltModel, img: BuiltImage): void {
  if (!IMAGE_MIMES.includes(img.mime)) {
    throw new Error(`模型 ${model.name} 的图片 ${img.path} 的类型是 ${img.mime}，GLB 里只能放 ${IMAGE_MIMES.join('、')}`)
  }
  if (img.data.length === 0) throw new Error(`模型 ${model.name} 的图片 ${img.path} 是空的，没有字节可写`)
}
