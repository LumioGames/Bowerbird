/**
 * Which files this plugin claims. GLB, glTF and FBX by their header, then by what they hold (ADR-086): a file with
 * animation clips and no mesh is an `animation`, everything else a `model` (a file that cannot be read is a model too). `.bin` only when a glTF next to it (or
 * up to two folders above it, never above the library root) names it as a buffer — a `.bin` is otherwise just bytes,
 * and claiming every one would hide unrelated files as「附属文件」. Files are read only up to a size limit, and what
 * was read is remembered per file (by size and modification time), so both handlers and a folder of `.bin` files
 * are cheap.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import type { FileRef, MatchResult } from '@bowerbird/plugin-sdk'
import { bytesSource, isGlb, looksLikeGltfJson, openGltf, type ByteSource } from '@bowerbird/three-kit/shared/gltf'
import { fbxAnimInfo, fbxDefinitions, isAsciiFbx, isBinaryFbx, parseFbx } from '@bowerbird/three-kit/shared/fbx'
import { uriSlot } from '@bowerbird/three-kit/shared/slots'
import { FORMAT_ANIMATION, FORMAT_MODEL, formatOf, gltfAnimInfo } from '@bowerbird/three-kit/shared/anim'

export type ModelFormat = typeof FORMAT_MODEL | typeof FORMAT_ANIMATION

/** glTF JSON (a `.gltf`, or a GLB's JSON chunk) larger than this is not read to tell a model from an animation. */
export const MAX_CLASSIFY_JSON_BYTES = 16 * 1024 * 1024
/** FBX files larger than this are not read whole to count their meshes. */
export const MAX_CLASSIFY_FBX_BYTES = 64 * 1024 * 1024

const inflate = (d: Uint8Array, max: number): Uint8Array => new Uint8Array(inflateSync(d, { maxOutputLength: Math.max(1, max) }))

async function diskSource(absPath: string, size: number): Promise<ByteSource> {
  return {
    size,
    async read(offset, length) {
      const h = await fs.open(absPath, 'r')
      try {
        const n = Math.max(0, Math.min(length, size - offset))
        const buf = Buffer.alloc(n)
        await h.read(buf, 0, n, offset)
        return new Uint8Array(buf.buffer, buf.byteOffset, n)
      } finally { await h.close() }
    }
  }
}

/** The file's bytes for the classification: from disk when it is there, else what the shell handed over (`head`). */
async function sourceOf(file: FileRef): Promise<ByteSource> {
  try {
    const st = await fs.stat(file.absPath)
    if (st.isFile()) return await diskSource(file.absPath, st.size)
  } catch { /* not on disk (tests hand over the head only) */ }
  return bytesSource(file.head)
}

/**
 * What a file was found to be. `sure` false: it could not be read or parsed just now, and `model` is only the
 * fallback — not remembered, so the next look reads it again.
 */
interface Verdict { format: ModelFormat; sure: boolean }
const UNSURE: Verdict = { format: FORMAT_MODEL, sure: false }

async function classifyGltf(file: FileRef): Promise<Verdict> {
  try {
    const c = await openGltf(await sourceOf(file), { maxJsonBytes: MAX_CLASSIFY_JSON_BYTES })
    const info = gltfAnimInfo(c.json)
    return { format: formatOf(info.hasMesh, info.clips.length), sure: true }
  } catch { return UNSURE }
}

/**
 * What an FBX's `Definitions` (object counts by type) say on their own, or null when the file has to be read:
 *   no Geometry                         → an animation when there is a stack, else a model
 *   Geometry with Material or Deformer  → a model (a mesh has a material, or a skin); the file is not read for it
 *   Geometry and neither                → cannot tell a bare mesh from a rig's control curves: read the file
 */
export function fbxVerdictFromDefinitions(defs: Record<string, number>): ModelFormat | null {
  if (!(defs.Geometry! > 0)) return (defs.AnimationStack ?? 0) > 0 ? FORMAT_ANIMATION : FORMAT_MODEL
  if ((defs.Material ?? 0) > 0 || (defs.Deformer ?? 0) > 0) return FORMAT_MODEL
  return null
}

async function classifyFbx(file: FileRef): Promise<Verdict> {
  // `Definitions` comes before `Objects`: the head usually answers without reading the file. It is believed only
  // when it is whole. In a binary file it always is: a record the head cuts is dropped by the parser — which is also
  // why `Objects`, the record after it, is never there to prove anything. In a text file a cut in the middle of
  // `Definitions` loses the entries behind the cut, so there it must be the whole file or be followed by a section.
  try {
    const doc = parseFbx(file.head, inflate, { partial: true })
    const at = doc.nodes.findIndex(n => n.name === 'Definitions')
    const whole = at >= 0 && (doc.binary || file.head.length >= file.size || at < doc.nodes.length - 1)
    const defs = whole ? fbxDefinitions(doc) : null
    const verdict = defs ? fbxVerdictFromDefinitions(defs) : null
    if (verdict) return { format: verdict, sure: true }
  } catch { /* the head cuts a record: read the file */ }
  try {
    const src = await sourceOf(file)
    if (src.size > MAX_CLASSIFY_FBX_BYTES) return { format: FORMAT_MODEL, sure: true }
    const info = fbxAnimInfo(parseFbx(await src.read(0, src.size), inflate))
    return { format: formatOf(info.meshGeometries > 0, info.clips.length), sure: true }
  } catch { return UNSURE }
}

