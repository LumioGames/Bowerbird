/**
 * 3D scene files (`*.scene.json`) and named cameras (for both scene files and single-model `.bmeta` files).
 * Strict validation: every field is checked and errors name the exact field and reason, matching `LookdevError`.
 * Version 2 (ADR-113, scenes.md) adds the scene's look (`lookdev`), the default view (`defaults`), the timeline
 * (`timeline`) and item `tags` / `clipFile`; version 1 reads as before and refuses those fields.
 * Pure: shared by the server (probe, summarize, render inputs) and the web viewer / `bb render`.
 */
import { isColor, resolvePath, type Coordinates, type Vec3 } from '../lookdev/format.js'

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
  /** Tags given in this scene, only for matching the LookDev's shading rules (with the asset's own tags). Version 2. */
  tags: string[]
  /** The animation file `clip` is in (a paired clip file, ADR-088), as written. Version 2. */
  clipFile?: string
}

/** A value `set` can put into a LookDev: a number, a boolean, an array of numbers, or a `#RRGGBB` colour. */
export type SetValue = number | boolean | number[] | string // string: only #RRGGBB
export type SetPathSegment = { key: string } | { index: number }

/** The scene's look: a LookDev base and what this scene changes in it. */
export interface SceneLookdev {
  /** As written: builtin:…, a library path (relative to the scene, or /-rooted), or <plugin id>:<name>. */
  base: string
  /** Patches and additions in file order, as written (shape-checked only; I2 checks them against the base). */
  lights: Array<Record<string, unknown> & { id: string }>
  set: Record<string, SetValue>
}

export interface SceneDefaults { camera: string | null; time: number; range: [number, number] | null; size: [number, number] | null }

export type Interp = 'step' | 'linear' | 'smooth'
export interface Key<V> { t: number; value: V; interp?: Interp }
export type ItemProperty = 'position' | 'rotation' | 'scale' | 'visible'
export type CameraProperty = 'position' | 'target' | 'fov' | 'height'
/** A key track's `interp` is the track default after normalising (`step` for `visible`, else `linear`); a key's own `interp` is kept only when written. */
export interface ItemKeyTrack { kind: 'item'; item: string; property: ItemProperty; interp: Interp; keys: Array<Key<Vec3 | boolean>> }
export interface CameraKeyTrack { kind: 'camera'; camera: string; property: CameraProperty; interp: Interp; keys: Array<Key<Vec3 | number>> }
export interface LookdevKeyTrack { kind: 'lookdev'; path: string; interp: Interp; keys: Array<Key<SetValue>> }
export interface ActionSegment { clip: string; clipFile?: string; from: number; to: number; offset: number; speed: number; loop: boolean; sample?: number; inPlace: boolean }
export interface ActionTrack { kind: 'actions'; item: string; actions: ActionSegment[] }
export type Track = ItemKeyTrack | CameraKeyTrack | LookdevKeyTrack | ActionTrack
export interface Shot { name: string; camera: string; from: number; to: number; set: Record<string, SetValue> }
export interface Timeline { duration: number; fps: number; tracks: Track[]; shots: Shot[] }

export interface SceneDoc {
  bowerbird: 'scene'
  version: 1 | 2
  name: string
  coordinates: Coordinates
  items: SceneItem[]
  cameras: Record<string, CameraDef>
  lookdev: SceneLookdev | null
  /** Always present; a v1 file gets { camera: null, time: 0, range: null, size: null }. */
  defaults: SceneDefaults
  timeline: Timeline | null
}

export type SceneErrorCode =
  | 'json' | 'notScene' | 'version' | 'unknownField' | 'required' | 'type' | 'enum' | 'range'
  | 'degenerateCamera' | 'cameraConflict'
  | 'v2Field' | 'duplicateName' | 'unknownItem' | 'unknownCamera' | 'order'
  | 'overlap' | 'duplicateTrack' | 'clipAndActions' | 'setPath' | 'interp' | 'needsTimeline'
  | 'duplicateShot' | 'duplicateLight'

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

