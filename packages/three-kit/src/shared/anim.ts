/**
 * What the plugin knows about animation without three.js (ADR-086, ADR-088): whether a file is a model or only
 * animation, its clips (name, length, frames), which nodes they move, the grid badge, and the rule that pairs an
 * animation file with a model by file name. Used by the server part (match, probe, pairing) and the web part
 * (badge, frame numbers). Pure.
 */
import { sanitizeGltf } from './gltf-reader.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any

/** Format ids the plugin declares for GLB / glTF / FBX (package.json `contributes.formats`). */
export const FORMAT_MODEL = 'model'
export const FORMAT_ANIMATION = 'animation'

export interface ClipInfo {
  name: string
  /** Seconds. */
  duration: number
  /** Frames per second read from the keys; null when the file does not say. */
  frameRate: number | null
  /** Frame count at `frameRate` (30 when unknown): `round(duration × rate) + 1`. */
  frames: number
}

export const DEFAULT_FPS = 30
const COMMON_FPS = [24, 25, 30, 48, 50, 60]

/** A measured rate snapped to a common one when within 1 %, else rounded to one decimal. Null for nonsense. */
export function snapFps(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0 || raw > 1000) return null
  for (const c of COMMON_FPS) if (Math.abs(raw - c) / c < 0.01) return c
  return Math.round(raw * 10) / 10
}

/** Last frame index of a clip: frames run 0 … `lastFrame`. */
export function lastFrame(duration: number, fps: number): number {
  return Math.max(0, Math.round(duration * fps))
}

export function clipInfo(name: string, duration: number, frameRate: number | null): ClipInfo {
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0
  return { name, duration: Math.round(d * 1e4) / 1e4, frameRate, frames: lastFrame(d, frameRate ?? DEFAULT_FPS) + 1 }
}

export interface GltfAnimInfo {
  /** A mesh with at least one primitive. */
  hasMesh: boolean
  clips: ClipInfo[]
  /** Names of the nodes any animation channel moves. */
  targets: string[]
  /** Names of every node. */
  nodeNames: string[]
}

/** Clips and animated nodes of a glTF document, from the JSON alone (sampler times come from accessor min / max). */
export function gltfAnimInfo(source: Json): GltfAnimInfo {
  const json = sanitizeGltf(source)
  const accessors: Json[] = json.accessors
  const nodes: Json[] = json.nodes
  const hasMesh = (json.meshes as Json[]).some(m => Array.isArray(m.primitives) && m.primitives.length > 0)
  const targets = new Set<string>()
  const clips: ClipInfo[] = []
  ;(json.animations as Json[]).forEach((a, i) => {
    const samplers: Json[] = Array.isArray(a.samplers) ? a.samplers : []
    const channels: Json[] = Array.isArray(a.channels) ? a.channels : []
    let duration = 0
    let best: { count: number; span: number } | null = null
    for (const s of samplers) {
      const acc = Number.isInteger(s?.input) ? accessors[s.input] : undefined
      const max = Array.isArray(acc?.max) ? Number(acc.max[0]) : NaN
      const min = Array.isArray(acc?.min) ? Number(acc.min[0]) : 0
      if (!Number.isFinite(max)) continue
      duration = Math.max(duration, max)
      const count = Number(acc.count)
      if (Number.isFinite(count) && count > 1 && max > min && (!best || count > best.count)) best = { count, span: max - min }
    }
    for (const c of channels) {
      const n = Number.isInteger(c?.target?.node) ? nodes[c.target.node] : undefined
      if (n && typeof n.name === 'string' && n.name) targets.add(n.name)
    }
    const name = typeof a.name === 'string' && a.name ? a.name : `动画 ${i + 1}`
    clips.push(clipInfo(name, duration, best ? snapFps((best.count - 1) / best.span) : null))
  })
  return { hasMesh, clips, targets: [...targets], nodeNames: nodes.map(n => (typeof n.name === 'string' ? n.name : '')).filter(Boolean) }
}

/** `model` or `animation`: animation is「has clips, has no mesh」; everything else stays a model. */
export function formatOf(hasMesh: boolean, clips: number): typeof FORMAT_MODEL | typeof FORMAT_ANIMATION {
  return !hasMesh && clips > 0 ? FORMAT_ANIMATION : FORMAT_MODEL
}

