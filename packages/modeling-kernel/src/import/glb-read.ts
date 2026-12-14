/**
 * readGlb: a GLB file (glTF 2.0 binary) read into what importGlb needs (plan 2026-12-13 card M1, modeling-plugin.md
 * 「导入底模」): the scene's node tree, each node's triangles (positions, normals, UVs, indices) and the materials they
 * use (name, base colour, roughness, metallic, the bytes of the colour map and the normal map). Nothing else is read —
 * no cameras, lights or morph targets; skins and animations are only noticed (`hadSkin`, `hadAnimation`), the meshes
 * are read as they are.
 *
 * - The JSON chunk and the BIN chunk. A buffer or an image given as a `data:` URL is decoded; a buffer kept in another
 *   file is refused, since the sandbox reads no files (IMPORT-001).
 * - A texture whose image cannot come along — kept in another file, or not PNG, JPEG or WebP — is left out: the
 *   material keeps its colour, roughness and metallic without that map, and the image is listed in `lostImages`
 *   for importGlb to warn about (ADR-130). A `data:` URL that cannot be decoded, or an image with neither a
 *   `bufferView` nor a `uri`, is still refused.
 * - Accessors of every component type (normalised integers too, as KHR_mesh_quantization writes them), with a byte
 *   stride (a multiple of 4, no shorter than an element, as glTF 2.0 asks), sparse ones on top of their base. Every
 *   count is checked against the bytes behind it before anything is allocated, so a count written as a billion is
 *   refused, not allocated.
 * - Each node has at most one parent (glTF 2.0); a node reached a second time is refused, not read again.
 * - Triangle strips and fans become triangles (in the order glTF 2.0 gives); points and lines are no surface and are
 *   left out.
 * - Draco and meshopt compression are refused with the plan's sentence (IMPORT-002).
 * - The base colour goes from linear back to sRGB `#rrggbb` — the inverse of glb/write.ts.
 * - Anything malformed is refused with a sentence saying what (IMPORT-001); nothing is guessed.
 *
 * The same bytes give the same result: ECMAScript, TextDecoder and the kernel's own sqrt, exp and log (core/math.ts).
 */
import type { BuiltImage } from '../contract.js'
import { ModelingError } from '../core/error.js'
import { exp, log, sqrt } from '../core/math.js'
import { imageMime } from '../run/to-built.js'

/** An image of the GLB: its index in the file's `images`, its type and a copy of its bytes. */
export interface ImportedImage {
  readonly index: number
  readonly mime: BuiltImage['mime']
  readonly data: Uint8Array
}

export interface ImportedMaterial {
  readonly index: number                  // 在 GLB 的 materials 里的下标
  readonly name: string | null            // 没写或是空白的为 null
  readonly color: string                  // '#rrggbb'：baseColorFactor 从线性换回 sRGB
  readonly roughness: number              // 0..1，没写为 glTF 的默认值 1
  readonly metallic: number               // 0..1，没写为 glTF 的默认值 1
  readonly colorImage: ImportedImage | null
  readonly normalImage: ImportedImage | null
}

export interface ImportedPrimitive {
  readonly positions: Float32Array        // 每个顶点 3 个数，节点自己的空间
  readonly normals: Float32Array | null   // 每个顶点 3 个数；文件里没写为 null
  readonly uvs: Float32Array | null       // TEXCOORD_0，每个顶点 2 个数；没写为 null
  readonly indices: Uint32Array           // 每个三角形 3 个下标（条带、扇形已拆开；文件里没有下标的按顶点的先后）
  readonly material: number | null        // ImportedScene.materials 的下标
}

export interface ImportedNode {
  readonly name: string | null
  readonly parent: number | null          // nodes 的下标；父节点排在前面
  readonly matrix: readonly number[]      // 16 个数，列主序，相对父节点
  readonly primitives: readonly ImportedPrimitive[]   // 没有网格、或网格里没有三角形时为空
}

/** An image a material wanted but that cannot come along: kept in the file `uri`, or (`uri` null) not PNG, JPEG or WebP. */
export interface LostImage {
  readonly index: number                  // 在 GLB 的 images 里的下标
  readonly uri: string | null             // 图片在 GLB 外面时是它写的 uri；图片类型不认时为 null
}