const CLASS_CACHE = 512
/** What a file was found to be, by path, valid while its size and modification time stay the same. */
const classified = new Map<string, { size: number; mtimeMs: number; verdict: Promise<Verdict | null> }>()

/** `model`, `animation`, or null when the header is not one of GLB / glTF / FBX. */
export async function classify(file: FileRef): Promise<ModelFormat | null> {
  if (file.bundle) return null
  const ext = file.ext.toLowerCase()
  const work = (): Promise<Verdict | null> => {
    if (ext === '.glb') return isGlb(file.head) ? classifyGltf(file) : Promise.resolve(null)
    if (ext === '.gltf') return looksLikeGltfJson(file.head) ? classifyGltf(file) : Promise.resolve(null)
    if (ext === '.fbx') return isBinaryFbx(file.head) || isAsciiFbx(file.head) ? classifyFbx(file) : Promise.resolve(null)
    return Promise.resolve(null)
  }
  if (ext !== '.glb' && ext !== '.gltf' && ext !== '.fbx') return null
  let st
  try { st = await fs.stat(file.absPath) } catch { return (await work())?.format ?? null }
  const key = path.resolve(file.absPath)
  const hit = classified.get(key)
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    classified.delete(key); classified.set(key, hit)
    return (await hit.verdict)?.format ?? null
  }
  const verdict = work()
  const entry = { size: st.size, mtimeMs: st.mtimeMs, verdict }
  classified.set(key, entry)
  while (classified.size > CLASS_CACHE) classified.delete(classified.keys().next().value as string)
  const v = await verdict
  // a file that could not be read just now is looked at again next time
  if (v && !v.sure && classified.get(key) === entry) classified.delete(key)
  return v?.format ?? null
}

export async function matchModel(file: FileRef): Promise<MatchResult | null> {
  return (await classify(file)) === FORMAT_MODEL ? { format: FORMAT_MODEL, confidence: 1 } : null
}

export async function matchAnimation(file: FileRef): Promise<MatchResult | null> {
  return (await classify(file)) === FORMAT_ANIMATION ? { format: FORMAT_ANIMATION, confidence: 1 } : null
}

/** Levels of parent folders searched for a glTF that names the `.bin`. */
const UP_LEVELS = 2
/** glTF documents larger than this are not read to look for buffer names. */
export const MAX_GLTF_SCAN_BYTES = 16 * 1024 * 1024
const CACHE_SIZE = 512

/** Buffer URIs of a glTF file, by path, valid while its size and modification time stay the same. */
const named = new Map<string, { size: number; mtimeMs: number; uris: string[] }>()

async function bufferUris(gltfPath: string): Promise<string[]> {
  let st
  try { st = await fs.stat(gltfPath) } catch { return [] }
  if (!st.isFile() || st.size > MAX_GLTF_SCAN_BYTES) return []
  const hit = named.get(gltfPath)
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    named.delete(gltfPath); named.set(gltfPath, hit)
    return hit.uris
  }
  let uris: string[] = []
  try {
    const json = JSON.parse(await fs.readFile(gltfPath, 'utf8'))
    const buffers = Array.isArray(json?.buffers) ? json.buffers : []
    uris = buffers.map((b: { uri?: unknown }) => (typeof b?.uri === 'string' ? uriSlot(b.uri) : null)).filter((u: string | null): u is string => !!u)
  } catch { /* not readable / not JSON: names nothing */ }
  named.set(gltfPath, { size: st.size, mtimeMs: st.mtimeMs, uris })
  while (named.size > CACHE_SIZE) named.delete(named.keys().next().value as string)
  return uris
}

/** The library root a FileRef lives in: its absolute path minus its library-relative path. */
export function libraryRootOf(file: FileRef): string {
  const abs = path.resolve(file.absPath)
  const rel = path.normalize(file.path).replace(/^[/\\]+/, '')
  if (rel && abs.endsWith(path.sep + rel)) return abs.slice(0, abs.length - rel.length - 1) || path.sep
  return path.dirname(abs)
}

function inside(dir: string, root: string): boolean {
  return dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
}

export async function matchBuffer(file: FileRef): Promise<MatchResult | null> {
  if (file.bundle || file.ext.toLowerCase() !== '.bin') return null
  const target = path.resolve(file.absPath)
  const root = libraryRootOf(file)
  let dir = path.dirname(target)
  for (let level = 0; level <= UP_LEVELS && inside(dir, root); level++) {
    let names: string[] = []
    try { names = await fs.readdir(dir) } catch { break }
    for (const n of names) {
      if (!n.toLowerCase().endsWith('.gltf')) continue
      for (const uri of await bufferUris(path.join(dir, n))) {
        const resolved = path.resolve(dir, uri)
        if (resolved === target && inside(path.dirname(resolved), root)) return { format: 'gltf-buffer', confidence: 1 }
      }
    }
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}
