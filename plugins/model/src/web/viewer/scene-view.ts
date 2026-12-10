/**
 * What the viewer decides about a scene without drawing it (scenes.md「打开即所见」「默认预览设定」, ADR-113, ADR-114):
 *   - the camera of a moment: the shot's (or `defaults.camera`) while following, else the one picked by hand;
 *   - playing: the range it loops and where it starts;
 *   - the temporary view — look, camera, time, looped shot — as page address parameters and back;
 *   - 「存为场景默认」: the scene file with only what changed written (version 1 stays 1 unless a version 2 field comes in);
 *   - 「设为默认」: the library settings with the folder row or the library default changed;
 *   - a clip found in a paired animation file, written into the scene as `clipFile`;
 *   - which of the scene's light and value changes do not fit another base;
 *   - the internal resolution a look draws at, and the frame of `defaults.size`.
 * Pure: no three.js, no React.
 */
import type { Coordinates, ResolutionConfig } from '../../shared/lookdev/format'
import { composeLookdev, SceneLookError } from '../../shared/scene/compose'
import { SceneError, type CameraDef, type SceneDoc, type SceneLookdev } from '../../shared/scene/format'
import { sceneBaseId } from '../lookdev/catalog'
import { upgradeSettings } from '../../shared/preview-look'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/* ───────────── the temporary view ───────────── */

/** A camera chosen by hand: one of the scene's (or model's) named cameras, or a free one at a pose. */
export type CameraChoice = { kind: 'named'; name: string } | { kind: 'free'; def: CameraDef }

/** What is shown that the file does not say (null: as the file says). */
export interface TempView {
  /** A LookDev preset id other than the asset's default look. */
  look: string | null
  camera: CameraChoice | null
  /** Stopped at this second (null: playing as the file says). */
  time: number | null
  /** Only this shot loops. */
  shot: string | null
}
export const NO_TEMP: TempView = { look: null, camera: null, time: null, shot: null }

export function isTemp(v: TempView): boolean { return v.look !== null || v.camera !== null || v.time !== null || v.shot !== null }

/** Seconds with three decimals at most, no trailing zeros (`3`, `2.5`, `0.333`). */
export function fmtTime(t: number): string {
  const r = Math.round(t * 1000) / 1000
  return String(Object.is(r, -0) ? 0 : r)
}

const r4 = (n: number) => { const r = Math.round(n * 1e4) / 1e4; return Object.is(r, -0) ? 0 : r }

/**
 * A free camera in the address: `@` then position and target (scene coordinates) and the field of view, or `o` and
 * the height for an orthographic one — `@1.2,3,4,0,0.5,0,35`, `@1.2,3,4,0,0.5,0,o3.64`.
 */
export function encodeFreeCamera(def: CameraDef): string {
  const nums = [...def.position, ...def.target].map(r4)
  return '@' + nums.join(',') + ',' + (def.projection === 'ortho' ? 'o' + r4(def.height) : String(r4(def.fov)))
}

export function decodeFreeCamera(s: string): CameraDef | null {
  if (!s.startsWith('@')) return null
  const parts = s.slice(1).split(',')
  if (parts.length !== 7) return null
  const nums = parts.slice(0, 6).map(Number)
  if (nums.some(n => !Number.isFinite(n))) return null
  const last = parts[6]!
  const ortho = last.startsWith('o')
  const v = Number(ortho ? last.slice(1) : last)
  if (!Number.isFinite(v) || v <= 0 || (!ortho && v >= 180)) return null
  const position = nums.slice(0, 3) as [number, number, number]
  const target = nums.slice(3, 6) as [number, number, number]
  if (position.every((x, i) => x === target[i])) return null
  return ortho ? { projection: 'ortho', position, target, height: v } : { projection: 'persp', position, target, fov: v }
}

export interface ViewContext {
  cameras: Record<string, CameraDef>
  shots: string[]
  /** The timeline's length; null: no timeline (any time from 0). */
  duration: number | null
  /** The asset's default look (the address names a look only when it is another one). */
  defaultLook: string | null
}