export interface ImportedScene {
  readonly nodes: readonly ImportedNode[] // 场景里的节点，先序：父节点在前，子节点按文件里的先后
  readonly materials: readonly ImportedMaterial[]     // 图元用到的材质，按第一次用到的先后
  readonly hadSkin: boolean
  readonly hadAnimation: boolean
  readonly lostImages: readonly LostImage[]           // 材质要用、却带不过来的图片，按第一次遇到的先后，每张一次
}

type Json = { readonly [key: string]: unknown }

const GLB_MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'
/** Extensions that compress geometry; the kernel does not decode them. */
const COMPRESSION: readonly string[] = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression']
const REEXPORT = '用建模软件重新导出成 GLB（glTF 2.0 二进制）再导入'

function fail(problem: string, fix = REEXPORT): never {
  throw new ModelingError({ code: 'IMPORT-001', problem, fix })
}

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function list(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : []
}

function indexOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined
}

const align4 = (n: number): number => (n + 3) & ~3

/** Read `bytes` as a GLB. Throws ModelingError (IMPORT-001, IMPORT-002) with a sentence saying what is wrong. */
export function readGlb(bytes: Uint8Array): ImportedScene {
  const { json, bin } = container(bytes)
  const version = isObj(json.asset) ? json.asset.version : undefined
  if (typeof version === 'string' && !/^2\./.test(version)) fail(`底模是 glTF ${version}，只认 glTF 2.0`)
  const packed = compression(json)
  if (packed.length > 0) {
    throw new ModelingError({
      code: 'IMPORT-002',
      problem: `底模用了压缩（${packed.join('、')}），先用别的工具解开再导入`,
      fix: '解开以后另存成不压缩的 GLB，替换资产库里的这个文件'
    })
  }
  return new Reader(json, bin).scene()
}

/* ───────────── container ───────────── */

function container(bytes: Uint8Array): { json: Json; bin: Uint8Array | null } {
  const notGlb = (why: string): never => fail(`底模不是 GLB 文件（${why}）`, '导出成 GLB（glTF 2.0 二进制）再导入；.gltf 和它旁边的文件要先打包成一个 GLB')
  if (bytes.length < 12) notGlb(`只有 ${bytes.length} 个字节`)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== GLB_MAGIC) notGlb('开头不是 glTF 二进制的标记')
  const version = dv.getUint32(4, true)
  if (version !== 2) fail(`底模是第 ${version} 版的 GLB，只认第 2 版（glTF 2.0）`)
  const length = dv.getUint32(8, true)
  if (length > bytes.length) fail(`底模的文件不完整：文件头写着 ${length} 个字节，实际只有 ${bytes.length} 个`, '重新拷一份完整的文件，或重新导出')
  let json: Json | null = null
  let bin: Uint8Array | null = null
  let at = 12
  while (at + 8 <= length) {
    const size = dv.getUint32(at, true)
    const type = dv.getUint32(at + 4, true)
    const start = at + 8
    if (start + size > length) fail(`底模的文件不完整：从第 ${at} 个字节起的那一块超出了文件的结尾`, '重新拷一份完整的文件，或重新导出')
    if (type === CHUNK_JSON && json === null) json = parseJson(bytes.subarray(start, start + size))
    else if (type === CHUNK_BIN && bin === null) bin = bytes.subarray(start, start + size)
    at = start + align4(size)
  }
  if (json === null) fail('底模里没有 JSON 块')
  return { json, bin }
}

function parseJson(bytes: Uint8Array): Json {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/\0+$/, ''))
  } catch {
    fail('底模的 JSON 块读不出来（不是合法的 JSON）')
  }
  if (!isObj(value)) fail('底模的 JSON 块不是一个对象')
  return value
}

/** The compression extensions the file uses, in a fixed order. */
function compression(json: Json): string[] {
  const found = new Set<string>()
  const noteName = (k: unknown): void => { if (typeof k === 'string' && COMPRESSION.includes(k)) found.add(k) }
  const noteIn = (exts: unknown): void => { if (isObj(exts)) Object.keys(exts).forEach(noteName) }
  list(json.extensionsUsed).forEach(noteName)
  list(json.extensionsRequired).forEach(noteName)
  for (const m of list(json.meshes)) if (isObj(m)) for (const p of list(m.primitives)) if (isObj(p)) noteIn(p.extensions)
  for (const v of list(json.bufferViews)) if (isObj(v)) noteIn(v.extensions)
  return COMPRESSION.filter(c => found.has(c))
}

