/**
 * The look of a version 3 scene in the shape the look composer takes (`composeLookdev` in shared/scene/compose.ts):
 * base + light patches and additions + `set` (scene-plugin.md「画面 volume」). Pure.
 *
 * - The global volume (on an object without `camera`) gives the base (`lookdev`) and `set`.
 * - A light object that is a direct child of the global volume object patches the base's light of the same name
 *   (only the fields it writes, `position` only when the object writes one); any other light object adds a light,
 *   with the object's position in the scene (ancestors' transforms applied) when its type has one (point, spot).
 *   `visible: false` on it or on an ancestor turns it off.
 * - A volume on the camera the picture comes from: without `lookdev` its `set` goes on top of the global look
 *   (`extraSet`); with `lookdev` it replaces the global look entirely — its own base and `set`, and the global volume's
 *   child lights (patches of the global base) no longer apply; added lights elsewhere still do.
 * - Precedence (keys → camera volume → global volume and light objects → base) is the order the caller merges
 *   `extraSet` and keyed values in: `{ ...extraSet, ...keyed }`.
 */
import { trackOriginField, type Origin, type TrackOrigin } from './convert.js'
import type { IndexedObject, SceneIndex } from './paths.js'
import type { KeyTrackV3, SceneDocV3, SceneObject, SetValue, Vec3 } from './types.js'

export interface VolumeLook {
  /** null: the default preview settings (the scene has no global volume and the camera brings no `lookdev`). */
  base: string | null
  /** Path of the object whose volume gave `base` and `set` (null with the default preview settings). */
  baseObject: string | null
  lights: Array<Record<string, unknown> & { id: string }>
  set: Record<string, SetValue>
  /** The camera volume's `set` when it builds on the global look. */
  extraSet: Record<string, SetValue>
  /**
   * Where a field the composer names (`lookdev.base`, `lookdev.lights[i]…`, `lookdev.set["p"]`, `lookdev`, an extraSet
   * path) is in the file: for version 3 the object and the component (`画面 上的 volume.set["p"]`); for a file read from
   * version 1 or 2 (`legacy`) the file's own field (`lookdev.lights[2].strength`).
   */
  where(field: string): string
}

/**
 * How a file read from version 1 or 2 names its places (shared/read.ts `legacyPlaces`): where each object and each
 * track of the converted document came from.
 */
export interface LegacyPlaces {
  version: 1 | 2
  origins: ReadonlyMap<string, Origin>
  /** One per `doc.timeline.tracks`. */
  tracks: readonly TrackOrigin[]
}

const isCamera = (o: SceneObject) => !!o.components?.camera
/** LookDev light types that have a position. */
const POSITIONED: readonly unknown[] = ['point', 'spot']
const volumeOf = (o: SceneObject) => o.components?.volume

/** The global volume object (a volume on an object without `camera`); parse allows at most one. */
export function globalVolume(index: SceneIndex): IndexedObject | null {
  for (const p of index.order) {
    const e = index.get(p)!
    if (volumeOf(e.object) && !isCamera(e.object)) return e
  }
  return null
}

const rad = (d: number) => (d * Math.PI) / 180

/** v rotated by Euler XYZ degrees (three.js order 'XYZ': Rx · Ry · Rz · v). */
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

/** A point given in `path`'s parent space, in scene space. */
function toScene(index: SceneIndex, parent: string | null, v: Vec3): Vec3 {
  let p = v
  for (let at = parent; at !== null; at = index.get(at)!.parent) {
    const o = index.get(at)!.object
    const s = o.scale === undefined ? [1, 1, 1] : typeof o.scale === 'number' ? [o.scale, o.scale, o.scale] : o.scale
    p = [p[0] * s[0]!, p[1] * s[1]!, p[2] * s[2]!]
    if (o.rotation) p = rotate(p, o.rotation)
    const t = o.position ?? [0, 0, 0]
    p = [p[0] + t[0], p[1] + t[1], p[2] + t[2]]
  }
  return p.map(n => Math.round(n * 1e9) / 1e9 + 0) as Vec3
}

/** The object's position in scene space. */
export function scenePosition(index: SceneIndex, path: string): Vec3 {
  const e = index.get(path)!
  return toScene(index, e.parent, e.object.position ?? [0, 0, 0])
}

