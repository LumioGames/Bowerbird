/**
 * A version 3 scene at one moment (scene-plugin.md「时间轴」, scenes.md「时间轴」「动作轨道」): every object's transform
 * relative to its parent, the keyed values of its components, the shot and camera of the moment, each animator's pose,
 * and the LookDev values the timeline sets (`trackSetPath`). Pure and deterministic — no clock, no randomness, input
 * never changed — because the viewer, thumbnails, the grid's hover and `bb render` all evaluate here and must agree to
 * the byte. Keys, interpolation, clip segments, `sample`, `offset` and `speed` mean what they meant in version 2.
 * Which value wins where several write it: key tracks → the camera's volume → the global volume and light objects →
 * the base (the order `momentLook` composes in, shared/scene/compose.ts).
 */
import { globalVolume, trackSetPath } from './look.js'
import type { SceneIndex } from './paths.js'
import { parseSetPath, pathKey } from './setpath.js'
import { isClipTrack } from './types.js'
import type {
  AnimatorComponent, ClipSegmentV3, ClipTrackV3, Interp, KeyTrackV3, KeyV3, SceneDocV3, SceneObject, SetValue, ShotV3, Vec3
} from './types.js'

/* ───────────── interpolation (as version 2) ───────────── */

type Value = Vec3 | number | boolean | SetValue | number[]

const hexToRgb = (h: string): [number, number, number] =>
  [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]

function toComps(v: unknown): number[] {
  if (typeof v === 'number') return [v]
  if (typeof v === 'string') return hexToRgb(v).map(c => c * 255)
  return v as number[]
}

function fromComps(like: unknown, c: number[]): Value {
  if (typeof like === 'number') return c[0]!
  if (typeof like === 'string') return '#' + c.map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')
  return c
}

/** Monotone cubic tangents (Fritsch–Carlson) for one component over all keys. */
function tangents(ts: number[], ys: number[]): number[] {
  const n = ts.length
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1]! - ys[i]!) / (ts[i + 1]! - ts[i]!))
  const m: number[] = new Array(n).fill(0)
  m[0] = d[0]!
  m[n - 1] = d[n - 2]!
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2
  for (let i = 0; i < n - 1; i++) {
    const di = d[i]!
    if (di === 0) { m[i] = 0; m[i + 1] = 0; continue }
    const a = m[i]! / di
    const b = m[i + 1]! / di
    const s = a * a + b * b
    if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * di; m[i + 1] = k * b * di }
  }
  return m
}

/**
 * Value of a key track at `t` (scenes.md「关键帧轨道」): `step` holds, `linear` per component, `smooth` monotone cubic;
 * a key's `interp` rules the span after it; booleans always step; colours per sRGB channel. Before the first key the
 * first value, after the last the last. `keys` must be non-empty and ordered by time. A `null` value (volume and light
 * properties) is held like any step value: the caller reads it as "nothing set".
 */
export function sampleKeys<V = Value>(keys: ReadonlyArray<KeyV3<V>>, trackInterp: Interp, t: number): V {
  const first = keys[0]!
  const last = keys[keys.length - 1]!
  const held = (v: unknown): V => (typeof v === 'string' ? fromComps(v, toComps(v)) : v) as V
  if (t <= first.t) return held(first.value)
  if (t >= last.t) return held(last.value)
  let i = 0
  while (i < keys.length - 2 && t >= keys[i + 1]!.t) i++
  const a = keys[i]!
  const b = keys[i + 1]!
  const mode = typeof a.value === 'boolean' ? 'step' : (a.interp ?? trackInterp)
  if (mode === 'step') return held(a.value)
  const ca = toComps(a.value)
  const cb = toComps(b.value)
  const dt = b.t - a.t
  const u = (t - a.t) / dt
  if (mode === 'linear') return fromComps(a.value, ca.map((x, k) => x + (cb[k]! - x) * u)) as V
  // the tangents come from the run of keys with values around this span (a `null` key ends a run; parse keeps it
  // off both ends of a blend), which is every key of a track without `null`
  let lo = i
  let hi = i + 1
  while (lo > 0 && keys[lo - 1]!.value !== null) lo--
  while (hi < keys.length - 1 && keys[hi + 1]!.value !== null) hi++
  const run = keys.slice(lo, hi + 1)
  const ts = run.map(k => k.t)
  const all = run.map(k => toComps(k.value))
  const j = i - lo
  const u2 = u * u
  const u3 = u2 * u
  const h00 = 2 * u3 - 3 * u2 + 1
  const h10 = u3 - 2 * u2 + u
  const h01 = -2 * u3 + 3 * u2
  const h11 = u3 - u2
  return fromComps(a.value, ca.map((x, k) => {
    const m = tangents(ts, all.map(c => c[k]!))
    return h00 * x + h10 * dt * m[j]! + h01 * cb[k]! + h11 * dt * m[j + 1]!
  })) as V
}