/* ───────────── base64 (data: URLs) ───────────── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_VALUE: Int8Array = (() => {
  const t = new Int8Array(128).fill(-1)
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i
  t['-'.charCodeAt(0)] = 62 // base64url
  t['_'.charCodeAt(0)] = 63
  return t
})()

/** The bytes of a base64 `data:` URL; null when it is not one. */
function dataUrl(uri: string): Uint8Array | null {
  const comma = uri.indexOf(',')
  if (!uri.startsWith('data:') || comma < 0 || !/;base64$/i.test(uri.slice(0, comma))) return null
  const text = uri.slice(comma + 1)
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let acc = 0
  let bits = 0
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 61 /* = */) break
    if (c === 32 || c === 10 || c === 13 || c === 9) continue
    const v = c < 128 ? B64_VALUE[c]! : -1
    if (v < 0) return null
    acc = ((acc << 6) | v) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[n++] = (acc >> bits) & 0xff
    }
  }
  return out.slice(0, n)
}

/* ───────────── accessors ───────────── */

interface Component {
  readonly size: number
  readonly get: (dv: DataView, at: number) => number
  /** The divisor of a normalised integer; 0 for floats and 32-bit integers (never normalised). */
  readonly norm: number
}

const COMPONENTS: Readonly<Record<number, Component>> = {
  5120: { size: 1, get: (dv, at) => dv.getInt8(at), norm: 127 },
  5121: { size: 1, get: (dv, at) => dv.getUint8(at), norm: 255 },
  5122: { size: 2, get: (dv, at) => dv.getInt16(at, true), norm: 32767 },
  5123: { size: 2, get: (dv, at) => dv.getUint16(at, true), norm: 65535 },
  5125: { size: 4, get: (dv, at) => dv.getUint32(at, true), norm: 0 },
  5126: { size: 4, get: (dv, at) => dv.getFloat32(at, true), norm: 0 }
}

/** Unsigned integer component types an index can use. */
const INDEX_TYPES: readonly number[] = [5121, 5123, 5125]

const WIDTH: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
const TYPE_OF_WIDTH: Readonly<Record<number, string>> = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3' }

interface View {
  readonly bytes: Uint8Array
  readonly stride: number | undefined
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/* ───────────── colours, matrices ───────────── */

/** A linear channel (0..1) as an 8-bit sRGB value: the inverse of glb/write.ts's srgbToLinear. */
function linearToSrgb8(v: number): number {
  const x = Math.min(1, Math.max(0, v))
  const c = x <= 0.0031308 ? x * 12.92 : 1.055 * exp(log(x) / 2.4) - 0.055
  return Math.min(255, Math.max(0, Math.round(c * 255)))
}

function finiteList(v: unknown, n: number): number[] | null {
  return Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null
}

/** The node's own matrix: `matrix` as written, or translation · rotation · scale; column-major. */
function nodeMatrix(n: Json, what: string): number[] {
  if (n.matrix !== undefined) {
    const m = finiteList(n.matrix, 16)
    if (m === null) fail(`底模的${what}的 matrix 不是 16 个有限的数`)
    return [...m]
  }
  const pick = (key: string, len: number, fallback: number[]): number[] => {
    if (n[key] === undefined) return fallback
    const v = finiteList(n[key], len)
    if (v === null) fail(`底模的${what}的 ${key} 不是 ${len} 个有限的数`)
    return v
  }
  const t = pick('translation', 3, [0, 0, 0])
  const [qx, qy, qz, qw] = pick('rotation', 4, [0, 0, 0, 1]) as [number, number, number, number]
  const s = pick('scale', 3, [1, 1, 1])
  const len = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
  if (!(len > 0)) fail(`底模的${what}的 rotation 是长度为 0 的四元数`)
  const x = qx / len, y = qy / len, z = qz / len, w = qw / len
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)
  ]
  return [
    r[0]! * s[0]!, r[1]! * s[0]!, r[2]! * s[0]!, 0,
    r[3]! * s[1]!, r[4]! * s[1]!, r[5]! * s[1]!, 0,
    r[6]! * s[2]!, r[7]! * s[2]!, r[8]! * s[2]!, 0,
    t[0]!, t[1]!, t[2]!, 1
  ]
}

/* ───────────── the reader ───────────── */

class Reader {
  private readonly buffers = new Map<number, Uint8Array>()
  private readonly meshes = new Map<number, readonly ImportedPrimitive[]>()
  private readonly images = new Map<number, ImportedImage | LostImage>()
  private readonly lost: LostImage[] = []
  private readonly materialSlot = new Map<number, number>()
  private readonly materials: ImportedMaterial[] = []