type Version = 1 | 2
const ITEM_FIELDS_V1 = ['name', 'file', 'position', 'rotation', 'scale', 'clip', 'visible'] as const
const ITEM_FIELDS_V2 = [...ITEM_FIELDS_V1, 'tags', 'clipFile'] as const
const SCENE_FIELDS_V1 = ['bowerbird', 'version', 'name', 'coordinates', 'items', 'cameras'] as const
const SCENE_FIELDS_V2 = ['bowerbird', 'version', 'name', 'coordinates', 'lookdev', 'defaults', 'items', 'cameras', 'timeline'] as const
/** Version 2 fields: at the top level, and on an item. */
const V2_ONLY = ['lookdev', 'defaults', 'timeline'] as const
const ITEM_V2_ONLY = ['tags', 'clipFile'] as const

function checkItem(v: unknown, f: string, index: number, version: Version): SceneItem {
  const o = obj(v, f)
  if (version === 1) for (const k of ITEM_V2_ONLY) if (o[k] !== undefined) throw new SceneError(join(f, k), 'v2Field', { field: k })
  known(o, f, version === 1 ? ITEM_FIELDS_V1 : ITEM_FIELDS_V2)
  const file = str(required(o, 'file', f), join(f, 'file'))
  const explicitName = o.name !== undefined
  const name = explicitName ? str(o.name, join(f, 'name')) : (stemOf(file) || `#${index + 1}`)
  const position: Vec3 = o.position === undefined ? [0, 0, 0] : vec3(o.position, join(f, 'position'))
  const rotation: Vec3 = o.rotation === undefined ? [0, 0, 0] : vec3(o.rotation, join(f, 'rotation'))
  const scale = checkScale(o.scale, join(f, 'scale'))
  const clip = o.clip === undefined ? undefined : str(o.clip, join(f, 'clip'))
  const visible = o.visible === undefined ? true : bool(o.visible, join(f, 'visible'))
  let tags: string[] = []
  if (o.tags !== undefined) {
    if (!Array.isArray(o.tags)) throw new SceneError(join(f, 'tags'), 'type', { expected: 'string[]' })
    tags = o.tags.map((t, i) => str(t, join(join(f, 'tags'), i)))
  }
  const clipFile = o.clipFile === undefined ? undefined : str(o.clipFile, join(f, 'clipFile'))
  // clipFile names the file `clip` is in: alone it says nothing
  if (clipFile !== undefined && clip === undefined) throw new SceneError(join(f, 'clip'), 'required')
  return {
    name, explicitName, file, position, rotation, scale, ...(clip !== undefined ? { clip } : {}), visible,
    tags, ...(clipFile !== undefined ? { clipFile } : {})
  }
}

/* ───────────── set paths and values (lookdev.set, shots[].set, lookdev tracks) ───────────── */

/**
 * `post.steps[1].params.x` → [{key:'post'},{key:'steps'},{index:1},{key:'params'},{key:'x'}]; throws
 * SceneError(field, 'setPath', { reason }). Only the writing is checked here; whether the path exists in the base
 * LookDev is checked when the look is composed.
 */
export function parseSetPath(path: string, field: string): SetPathSegment[] {
  const fail = (reason: string): never => { throw new SceneError(field, 'setPath', { reason }) }
  if (typeof path !== 'string' || !path) return fail('the path is empty')
  const out: SetPathSegment[] = []
  let i = 0
  const key = (): void => {
    let j = i
    while (j < path.length && path[j] !== '.' && path[j] !== '[' && path[j] !== ']') j++
    if (j === i) fail(i === 0 ? 'the path must start with a name' : `a name is missing at character ${i + 1}`)
    out.push({ key: path.slice(i, j) })
    i = j
  }
  key()
  while (i < path.length) {
    const c = path[i]
    if (c === '.') { i++; key(); continue }
    if (c === '[') {
      const close = path.indexOf(']', i)
      if (close < 0) fail(`"[" at character ${i + 1} is not closed`)
      const inner = path.slice(i + 1, close)
      if (!/^\d+$/.test(inner)) fail(`"[${inner}]" is not an index such as [0]`)
      out.push({ index: Number(inner) })
      i = close + 1
      continue
    }
    fail(`unexpected "${c}" at character ${i + 1}`)
  }
  return out
}