/* ───────────── what one moment is ───────────── */

/** An object's transform relative to its parent, in the scene's coordinates (rotation in degrees). */
export interface TransformV3 { position: Vec3; rotation: Vec3; scale: Vec3; visible: boolean }

/** One clip at one clip time (`time` before wrapping: the runtime wraps when `loop`, else holds at the ends). Same shape as version 2's `PoseState`. */
export interface ClipPose { clip: string; clipFile: string | null; time: number; loop: boolean; inPlace: boolean }

export interface MomentV3 {
  time: number
  /** Every object (tree order), its file values with its transform key tracks applied. */
  transforms: Record<string, TransformV3>
  /** Values of component key tracks at `time`: object path → component → property → value (a track at a `null` key is left out). */
  keyed: Record<string, Record<string, Record<string, unknown>>>
  /** The shot playing (`[from, to)`), or null. */
  shot: ShotV3 | null
  /** Path of the camera of the moment: the shot's, else `defaults.camera`, else null (free camera). */
  camera: string | null
  /** Every object with an `animator`: its pose (null: the rest pose). */
  poses: Record<string, ClipPose | null>
  /** Every LookDev value the timeline sets at `time` (volume and light tracks; a moving light's position), with where it applies; a track at a `null` key sets none. */
  look: LookKey[]
  /** The values of `look` that apply seen through `camera` (`lookSet`). */
  set: Record<string, SetValue>
}

/**
 * One LookDev value the timeline sets. `scope`: `global` — a track on the global volume, or on a light that patches
 * the global base (both left out under a camera whose volume has its own `lookdev`); `light` — an added light (always
 * applies); `camera` — a track on a camera's volume (applies only when the picture comes from that camera).
 */
export interface LookKey { object: string; path: string; value: SetValue; scope: 'global' | 'light' | 'camera' }

/**
 * The LookDev values of `look` that apply to a picture from `cameraPath` (null: no camera), by LookDev path. A camera
 * whose volume has its own `lookdev` keeps only its own and the added lights' values.
 */
export function lookSet(index: SceneIndex, look: readonly LookKey[], cameraPath: string | null): Record<string, SetValue> {
  const own = cameraPath !== null && index.get(cameraPath)?.object.components?.volume?.lookdev !== undefined
  const out: Record<string, SetValue> = {}
  for (const k of look) {
    if (k.scope === 'camera' ? k.object !== cameraPath : k.scope === 'global' && own) continue
    out[k.path] = k.value
  }
  return out
}

const ZERO: Vec3 = [0, 0, 0]
const ONE: Vec3 = [1, 1, 1]
/** LookDev light types that have a position (as `volumeLook` takes them). */
const POSITIONED: readonly unknown[] = ['point', 'spot']

/** A scale as three numbers. */
export function scale3(s: number | Vec3 | undefined): Vec3 {
  return s === undefined ? [...ONE] : typeof s === 'number' ? [s, s, s] : [...s]
}

/** An object's file transform (absent fields: 0, 0, 1, visible). */
export function fileTransform(o: SceneObject): TransformV3 {
  return {
    position: o.position ? [...o.position] : [...ZERO],
    rotation: o.rotation ? [...o.rotation] : [...ZERO],
    scale: scale3(o.scale),
    visible: o.visible !== false
  }
}

const interpOf = (t: KeyTrackV3): Interp => t.interp ?? (!t.component && t.property === 'visible' ? 'step' : 'linear')

/** A scale key track's keys with every value three numbers (a key may write one number). */
function scaleKeys(keys: KeyV3[]): Array<KeyV3<Vec3>> {
  return keys.map(k => ({ ...k, value: scale3(k.value as number | Vec3) }))
}

/** The tracks of a scene bound to object paths (a track may name its object by name alone). */
export interface BoundTracks {
  /** Key tracks, each with the path of its object, in file order. */
  keys: Array<{ path: string; track: KeyTrackV3; index: number }>
  /** The clip track of each object that has one. */
  clips: Map<string, ClipTrackV3>
}

