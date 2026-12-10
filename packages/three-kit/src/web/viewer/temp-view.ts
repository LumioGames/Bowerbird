/**
 * What a viewer decides about its view without drawing it (scenes.md「打开即所见」「默认预览设定」, ADR-113, ADR-114):
 *   - the temporary view — look, camera, time, looped shot — as page address parameters and back;
 *   - 「设为默认」: the library settings with the folder row or the library default changed;
 *   - the internal resolution a look draws at, and the frame of a picture size.
 * Pure: no three.js, no React. A scene's view adds its own on top (the scene plugin's scene-view.ts).
 */
import type { ResolutionConfig } from '../../shared/lookdev/format'
import type { CameraDef } from '../../shared/camera'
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