/** One path in a canonical spelling, to tell whether two tracks change the same value. */
function pathKey(segs: SetPathSegment[]): string {
  return segs.map(s => ('index' in s ? `[${s.index}]` : `.${s.key}`)).join('')
}

function setValue(v: unknown, f: string): SetValue {
  if (typeof v === 'number') return num(v, f)
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') { if (!isColor(v)) throw new SceneError(f, 'type', { expected: '#RRGGBB' }); return v }
  if (Array.isArray(v) && v.length) return v.map((x, i) => num(x, join(f, i)))
  throw new SceneError(f, 'type', { expected: 'number | boolean | number[] | #RRGGBB' })
}

/** The type and shape of a value, as an error names it: `number`, `boolean`, `#RRGGBB`, `number[3]`. */
function shapeOf(v: SetValue): string {
  return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : typeof v === 'string' ? '#RRGGBB' : `number[${v.length}]`
}

const setField = (f: string, path: string): string => `${f}[${JSON.stringify(path)}]`

function checkSet(v: unknown, f: string): Record<string, SetValue> {
  const o = obj(v, f)
  const out: Record<string, SetValue> = {}
  for (const [k, x] of Object.entries(o)) {
    const kf = setField(f, k)
    parseSetPath(k, kf)
    out[k] = setValue(x, kf)
  }
  return out
}

/* ───────────── version 2: lookdev, defaults, timeline ───────────── */

function checkSceneLookdev(v: unknown, f: string): SceneLookdev {
  if (typeof v === 'string') return { base: str(v, f), lights: [], set: {} }
  if (!isObj(v)) throw new SceneError(f, 'type', { expected: 'string | { base, lights, set }' })
  known(v, f, ['base', 'lights', 'set'])
  const base = str(required(v, 'base', f), join(f, 'base'))
  const lightsRaw = v.lights ?? []
  if (!Array.isArray(lightsRaw)) throw new SceneError(join(f, 'lights'), 'type', { expected: 'array' })
  const seen = new Map<string, number>()
  const lights = lightsRaw.map((l, i) => {
    const lf = join(join(f, 'lights'), i)
    const o = obj(l, lf)
    const id = str(required(o, 'id', lf), join(lf, 'id'))
    const other = seen.get(id)
    if (other !== undefined) throw new SceneError(join(lf, 'id'), 'duplicateLight', { id, other: join(join(f, 'lights'), other) })
    seen.set(id, i)
    return structuredClone(o) as Record<string, unknown> & { id: string }
  })
  const set = v.set === undefined ? {} : checkSet(v.set, join(f, 'set'))
  return { base, lights, set }
}

const INTERPS: readonly Interp[] = ['step', 'linear', 'smooth']
const ITEM_PROPERTIES: readonly ItemProperty[] = ['position', 'rotation', 'scale', 'visible']
const CAMERA_PROPERTIES: readonly CameraProperty[] = ['position', 'target', 'fov', 'height']

interface TimelineContext { duration: number; items: SceneItem[]; cameras: Record<string, CameraDef> }

/** An item named by a track: there must be exactly one item with that name. */
function itemRef(v: unknown, f: string, items: SceneItem[]): string {
  const name = str(v, f)
  const found = items.flatMap((it, i) => (it.name === name ? [i] : []))
  if (!found.length) throw new SceneError(f, 'unknownItem', { item: name, items: [...new Set(items.map(it => it.name))].join(', ') })
  if (found.length > 1) throw new SceneError(f, 'duplicateName', { name, items: found.join(', ') })
  return name
}

function cameraRef(v: unknown, f: string, cameras: Record<string, CameraDef>): string {
  const name = str(v, f)
  if (!Object.hasOwn(cameras, name)) throw new SceneError(f, 'unknownCamera', { camera: name, cameras: Object.keys(cameras).join(', ') })
  return name
}

function arrayOf(v: unknown, f: string, nonEmpty: boolean): unknown[] {
  if (!Array.isArray(v)) throw new SceneError(f, 'type', { expected: 'array' })
  if (nonEmpty && !v.length) throw new SceneError(f, 'type', { expected: 'non-empty array' })
  return v
}

