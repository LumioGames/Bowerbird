/**
 * Compose a scene's look (scenes.md「画面设定」): the base LookDev as raw JSON, the scene's `lights` patches and `set`
 * values on top, the whole checked by `checkLookdev`. Pure; never changes its inputs. Errors carry the field of the
 * scene file that is wrong (or the one `opts.fieldOf` names for values that come from the timeline) and a code;
 * the web / server code turns them into sentences. `momentLook` is the same for a version 3 scene at one moment
 * (scene-plugin.md「画面 volume」): the volumes and light objects, then the timeline's values.
 */
import { LIGHT_FIELDS, LookdevError, checkLookdev, isColor, resolvePath, type Coordinates, type LightType } from '@bowerbird/three-kit/shared/lookdev/format'
import { fromThreeDir, fromThreePos, toThreeDir, toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import { parseSetPath, SceneError, type SceneLookdev, type SetPathSegment, type SetValue } from './format.js'
import { bindTracks, evaluateSceneV3, lookSet, lookTrackFields, shotAt, type BoundTracks, type LookKey } from '../v3/evaluate.js'
import { trackOriginField } from '../v3/convert.js'
import { trackSetPath, volumeLook, type LegacyPlaces, type VolumeLook } from '../v3/look.js'
import type { SceneIndex } from '../v3/paths.js'
import type { SceneDocV3 } from '../v3/types.js'

/** `noBase`: the base is not there; `badBase`: it is there but is no valid LookDev (`reason` says why). */
export type SceneLookErrorCode = 'noBase' | 'badBase' | 'noLight' | 'lightType' | 'noPath' | 'valueType' | 'invalid'

export class SceneLookError extends Error {
  constructor(readonly field: string, readonly code: SceneLookErrorCode, readonly detail: Record<string, string | number> = {}) {
    super(`${field}: ${code}${Object.keys(detail).length ? ' ' + JSON.stringify(detail) : ''}`)
    this.name = 'SceneLookError'
  }
}

export interface ComposeOptions {
  sceneCoordinates: Coordinates
  /**
   * The scene file's library path. A file the scene writes itself (a light's `hdr`) is read relative to it, like
   * `items[].file`: it goes into the result as a path from the library root (`/…`), so the base's readers find it.
   */
  scenePath: string
  /** Overrides beyond look.set (a SceneState.set), applied after look.set. */
  extraSet?: Record<string, SetValue>
  /** Where a path in extraSet comes from, for errors; default `lookdev.set["<path>"]`. */
  fieldOf?(path: string): string
  /** Name of the base for messages (its path or id). */
  baseName: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const clone = <T>(v: T): T => structuredClone(v)
const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number')
const noNegZero = (v: [number, number, number]): [number, number, number] => [v[0] + 0, v[1] + 0, v[2] + 0]

/** A direction / position written in `from` as the same one in `to`, through three.js space. */
function convert(kind: 'direction' | 'position', v: [number, number, number], from: Coordinates, to: Coordinates): [number, number, number] {
  if (from === to) return v
  const out = kind === 'direction'
    ? fromThreeDir(toThreeDir(v, from), to)
    : fromThreePos(toThreePos(v, from), to)
  return noNegZero(out)
}

/** The shape name an error uses for a settable value. */
function shapeOf(v: unknown): string {
  return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : typeof v === 'string' ? '#RRGGBB' : Array.isArray(v) ? `number[${v.length}]` : 'object'
}

function isSettable(v: unknown): boolean {
  return typeof v === 'number' || typeof v === 'boolean' || isColor(v) || (Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'number'))
}

interface Applied { canon: string; field: string }

export function composeLookdev(baseRaw: Record<string, unknown>, look: SceneLookdev, opts: ComposeOptions): Record<string, unknown> {
  const doc = clone(baseRaw) as Obj
  const base = opts.baseName
  try { checkLookdev(doc) } catch (e) {
    if (!(e instanceof LookdevError)) throw e
    throw new SceneLookError('lookdev.base', 'badBase', { base, reason: `${e.field || '(document)'}: ${e.code}` })
  }
  const baseCoords = (doc.coordinates ?? 'blender') as Coordinates
  const sc = opts.sceneCoordinates

  /* ── lights ── */
  const lights: Obj[] = Array.isArray(doc.lights) ? (doc.lights as Obj[]) : []
  const patchOf = new Map<Obj, number>() // light object in the result -> index of the patch that wrote it
  look.lights.forEach((patch, i) => {
    const field = `lookdev.lights[${i}]`
    const id = patch.id
    const at = lights.findIndex(l => l.id === id)
    const { enabled, ...rest } = patch as Obj
    if (at >= 0) {
      const target = lights[at]!
      if (rest.type !== undefined && rest.type !== target.type) {
        throw new SceneLookError(`${field}.type`, 'lightType', { id, base: String(target.type), scene: String(rest.type) })
      }
      if (enabled === false) { lights.splice(at, 1); return }
      // on: a light the base has off is turned on (one that is on by default gets no `enabled` written)
      if (enabled === true && target.enabled !== undefined) target.enabled = true
      for (const [k, v] of Object.entries(rest)) {
        if (k === 'id' || k === 'type') continue
        target[k] = lightValue(k, clone(v), sc, baseCoords, opts.scenePath)
      }
      patchOf.set(target, i)
      return
    }
    if (rest.type === undefined) throw new SceneLookError(field, 'noLight', { id, base })
    if (enabled === false) return
    const added: Obj = {}
    for (const [k, v] of Object.entries(rest)) added[k] = lightValue(k, clone(v), sc, baseCoords, opts.scenePath)
    lights.push(added)
    patchOf.set(added, i)
  })
  if (Array.isArray(doc.lights) || look.lights.length) doc.lights = lights

  /* ── set ── */
  const applied: Applied[] = []
  const entries: Array<[string, SetValue, string]> = [
    ...Object.entries(look.set).map(([p, v]) => [p, v, `lookdev.set[${JSON.stringify(p)}]`] as [string, SetValue, string]),
    ...Object.entries(opts.extraSet ?? {}).map(([p, v]) => [p, v, opts.fieldOf ? opts.fieldOf(p) : `lookdev.set[${JSON.stringify(p)}]`] as [string, SetValue, string])
  ]
  let afterLights: Obj | null | undefined
  const checkedLights = (): Obj | null => {
    if (afterLights === undefined) {
      try { afterLights = checkLookdev(clone(doc)) as unknown as Obj } catch { afterLights = null }
    }
    return afterLights
  }
  for (const [path, value, field] of entries) {
    const segs = parseSetPath(path, field)
    const noPath = (reason: string): never => { throw new SceneLookError(field, 'noPath', { path, base, reason }) }
    let cur: unknown = doc
    let canon = ''
    let parent: unknown = null
    let last: string | number = ''
    segs.forEach((seg: SetPathSegment, n) => {
      parent = cur
      if ('index' in seg) {
        if (!Array.isArray(cur)) return noPath(`${canon || '(document)'} is not a list`)
        if (seg.index >= cur.length) return noPath(`${canon} has ${cur.length} entries, no [${seg.index}]`)
        last = seg.index
        canon += `[${seg.index}]`
        cur = cur[seg.index]
        return
      }
      if (Array.isArray(cur)) {
        const byId = cur === doc.lights || (isObj(doc.post) && cur === doc.post.steps)
        const i = byId ? cur.findIndex(x => isObj(x) && x.id === seg.key) : -1
        if (i < 0) return noPath(byId ? `${canon} has no entry with id ${seg.key}` : `${canon} is a list, use [index]`)
        last = i
        canon += `[${i}]`
        cur = cur[i]
        return
      }
      if (!isObj(cur)) return noPath(`${canon} has no ${seg.key}`)
      last = seg.key
      const nextCanon = canon ? `${canon}.${seg.key}` : seg.key
      if (Object.prototype.hasOwnProperty.call(cur, seg.key)) { cur = cur[seg.key]; canon = nextCanon; return }
      // A light field the base leaves at its default: take the shape from the checked light.
      if (n === segs.length - 1 && (lights as unknown[]).includes(cur)) {
        const checked = (checkedLights()?.lights as Obj[] | undefined)?.find(l => l.id === (cur as Obj).id)
        const type = (cur as Obj).type as LightType
        if (checked && checked[seg.key] !== undefined && (LIGHT_FIELDS[type].includes(seg.key) || seg.key === 'enabled' || seg.key === 'follow')) {
          cur = checked[seg.key]; canon = nextCanon; return
        }
      }
      return noPath(`${canon || '(document)'} has no ${seg.key}`)
    })
    if (!isSettable(cur)) noPath(`${canon} is not a number, boolean, colour or number list`)
    const expected = shapeOf(cur)
    if (shapeOf(value) !== expected) throw new SceneLookError(field, 'valueType', { path, expected })
    let v: SetValue = Array.isArray(value) ? [...value] : value
    const owner = parent as Obj
    // places and directions are written in the scene's coordinates, as a lights patch writes them (lightValue)
    if ((last === 'direction' || last === 'position') && (lights as unknown[]).includes(owner) && isVec3(v)) v = convert(last, v, sc, baseCoords)
    if (last === 'center' && lights.some(l => l.shadow === owner) && isVec3(v)) v = convert('position', v, sc, baseCoords)
    ;(parent as Record<string | number, unknown>)[last] = v
    applied.push({ canon, field })
  }

  /* ── check the whole ── */
  try { checkLookdev(clone(doc)) } catch (e) {
    if (!(e instanceof LookdevError)) throw e
    throw new SceneLookError(traceField(e.field, applied, lights, patchOf, look), 'invalid', { reason: `${e.field || '(document)'}: ${e.code}`, base })
  }
  return doc
}

/** A light field as the scene wrote it, in the base's terms: directions and positions converted, files from the root. */
function lightValue(key: string, v: unknown, sc: Coordinates, to: Coordinates, scenePath: string): unknown {
  if ((key === 'direction' || key === 'position') && isVec3(v)) return convert(key, v, sc, to)
  if (key === 'shadow' && isObj(v) && isVec3(v.center)) return { ...v, center: convert('position', v.center, sc, to) }
  if (key === 'hdr' && typeof v === 'string') return fromRoot(scenePath, v)
  return v
}

/** A file the scene names, as a path from the library root (`/…`); built-in names and `/` paths as written. */
function fromRoot(scenePath: string, file: string): string {
  if (file.startsWith('builtin:') || file.startsWith('/')) return file
  return '/' + resolvePath(scenePath, file)
}

/** The place in the scene file that wrote the failing LookDev field, or the whole look. */
function traceField(field: string, applied: Applied[], lights: Obj[], patchOf: Map<Obj, number>, look: SceneLookdev): string {
  let best: Applied | null = null
  for (const a of applied) {
    const hit = field === a.canon || field.startsWith(a.canon + '.') || field.startsWith(a.canon + '[')
    if (hit && (!best || a.canon.length >= best.canon.length)) best = a
  }
  if (best) return best.field
  const m = /^lights\[(\d+)\](?:\.([A-Za-z0-9_]+))?/.exec(field)
  if (m) {
    const patch = patchOf.get(lights[Number(m[1])]!)
    if (patch !== undefined) {
      const f = `lookdev.lights[${patch}]`
      return m[2] && Object.prototype.hasOwnProperty.call(look.lights[patch], m[2]) ? `${f}.${m[2]}` : f
    }
  }
  return 'lookdev'
}

/** True when the two raw LookDevs differ only in settable values (numbers, booleans, number lists, colours). */
export function sameShape(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return same(a, b)
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return true
  if (typeof a === 'boolean' && typeof b === 'boolean') return true
  if (isColor(a) && isColor(b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    return a.every((x, i) => same(x, b[i]))
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b)
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]))
  }
  return a === b
}

