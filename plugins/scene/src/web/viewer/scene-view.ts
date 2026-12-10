/**
 * What the viewer decides about a scene without drawing it (scenes.md「打开即所见」「默认预览设定」, ADR-113, ADR-114):
 *   - the camera of a moment: the shot's (or `defaults.camera`) while following, else the one picked by hand;
 *   - where the view starts;
 *   - the temporary view — look, camera, time, looped shot — as page address parameters and back (the kit's
 *     temp-view.ts, with「设为默认」, the internal resolution and the frame of `defaults.size`; re-exported here);
 *   - writing the file back: edits through `applyEdit` in the file's own version (version 3 when the old one cannot
 *     hold them), 「存为场景默认」with only what changed, a clip found in a paired file written as `clipFile`, a
 *     camera taken out of a version 3 file.
 * Pure: no three.js, no React.
 */
import { applyEdit, serializeJson, serializeV3, type DefaultsPatch, type EditSource, type SceneEdit } from '../../shared/v3/write'
import type { Origin } from '../../shared/v3/convert'
import type { SceneDocV3, SceneObject } from '../../shared/v3/types'
import type { SceneIndex } from '../../shared/v3/paths'
import type { SceneDoc } from '../../shared/scene/format'
import type { CameraChoice, TempView } from '@bowerbird/three-kit/web/viewer/temp-view'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/* ───────────── the temporary view ───────────── */

export {
  decodeFreeCamera, encodeFreeCamera, fmtTime, frameRect, idToSetting, internalSize, isTemp, NO_TEMP, readTempView,
  tempViewParams, withFolderLook, withLibraryLook, type CameraChoice, type TempView, type ViewContext
} from '@bowerbird/three-kit/web/viewer/temp-view'

/* ───────────── camera and time ───────────── */

/**
 * The camera that draws a moment whose timeline says `momentCamera` (a path: the shot's, else `defaults.camera`): a
 * camera picked by hand (by the name the file calls it, `pathOf` finds it) stays through every shot; without one the
 * shots are followed. `path` null: the free camera (`free`, or the one that frames everything).
 */
export function cameraFor(momentCamera: string | null, choice: CameraChoice | null, pathOf: (name: string) => string | null): { path: string | null; free: boolean; following: boolean } {
  if (choice?.kind === 'named') return { path: pathOf(choice.name), free: false, following: false }
  if (choice?.kind === 'free') return { path: null, free: true, following: false }
  return { path: momentCamera, free: false, following: true }
}

/** Where the view starts: the time in the address, else the looped shot's start, else `defaults.time`. */
export function startTime(doc: SceneDocV3, v: TempView): number {
  if (v.time !== null) return v.time
  const s = v.shot ? doc.timeline?.shots.find(x => x.name === v.shot) : undefined
  return s ? s.from : doc.defaults?.time ?? 0
}

/* ───────────── writing the file ───────────── */

/** A relative path from the folder of `fromFile` to the library path `to`. */
export function relativePath(fromFile: string, to: string): string {
  const from = fromFile.split('/').slice(0, -1).filter(Boolean)
  const parts = to.split('/').filter(Boolean)
  let i = 0
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++
  return [...from.slice(i).map(() => '..'), ...parts.slice(i)].join('/')
}

/** How a scene names a look id as its base (`lookdev`): a library file relative to the scene, else the id; null: none. */
export function baseRefFor(scenePath: string, lookId: string): string | null {
  if (lookId.endsWith('~') || lookId.startsWith('scene:')) return null
  if (lookId.startsWith('lib:')) return relativePath(scenePath, lookId.slice(4))
  return lookId
}

export interface EditedFile {
  json: unknown
  version: 1 | 2 | 3
  /** The file had to go to version 3 to hold the edits. */
  upgraded: boolean
  /** What is written: two-space JSON; version 3 in its fixed key order. */
  text: string
}

/**
 * The file with `edits` applied one after the other (`applyEdit`): in its own version when that holds them (version
 * 1 taking `defaults` or a look becomes 2), else version 3. `origins`: where the objects of a converted file came from
 * (the runtime's). Throws `SceneFormatError` when going to version 3 would lose something: nothing is to be written.
 */
export function editFile(source: EditSource, edits: readonly SceneEdit[]): EditedFile {
  let json = source.json
  let version = source.version
  let origins: Map<string, Origin> | undefined = source.origins
  let upgraded = false
  for (const e of edits) {
    const r = applyEdit({ json, version, ...(origins ? { origins } : {}) }, e)
    if (r.upgraded) upgraded = true
    // a file of another version has other objects (version 2 with a look has 画面): where they came from is worked out anew
    if (r.version !== version) origins = undefined
    json = r.json
    version = r.version
  }
  return { json, version, upgraded, text: version === 3 ? serializeV3(json as SceneDocV3) : serializeJson(json) }
}

export interface DefaultsWanted { look?: string; camera?: string; time?: number }

/**
 * 「存为场景默认」: the defaults patch with only what differs from what the file says now — the look as the base
 * (`baseId`: the preset id of the scene's own base, null without one), the camera (a path), the time — and the fields
 * it changes, as people read them.
 */