function checkKeys<V>(o: Obj, f: string, duration: number, stepOnly: boolean, value: (v: unknown, f: string) => V): Array<Key<V>> {
  const raw = arrayOf(required(o, 'keys', f), join(f, 'keys'), true)
  let prev: number | undefined
  return raw.map((k, i) => {
    const kf = join(join(f, 'keys'), i)
    const ko = obj(k, kf)
    known(ko, kf, ['t', 'value', 'interp'])
    const t = num(required(ko, 't', kf), join(kf, 't'), 0, duration)
    if (prev !== undefined && t <= prev) throw new SceneError(join(kf, 't'), 'order', { prev })
    prev = t
    const val = value(required(ko, 'value', kf), join(kf, 'value'))
    if (ko.interp === undefined) return { t, value: val }
    const interp = oneOf(ko.interp, join(kf, 'interp'), INTERPS)
    if (stepOnly && interp !== 'step') throw new SceneError(join(kf, 'interp'), 'interp')
    return { t, value: val, interp }
  })
}

function trackInterp(o: Obj, f: string, stepOnly: boolean): Interp {
  if (o.interp === undefined) return stepOnly ? 'step' : 'linear'
  const interp = oneOf(o.interp, join(f, 'interp'), INTERPS)
  if (stepOnly && interp !== 'step') throw new SceneError(join(f, 'interp'), 'interp')
  return interp
}

function checkSegments(v: unknown, f: string, duration: number, what: string): void {
  // callers have checked each segment's from < to; here: in order of `from`, no two overlapping
  const segs = v as Array<{ from: number; to: number }>
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1]!, cur = segs[i]!
    if (cur.from >= prev.to) continue
    if (cur.to > prev.from) {
      throw new SceneError(join(f, i), 'overlap', { other: `${what}[${i - 1}]`, from: Math.max(cur.from, prev.from), to: Math.min(cur.to, prev.to) })
    }
    throw new SceneError(join(join(f, i), 'from'), 'range', { min: prev.to, max: duration })
  }
}

/** `from` and `to` of a segment or shot: inside the timeline, `from` before `to`. */
function span(o: Obj, f: string, duration: number): { from: number; to: number } {
  const from = num(required(o, 'from', f), join(f, 'from'), 0, duration)
  const to = num(required(o, 'to', f), join(f, 'to'), 0, duration)
  if (to <= from) throw new SceneError(join(f, 'to'), 'range', { min: from, max: duration })
  return { from, to }
}

function checkAction(v: unknown, f: string, duration: number): ActionSegment {
  const o = obj(v, f)
  known(o, f, ['clip', 'clipFile', 'from', 'to', 'offset', 'speed', 'loop', 'sample', 'inPlace'])
  const clip = str(required(o, 'clip', f), join(f, 'clip'))
  const clipFile = o.clipFile === undefined ? undefined : str(o.clipFile, join(f, 'clipFile'))
  const { from, to } = span(o, f, duration)
  const offset = o.offset === undefined ? 0 : num(o.offset, join(f, 'offset'), 0)
  const speed = o.speed === undefined ? 1 : num(o.speed, join(f, 'speed'), 0, Infinity, true)
  const loop = o.loop === undefined ? true : bool(o.loop, join(f, 'loop'))
  const sample = o.sample === undefined ? undefined : num(o.sample, join(f, 'sample'), 0, Infinity, true)
  const inPlace = o.inPlace === undefined ? false : bool(o.inPlace, join(f, 'inPlace'))
  return { clip, ...(clipFile !== undefined ? { clipFile } : {}), from, to, offset, speed, loop, ...(sample !== undefined ? { sample } : {}), inPlace }
}

function itemValue(property: ItemProperty): (v: unknown, f: string) => Vec3 | boolean {
  switch (property) {
    case 'visible': return bool
    case 'scale': return checkScale
    default: return vec3
  }
}

function cameraValue(property: CameraProperty): (v: unknown, f: string) => Vec3 | number {
  switch (property) {
    case 'fov': return (v, f) => num(v, f, 1, 179)
    case 'height': return (v, f) => num(v, f, 0, Infinity, true)
    default: return vec3
  }
}