  constructor(private readonly json: Json, private readonly bin: Uint8Array | null) {}

  /** json[key][i], which must be an object. */
  private item(key: string, i: unknown, from: string): Json {
    const k = indexOf(i)
    const arr = this.json[key]
    const v = k === undefined || !Array.isArray(arr) ? undefined : arr[k]
    if (!isObj(v)) fail(`底模的${from}指向第 ${String(i)} 个 ${key}，可是没有这一项`)
    return v
  }

  scene(): ImportedScene {
    const nodes: ImportedNode[] = []
    const all = list(this.json.nodes)
    const visiting = new Set<number>()
    // every node placed so far: a node met again is under a second parent, and reading it again would multiply it
    const placed = new Set<number>()
    const visit = (i: unknown, parent: number | null, from: string): void => {
      const n = this.item('nodes', i, from)
      const k = i as number
      if (visiting.has(k)) fail(`底模的节点树里有环：第 ${k} 个节点是它自己的祖先`)
      if (placed.has(k)) fail(`底模的第 ${k} 个节点挂在不止一个父节点下`)
      visiting.add(k)
      placed.add(k)
      const what = `第 ${k} 个节点`
      const me = nodes.length
      nodes.push({
        name: typeof n.name === 'string' ? n.name : null,
        parent,
        matrix: Object.freeze(nodeMatrix(n, what)),
        primitives: n.mesh === undefined ? [] : this.mesh(n.mesh, what)
      })
      for (const c of list(n.children)) visit(c, me, `${what}的子节点`)
      visiting.delete(k)
    }
    for (const r of this.roots(all)) visit(r, null, '场景')
    const skinned = list(this.json.skins).length > 0 || all.some(n => isObj(n) && n.skin !== undefined)
    return Object.freeze({
      nodes: Object.freeze(nodes.map(n => Object.freeze(n))),
      materials: Object.freeze([...this.materials]),
      hadSkin: skinned,
      hadAnimation: list(this.json.animations).length > 0,
      lostImages: Object.freeze([...this.lost])
    })
  }

  /** The scene's root nodes: those of `scene` (or the first scene); with no scenes, every node that is no one's child. */
  private roots(all: readonly unknown[]): readonly unknown[] {
    const scenes = list(this.json.scenes)
    if (scenes.length > 0) {
      const s = this.item('scenes', this.json.scene ?? 0, 'scene')
      return list(s.nodes)
    }
    const children = new Set<unknown>()
    for (const n of all) if (isObj(n)) for (const c of list(n.children)) children.add(c)
    return all.map((_, i) => i).filter(i => !children.has(i))
  }

  private mesh(i: unknown, from: string): readonly ImportedPrimitive[] {
    const k = indexOf(i)
    const known = k === undefined ? undefined : this.meshes.get(k)
    if (known !== undefined) return known
    const m = this.item('meshes', i, `${from}的网格`)
    const out: ImportedPrimitive[] = []
    list(m.primitives).forEach((p, j) => {
      if (!isObj(p)) fail(`底模的第 ${k} 个网格的第 ${j} 个图元不是一个对象`)
      const prim = this.primitive(p, `第 ${k} 个网格的第 ${j} 个图元`)
      if (prim !== null) out.push(prim)
    })
    const frozen = Object.freeze(out)
    this.meshes.set(k!, frozen)
    return frozen
  }

