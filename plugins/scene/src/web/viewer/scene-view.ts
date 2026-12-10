/**
 * What the viewer decides about a scene without drawing it (scenes.md「打开即所见」「默认预览设定」, ADR-113, ADR-114):
 *   - the camera of a moment: the shot's (or `defaults.camera`) while following, else the one picked by hand;
 *   - playing: the range it loops and where it starts;
 *   - the temporary view — look, camera, time, looped shot — as page address parameters and back (the kit's
 *     temp-view.ts, with「设为默认」, the internal resolution and the frame of `defaults.size`; re-exported here);
 *   - 「存为场景默认」: the scene file with only what changed written (version 1 stays 1 unless a version 2 field comes in);
 *   - a clip found in a paired animation file, written into the scene as `clipFile`;
 *   - which of the scene's light and value changes do not fit another base.
 * Pure: no three.js, no React.
 */
import type { Coordinates } from '@bowerbird/three-kit/shared/lookdev/format'
import { composeLookdev, SceneLookError } from '../../shared/scene/compose'
import { SceneError, type CameraDef, type SceneDoc, type SceneLookdev } from '../../shared/scene/format'
import { sceneBaseId } from '../lookdev/catalog'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/* ───────────── the temporary view ───────────── */

export {
  decodeFreeCamera, encodeFreeCamera, fmtTime, frameRect, idToSetting, internalSize, isTemp, NO_TEMP, readTempView,
  tempViewParams, withFolderLook, withLibraryLook, type CameraChoice, type TempView, type ViewContext
} from '@bowerbird/three-kit/web/viewer/temp-view'
import type { CameraChoice, TempView } from '@bowerbird/three-kit/web/viewer/temp-view'

/* ───────────── camera and time ───────────── */

/**
 * The camera that draws a moment whose timeline says `stateCamera` (the shot's, else `defaults.camera`): a camera
 * picked by hand stays through every shot; without one the shots are followed. `name` null and `free` null: the free
 * camera that frames everything.
 */
export function cameraFor(stateCamera: string | null, choice: CameraChoice | null): { name: string | null; free: CameraDef | null; following: boolean } {
  if (choice?.kind === 'named') return { name: choice.name, free: null, following: false }
  if (choice?.kind === 'free') return { name: null, free: choice.def, following: false }
  return { name: stateCamera, free: null, following: true }
}

/** Whether the scene moves: a timeline, or a member that plays a clip. */
export function sceneMoves(doc: SceneDoc): boolean {
  return doc.timeline !== null || doc.items.some(it => it.clip !== undefined)
}

/** The range playing loops: one shot, else `defaults.range`, else the whole timeline; null: no timeline (on and on). */
export function loopRange(doc: SceneDoc, shot: string | null): [number, number] | null {
  const tl = doc.timeline
  if (!tl) return null
  const s = shot ? tl.shots.find(x => x.name === shot) : undefined
  if (s) return [s.from, s.to]
  return doc.defaults.range ? [...doc.defaults.range] : [0, tl.duration]
}

/** Where the view starts: the time in the address, else the looped shot's start, else `defaults.time`. */
export function startTime(doc: SceneDoc, v: TempView): number {
  if (v.time !== null) return v.time
  const s = v.shot ? doc.timeline?.shots.find(x => x.name === v.shot) : undefined
  return s ? s.from : doc.defaults.time
}

/** `dt` seconds later while playing; past the end of `range` it comes round to its start. */
export function advance(t: number, dt: number, range: [number, number] | null): number {
  const next = t + dt
  if (!range) return next
  const [a, b] = range
  if (b <= a || next < b) return next
  return a + ((next - b) % (b - a))
}

/* ───────────── 存为场景默认 ───────────── */

/** A relative path from the folder of `fromFile` to the library path `to`. */
export function relativePath(fromFile: string, to: string): string {
  const from = fromFile.split('/').slice(0, -1).filter(Boolean)
  const parts = to.split('/').filter(Boolean)
  let i = 0
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++
  return [...from.slice(i).map(() => '..'), ...parts.slice(i)].join('/')
}

/** How a scene names a look id as its `lookdev.base`: a library file relative to the scene, else the id; null: none. */
export function baseRefFor(scenePath: string, lookId: string): string | null {
  if (lookId.endsWith('~') || lookId.startsWith('scene:')) return null
  if (lookId.startsWith('lib:')) return relativePath(scenePath, lookId.slice(4))
  return lookId
}

/** A file that uses a version 2 field (scenes.md「版本」). */
export function needsVersion2(raw: Obj): boolean {
  if (raw.lookdev !== undefined || raw.defaults !== undefined || raw.timeline !== undefined) return true
  return Array.isArray(raw.items) && raw.items.some(it => isObj(it) && (it.tags !== undefined || it.clipFile !== undefined))
}

function withVersion(raw: Obj): Obj {
  if (raw.version === 1 && needsVersion2(raw)) raw.version = 2
  return raw
}