export function bindTracks(doc: SceneDocV3, index: SceneIndex): BoundTracks {
  const keys: BoundTracks['keys'] = []
  const clips = new Map<string, ClipTrackV3>()
  ;(doc.timeline?.tracks ?? []).forEach((track, i) => {
    const path = index.resolve(track.object).path
    if (isClipTrack(track)) clips.set(path, track)
    else if (track.keys.length > 0) keys.push({ path, track, index: i })
  })
  return { keys, clips }
}

/** The shot playing at `t`: the first with `from ≤ t < to`. */
export function shotAt(doc: SceneDocV3, t: number): ShotV3 | null {
  return doc.timeline?.shots.find(s => s.from <= t && t < s.to) ?? null
}

/** The camera of moment `t` as a path: the shot's, else `defaults.camera`, else null. */
export function cameraAt(doc: SceneDocV3, index: SceneIndex, t: number): string | null {
  const shot = shotAt(doc, t)
  const ref = shot ? shot.camera : doc.defaults?.camera
  return ref === undefined ? null : index.resolve(ref).path
}

function activeSegment(segs: ClipSegmentV3[], t: number): ClipSegmentV3 | null {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    if (s.from <= t && (t < s.to || (i === segs.length - 1 && t === s.to))) return s
  }
  return null
}

/** A clip segment's pose at `t`: clip time = offset + (t − from) × speed, `t` held on the `sample` grid. */
function segmentPose(seg: ClipSegmentV3, t: number): ClipPose {
  const offset = seg.offset ?? 0
  const speed = seg.speed ?? 1
  const tq = seg.sample ? seg.from + Math.floor((t - seg.from) * seg.sample) / seg.sample : t
  return { clip: seg.clip, clipFile: seg.clipFile ?? null, time: offset + (tq - seg.from) * speed, loop: seg.loop ?? true, inPlace: seg.inPlace ?? false }
}

/** An animator's own `clip`, looping on the scene clock (`speed`, `sample`, `inPlace` as on a segment). */
function animatorPose(a: AnimatorComponent, t: number): ClipPose {
  const tq = a.sample ? Math.floor(t * a.sample) / a.sample : t
  return { clip: a.clip!, clipFile: a.clipFile ?? null, time: a.speed !== undefined ? tq * a.speed : tq, loop: true, inPlace: a.inPlace ?? false }
}

/** No transform at all in the file and none keyed: its children's values are scene values as written. */
function isIdentity(o: SceneObject, moving: Set<string>, path: string): boolean {
  if (moving.has(path)) return false
  const p = o.position, r = o.rotation, s = o.scale
  return (!p || (p[0] === 0 && p[1] === 0 && p[2] === 0)) && (!r || (r[0] === 0 && r[1] === 0 && r[2] === 0)) &&
    (s === undefined || (typeof s === 'number' ? s === 1 : s[0] === 1 && s[1] === 1 && s[2] === 1))
}

const rad = (d: number) => (d * Math.PI) / 180

/** v rotated by Euler XYZ degrees (three.js order 'XYZ': Rx · Ry · Rz · v), as look.ts turns a light's position. */
function rotate(v: Vec3, r: Vec3): Vec3 {
  let [x, y, z] = v
  const [cz, sz] = [Math.cos(rad(r[2])), Math.sin(rad(r[2]))]
  ;[x, y] = [x * cz - y * sz, x * sz + y * cz]
  const [cy, sy] = [Math.cos(rad(r[1])), Math.sin(rad(r[1]))]
  ;[x, z] = [x * cy + z * sy, -x * sy + z * cy]
  const [cx, sx] = [Math.cos(rad(r[0])), Math.sin(rad(r[0]))]
  ;[y, z] = [y * cx - z * sx, y * sx + z * cx]
  return [x, y, z]
}

/**
 * A point given in the space of `parent` (null: the scene), in scene space with the ancestors' transforms of this
 * moment. Under ancestors that place nothing the point is returned as written (no arithmetic, so no rounding).
 */