function visibleChain(index: SceneIndex, path: string): boolean {
  for (let at: string | null = path; at !== null; at = index.get(at)!.parent) if (index.get(at)!.object.visible === false) return false
  return true
}

export function volumeLook(doc: SceneDocV3, index: SceneIndex, cameraPath: string | null, legacy: LegacyPlaces | null = null): VolumeLook {
  const global = globalVolume(index)
  const cam = cameraPath ? index.get(cameraPath) : undefined
  const camVolume = cam && isCamera(cam.object) ? volumeOf(cam.object) : undefined
  const own = camVolume?.lookdev !== undefined
  const source = own ? cam! : global

  const lights: VolumeLook['lights'] = []
  const lightPaths: string[] = []
  for (const p of index.order) {
    const e = index.get(p)!
    const light = e.object.components?.light
    if (!light) continue
    const child = global !== null && e.parent === global.path
    if (child && own) continue
    const entry: Record<string, unknown> & { id: string } = { id: e.name, ...light }
    if (child ? e.object.position !== undefined : POSITIONED.includes(light.type)) entry.position = scenePosition(index, p)
    if (!visibleChain(index, p)) entry.enabled = false
    lights.push(entry)
    lightPaths.push(p)
  }

  const vol = source ? volumeOf(source.object)! : undefined
  const set = { ...(vol?.set ?? {}) }
  const extraSet = !own && camVolume ? { ...(camVolume.set ?? {}) } : {}
  const sourceName = source?.path ?? '(默认预览设定)'
  const where = (field: string): string => {
    if (legacy) return legacyWhere(doc, index, legacy, lightPaths, field)
    if (field === 'lookdev.base' || field.startsWith('lookdev.base')) return `${sourceName} 上的 volume.lookdev`
    const li = /^lookdev\.lights\[(\d+)\](.*)$/.exec(field)
    if (li) return `${lightPaths[Number(li[1])] ?? '?'} 上的 light${li[2] ? li[2] : ''}`
    const si = /^lookdev\.set\[(.*)\]$/.exec(field)
    if (si) return `${sourceName} 上的 volume.set[${si[1]}]`
    if (cam && field in extraSet) return `${cam.path} 上的 volume.set[${JSON.stringify(field)}]`
    return field
  }
  return { base: vol?.lookdev ?? null, baseObject: source?.path ?? null, lights, set, extraSet, where }
}

/**
 * A composer's field in a converted version 1 / 2 file's own words. The global volume is the file's `lookdev` (its
 * `lookdev`, `set` and the composer's `lookdev.set["p"]` are the file's), a light object is its entry in
 * `lookdev.lights` — or, for a light only a track or a shot's `set` names, that track or shot.
 */
function legacyWhere(doc: SceneDocV3, index: SceneIndex, legacy: LegacyPlaces, lightPaths: string[], field: string): string {
  if (field.startsWith('lookdev.base')) return 'lookdev.base'
  const li = /^lookdev\.lights\[(\d+)\](.*)$/.exec(field)
  if (!li) return field
  const path = lightPaths[Number(li[1])]
  const o = path !== undefined ? legacy.origins.get(path) : undefined
  if (o?.kind === 'light' && o.index !== undefined) return `lookdev.lights[${o.index}]${li[2]}`
  const made = (doc.timeline?.tracks ?? []).findIndex(t => { try { return index.resolve(t.object).path === path } catch { return false } })
  const from = made >= 0 ? legacy.tracks[made] : undefined
  return from ? trackOriginField(from) : 'lookdev'
}

/**
 * The LookDev `set` path a key track writes, or null when the track is not on the look: a `volume` property is its own
 * path; a `light` property (or the position of an object with a light) is `lights.<name>.<property>`.
 */
export function trackSetPath(index: SceneIndex, track: KeyTrackV3): string | null {
  const e = index.resolve(track.object)
  if (track.component === 'volume') return track.property
  if (track.component === 'light') return `lights.${e.name}.${track.property}`
  if (!track.component && track.property === 'position' && e.object.components?.light) return `lights.${e.name}.position`
  return null
}