/* ───────────── version 3: the look of a moment ───────────── */

/** A base LookDev as read: its raw JSON and the name messages give it (its path or id). */
export interface LookBase { raw: Record<string, unknown>; name: string }

/** The field an error about the base of the volume on `objectPath` names (a file read from version 1 or 2: `lookdev.base`). */
export function volumeLookdevField(objectPath: string, legacy: LegacyPlaces | null = null): string {
  return legacy ? 'lookdev.base' : `${objectPath} 上的 volume.lookdev`
}

export interface MomentLookOptions {
  /** The scene file's library path (files the scene writes itself are read relative to it). */
  scenePath: string
  /** The moment's LookDev values (`evaluateSceneV3(…).look`), when evaluated already; default: evaluated at `t`. */
  look?: readonly LookKey[]
  /** The scene's tracks bound once (`bindTracks`), to spare the lookups when called every frame. */
  bound?: BoundTracks
  /** The file was read from version 1 or 2 (shared/read.ts `legacyPlaces`): errors name its own fields. */
  legacy?: LegacyPlaces | null
}

export interface MomentLookResult {
  /** The composed LookDev (raw JSON, checked). */
  raw: Record<string, unknown>
  /** What it was built from (`volumeLook`): base, light objects, the volumes' `set`. */
  volume: VolumeLook
  /** The values put on top of `volume.set`: the camera volume's `set`, then the moment's keyed values. */
  extraSet: Record<string, SetValue>
  /** Equal keys: the same composition (same base, same values on top). */
  key: string
}