export function pointInScene(index: SceneIndex, transforms: Record<string, TransformV3>, moving: Set<string>, parent: string | null, v: Vec3): Vec3 {
  let plain = true
  for (let at = parent; at !== null; at = index.get(at)!.parent) if (!isIdentity(index.get(at)!.object, moving, at)) { plain = false; break }
  if (plain) return [...v]
  let p = v
  for (let at = parent; at !== null; at = index.get(at)!.parent) {
    const tr = transforms[at]!
    p = [p[0] * tr.scale[0], p[1] * tr.scale[1], p[2] * tr.scale[2]]
    p = rotate(p, tr.rotation)
    p = [p[0] + tr.position[0], p[1] + tr.position[1], p[2] + tr.position[2]]
  }
  return p.map(n => Math.round(n * 1e9) / 1e9 + 0) as Vec3
}

/** v turned back by Euler XYZ degrees: the inverse of `rotate` (Rz⁻¹ · Ry⁻¹ · Rx⁻¹ · v). */
function unrotate(v: Vec3, r: Vec3): Vec3 {
  let [x, y, z] = v
  const [cx, sx] = [Math.cos(rad(-r[0])), Math.sin(rad(-r[0]))]
  ;[y, z] = [y * cx - z * sx, y * sx + z * cx]
  const [cy, sy] = [Math.cos(rad(-r[1])), Math.sin(rad(-r[1]))]
  ;[x, z] = [x * cy + z * sy, -x * sy + z * cy]
  const [cz, sz] = [Math.cos(rad(-r[2])), Math.sin(rad(-r[2]))]
  ;[x, y] = [x * cz - y * sz, x * sz + y * cz]
  return [x, y, z]
}

/**
 * A point in scene space, in the space of `parent` (null: the scene) with the ancestors' transforms of this moment —
 * the inverse of `pointInScene` (what a captured camera position is written as on an object under `parent`). Under
 * ancestors that place nothing the point is returned as written.
 */
export function pointInParent(index: SceneIndex, transforms: Record<string, TransformV3>, moving: Set<string>, parent: string | null, v: Vec3): Vec3 {
  let plain = true
  for (let at = parent; at !== null; at = index.get(at)!.parent) if (!isIdentity(index.get(at)!.object, moving, at)) { plain = false; break }
  if (plain) return [...v]
  const chain: string[] = []
  for (let at = parent; at !== null; at = index.get(at)!.parent) chain.unshift(at)
  let p = v
  for (const at of chain) {
    const tr = transforms[at]!
    p = [p[0] - tr.position[0], p[1] - tr.position[1], p[2] - tr.position[2]]
    p = unrotate(p, tr.rotation)
    p = [p[0] / tr.scale[0], p[1] / tr.scale[1], p[2] / tr.scale[2]]
  }
  return p.map(n => Math.round(n * 1e6) / 1e6 + 0) as Vec3
}

/** The nearest of `parent` and its ancestors whose transform a track moves (null: none does). */
export function movingAncestor(index: SceneIndex, moving: Set<string>, parent: string | null): string | null {
  for (let at = parent; at !== null; at = index.get(at)!.parent) if (moving.has(at)) return at
  return null
}

/** Paths of objects whose transform is keyed (position, rotation or scale). */
export function movingObjects(bound: BoundTracks): Set<string> {
  const out = new Set<string>()
  for (const { path, track } of bound.keys) if (!track.component && track.property !== 'visible') out.add(path)
  return out
}

/** Every light object whose own visibility or an ancestor's a key track drives → the nearest such object (itself first). */
function hiddenByTrack(index: SceneIndex, bound: BoundTracks): Map<string, string> {
  const keyed = new Set<string>()
  for (const { path, track } of bound.keys) if (!track.component && track.property === 'visible') keyed.add(path)
  const out = new Map<string, string>()
  if (keyed.size === 0) return out
  for (const path of index.order) {
    if (!index.get(path)!.object.components?.light) continue
    for (let at: string | null = path; at !== null; at = index.get(at)!.parent) if (keyed.has(at)) { out.set(path, at); break }
  }
  return out
}

/** `visible` holds for the object and every ancestor. */
function chainVisible(index: SceneIndex, path: string, visible: (at: string) => boolean): boolean {
  for (let at: string | null = path; at !== null; at = index.get(at)!.parent) if (!visible(at)) return false
  return true
}

function hasMovingAncestor(index: SceneIndex, moving: Set<string>, path: string): boolean {
  for (let at = index.get(path)!.parent; at !== null; at = index.get(at)!.parent) if (moving.has(at)) return true
  return false
}