  /** One primitive as triangles; null for points and lines, and for a primitive without positions. */
  private primitive(p: Json, what: string): ImportedPrimitive | null {
    const mode = p.mode ?? 4
    if (mode === 0 || mode === 1 || mode === 2 || mode === 3) return null
    if (mode !== 4 && mode !== 5 && mode !== 6) fail(`底模的${what}的 mode 是 ${String(mode)}，不认识`)
    const attrs = isObj(p.attributes) ? p.attributes : {}
    if (attrs.POSITION === undefined) return null
    const pos = this.accessor(attrs.POSITION, `${what}的位置（POSITION）`, 3, 'float')
    const count = pos.length / 3
    const other = (key: string, label: string, width: number): Float32Array | null => {
      if (attrs[key] === undefined) return null
      const v = this.accessor(attrs[key], `${what}的${label}（${key}）`, width, 'float', count)
      if (v.length / width !== count) fail(`底模的${what}的${label}有 ${v.length / width} 个，位置有 ${count} 个，个数不同`)
      return Float32Array.from(v)
    }
    const normals = other('NORMAL', '法线', 3)
    const uvs = other('TEXCOORD_0', 'UV', 2)
    let order: ArrayLike<number>
    if (p.indices === undefined) order = Array.from({ length: count }, (_, i) => i)
    else {
      order = this.accessor(p.indices, `${what}的下标`, 1, 'index', count)
      for (let i = 0; i < order.length; i++) {
        if (order[i]! >= count) fail(`底模的${what}的第 ${i} 个下标是 ${order[i]}，越界：顶点只有 ${count} 个`)
      }
    }
    const indices: number[] = []
    if (mode === 4) for (let i = 0; i + 2 < order.length; i += 3) indices.push(order[i]!, order[i + 1]!, order[i + 2]!)
    else if (mode === 5) {
      for (let i = 0; i + 2 < order.length; i++) {
        if (i % 2 === 0) indices.push(order[i]!, order[i + 1]!, order[i + 2]!)
        else indices.push(order[i]!, order[i + 2]!, order[i + 1]!)
      }
    } else for (let i = 1; i + 1 < order.length; i++) indices.push(order[i]!, order[i + 1]!, order[0]!)
    let material: number | null = null
    if (p.material !== undefined) material = this.materialIndex(p.material, what)
    return Object.freeze({ positions: Float32Array.from(pos), normals, uvs, indices: Uint32Array.from(indices), material })
  }

  /**
   * An accessor's values, `width` per element, as numbers: normalised integers divided out, sparse values put on top.
   * `kind` 'index' asks for unsigned integers that are not normalised. The count is checked before anything is
   * allocated: against the buffer view, or with none against `most` (the primitive's vertices; for the positions
   * themselves, what their sparse part writes).
   */
  private accessor(i: unknown, what: string, width: number, kind: 'float' | 'index', most?: number): Float64Array {
    const a = this.item('accessors', i, what)
    const named = `${what}（第 ${String(i)} 个 accessor）`
    if (WIDTH[String(a.type)] !== width) fail(`底模的${what}应当是 ${TYPE_OF_WIDTH[width]}，实际是 ${String(a.type)}`)
    const comp = COMPONENTS[Number(a.componentType)]
    if (comp === undefined) fail(`底模的${what}的数字类型 ${String(a.componentType)} 不认识`)
    if (kind === 'index' && (!INDEX_TYPES.includes(Number(a.componentType)) || a.normalized === true)) {
      fail(`底模的${what}不是无符号整数（数字类型 ${String(a.componentType)}）`)
    }
    const count = indexOf(a.count)
    if (count === undefined) fail(`底模的${named}的个数（count）不是不小于 0 的整数`)
    const scale = a.normalized === true && comp.norm > 0 ? comp.norm : 0
    const value = scale > 0 ? (v: number): number => Math.max(v / scale, -1) : (v: number): number => v
    const elem = comp.size * width
    let dense: { bytes: Uint8Array; stride: number; offset: number } | null = null
    if (a.bufferView !== undefined) {
      const view = this.view(a.bufferView, what)
      const stride = view.stride ?? elem
      if (stride < elem) fail(`底模的${named}一个元素有 ${elem} 个字节，比它的缓冲区视图的 byteStride（${stride}）还长`)
      const offset = a.byteOffset === undefined ? 0 : indexOf(a.byteOffset)
      if (offset === undefined) fail(`底模的${what}的 byteOffset 不是不小于 0 的整数`)
      if (count > 0 && offset + stride * (count - 1) + elem > view.bytes.length) {
        const fits = view.bytes.length < offset + elem ? 0 : Math.floor((view.bytes.length - offset - elem) / stride) + 1
        fail(`底模的${named}越界：个数（count）写的是 ${count}，它的缓冲区视图只有 ${view.bytes.length} 个字节，放得下 ${fits} 个`)
      }
      dense = { bytes: view.bytes, stride, offset }
    }
    const sparse = a.sparse === undefined ? null : this.sparse(a.sparse, width, comp, what)
    if (dense === null && count > (most ?? sparse?.count ?? 0)) {
      const bound = most !== undefined ? `这个图元的顶点只有 ${most} 个` : sparse !== null ? `sparse 里只写了 ${sparse.count} 个` : '也没有 sparse，一个值都不在文件里'
      fail(`底模的${named}没有缓冲区视图，个数（count）写的是 ${count}：${bound}`)
    }
    const out = new Float64Array(count * width)
    if (dense !== null) {
      const dv = viewOf(dense.bytes)
      for (let e = 0; e < count; e++) {
        const at = dense.offset + e * dense.stride
        for (let k = 0; k < width; k++) out[e * width + k] = value(comp.get(dv, at + k * comp.size))
      }
    }
    if (sparse !== null) sparse.put(out, count, value)
    for (let k = 0; k < out.length; k++) if (!Number.isFinite(out[k]!)) fail(`底模的${what}里有不是有限数的值`)
    return out
  }

