/**
 * 3D scene files (`*.scene.json`) and named cameras (for both scene files and single-model `.bmeta` files).
 * Strict validation: every field is checked and errors name the exact field and reason, matching `LookdevError`.
 * Pure: shared by the server (probe, summarize, render inputs) and the web viewer / `bb render`.
 */
import { resolvePath, type Coordinates, type Vec3 } from '../lookdev/format.js'

export const FORMAT_SCENE = 'scene' as const
export const SCENE_SUFFIX = '.scene.json'
export function isScenePath(p: string): boolean { return p.toLowerCase().endsWith(SCENE_SUFFIX) }

/** Plugin namespace in `.bmeta` `fields` (same namespace as ADR-089 clip notes). */
export const MODEL_FIELDS_NS = 'bowerbird-model'

export interface PerspCameraDef {
  projection: 'persp'
  position: Vec3
  target: Vec3
  fov: number
  near?: number
  far?: number
}

export interface OrthoCameraDef {
  projection: 'ortho'
  position: Vec3
  target: Vec3
  /** Full visible vertical height (metres, or centimetres in Unreal coordinates). */
  height: number
  near?: number
  far?: number
}

export type CameraDef = PerspCameraDef | OrthoCameraDef

export interface SceneItem {
  /** Display / error label (from `name`, else the file stem). */
  name: string
  explicitName: boolean
  /** Path to a model asset, relative to this scene file or `/` from the library root. */
  file: string
  position: Vec3
  /** Euler XYZ rotation in degrees, in the scene's `coordinates`. */
  rotation: Vec3
  /** Per-axis scale in the scene's `coordinates`. */
  scale: Vec3
  /** Optional default animation clip (name, display name, or index) played at the shared clock time. */
  clip?: string
  visible: boolean
}

export interface SceneDoc {
  bowerbird: 'scene'
  version: 1
  name: string
  coordinates: Coordinates
  items: SceneItem[]
  cameras: Record<string, CameraDef>
}

export type SceneErrorCode =
  | 'json' | 'notScene' | 'version' | 'unknownField' | 'required' | 'type' | 'enum' | 'range'
  | 'degenerateCamera' | 'cameraConflict'

export class SceneError extends Error {
  constructor(readonly field: string, readonly code: SceneErrorCode, readonly detail: Record<string, string | number> = {}) {
    super(`${field || '(document)'}: ${code}${Object.keys(detail).length ? ' ' + JSON.stringify(detail) : ''}`)
    this.name = 'SceneError'
  }
}

/* ───────────── helpers ───────────── */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const COORDS: readonly Coordinates[] = ['blender', 'gltf', 'unity', 'babylon', 'unreal']
const PROJECTIONS = ['persp', 'ortho'] as const

function join(f: string, k: string | number): string { return typeof k === 'number' ? `${f}[${k}]` : f ? `${f}.${k}` : k }
function obj(v: unknown, f: string): Obj { if (!isObj(v)) throw new SceneError(f, 'type', { expected: 'object' }); return v }
function known(o: Obj, f: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new SceneError(join(f, k), 'unknownField', { allowed: keys.join(', ') })
}
function required(o: Obj, k: string, f: string): unknown {
  if (o[k] === undefined) throw new SceneError(join(f, k), 'required')
  return o[k]
}
function str(v: unknown, f: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new SceneError(f, 'type', { expected: 'string' })
  return v
}
function bool(v: unknown, f: string): boolean {
  if (typeof v !== 'boolean') throw new SceneError(f, 'type', { expected: 'boolean' })
  return v
}
function num(v: unknown, f: string, min = -Infinity, max = Infinity, exclusiveMin = false): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new SceneError(f, 'type', { expected: 'number' })
  if ((exclusiveMin ? v <= min : v < min) || v > max) throw new SceneError(f, 'range', { min, max })
  return v
}
function oneOf<T extends string>(v: unknown, f: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new SceneError(f, 'enum', { allowed: list.join(', ') })
  return v as T
}
function vec3(v: unknown, f: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new SceneError(f, 'type', { expected: 'number[3]' })
  return v.map((x, i) => num(x, join(f, i))) as Vec3
}