/** What the look of a moment is composed from, without composing it. */
function momentValues(doc: SceneDocV3, index: SceneIndex, t: number | null, cameraPath: string | null, opts: Pick<MomentLookOptions, 'look' | 'bound' | 'legacy'>) {
  const volume = volumeLook(doc, index, cameraPath, opts.legacy ?? null)
  const bound = opts.bound ?? bindTracks(doc, index)
  const keyed = t === null ? {} : lookSet(index, opts.look ?? evaluateSceneV3(doc, index, t, bound).look, cameraPath)
  const extraSet = { ...volume.extraSet, ...keyed }
  return { volume, bound, keyed, extraSet, key: JSON.stringify([volume.baseObject, volume.base, extraSet]) }
}

/** `momentLook(…).key` without composing (cheap enough for every frame): equal keys, the same look. */
export function momentLookKey(doc: SceneDocV3, index: SceneIndex, t: number | null, cameraPath: string | null, opts: Pick<MomentLookOptions, 'look' | 'bound'> = {}): string {
  return momentValues(doc, index, t, cameraPath, opts).key
}

/**
 * The look of a version 3 scene at moment `t` seen through `cameraPath` (scene-plugin.md「画面 volume」): the global
 * volume's base, its `set` and the light objects, then the volume of the camera the picture comes from, then the
 * timeline's values — keys win over the camera's volume, which wins over the global volume and light objects, which win
 * over the base. Without a global volume the base is the default preview settings, as before; a camera volume with its
 * own `lookdev` replaces the global look. `base` gives the base LookDev for what `volumeLook` names (null: the preview
 * look). `t` null: no timeline values (and `cameraPath` null for no camera either): the scene's own look. Throws
 * `SceneLookError` / `SceneError` whose field names the object and component (`画面 上的 volume.set["…"]`, a track).
 */