/** The temporary view the address asks for; what the asset does not have is left out. */
export function readTempView(get: (key: string) => string | null, ctx: ViewContext): TempView {
  const cam = get('camera')
  let camera: CameraChoice | null = null
  if (cam) {
    if (Object.prototype.hasOwnProperty.call(ctx.cameras, cam)) camera = { kind: 'named', name: cam }
    else { const def = decodeFreeCamera(cam); if (def) camera = { kind: 'free', def } }
  }
  const ts = get('t')
  let time: number | null = null
  if (ts !== null && ts.trim() !== '') {
    const n = Number(ts)
    if (Number.isFinite(n) && n >= 0) time = ctx.duration === null ? n : Math.min(n, ctx.duration)
  }
  const lk = get('look')
  const look = lk && lk !== ctx.defaultLook ? lk : null
  const sh = get('shot')
  const shot = sh && ctx.shots.includes(sh) ? sh : null
  return { look, camera, time, shot }
}

/** The address parameters of a temporary view (null removes one): the asset's default is no parameter at all. */
export function tempViewParams(v: TempView): Record<'camera' | 't' | 'look' | 'shot', string | null> {
  return {
    camera: v.camera === null ? null : v.camera.kind === 'named' ? v.camera.name : encodeFreeCamera(v.camera.def),
    t: v.time === null ? null : fmtTime(v.time),
    look: v.look,
    shot: v.shot
  }
}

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

/* ───────────── 设为默认 ───────────── */

const trimSlashes = (p: string) => p.trim().replace(/^\/+|\/+$/g, '')

/** How the settings name a look id (`lookdev`, `lookdevByFolder`); null: a look that cannot be named there. */
export function idToSetting(id: string): string | null {
  if (id.endsWith('~') || id.startsWith('scene:')) return null
  return id.startsWith('lib:') ? id.slice(4) : id
}

/**
 * The settings with `folder`'s row naming `setting`: that row changed when there is one, else one added at the end.
 * Old keys are written as today's (`upgradeSettings`): the kernel keeps only what the manifest declares.
 */
export function withFolderLook(values: Obj, folder: string, setting: string): Obj {
  const rows = Array.isArray(values.lookdevByFolder) ? [...values.lookdevByFolder] : []
  const want = trimSlashes(folder)
  const at = rows.findIndex(r => isObj(r) && typeof r.folder === 'string' && trimSlashes(r.folder) === want)
  if (at >= 0) rows[at] = { ...(rows[at] as Obj), lookdev: setting }
  else rows.push({ folder: want, lookdev: setting })
  return { ...upgradeSettings(values), lookdevByFolder: rows }
}

/** The settings with the library's `lookdev` naming `setting` (old keys written as today's, as `withFolderLook`). */
export function withLibraryLook(values: Obj, setting: string): Obj { return { ...upgradeSettings(values), lookdev: setting } }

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

/* ───────────── drawing ───────────── */

/** The size a look draws at inside a `w × h` picture (as `LookdevScene.render` works it out). */
export function internalSize(res: ResolutionConfig | undefined, w: number, h: number): { width: number; height: number } {
  if (!res || !res.enabled) return { width: w, height: h }
  if ('height' in res) {
    const height = Math.max(1, Math.min(4096, res.height))
    return { width: Math.max(1, Math.min(4096, Math.round(height * (w / Math.max(1, h))))), height }
  }
  return { width: Math.max(1, Math.min(4096, Math.round(w * res.scale))), height: Math.max(1, Math.min(4096, Math.round(h * res.scale))) }
}

/** Where the picture goes in a `W × H` stage for the aspect of `size` (centred, bars on two sides); null: all of it. */
export function frameRect(W: number, H: number, size: [number, number] | null): { x: number; y: number; w: number; h: number } {
  if (!size || !(W > 0) || !(H > 0)) return { x: 0, y: 0, w: W, h: H }
  const aspect = size[0] / size[1]
  let w = W, h = Math.round(W / aspect)
  if (h > H) { h = H; w = Math.round(H * aspect) }
  return { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h }
}