  /** An accessor's sparse part, checked against its buffer views (nothing allocated); `put` lays its values over `out`. */
  private sparse(s: unknown, width: number, comp: Component, what: string): { count: number; put(out: Float64Array, count: number, value: (v: number) => number): void } {
    if (!isObj(s) || !isObj(s.indices) || !isObj(s.values)) fail(`底模的${what}的 sparse 写得不全`)
    const n = indexOf(s.count)
    if (n === undefined) fail(`底模的${what}的 sparse.count 不是不小于 0 的整数`)
    const ic = COMPONENTS[Number(s.indices.componentType)]
    if (ic === undefined || !INDEX_TYPES.includes(Number(s.indices.componentType))) fail(`底模的${what}的 sparse 下标不是无符号整数`)
    const iv = this.view(s.indices.bufferView, `${what}的 sparse 下标`)
    const vv = this.view(s.values.bufferView, `${what}的 sparse 值`)
    const io = indexOf(s.indices.byteOffset ?? 0)
    const vo = indexOf(s.values.byteOffset ?? 0)
    if (io === undefined || vo === undefined || io + n * ic.size > iv.bytes.length || vo + n * comp.size * width > vv.bytes.length) {
      fail(`底模的${what}的 sparse 越界`)
    }
    const idv = viewOf(iv.bytes)
    const vdv = viewOf(vv.bytes)
    const put = (out: Float64Array, count: number, value: (v: number) => number): void => {
      for (let j = 0; j < n; j++) {
        const target = ic.get(idv, io + j * ic.size)
        if (target >= count) fail(`底模的${what}的 sparse 下标 ${target} 越界：只有 ${count} 个元素`)
        for (let k = 0; k < width; k++) out[target * width + k] = value(comp.get(vdv, vo + (j * width + k) * comp.size))
      }
    }
    return { count: n, put }
  }

  private view(i: unknown, what: string): View {
    const v = this.item('bufferViews', i, what)
    const buffer = this.buffer(v.buffer, what)
    const offset = v.byteOffset === undefined ? 0 : indexOf(v.byteOffset)
    const length = indexOf(v.byteLength)
    if (offset === undefined || length === undefined || offset + length > buffer.length) {
      fail(`底模的第 ${String(i)} 个缓冲区视图越界：超出了它的缓冲区（${buffer.length} 个字节）`)
    }
    const stride = v.byteStride === undefined ? undefined : indexOf(v.byteStride)
    if (v.byteStride !== undefined && (stride === undefined || stride === 0 || stride % 4 !== 0)) {
      fail(`底模的第 ${String(i)} 个缓冲区视图的 byteStride 是 ${String(v.byteStride)}，不是 4 的正整数倍`)
    }
    return { bytes: buffer.subarray(offset, offset + length), stride }
  }

  private buffer(i: unknown, what: string): Uint8Array {
    const k = indexOf(i)
    const known = k === undefined ? undefined : this.buffers.get(k)
    if (known !== undefined) return known
    const b = this.item('buffers', i, what)
    let bytes: Uint8Array
    if (b.uri === undefined) {
      if (k !== 0 || this.bin === null) fail(`底模的第 ${String(i)} 个缓冲区没有数据（GLB 里只有第 0 个缓冲区放在 BIN 块里）`)
      bytes = this.bin
    } else {
      const uri = String(b.uri)
      const decoded = uri.startsWith('data:') ? dataUrl(uri) : null
      if (decoded === null) {
        fail(
          uri.startsWith('data:') ? `底模的第 ${String(i)} 个缓冲区的 data: 地址读不出来` : `底模的第 ${String(i)} 个缓冲区引用了外部文件 ${uri}`,
          '导出时选 GLB（把所有数据打包进一个文件）再导入'
        )
      }
      bytes = decoded
    }
    const declared = indexOf(b.byteLength)
    if (declared !== undefined && bytes.length < declared) {
      fail(`底模的第 ${String(i)} 个缓冲区不完整：应有 ${declared} 个字节，只有 ${bytes.length} 个`, '重新拷一份完整的文件，或重新导出')
    }
    this.buffers.set(k!, bytes)
    return bytes
  }