export function momentLook(
  doc: SceneDocV3,
  index: SceneIndex,
  t: number | null,
  cameraPath: string | null,
  base: LookBase | ((lookdev: string | null, from: string | null) => LookBase),
  opts: MomentLookOptions
): MomentLookResult {
  const { volume, bound, keyed, extraSet, key } = momentValues(doc, index, t, cameraPath, opts)
  const b = typeof base === 'function' ? base(volume.base, volume.baseObject) : base
  const legacy = opts.legacy ?? null
  const tracks = !Object.keys(keyed).length ? {} : legacy ? legacyTrackFields(doc, index, bound, legacy, t) : lookTrackFields(doc, index, bound)
  const where = (field: string): string => {
    const w = volume.where(field)
    return w === 'lookdev' && !legacy ? `${volume.baseObject ?? '(默认预览设定)'} 上的 volume` : w
  }
  try {
    const raw = composeLookdev(b.raw, { base: volume.base ?? b.name, lights: volume.lights, set: volume.set }, {
      sceneCoordinates: doc.coordinates, scenePath: opts.scenePath, baseName: b.name, extraSet,
      fieldOf: p => (Object.prototype.hasOwnProperty.call(keyed, p) ? tracks[p] ?? p : volume.where(p))
    })
    return { raw, volume, extraSet, key }
  } catch (e) {
    if (e instanceof SceneLookError) throw new SceneLookError(where(e.field), e.code, e.detail)
    if (e instanceof SceneError) throw new SceneError(where(e.field), e.code, e.detail)
    throw e
  }
}