function stemOf(file: string): string {
  const base = file.split('/').pop() ?? file
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/* ───────────── camera ───────────── */

/** Check one named camera definition. Used both in `*.scene.json` and in single-model `.bmeta` fields. */
export function checkCamera(v: unknown, f = ''): CameraDef {
  const o = obj(v, f)
  known(o, f, ['position', 'target', 'projection', 'fov', 'height', 'near', 'far'])
  const position = vec3(required(o, 'position', f), join(f, 'position'))
  const target = vec3(required(o, 'target', f), join(f, 'target'))
  if (Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) <= 1e-6) {
    throw new SceneError(f, 'degenerateCamera')
  }
  const inferred = o.height !== undefined && o.fov === undefined ? 'ortho' : 'persp'
  const projection = o.projection === undefined ? inferred : oneOf(o.projection, join(f, 'projection'), PROJECTIONS)
  const near = o.near === undefined ? undefined : num(o.near, join(f, 'near'), 0, Infinity, true)
  const far = o.far === undefined ? undefined : num(o.far, join(f, 'far'), near ?? 0, Infinity, true)
  const clips = { ...(near !== undefined ? { near } : {}), ...(far !== undefined ? { far } : {}) }
  if (projection === 'ortho') {
    if (o.fov !== undefined) throw new SceneError(join(f, 'fov'), 'cameraConflict', { projection: 'ortho' })
    const height = num(required(o, 'height', f), join(f, 'height'), 0, Infinity, true)
    return { projection: 'ortho', position, target, height, ...clips }
  }
  if (o.height !== undefined) throw new SceneError(join(f, 'height'), 'cameraConflict', { projection: 'persp' })
  const fov = o.fov === undefined ? 35 : num(o.fov, join(f, 'fov'), 1, 179)
  return { projection: 'persp', position, target, fov, ...clips }
}

function checkCameras(v: unknown, f: string): Record<string, CameraDef> {
  if (v === undefined) return {}
  const o = obj(v, f)
  const out: Record<string, CameraDef> = {}
  for (const [k, val] of Object.entries(o)) {
    if (!k.trim() || k !== k.trim()) throw new SceneError(join(f, k), 'type', { expected: 'non-empty camera name' })
    out[k] = checkCamera(val, join(f, k))
  }
  return out
}

/* ───────────── scene document ───────────── */

function checkScale(v: unknown, f: string): Vec3 {
  if (v === undefined) return [1, 1, 1]
  if (typeof v === 'number') {
    const s = num(v, f)
    if (s === 0) throw new SceneError(f, 'range', { min: '!= 0', max: '' })
    return [s, s, s]
  }
  if (Array.isArray(v) && v.length === 3) {
    return v.map((x, i) => {
      const s = num(x, join(f, i))
      if (s === 0) throw new SceneError(join(f, i), 'range', { min: '!= 0', max: '' })
      return s
    }) as Vec3
  }
  throw new SceneError(f, 'type', { expected: 'number | number[3]' })
}

function checkItem(v: unknown, f: string, index: number): SceneItem {
  const o = obj(v, f)
  known(o, f, ['name', 'file', 'position', 'rotation', 'scale', 'clip', 'visible'])
  const file = str(required(o, 'file', f), join(f, 'file'))
  const explicitName = o.name !== undefined
  const name = explicitName ? str(o.name, join(f, 'name')) : (stemOf(file) || `#${index + 1}`)
  const position: Vec3 = o.position === undefined ? [0, 0, 0] : vec3(o.position, join(f, 'position'))
  const rotation: Vec3 = o.rotation === undefined ? [0, 0, 0] : vec3(o.rotation, join(f, 'rotation'))
  const scale = checkScale(o.scale, join(f, 'scale'))
  const clip = o.clip === undefined ? undefined : str(o.clip, join(f, 'clip'))
  const visible = o.visible === undefined ? true : bool(o.visible, join(f, 'visible'))
  return { name, explicitName, file, position, rotation, scale, ...(clip !== undefined ? { clip } : {}), visible }
}

/** Check a parsed JSON value as a Bowerbird scene document; throws `SceneError` naming the field. */
export function checkScene(v: unknown): SceneDoc {
  const o = obj(v, '')
  known(o, '', ['bowerbird', 'version', 'name', 'coordinates', 'items', 'cameras'])
  if (o.bowerbird !== 'scene') throw new SceneError('bowerbird', 'notScene')
  if (o.version !== 1) throw new SceneError('version', 'version', { supported: 1 })
  const name = o.name === undefined ? '' : str(o.name, 'name')
  const coordinates = o.coordinates === undefined ? 'gltf' : oneOf(o.coordinates, 'coordinates', COORDS)
  const itemsRaw = required(o, 'items', '')
  if (!Array.isArray(itemsRaw)) throw new SceneError('items', 'type', { expected: 'array' })
  const items = itemsRaw.map((it, i) => checkItem(it, join('items', i), i))
  const cameras = checkCameras(o.cameras, 'cameras')
  return { bowerbird: 'scene', version: 1, name, coordinates, items, cameras }
}

/** Parse the text of a `*.scene.json`. */
export function parseScene(text: string): SceneDoc {
  let v: unknown
  try { v = JSON.parse(text) } catch (e) { throw new SceneError('', 'json', { reason: (e as Error).message }) }
  return checkScene(v)
}