export function defaultsChange(doc: SceneDocV3, index: SceneIndex, scenePath: string, baseId: string | null, want: DefaultsWanted): { patch: DefaultsPatch; changed: string[] } {
  const patch: DefaultsPatch = {}
  const changed: string[] = []
  if (want.look !== undefined) {
    const ref = baseRefFor(scenePath, want.look)
    if (ref !== null && baseId !== want.look) { patch.lookdev = ref; changed.push('lookdev') }
  }
  if (want.camera !== undefined) {
    const now = doc.defaults?.camera
    let nowPath: string | null = null
    if (now !== undefined) { try { nowPath = index.resolve(now).path } catch { nowPath = null } }
    if (nowPath !== want.camera) { patch.camera = want.camera; changed.push('defaults.camera') }
  }
  if (want.time !== undefined) {
    const t = Math.round(want.time * 1000) / 1000
    if (t !== (doc.defaults?.time ?? 0)) { patch.time = t; changed.push('defaults.time') }
  }
  return { patch, changed }
}

/* ───────────── a clip found in a paired file ───────────── */

/** A version 1 or 2 file needs a version 2 field: then it says version 2. */
function needsVersion2(raw: Obj): boolean {
  if (raw.lookdev !== undefined || raw.defaults !== undefined || raw.timeline !== undefined) return true
  return Array.isArray(raw.items) && raw.items.some(it => isObj(it) && (it.tags !== undefined || it.clipFile !== undefined))
}

/**
 * A version 1 or 2 file with `clipFile` written where a clip was found in a paired file without one: item `item`'s own
 * `clip`, and every segment of its action track that plays that clip.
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
  if (changed.length && next.version === 1 && needsVersion2(next)) next.version = 2
  return { raw: next, changed }
}

/** The object at `path` in version 3 JSON (paths are names joined by `/`). */
function objectAt(json: Obj, path: string): SceneObject | null {
  let list = Array.isArray(json.objects) ? json.objects as SceneObject[] : []
  let hit: SceneObject | null = null
  for (const name of path.split('/')) {
    hit = list.find(o => o.name === name) ?? null
    if (!hit) return null
    list = hit.children ?? []
  }
  return hit
}

/**
 * A version 3 file with `clipFile` written where a clip was found in a paired file without one: the animator of
 * `path` that plays `clip`, and every segment of its clip track that plays it.
 */
export function withClipFileV3(json: Obj, index: SceneIndex, scenePath: string, path: string, clip: string, file: string): { json: Obj; changed: string[] } {
  const next = structuredClone(json)
  const changed: string[] = []
  const rel = relativePath(scenePath, file)
  const o = objectAt(next, path)
  const a = o?.components?.animator
  if (a && a.clip === clip && a.clipFile === undefined) { a.clipFile = rel; changed.push(`${path} animator.clipFile`) }
  const tracks = isObj(next.timeline) && Array.isArray(next.timeline.tracks) ? next.timeline.tracks as unknown[] : []
  tracks.forEach((t, k) => {
    if (!isObj(t) || !Array.isArray(t.clips) || typeof t.object !== 'string') return
    let at: string
    try { at = index.resolve(t.object).path } catch { return }
    if (at !== path) return
    ;(t.clips as Obj[]).forEach((seg, j) => {
      if (seg.clip !== clip || seg.clipFile !== undefined) return
      seg.clipFile = rel
      changed.push(`timeline.tracks[${k}].clips[${j}].clipFile`)
    })
  })
  return { json: next, changed }
}

/* ───────────── a camera taken out ───────────── */

/**
 * A version 3 file without the camera object at `path` — only an object that is a camera and nothing else (no other
 * component, no children) that no shot, track or `defaults.camera` names; null otherwise.
 */
/** Where a new camera goes: beside the scene's cameras when they share one parent, else at the top (null). */
export function newCameraParent(rt: { cameras(): Record<string, string>; readonly index: SceneIndex }): string | null {
  const parents = new Set(Object.values(rt.cameras()).map(p => rt.index.get(p)?.parent ?? null))
  return parents.size === 1 ? [...parents][0]! : null
}

export function withoutCameraV3(json: Obj, index: SceneIndex, path: string): Obj | null {
  const e = index.get(path)
  if (!e || !e.object.components?.camera) return null
  if (Object.keys(e.object.components).some(c => c !== 'camera') || (e.object.children?.length ?? 0) > 0) return null
  const named = (ref: unknown) => { if (typeof ref !== 'string') return false; try { return index.resolve(ref).path === path } catch { return false } }
  const doc = json as unknown as SceneDocV3
  if (named(doc.defaults?.camera)) return null
  if ((doc.timeline?.shots ?? []).some(s => named(s.camera))) return null
  if ((doc.timeline?.tracks ?? []).some(t => named(t.object))) return null
  const next = structuredClone(json)
  const parentPath = e.parent
  const list = parentPath === null ? next.objects as SceneObject[] : objectAt(next, parentPath)?.children
  if (!list) return null
  const at = list.findIndex(o => o.name === e.name)
  if (at < 0) return null
  list.splice(at, 1)
  if (parentPath !== null && list.length === 0) delete objectAt(next, parentPath)!.children
  return next
}