/**
 * The field of a converted version 1 / 2 file each keyed LookDev path of moment `t` comes from: the version 2 track, or
 * the `set` of the shot playing at `t` (as 2020bf3's scene look named them: `timeline.tracks[i]`,
 * `timeline.shots[i].set["p"]`).
 */
function legacyTrackFields(doc: SceneDocV3, index: SceneIndex, bound: BoundTracks, legacy: LegacyPlaces, t: number | null): Record<string, string> {
  const playing = t === null ? null : shotAt(doc, t)
  const shot = playing ? doc.timeline!.shots.indexOf(playing) : null
  const out: Record<string, string> = {}
  for (const { track, index: i } of bound.keys) {
    const p = trackSetPath(index, track)
    const from = legacy.tracks[i]
    if (p !== null && from) out[p] = trackOriginField(from, shot)
  }
  return out
}

/**
 * The value a LookDev `set` path has in `raw` (a base), in the scene's coordinates — what the inspector shows as the
 * base's value next to a changed one. A light field the base leaves at its default is the default. Undefined: no such
 * settable value.
 */
export function baseSetValue(raw: Record<string, unknown>, path: string, sceneCoordinates: Coordinates): SetValue | undefined {
  let segs: SetPathSegment[]
  try { segs = parseSetPath(path, '') } catch { return undefined }
  const lights: unknown[] = Array.isArray(raw.lights) ? raw.lights : []
  let checked: Obj | null | undefined
  const checkedLight = (id: unknown): Obj | undefined => {
    if (checked === undefined) { try { checked = checkLookdev(clone(raw)) as unknown as Obj } catch { checked = null } }
    return (checked?.lights as Obj[] | undefined)?.find(l => l.id === id)
  }
  let cur: unknown = raw
  let owner: unknown = null
  let last: string | number = ''
  for (let n = 0; n < segs.length; n++) {
    const seg = segs[n]!
    owner = cur
    if ('index' in seg) {
      if (!Array.isArray(cur) || seg.index >= cur.length) return undefined
      cur = cur[seg.index]
      last = seg.index
      continue
    }
    if (Array.isArray(cur)) {
      const byId = cur === raw.lights || (isObj(raw.post) && cur === raw.post.steps)
      const i = byId ? cur.findIndex(x => isObj(x) && x.id === seg.key) : -1
      if (i < 0) return undefined
      cur = cur[i]
      last = i
      continue
    }
    if (!isObj(cur)) return undefined
    last = seg.key
    if (Object.prototype.hasOwnProperty.call(cur, seg.key)) { cur = cur[seg.key]; continue }
    if (n === segs.length - 1 && lights.includes(cur)) {
      const light = checkedLight(cur.id)
      if (light && light[seg.key] !== undefined) { cur = light[seg.key]; continue }
    }
    return undefined
  }
  if (!isSettable(cur)) return undefined
  let v = clone(cur) as SetValue
  const baseCoords = (raw.coordinates ?? 'blender') as Coordinates
  if ((last === 'direction' || last === 'position') && lights.includes(owner) && isVec3(v)) v = convert(last, v, baseCoords, sceneCoordinates)
  if (last === 'center' && lights.some(l => isObj(l) && l.shadow === owner) && isVec3(v)) v = convert('position', v, baseCoords, sceneCoordinates)
  return v
}