function checkTrack(v: unknown, f: string, ctx: TimelineContext): { track: Track; key: string } {
  const o = obj(v, f)
  if (o.item !== undefined) {
    if (o.actions !== undefined) {
      known(o, f, ['item', 'actions'])
      const item = itemRef(o.item, join(f, 'item'), ctx.items)
      const af = join(f, 'actions')
      const actions = arrayOf(o.actions, af, true).map((a, i) => checkAction(a, join(af, i), ctx.duration))
      checkSegments(actions, af, ctx.duration, 'actions')
      return { track: { kind: 'actions', item, actions }, key: `item\u0000${item}\u0000actions` }
    }
    known(o, f, ['item', 'property', 'interp', 'keys'])
    const item = itemRef(o.item, join(f, 'item'), ctx.items)
    const property = oneOf(required(o, 'property', f), join(f, 'property'), ITEM_PROPERTIES)
    const interp = trackInterp(o, f, property === 'visible')
    const keys = checkKeys(o, f, ctx.duration, property === 'visible', itemValue(property))
    return { track: { kind: 'item', item, property, interp, keys }, key: `item\u0000${item}\u0000${property}` }
  }
  if (o.camera !== undefined) {
    known(o, f, ['camera', 'property', 'interp', 'keys'])
    const camera = cameraRef(o.camera, join(f, 'camera'), ctx.cameras)
    const property = oneOf(required(o, 'property', f), join(f, 'property'), CAMERA_PROPERTIES)
    const projection = ctx.cameras[camera]!.projection
    if ((property === 'fov' && projection === 'ortho') || (property === 'height' && projection === 'persp')) {
      throw new SceneError(join(f, 'property'), 'cameraConflict', { projection })
    }
    const interp = trackInterp(o, f, false)
    const keys = checkKeys(o, f, ctx.duration, false, cameraValue(property))
    return { track: { kind: 'camera', camera, property, interp, keys }, key: `camera\u0000${camera}\u0000${property}` }
  }
  if (o.lookdev !== undefined) {
    known(o, f, ['lookdev', 'interp', 'keys'])
    const path = str(o.lookdev, join(f, 'lookdev'))
    const segs = parseSetPath(path, join(f, 'lookdev'))
    const interp = trackInterp(o, f, false)
    const keys = checkKeys(o, f, ctx.duration, false, setValue)
    const shape = shapeOf(keys[0]!.value)
    keys.forEach((k, i) => {
      if (shapeOf(k.value) !== shape) throw new SceneError(join(join(join(f, 'keys'), i), 'value'), 'type', { expected: shape })
    })
    return { track: { kind: 'lookdev', path, interp, keys }, key: `lookdev\u0000${pathKey(segs)}` }
  }
  throw new SceneError(f, 'required', { one: 'item, camera, lookdev' })
}

function checkShot(v: unknown, f: string, ctx: TimelineContext): Shot {
  const o = obj(v, f)
  known(o, f, ['name', 'camera', 'from', 'to', 'set'])
  const name = str(required(o, 'name', f), join(f, 'name'))
  const camera = cameraRef(required(o, 'camera', f), join(f, 'camera'), ctx.cameras)
  const { from, to } = span(o, f, ctx.duration)
  const set = o.set === undefined ? {} : checkSet(o.set, join(f, 'set'))
  return { name, camera, from, to, set }
}

function checkTimeline(v: unknown, f: string, items: SceneItem[], cameras: Record<string, CameraDef>): Timeline {
  const o = obj(v, f)
  known(o, f, ['duration', 'fps', 'tracks', 'shots'])
  const duration = num(required(o, 'duration', f), join(f, 'duration'), 0, Infinity, true)
  const fps = o.fps === undefined ? 30 : num(o.fps, join(f, 'fps'), 0, 240, true)
  const ctx: TimelineContext = { duration, items, cameras }
  const tf = join(f, 'tracks')
  const seen = new Map<string, number>()
  const tracks = arrayOf(o.tracks ?? [], tf, false).map((t, i) => {
    const { track, key } = checkTrack(t, join(tf, i), ctx)
    const other = seen.get(key)
    if (other !== undefined) throw new SceneError(join(tf, i), 'duplicateTrack', { other: `tracks[${other}]` })
    seen.set(key, i)
    return track
  })
  const sf = join(f, 'shots')
  const names = new Map<string, number>()
  const shots = arrayOf(o.shots ?? [], sf, false).map((s, i) => {
    const shot = checkShot(s, join(sf, i), ctx)
    const other = names.get(shot.name)
    if (other !== undefined) throw new SceneError(join(join(sf, i), 'name'), 'duplicateShot', { name: shot.name, other: join(sf, other) })
    names.set(shot.name, i)
    return shot
  })
  checkSegments(shots, sf, duration, 'shots')
  return { duration, fps, tracks, shots }
}