/** Evaluate `doc` at `t`. `bound`: its tracks bound once (`bindTracks`), to spare the lookups when called every frame. */
export function evaluateSceneV3(doc: SceneDocV3, index: SceneIndex, t: number, bound: BoundTracks = bindTracks(doc, index)): MomentV3 {
  const transforms: Record<string, TransformV3> = {}
  for (const p of index.order) transforms[p] = fileTransform(index.get(p)!.object)

  const keyed: MomentV3['keyed'] = {}
  for (const { path, track } of bound.keys) {
    if (!track.component) {
      const tr = transforms[path]!
      if (track.property === 'visible') tr.visible = sampleKeys(track.keys as Array<KeyV3<boolean>>, interpOf(track), t)
      else if (track.property === 'scale') tr.scale = sampleKeys(scaleKeys(track.keys), interpOf(track), t)
      else if (track.property === 'position' || track.property === 'rotation') tr[track.property] = sampleKeys(track.keys as Array<KeyV3<Vec3>>, interpOf(track), t)
      continue
    }
    const v = sampleKeys(track.keys, interpOf(track), t)
    if (v === null) continue // a `null` key: the timeline sets nothing here, the object's own value applies
    const forObject = (keyed[path] ??= {})
    ;(forObject[track.component] ??= {})[track.property] = v
  }

  // LookDev values: volume and light tracks by their paths; a light's position as the scene sees it — only where the
  // look writes one (`volumeLook`): a patch of the global base, an added point or spot light
  const global = globalVolume(index)
  const scopeOf = (path: string): LookKey['scope'] => {
    const e = index.get(path)!
    if (e.object.components?.light) return global !== null && e.parent === global.path ? 'global' : 'light'
    return e.object.components?.camera ? 'camera' : 'global'
  }
  const positioned = (path: string, written: boolean): boolean => {
    const e = index.get(path)!
    return global !== null && e.parent === global.path ? written : POSITIONED.includes(e.object.components!.light!.type)
  }
  const moving = movingObjects(bound)
  const look: LookKey[] = []
  const lightPositionKeyed = new Set<string>()
  for (const { path, track } of bound.keys) {
    const p = trackSetPath(index, track)
    if (p === null) continue
    const e = index.get(path)!
    if (!track.component && track.property === 'position') {
      lightPositionKeyed.add(path)
      if (!positioned(path, true)) continue
      look.push({ object: path, path: p, value: pointInScene(index, transforms, moving, e.parent, transforms[path]!.position), scope: scopeOf(path) })
    } else {
      const v = keyed[path]?.[track.component!]?.[track.property]
      if (v !== undefined) look.push({ object: path, path: p, value: v as SetValue, scope: scopeOf(path) })
    }
  }
  // a light under a moving object moves with it
  for (const path of index.order) {
    const e = index.get(path)!
    if (!e.object.components?.light || lightPositionKeyed.has(path) || !hasMovingAncestor(index, moving, path)) continue
    if (!positioned(path, e.object.position !== undefined)) continue
    look.push({ object: path, path: `lights.${e.name}.position`, value: pointInScene(index, transforms, moving, e.parent, transforms[path]!.position), scope: scopeOf(path) })
  }

  // a light the timeline hides (its own visible track, or an ancestor's) is off at that moment; a light the file
  // already turns off stays off (`volumeLook` leaves it out of the look, so no value can turn it back on)
  for (const path of hiddenByTrack(index, bound).keys()) {
    if (!chainVisible(index, path, at => index.get(at)!.object.visible !== false)) continue
    if (chainVisible(index, path, at => transforms[at]!.visible)) continue
    look.push({ object: path, path: `lights.${index.get(path)!.name}.enabled`, value: false, scope: scopeOf(path) })
  }

  const poses: Record<string, ClipPose | null> = {}
  for (const path of index.order) {
    const a = index.get(path)!.object.components?.animator
    if (!a) continue
    const track = bound.clips.get(path)
    if (track) {
      const seg = activeSegment(track.clips, t)
      poses[path] = seg ? segmentPose(seg, t) : null
    } else poses[path] = a.clip !== undefined ? animatorPose(a, t) : null
  }

  const shot = shotAt(doc, t)
  const camera = cameraAt(doc, index, t)
  return { time: t, transforms, keyed, shot, camera, poses, look, set: lookSet(index, look, camera) }
}

/* ───────────── values, tracks and keys of one object ───────────── */

