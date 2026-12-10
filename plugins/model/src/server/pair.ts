/**
 * Which model an animation file plays on (ADR-088). The answer is a slot name — the model's file name — that the
 * probe reports like a texture name: the kernel pairs it with the asset of that name in the animation's folder and
 * writes the `uses` relation, pairs it later when the model is registered later, and never overwrites it afterwards.
 *
 * An existing relation wins: when the .bmeta already has a `uses` relation whose slot is a model file name, that
 * slot is reported again as it is (whatever asset it points at now). Only without one are the neighbours read:
 * models of the same family in the same folder whose node names fit the animation's, the best file-name prefix
 * first (shared/anim.ts `pickModel`).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import type { AssetFile, FileRef } from '@bowerbird/plugin-sdk'
import { openGltf, type ByteSource } from '@bowerbird/three-kit/shared/gltf'
import { fbxAnimInfo, parseFbx } from '@bowerbird/three-kit/shared/fbx'
import { FORMAT_MODEL, familyOf, gltfAnimInfo, isModelFileName, pickModel, type PairCandidate } from '@bowerbird/three-kit/shared/anim'
import { classify, MAX_CLASSIFY_FBX_BYTES, MAX_CLASSIFY_JSON_BYTES } from './match.js'

const inflate = (d: Uint8Array, max: number): Uint8Array => new Uint8Array(inflateSync(d, { maxOutputLength: Math.max(1, max) }))
const HEAD_BYTES = 64 * 1024
/** One entry a neighbouring file (models and what turned out not to be one): a folder of a few hundred clips stays cached. */
const CACHE_SIZE = 2048

/** Node names of a model file, by path, valid while its size and modification time stay the same. */
const names = new Map<string, { size: number; mtimeMs: number; nodeNames: Promise<string[] | null> }>()

async function readHead(abs: string, size: number): Promise<Uint8Array> {
  const h = await fs.open(abs, 'r')
  try {
    const n = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(n)
    await h.read(buf, 0, n, 0)
    return new Uint8Array(buf.buffer, buf.byteOffset, n)
  } finally { await h.close() }
}

function rangeSource(abs: string, size: number): ByteSource {
  return {
    size,
    async read(offset, length) {
      const h = await fs.open(abs, 'r')
      try {
        const n = Math.max(0, Math.min(length, size - offset))
        const buf = Buffer.alloc(n)
        await h.read(buf, 0, n, offset)
        return new Uint8Array(buf.buffer, buf.byteOffset, n)
      } finally { await h.close() }
    }
  }
}

/** Node names of the file at `abs` when it is a model (has a mesh); null when it is not one or cannot be read. */
async function modelNodeNames(abs: string, libraryPath: string): Promise<string[] | null> {
  let st
  try { st = await fs.stat(abs) } catch { return null }
  if (!st.isFile()) return null
  const hit = names.get(abs)
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) { names.delete(abs); names.set(abs, hit); return hit.nodeNames }
  let failed = false
  const work = (async (): Promise<string[] | null> => {
    try {
      const name = path.basename(abs)
      const ref: FileRef = { absPath: abs, path: libraryPath, name, ext: path.extname(name), size: st.size, bundle: false, head: await readHead(abs, st.size) }
      if ((await classify(ref)) !== FORMAT_MODEL) return null
      if (familyOf(name) === 'fbx') {
        if (st.size > MAX_CLASSIFY_FBX_BYTES) return null
        return fbxAnimInfo(parseFbx(new Uint8Array(await fs.readFile(abs)), inflate)).nodeNames
      }
      return gltfAnimInfo((await openGltf(rangeSource(abs, st.size), { maxJsonBytes: MAX_CLASSIFY_JSON_BYTES })).json).nodeNames
    } catch { failed = true; return null }
  })()
  const entry = { size: st.size, mtimeMs: st.mtimeMs, nodeNames: work }
  names.set(abs, entry)
  while (names.size > CACHE_SIZE) names.delete(names.keys().next().value as string)
  const result = await work
  // 「not a model」 is remembered; 「could not be read just now」 is not
  if (failed && names.get(abs) === entry) names.delete(abs)
  return result
}

/** The slot of the relation that already says which model this animation uses, if any. */
export function existingModelSlot(asset: Pick<AssetFile, 'relations'>): string | null {
  return asset.relations.find(r => r.type === 'uses' && typeof r.slot === 'string' && isModelFileName(r.slot))?.slot ?? null
}

/**
 * The model slot to report for an animation asset: the one its .bmeta already has, else the file name of the model
 * found next to it, else null. `targets`: names of the nodes the animation moves.
 */
export async function modelSlotFor(asset: Pick<AssetFile, 'absPath' | 'path' | 'name' | 'relations'>, targets: string[]): Promise<string | null> {
  const kept = existingModelSlot(asset)
  if (kept) return kept
  const family = familyOf(asset.name)
  if (!family) return null
  const dir = path.dirname(path.resolve(asset.absPath))
  const folder = asset.path.includes('/') ? asset.path.slice(0, asset.path.lastIndexOf('/') + 1) : ''
  let entries: string[] = []
  try { entries = (await fs.readdir(dir)).sort() } catch { return null }
  const candidates: PairCandidate[] = []
  for (const name of entries) {
    if (name === asset.name || familyOf(name) !== family) continue
    const nodeNames = await modelNodeNames(path.join(dir, name), folder + name)
    if (nodeNames) candidates.push({ name, nodeNames })
  }
  return pickModel(asset.name, targets, candidates)
}