function checkDefaults(v: unknown, f: string, cameras: Record<string, CameraDef>, timeline: Timeline | null): SceneDefaults {
  if (v === undefined) return { camera: null, time: 0, range: null, size: null }
  const o = obj(v, f)
  known(o, f, ['camera', 'time', 'range', 'size'])
  const camera = o.camera === undefined ? null : cameraRef(o.camera, join(f, 'camera'), cameras)
  let range: [number, number] | null = null
  if (o.range !== undefined) {
    const rf = join(f, 'range')
    if (!timeline) throw new SceneError(rf, 'needsTimeline')
    if (!Array.isArray(o.range) || o.range.length !== 2) throw new SceneError(rf, 'type', { expected: 'number[2]' })
    const r = o.range.map((x, i) => num(x, join(rf, i), 0, timeline.duration)) as [number, number]
    if (r[1] <= r[0]) throw new SceneError(join(rf, 1), 'range', { min: r[0], max: timeline.duration })
    range = r
  }
  const tf = join(f, 'time')
  let time = 0
  if (o.time !== undefined) {
    if (timeline) {
      const [lo, hi] = range ?? [0, timeline.duration]
      time = num(o.time, tf, lo, hi)
    } else {
      time = num(o.time, tf, 0)
    }
  }
  let size: [number, number] | null = null
  if (o.size !== undefined) {
    const sf = join(f, 'size')
    if (!Array.isArray(o.size) || o.size.length !== 2) throw new SceneError(sf, 'type', { expected: 'integer[2]' })
    size = o.size.map((x, i) => {
      const n = num(x, join(sf, i), 1, 8192)
      if (!Number.isInteger(n)) throw new SceneError(join(sf, i), 'type', { expected: 'integer' })
      return n
    }) as [number, number]
  }
  return { camera, time, range, size }
}

/** Check a parsed JSON value as a Bowerbird scene document; throws `SceneError` naming the field. */
export function checkScene(v: unknown): SceneDoc {
  const o = obj(v, '')
  if (o.bowerbird !== 'scene') throw new SceneError('bowerbird', 'notScene')
  if (o.version !== 1 && o.version !== 2) throw new SceneError('version', 'version', { supported: '1, 2' })
  const version = o.version as Version
  if (version === 1) for (const k of V2_ONLY) if (o[k] !== undefined) throw new SceneError(k, 'v2Field', { field: k })
  known(o, '', version === 1 ? SCENE_FIELDS_V1 : SCENE_FIELDS_V2)
  const name = o.name === undefined ? '' : str(o.name, 'name')
  const coordinates = o.coordinates === undefined ? 'gltf' : oneOf(o.coordinates, 'coordinates', COORDS)
  const itemsRaw = required(o, 'items', '')
  if (!Array.isArray(itemsRaw)) throw new SceneError('items', 'type', { expected: 'array' })
  const items = itemsRaw.map((it, i) => checkItem(it, join('items', i), i, version))
  const cameras = checkCameras(o.cameras, 'cameras')
  const lookdev = o.lookdev === undefined ? null : checkSceneLookdev(o.lookdev, 'lookdev')
  const timeline = o.timeline === undefined ? null : checkTimeline(o.timeline, 'timeline', items, cameras)
  const defaults = checkDefaults(o.defaults, 'defaults', cameras, timeline)
  for (const t of timeline?.tracks ?? []) {
    if (t.kind !== 'actions') continue
    const i = items.findIndex(it => it.name === t.item)
    if (items[i]!.clip !== undefined) throw new SceneError(join(join('items', i), 'clip'), 'clipAndActions', { item: t.item })
  }
  return { bowerbird: 'scene', version, name, coordinates, items, cameras, lookdev, defaults, timeline }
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