/**
 * The effective values of an object at a moment: `transform` (position, rotation, scale, visible) and every component
 * with its keyed properties in place (a volume's keyed LookDev paths go into its `set`). Copies; the doc is not touched.
 */
export function valuesOf(index: SceneIndex, moment: MomentV3, path: string): Record<string, Record<string, unknown>> {
  const e = index.get(path)
  if (!e) return {}
  const tr = moment.transforms[path]!
  const out: Record<string, Record<string, unknown>> = {
    transform: { position: [...tr.position], rotation: [...tr.rotation], scale: [...tr.scale], visible: tr.visible }
  }
  const keyed = moment.keyed[path] ?? {}
  for (const [type, fields] of Object.entries(e.object.components ?? {})) {
    if (!fields) continue
    const own = structuredClone(fields) as Record<string, unknown>
    const k = keyed[type]
    if (k && type === 'volume') own.set = { ...((own.set as Record<string, unknown> | undefined) ?? {}), ...structuredClone(k) }
    else if (k) Object.assign(own, structuredClone(k))
    out[type] = own
  }
  return out
}

/** How a track property is compared: a volume's LookDev path in one spelling, anything else as written. */
function propKey(component: string | undefined, property: string): string {
  if (component !== 'volume') return property
  const segs = parseSetPath(property)
  return typeof segs === 'string' ? property : pathKey(segs)
}

/**
 * The track that drives `property` of `component` on the object at `path` (`transform` for the object's own
 * position, rotation, scale and visible; any property of `animator` is driven by its clip track), or null.
 */
export function trackFor(doc: SceneDocV3, index: SceneIndex, path: string, component: string, property: string): KeyTrackV3 | ClipTrackV3 | null {
  const comp = component === 'transform' ? undefined : component
  const want = propKey(comp, property)
  for (const track of doc.timeline?.tracks ?? []) {
    let at: string
    try { at = index.resolve(track.object).path } catch { continue }
    if (at !== path) continue
    if (isClipTrack(track)) { if (comp === 'animator') return track; continue }
    if (track.component !== comp) continue
    if (propKey(comp, track.property) === want) return track
  }
  return null
}

/** A key of that track within a millionth of a second of `t` (a clip track has no keys). */
export function keyAtTime(track: KeyTrackV3 | ClipTrackV3 | null, t: number): boolean {
  if (!track || isClipTrack(track)) return false
  return track.keys.some(k => Math.abs(k.t - t) <= 1e-6)
}

/**
 * Where each LookDev path the timeline sets comes from, for errors: `轨道 <object> · <component>.<property>` (a
 * light's position track: `轨道 <object>.position`; a light that moves with its parent: the light object).
 */
export function lookTrackFields(doc: SceneDocV3, index: SceneIndex, bound: BoundTracks = bindTracks(doc, index)): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { path, track } of bound.keys) {
    const p = trackSetPath(index, track)
    if (p !== null) out[p] = track.component ? `轨道 ${path} · ${track.component}.${track.property}` : `轨道 ${path}.${track.property}`
  }
  for (const path of index.order) {
    const e = index.get(path)!
    const p = `lights.${e.name}.position`
    if (e.object.components?.light && out[p] === undefined) out[p] = `${path} 上的 light（随父物体移动的位置）`
  }
  for (const [path, from] of hiddenByTrack(index, bound)) out[`lights.${index.get(path)!.name}.enabled`] ??= `轨道 ${from}.visible`
  return out
}

/* ───────────── playing ───────────── */

/** Whether the scene moves: a timeline, or an animator that plays its own clip. */
export function sceneMoves(doc: SceneDocV3, index: SceneIndex): boolean {
  if (doc.timeline) return true
  return index.order.some(p => index.get(p)!.object.components?.animator?.clip !== undefined)
}

/** The range playing loops: one shot, else `defaults.range`, else the whole timeline; null: no timeline (on and on). */
export function loopRange(doc: SceneDocV3, shot: string | null): [number, number] | null {
  const tl = doc.timeline
  if (!tl) return null
  const s = shot ? tl.shots.find(x => x.name === shot) : undefined
  if (s) return [s.from, s.to]
  return doc.defaults?.range ? [doc.defaults.range[0], doc.defaults.range[1]] : [0, tl.duration]
}