/* ───────────── badge ───────────── */

/** Seconds as the badge writes them: one decimal under ten seconds, whole seconds from there. */
export function badgeSeconds(s: number): string {
  return s < 10 ? (Math.round(s * 10) / 10).toFixed(1) : String(Math.round(s))
}

/** `3 段 · 7.4 秒`. */
export function animationBadge(clips: number, seconds: number): string { return `${clips} 段 · ${badgeSeconds(seconds)} 秒` }

/** The numbers of a badge written by `animationBadge`, or null for anything else. */
export function animationOfBadge(badge: string): { clips: string; seconds: string } | null {
  const m = /^(\d+) 段 · (\d+(?:\.\d)?) 秒$/.exec(badge)
  return m ? { clips: m[1]!, seconds: m[2]! } : null
}

/* ───────────── pairing by file name (ADR-088) ───────────── */

const MODEL_EXT = /\.(glb|gltf|fbx)$/i

export function isModelFileName(name: string): boolean { return MODEL_EXT.test(name) }

/** `glb` and `gltf` are one family, `fbx` another: clips are only paired inside a family (metres against centimetres). */
export function familyOf(name: string): 'gltf' | 'fbx' | null {
  const m = MODEL_EXT.exec(name)
  return m ? (m[1]!.toLowerCase() === 'fbx' ? 'fbx' : 'gltf') : null
}

export function stemOf(name: string): string { return name.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '') }

const SEPARATORS = '@_-. '

/**
 * How well a model's file name fits an animation's: the length of the model's stem when it is a prefix of the
 * animation's stem ending at a separator (`hero@walk`, `hero_walk`, `hero.walk`) or at its end; 0 otherwise.
 * Compared without case.
 */
export function prefixScore(modelName: string, animationName: string): number {
  const m = stemOf(modelName).toLowerCase(), a = stemOf(animationName).toLowerCase()
  if (!m || !a.startsWith(m)) return 0
  return a.length === m.length || SEPARATORS.includes(a[m.length]!) ? m.length : 0
}

/** Share of `targets` found among `nodeNames` (1 when there is nothing to compare). */
export function nameCoverage(targets: string[], nodeNames: Iterable<string>): number {
  if (!targets.length) return 1
  const have = new Set(nodeNames)
  return targets.filter(t => have.has(t)).length / targets.length
}

/** Animated node names that must be found in a model for the two to pair. */
export const MIN_COVERAGE = 0.9
/**
 * Matching node names a model needs before it is taken without any help from the file names: two rigs that both
 * call their bones `root` and `Bone` are not the same skeleton.
 */
export const MIN_NAMES_WITHOUT_PREFIX = 3

export interface PairCandidate { name: string; nodeNames: string[] }

/**
 * The model an animation file pairs with, among the models next to it (same family, already known to have a mesh):
 * the skeleton must fit (`MIN_COVERAGE`; not judged when the animation names no node); the longest file-name prefix
 * wins; without any prefix, a single candidate is taken when at least `MIN_NAMES_WITHOUT_PREFIX` of its node names
 * are the animation's, and several candidates are left to a person.
 */
export function pickModel(animationName: string, targets: string[], candidates: PairCandidate[]): string | null {
  const family = familyOf(animationName)
  const fits = candidates.filter(c => familyOf(c.name) === family && c.name !== animationName && (!targets.length ? prefixScore(c.name, animationName) > 0 : nameCoverage(targets, c.nodeNames) >= MIN_COVERAGE))
  let best: PairCandidate | null = null, score = 0
  for (const c of fits) {
    const s = prefixScore(c.name, animationName)
    if (s > score || (s === score && s > 0 && best && c.name < best.name)) { best = c; score = s }
  }
  if (best && score > 0) return best.name
  if (fits.length !== 1) return null
  const have = new Set(fits[0]!.nodeNames)
  return new Set(targets.filter(t => have.has(t))).size >= MIN_NAMES_WITHOUT_PREFIX ? fits[0]!.name : null
}