export interface SceneDefaultsWanted { look?: string; camera?: string; time?: number }

/**
 * The scene file with the view written as its default — `lookdev.base`, `defaults.camera`, `defaults.time` — only
 * what differs from what it says now; everything else as it was. Version 1 becomes 2 when a version 2 field is added.
 */
export function sceneSaveDiff(raw: Obj, doc: SceneDoc, scenePath: string, want: SceneDefaultsWanted): { raw: Obj; changed: string[] } {
  const next = structuredClone(raw)
  const changed: string[] = []
  if (want.look !== undefined) {
    const now = doc.lookdev ? sceneBaseId(scenePath, doc.lookdev.base) : null
    const ref = baseRefFor(scenePath, want.look)
    if (ref !== null && now !== want.look) {
      if (isObj(next.lookdev)) next.lookdev = { ...next.lookdev, base: ref }
      else next.lookdev = ref
      changed.push('lookdev.base')
    }
  }
  const defaults = (): Obj => { if (!isObj(next.defaults)) next.defaults = {}; return next.defaults as Obj }
  if (want.camera !== undefined && want.camera !== doc.defaults.camera) {
    defaults().camera = want.camera
    changed.push('defaults.camera')
  }
  if (want.time !== undefined) {
    const t = Math.round(want.time * 1000) / 1000
    if (t !== doc.defaults.time) {
      defaults().time = t
      changed.push('defaults.time')
    }
  }
  return { raw: changed.length ? withVersion(next) : next, changed }
}

/**
 * The scene file with `clipFile` written where a clip was found in a paired file without one (`clipSources` with
 * `implicit`): the member's own `clip`, and every segment of its action track that plays that clip.
 */
export function withClipFile(raw: Obj, doc: SceneDoc, scenePath: string, src: { item: number; clip: string; file: string }): { raw: Obj; changed: string[] } {
  const next = structuredClone(raw)
  const changed: string[] = []
  const item = doc.items[src.item]
  if (!item) return { raw: next, changed }
  const rel = relativePath(scenePath, src.file)
  const items = next.items as unknown[]
  const it = items[src.item]
  if (isObj(it) && item.clip === src.clip && item.clipFile === undefined) {
    items[src.item] = { ...it, clipFile: rel }
    changed.push(`items[${src.item}].clipFile`)
  }
  const tracks = isObj(next.timeline) && Array.isArray(next.timeline.tracks) ? next.timeline.tracks as unknown[] : []
  doc.timeline?.tracks.forEach((t, k) => {
    if (t.kind !== 'actions' || t.item !== item.name) return
    const rawTrack = tracks[k]
    if (!isObj(rawTrack) || !Array.isArray(rawTrack.actions)) return
    t.actions.forEach((a, j) => {
      const ra = (rawTrack.actions as unknown[])[j]
      if (a.clip !== src.clip || a.clipFile !== undefined || !isObj(ra)) return
      ;(rawTrack.actions as unknown[])[j] = { ...ra, clipFile: rel }
      changed.push(`timeline.tracks[${k}].actions[${j}].clipFile`)
    })
  })
  return { raw: changed.length ? withVersion(next) : next, changed }
}

/* ───────────── another base ───────────── */

export interface LookMismatch { field: string; error: SceneLookError | SceneError }

/**
 * The scene's light and value changes that do not fit `baseRaw` (each tried alone; values with the lights that fit),
 * with the field of the scene file each is in. Empty: the whole composes.
 */
export function lookMismatches(baseRaw: Obj, look: SceneLookdev, coordinates: Coordinates, baseName: string, scenePath: string): LookMismatch[] {
  const compose = (lights: SceneLookdev['lights'], set: SceneLookdev['set']) =>
    composeLookdev(baseRaw, { base: look.base, lights, set }, { sceneCoordinates: coordinates, baseName, scenePath })
  const failure = (e: unknown): SceneLookError | SceneError => {
    if (e instanceof SceneLookError || e instanceof SceneError) return e
    throw e
  }
  try { compose(look.lights, look.set); return [] } catch (e) { failure(e) }
  const out: LookMismatch[] = []
  const fits: SceneLookdev['lights'] = []
  look.lights.forEach((light, i) => {
    try { compose([light], {}); fits.push(light) } catch (e) {
      const err = failure(e)
      const field = err.field.replace(/^lookdev\.lights\[0\]/, `lookdev.lights[${i}]`)
      const moved = err instanceof SceneLookError ? new SceneLookError(field, err.code, err.detail) : new SceneError(field, err.code, err.detail)
      out.push({ field: `lookdev.lights[${i}]`, error: moved })
    }
  })
  for (const [path, value] of Object.entries(look.set)) {
    try { compose(fits, { [path]: value }) } catch (e) {
      out.push({ field: `lookdev.set[${JSON.stringify(path)}]`, error: failure(e) })
    }
  }
  return out
}