  /* ───────────── materials and images ───────────── */

  private materialIndex(i: unknown, from: string): number {
    const k = indexOf(i)
    const known = k === undefined ? undefined : this.materialSlot.get(k)
    if (known !== undefined) return known
    const m = this.item('materials', i, `${from}的材质`)
    const what = `第 ${k} 个材质`
    const pbr: Json = isObj(m.pbrMetallicRoughness) ? m.pbrMetallicRoughness : {}
    const factor = finiteList(pbr.baseColorFactor, 4) ?? [1, 1, 1, 1]
    const color = '#' + [0, 1, 2].map(c => linearToSrgb8(factor[c]!).toString(16).padStart(2, '0')).join('')
    const unit = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1)
    const map = (t: unknown, label: string): ImportedImage | null => (isObj(t) ? this.texture(t.index, `${what}的${label}`) : null)
    const material: ImportedMaterial = Object.freeze({
      index: k!,
      name: typeof m.name === 'string' && m.name.trim() !== '' ? m.name : null,
      color,
      roughness: unit(pbr.roughnessFactor),
      metallic: unit(pbr.metallicFactor),
      colorImage: map(pbr.baseColorTexture, '底色贴图'),
      normalImage: map(m.normalTexture, '法线贴图')
    })
    this.materials.push(material)
    this.materialSlot.set(k!, this.materials.length - 1)
    return this.materials.length - 1
  }

  /**
   * The texture's image: its WebP source (EXT_texture_webp), its own source, a KTX2 one, then those of any other
   * extension — the first that is PNG, JPEG or WebP and inside the GLB. When none is, the texture is left out (null)
   * and the images it tried are listed in `lostImages`. A texture that names no image at all is refused.
   */
  private texture(i: unknown, what: string): ImportedImage | null {
    const t = this.item('textures', i, what)
    const ext = isObj(t.extensions) ? t.extensions : {}
    const sourceOf = (key: string): unknown => (isObj(ext[key]) ? (ext[key] as Json).source : undefined)
    const known = ['EXT_texture_webp', 'KHR_texture_basisu']
    const sources = [sourceOf('EXT_texture_webp'), t.source, sourceOf('KHR_texture_basisu'), ...Object.keys(ext).filter(k => !known.includes(k)).sort().map(sourceOf)]
    const tried: LostImage[] = []
    for (const s of sources) {
      if (s === undefined) continue
      const img = this.image(s, what)
      if ('data' in img) return img
      tried.push(img)
    }
    if (tried.length === 0) fail(`底模的${what}没有指向任何图片`, '把贴图换成 PNG、JPEG 或 WebP 再导出')
    for (const l of tried) if (!this.lost.includes(l)) this.lost.push(l)
    return null
  }

  /** The image's bytes (a copy); a LostImage when it is kept in another file or is not PNG, JPEG or WebP. */
  private image(i: unknown, from: string): ImportedImage | LostImage {
    const k = indexOf(i)
    if (k !== undefined && this.images.has(k)) return this.images.get(k)!
    const im = this.item('images', i, from)
    let out: ImportedImage | LostImage
    if (im.bufferView === undefined && typeof im.uri === 'string' && !im.uri.startsWith('data:')) {
      out = Object.freeze({ index: k!, uri: im.uri })
    } else {
      let data: Uint8Array
      if (im.bufferView !== undefined) data = this.view(im.bufferView, `第 ${k} 张图片`).bytes
      else if (typeof im.uri === 'string') {
        const decoded = dataUrl(im.uri)
        if (decoded === null) fail(`底模的第 ${k} 张图片的 data: 地址读不出来`, '导出时把贴图打包进 GLB 再导入')
        data = decoded
      } else fail(`底模的第 ${k} 张图片没有数据（既没有 bufferView 也没有 uri）`)
      const mime = imageMime(data)
      out = mime === null ? Object.freeze({ index: k!, uri: null }) : Object.freeze({ index: k!, mime, data: data.slice() })
    }
    this.images.set(k!, out)
    return out
  }
}