/** Unique member model paths resolved against `scenePath`, keeping the first item name as role. */
export function sceneMemberPaths(scenePath: string, doc: SceneDoc): Array<{ path: string; role: string }> {
  const out: Array<{ path: string; role: string }> = []
  const seen = new Set<string>()
  for (const it of doc.items) {
    const p = resolvePath(scenePath, it.file)
    if (!p || seen.has(p)) continue
    seen.add(p)
    out.push({ path: p, role: it.name })
  }
  return out
}

/** Server-written grid badge for a scene (`2 个模型`), localized on the web side. */
export function sceneBadge(count: number): string { return `${count} 个模型` }

/* ───────────── single-model .bmeta cameras (`fields['bowerbird-model'].cameras`) ───────────── */

/** Read named cameras stored in an asset's `.bmeta` `fields['bowerbird-model'].cameras`. Invalid entries throw when `strict`. */
export function modelCameras(fields: Record<string, Record<string, unknown>> | undefined, strict = false): Record<string, CameraDef> {
  const raw = fields?.[MODEL_FIELDS_NS]?.cameras
  if (raw === undefined || raw === null) return {}
  if (strict) return checkCameras(raw, `fields.${MODEL_FIELDS_NS}.cameras`)
  if (!isObj(raw)) return {}
  const out: Record<string, CameraDef> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || k !== k.trim()) continue
    try { out[k] = checkCamera(v, `cameras.${k}`) } catch { /* ignore malformed entry in listing */ }
  }
  return out
}

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4
const r3v = (v: Vec3): Vec3 => [r4(v[0]), r4(v[1]), r4(v[2])]

/** Clean JSON form of a `CameraDef` for writing into `*.scene.json` or `.bmeta`. */
export function serializeCamera(c: CameraDef): Record<string, unknown> {
  const out: Record<string, unknown> = {
    position: r3v(c.position),
    target: r3v(c.target),
    projection: c.projection
  }
  if (c.projection === 'persp') out.fov = r4(c.fov)
  else out.height = r4(c.height)
  if (c.near !== undefined) out.near = r4(c.near)
  if (c.far !== undefined) out.far = r4(c.far)
  return out
}

/**
 * Return updated `fields['bowerbird-model']` with camera `name` added/updated (`cam`) or removed (`null`),
 * ready for `assets.apply({ fields: { 'bowerbird-model': next } })`. Returns null when nothing remains in the namespace.
 */
export function withModelCamera(fields: Record<string, Record<string, unknown>> | undefined, name: string, cam: CameraDef | null): Record<string, unknown> | null {
  const ns: Record<string, unknown> = { ...(fields?.[MODEL_FIELDS_NS] ?? {}) }
  const existing = isObj(ns.cameras) ? { ...(ns.cameras as Record<string, unknown>) } : {}
  if (cam === null) delete existing[name]
  else existing[name] = serializeCamera(cam)
  if (Object.keys(existing).length) ns.cameras = existing
  else delete ns.cameras
  return Object.keys(ns).length ? ns : null
}

/** Pure copy of raw `*.scene.json` with camera `name` added/updated (`cam`) or deleted (`null`). */
export function withSceneCamera(raw: Record<string, unknown>, name: string, cam: CameraDef | null): Record<string, unknown> {
  const copy = structuredClone(raw) as Record<string, unknown>
  const cams = isObj(copy.cameras) ? { ...(copy.cameras as Record<string, unknown>) } : {}
  if (cam === null) delete cams[name]
  else cams[name] = serializeCamera(cam)
  if (Object.keys(cams).length) copy.cameras = cams
  else delete copy.cameras
  return copy
}

/** Pure copy of raw `*.scene.json` with item `index`'s transform updated (position, rotation in degrees, scale). */
export function withSceneItemTransform(
  raw: Record<string, unknown>,
  index: number,
  patch: { position?: Vec3; rotation?: Vec3; scale?: Vec3; visible?: boolean }
): Record<string, unknown> {
  const copy = structuredClone(raw) as Record<string, unknown>
  if (!Array.isArray(copy.items) || !isObj(copy.items[index])) return copy
  const it = { ...(copy.items[index] as Record<string, unknown>) }
  if (patch.position) it.position = r3v(patch.position)
  if (patch.rotation) it.rotation = r3v(patch.rotation)
  if (patch.scale) {
    const s = r3v(patch.scale)
    it.scale = s[0] === s[1] && s[1] === s[2] ? s[0] : s
  }
  if (patch.visible !== undefined) {
    if (patch.visible) delete it.visible
    else it.visible = false
  }
  copy.items[index] = it
  return copy
}