/** `dt` seconds later while playing; past the end of `range` it comes round to its start. */
export function advance(t: number, dt: number, range: [number, number] | null): number {
  const next = t + dt
  if (!range) return next
  const [a, b] = range
  if (b <= a || next < b) return next
  return a + ((next - b) % (b - a))
}

/** Where the scene opens: `defaults.time`, else 0. */
export function openingTime(doc: SceneDocV3): number { return doc.defaults?.time ?? 0 }

/**
 * Per object with a `model`: its position (relative to its parent) at `defaults.time`, then the value of every key of
 * its own `position` track — where the fixed shadow region has to reach (scenes.md「阴影」).
 */
export function modelPositionSamples(doc: SceneDocV3, index: SceneIndex, bound: BoundTracks = bindTracks(doc, index)): Record<string, Vec3[]> {
  const at = evaluateSceneV3(doc, index, openingTime(doc), bound)
  const out: Record<string, Vec3[]> = {}
  for (const p of index.order) {
    if (!index.get(p)!.object.components?.model) continue
    const list: Vec3[] = [at.transforms[p]!.position]
    for (const { path, track } of bound.keys) {
      if (path === p && !track.component && track.property === 'position') for (const k of track.keys) list.push([...(k.value as Vec3)] as Vec3)
    }
    out[p] = list
  }
  return out
}

/* ───────────── the look ───────────── */

/** The scene brings its own look: the global volume names a `lookdev` (else it is drawn on the preview look). */
export function hasOwnLook(index: SceneIndex): boolean {
  return globalVolume(index)?.object.components?.volume?.lookdev !== undefined
}

/** A light object that changes something: fields written, a place, or turned off (a patch child with nothing is no change). */
function lightChanges(index: SceneIndex, path: string): boolean {
  const o = index.get(path)!.object
  return Object.keys(o.components?.light ?? {}).length > 0 || o.position !== undefined || o.visible === false
}

/**
 * What the scene changes in its look (for `bb render`'s summary): light objects that change something, the global
 * volume's `set`, each shot's camera volume `set`, the LookDev paths of key tracks; and how many in all.
 */
export interface LookChangesV3 { lights: string[]; set: string[]; shots: Record<string, string[]>; tracks: string[]; count: number }

export function lookChangesV3(doc: SceneDocV3, index: SceneIndex): LookChangesV3 {
  const lights = index.order.filter(p => index.get(p)!.object.components?.light && lightChanges(index, p)).map(p => index.get(p)!.name)
  const set = Object.keys(globalVolume(index)?.object.components?.volume?.set ?? {})
  const shots: Record<string, string[]> = {}
  for (const s of doc.timeline?.shots ?? []) {
    const cam = index.resolve(s.camera).object.components
    const keys = cam?.volume ? Object.keys(cam.volume.set ?? {}) : []
    if (keys.length) shots[s.name] = keys
  }
  const tracks: string[] = []
  for (const track of doc.timeline?.tracks ?? []) {
    if (isClipTrack(track)) continue
    const p = trackSetPath(index, track)
    if (p !== null) tracks.push(p)
  }
  for (const path of hiddenByTrack(index, bindTracks(doc, index)).keys()) tracks.push(`lights.${index.get(path)!.name}.enabled`)
  const count = lights.length + set.length + Object.values(shots).reduce((n, k) => n + k.length, 0) + tracks.length
  return { lights, set, shots, tracks, count }
}

/**
 * Whether anything of the scene changes the look it is drawn on: the global volume's `set`, a camera volume, a light
 * object that changes something, a key track on the look. A scene without a look of its own is then drawn on its
 * preview look with these changes on top; otherwise on the preview look as it is (scenes.md「默认预览设定」).
 */
export function changesLook(doc: SceneDocV3, index: SceneIndex): boolean {
  if (Object.keys(globalVolume(index)?.object.components?.volume?.set ?? {}).length) return true
  for (const p of index.order) {
    const c = index.get(p)!.object.components
    if (c?.camera && c.volume) return true
    if (c?.light && lightChanges(index, p)) return true
  }
  return (doc.timeline?.tracks ?? []).some(t => !isClipTrack(t) && trackSetPath(index, t) !== null) || hiddenByTrack(index, bindTracks(doc, index)).size > 0
}

/** The paths of every object with a `camera` component, in tree order. */
export function cameraPaths(index: SceneIndex): string[] {
  return index.order.filter(p => !!index.get(p)!.object.components?.camera)
}
