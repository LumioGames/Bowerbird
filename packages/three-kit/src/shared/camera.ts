/**
 * Named cameras (for scene files and single-model `.bmeta` files): their definition, the strict check that names the
 * exact field and reason (as `LookdevError` does), the clean form written back, and a model's cameras in its `.bmeta`
 * `fields['bowerbird-model'].cameras`. Pure: shared by the server and the web.
 */
import type { Vec3 } from './lookdev/format.js'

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

export type CameraErrorCode = 'unknownField' | 'required' | 'type' | 'enum' | 'range' | 'degenerateCamera' | 'cameraConflict'

/** A camera that does not check: the field, why, and the details (the same shape and message as a scene's error). */
export class CameraError extends Error {
  constructor(readonly field: string, readonly code: CameraErrorCode, readonly detail: Record<string, string | number> = {}) {
    super(`${field || '(document)'}: ${code}${Object.keys(detail).length ? ' ' + JSON.stringify(detail) : ''}`)
    this.name = 'CameraError'
  }
}

/* ───────────── helpers ───────────── */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const PROJECTIONS = ['persp', 'ortho'] as const

function join(f: string, k: string | number): string { return typeof k === 'number' ? `${f}[${k}]` : f ? `${f}.${k}` : k }
function obj(v: unknown, f: string): Obj { if (!isObj(v)) throw new CameraError(f, 'type', { expected: 'object' }); return v }
function known(o: Obj, f: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new CameraError(join(f, k), 'unknownField', { allowed: keys.join(', ') })
}
function required(o: Obj, k: string, f: string): unknown {
  if (o[k] === undefined) throw new CameraError(join(f, k), 'required')
  return o[k]
}
function num(v: unknown, f: string, min = -Infinity, max = Infinity, exclusiveMin = false): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CameraError(f, 'type', { expected: 'number' })
  if ((exclusiveMin ? v <= min : v < min) || v > max) throw new CameraError(f, 'range', { min, max })
  return v
}
function oneOf<T extends string>(v: unknown, f: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new CameraError(f, 'enum', { allowed: list.join(', ') })
  return v as T
}
function vec3(v: unknown, f: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new CameraError(f, 'type', { expected: 'number[3]' })
  return v.map((x, i) => num(x, join(f, i))) as Vec3
}

/* ───────────── camera ───────────── */

/** Check one named camera definition. Used both in `*.scene.json` and in single-model `.bmeta` fields. */
export function checkCamera(v: unknown, f = ''): CameraDef {
  const o = obj(v, f)
  known(o, f, ['position', 'target', 'projection', 'fov', 'height', 'near', 'far'])
  const position = vec3(required(o, 'position', f), join(f, 'position'))
  const target = vec3(required(o, 'target', f), join(f, 'target'))
  if (Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) <= 1e-6) {
    throw new CameraError(f, 'degenerateCamera')
  }
  const inferred = o.height !== undefined && o.fov === undefined ? 'ortho' : 'persp'
  const projection = o.projection === undefined ? inferred : oneOf(o.projection, join(f, 'projection'), PROJECTIONS)
  const near = o.near === undefined ? undefined : num(o.near, join(f, 'near'), 0, Infinity, true)
  const far = o.far === undefined ? undefined : num(o.far, join(f, 'far'), near ?? 0, Infinity, true)
  const clips = { ...(near !== undefined ? { near } : {}), ...(far !== undefined ? { far } : {}) }
  if (projection === 'ortho') {
    if (o.fov !== undefined) throw new CameraError(join(f, 'fov'), 'cameraConflict', { projection: 'ortho' })
    const height = num(required(o, 'height', f), join(f, 'height'), 0, Infinity, true)
    return { projection: 'ortho', position, target, height, ...clips }
  }
  if (o.height !== undefined) throw new CameraError(join(f, 'height'), 'cameraConflict', { projection: 'persp' })
  const fov = o.fov === undefined ? 35 : num(o.fov, join(f, 'fov'), 1, 179)
  return { projection: 'persp', position, target, fov, ...clips }
}

/** Check a map of named cameras (`cameras` of a scene, or of a model's `.bmeta` fields). */
export function checkCameras(v: unknown, f: string): Record<string, CameraDef> {
  if (v === undefined) return {}
  const o = obj(v, f)
  const out: Record<string, CameraDef> = {}
  for (const [k, val] of Object.entries(o)) {
    if (!k.trim() || k !== k.trim()) throw new CameraError(join(f, k), 'type', { expected: 'non-empty camera name' })
    out[k] = checkCamera(val, join(f, k))
  }
  return out
}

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
