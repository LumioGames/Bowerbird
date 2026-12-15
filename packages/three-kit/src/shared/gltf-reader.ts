/** Container and texture reading shared with the viewer. Keep server summary formatting out of this module. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any

/** Random-access bytes: a whole file in memory, or ranges read from disk (big GLBs are not read whole). */
export interface ByteSource { size: number; read(offset: number, length: number): Promise<Uint8Array> }

export function bytesSource(b: Uint8Array): ByteSource {
  return { size: b.length, read: async (o, n) => b.subarray(o, Math.min(b.length, o + n)) }
}

function sliceSource(src: ByteSource, start: number, size: number): ByteSource {
  return { size, read: (o, n) => src.read(start + o, Math.max(0, Math.min(n, size - o))) }
}

export interface GltfContainer { json: Json; bin: ByteSource | null; binary: boolean }

const GLB_MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

export function isGlb(b: Uint8Array): boolean {
  return b.length >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46
}

/** Looks like a glTF JSON document (has an `asset` with a version near the start). */
export function looksLikeGltfJson(b: Uint8Array): boolean {
  const head = new TextDecoder('utf-8').decode(b.subarray(0, Math.min(b.length, 65536)))
  return /^\s*\{/.test(head) && /"asset"\s*:/.test(head)
}

/** Largest JSON (a .gltf file, or a GLB's JSON chunk) read; real files are far smaller, geometry lives in buffers. */
export const MAX_GLTF_JSON_BYTES = 64 * 1024 * 1024

function parseJson(bytes: Uint8Array): Json {
  const json = JSON.parse(new TextDecoder('utf-8').decode(bytes))
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not a glTF document')
  return json
}

/** Open a GLB or a glTF JSON document; for a GLB only the header and the JSON chunk are read. */
export async function openGltf(src: ByteSource, opts: { maxJsonBytes?: number } = {}): Promise<GltfContainer> {
  const maxJson = opts.maxJsonBytes ?? MAX_GLTF_JSON_BYTES
  const head = await src.read(0, Math.min(src.size, 20))
  if (isGlb(head)) {
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength)
    if (dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a GLB file')
    const version = dv.getUint32(4, true)
    if (version !== 2) throw new Error(`GLB version ${version} is not supported`)
    const length = Math.min(dv.getUint32(8, true), src.size)
    let o = 12
    let json: Json = null
    let bin: ByteSource | null = null
    while (o + 8 <= length) {
      const ch = await src.read(o, 8)
      const cdv = new DataView(ch.buffer, ch.byteOffset, ch.byteLength)
      const clen = cdv.getUint32(0, true)
      const ctype = cdv.getUint32(4, true)
      if (o + 8 + clen > length) throw new Error('GLB chunk runs past the end of the file')
      if (ctype === CHUNK_JSON && json === null) {
        if (clen > maxJson) throw new Error(`GLB JSON chunk too large (${clen} bytes)`)
        json = parseJson(await src.read(o + 8, clen))
      } else if (ctype === CHUNK_BIN && bin === null) bin = sliceSource(src, o + 8, clen)
      o += 8 + clen + ((4 - (clen % 4)) % 4)
    }
    if (!json) throw new Error('GLB has no JSON chunk')
    return { json, bin, binary: true }
  }
  if (src.size > maxJson) throw new Error(`glTF JSON too large (${src.size} bytes)`)
  const json = parseJson(await src.read(0, src.size))
  if (!json.asset) throw new Error('not a glTF document')
  return { json, bin: null, binary: false }
}

export function readGltfContainer(bytes: Uint8Array, opts: { maxJsonBytes?: number } = {}): Promise<GltfContainer> { return openGltf(bytesSource(bytes), opts) }

/** The texture's image index, including the common image-format extensions. */
function textureSource(tex: Json): number | undefined {
  if (!tex) return undefined
  const ext = tex.extensions ?? {}
  for (const k of ['KHR_texture_basisu', 'EXT_texture_webp', 'EXT_texture_avif']) if (typeof ext[k]?.source === 'number') return ext[k].source
  return typeof tex.source === 'number' ? tex.source : undefined
}

/** Which images each material slot uses (by image index): 基础色 / 法线 / 遮蔽 / 粗糙 · 金属 / 自发光. */
const COLLECTIONS = ['accessors', 'bufferViews', 'buffers', 'meshes', 'nodes', 'images', 'materials', 'textures', 'skins', 'animations', 'scenes', 'samplers']
function objects(v: unknown): Json[] {
  return Array.isArray(v) ? v.map(x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})) : []
}

/** Top-level collections as arrays of objects, primitives with attributes, skins with integer joints — whatever the file holds. */
export function sanitizeGltf(json: Json): Json {
  const out: Json = { ...json }
  for (const k of COLLECTIONS) out[k] = objects(json[k])
  out.meshes = out.meshes.map((m: Json) => ({ ...m, primitives: objects(m.primitives).map((p: Json) => ({ ...p, attributes: p.attributes && typeof p.attributes === 'object' ? p.attributes : {} })) }))
  out.skins = out.skins.map((s: Json) => ({ ...s, joints: Array.isArray(s.joints) ? s.joints.filter((j: unknown) => Number.isInteger(j)) : [] }))
  return out
}

/** What a texture is used for: base colour, normal, occlusion + metal-roughness packed (ORM), and so on. */
export type ImageRole = 'base' | 'normal' | 'orm' | 'ao' | 'mr' | 'emit'

/** The roles of each image (by image index), from what the materials bind; a packed ORM image reads `orm`. */
export function imageRoles(source: Json): Map<number, ImageRole[]> {
  const json = sanitizeGltf(source)
  const roles = new Map<number, Set<string>>()
  const add = (texInfo: Json, role: string) => {
    if (!texInfo || typeof texInfo.index !== 'number') return
    const src = textureSource(json.textures?.[texInfo.index])
    if (src === undefined) return
    if (!roles.has(src)) roles.set(src, new Set())
    roles.get(src)!.add(role)
  }
  for (const m of json.materials ?? []) {
    add(m.pbrMetallicRoughness?.baseColorTexture, 'base')
    add(m.pbrMetallicRoughness?.metallicRoughnessTexture, 'mr')
    add(m.normalTexture, 'normal')
    add(m.occlusionTexture, 'ao')
    add(m.emissiveTexture, 'emit')
  }
  const out = new Map<number, ImageRole[]>()
  for (const [i, set] of roles) {
    const parts: ImageRole[] = []
    if (set.has('base')) parts.push('base')
    if (set.has('normal')) parts.push('normal')
    if (set.has('ao') && set.has('mr')) parts.push('orm')
    else { if (set.has('ao')) parts.push('ao'); if (set.has('mr')) parts.push('mr') }
    if (set.has('emit')) parts.push('emit')
    out.set(i, parts)
  }
  return out
}
