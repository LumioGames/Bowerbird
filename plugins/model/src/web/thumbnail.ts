/**
 * Renders made by the page's render worker (ADR-025) and the grid's hover turntable (ADR-022), with the
 * viewer's own scene code (ADR-008): a three-quarter view, framed automatically, in the asset's preview look as the
 * library's `thumbnails` setting says (ADR-114): `studio` — the built-in studio; `preview` — the preview look
 * (`previewLook`: the folder's, the library's, the built-in) without a background and with only the per-pixel post;
 * `full` — the preview look as the viewer draws it. `thumb` is WebP with a 512 px long edge; with a low-resolution
 * look (`resolution`, `filter: nearest`) it is a whole multiple of the internal picture instead (`thumbnailSize`), so
 * every pixel block is the same size. The summary picture is a 2 × 2 sheet of the front, side, back and top views
 * (the same views a turnaround sheet uses), in the same look with its background and all of its post.
 *
 * A model is shot in its rest pose. An animation is shot in the middle of its first clip, on the mesh of the model
 * it is paired with, or as bones (ADR-087, ADR-088); framing follows that pose (ADR-085). A scene is shot at
 * `defaults.time`, through the camera of that moment when it has one (the shot playing, else `defaults.camera`); a
 * scene with a look of its own is always drawn as the scene — its look at that moment, background and all post, the
 * aspect of `defaults.size` (ADR-113). The grid's hover preview of a scene starts from the same shot (`shootScene`).
 * A picture with nothing in it is a failure, not a thumbnail.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderedSet, ShellApi, ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import { getHub, canvasToBlob, type RenderHub } from './three/hub'
import { framed, type Framed } from './three/bounds'
import { isAnimationAsset, loadShown } from './anim/partners'
import { isSceneAsset, loadScene, type LoadedScene } from './three/scene-load'
import { applySceneState, computeShadowRegion } from './three/scene-pose'
import { buildThreeCamera } from './three/camera'
import { analyze, type ModelAnalysis } from './three/analyze'
import { ModelStage } from './three/stage'
import { LookdevScene } from './lookdev/runtime'
import { lookdevStore } from './lookdev/store'
import { currentShell } from './lookdev/shell'
import { forgetLookSettings, previewLook } from './lookdev/preview-look'
import { momentLook, type SceneLook } from './lookdev/scene-look'
import type { Resolved } from './lookdev/catalog'
import { checkLookdev, type ResolutionConfig } from '../shared/lookdev/format'
import { forThumbnail } from '../shared/lookdev/builtin'
import { PreviewLookError, thumbnailsSetting, type ThumbnailMode } from '../shared/preview-look'
import { evaluateScene, itemPositionSamples } from '../shared/scene/timeline'
import type { SceneState } from '../shared/scene/state'
import { PLUGIN_ID } from './settings'
import { HOME } from './three/orbit'
import { VIEW_DIR, VIEW_ORDER, viewExtent } from './lib/turnaround'
import { BlankRenderError, LookSettingsError, NoWebGLError, toRenderFailure } from './failure'
import { t } from './i18n'

/** `shot`: what stills frame — the rest pose's box, or for an animation the box of the frame it was posed in. */
export interface Prepared { stage: ModelStage; info: ModelAnalysis; look: LookdevScene | null; shot: Framed; scene: LoadedScene | null }

/** The part of an asset `prepare` needs (a grid cell has only the summary; relations come with the detail). */
export type Shootable = Pick<AssetDetail, 'name' | 'format'> & Partial<Pick<AssetDetail, 'path' | 'relations'>>

/**
 * Load an asset for stills. A model stays in its rest pose; an animation (ADR-087) is put in the middle of its
 * first clip, on its paired model's mesh when `shell` (or its slot) reaches one, else as bones; a scene loads
 * every member model and poses animated members at t = 0.
 */
export async function prepare(source: FileSource, asset: Shootable, signal?: AbortSignal, shell: ShellApi | null = currentShell()): Promise<Prepared> {
  requireHub()
  const detail = { path: asset.path ?? asset.name, relations: { outgoing: [], incoming: [] }, ...asset } as AssetDetail
  if (isSceneAsset(detail)) {
    const loadedScene = await loadScene(detail, source, shell, { signal })
    const info = analyze(loadedScene.model)
    const stage = new ModelStage(loadedScene.model, info, loadedScene.items)
    stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })
    if (stage.hasSceneClips) stage.poseScene(0)
    const shot = framed(stage.bounds())
    stage.focus = shot
    return { stage, info, look: null, shot, scene: loadedScene }
  }
  const { model } = await loadShown(detail, source, shell, { signal })
  const info = analyze(model)
  const stage = new ModelStage(model, info)
  stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })
  let shot: Framed = stage.rest
  const clip = stage.entries[0]
  if (isAnimationAsset(asset) && clip) {
    stage.pose(0, clip.duration / 2)
    shot = framed(stage.bounds())
    stage.focus = shot
  }
  return { stage, info, look: null, shot, scene: null }
}

/** Whether a canvas shows anything at all: one pixel that is not (almost) transparent is enough. */
export function isBlank(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || !canvas.width || !canvas.height) return false
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  for (let i = 3; i < d.length; i += 4) if (d[i]! > 8) return false
  return true
}

/** The long edge of a thumbnail, and the most a low-resolution one may grow to. */
const THUMB_EDGE = 512

/** The asset a thumbnail's look is chosen for: its path and format decide (a grid cell gives the summary). */
export type LookAsset = { name: string; path?: string; tags?: string[]; format?: string }

/** What a thumbnail or summary is drawn with (ADR-114). */
export interface ThumbnailChoice {
  /** Preset id: the built-in studio, the asset's preview look, or the scene's own (`scene:<path>`). */
  id: string
  /** The scene's own look: drawn as the scene (background and all post), whatever `thumbnails` says. */
  own: boolean
  mode: ThumbnailMode
}

/**
 * The look a thumbnail uses, from the settings as they are now: the server keyed the job by them (render-inputs.ts),
 * so a look remembered from before would be stored under the new key. `studio` asks for no preview look, except a
 * scene's own; a broken `lookdevByFolder` does not matter then either (the server's key ignores it too). Settings
 * that cannot be read — no shell, or the request failed — are a `LookSettingsError` (tried again), never the studio.
 */
export async function thumbnailChoice(asset: LookAsset, signal?: AbortSignal, shell: ShellApi | null = currentShell()): Promise<ThumbnailChoice> {
  if (!shell) throw new LookSettingsError('noShell')
  lookdevStore.attach(shell)
  forgetLookSettings()
  let values: Record<string, unknown>
  try {
    values = (await shell.api.plugins.librarySettings(shell.library.id, PLUGIN_ID))?.values ?? {}
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw new LookSettingsError('read', (e as Error)?.message ?? String(e))
  }
  const mode = thumbnailsSetting(values)
  const studio: ThumbnailChoice = { id: 'builtin:studio', own: false, mode }
  const scene = isSceneAsset({ format: asset.format ?? '' })
  if (mode === 'studio' && !scene) return studio
  let look
  try {
    look = await previewLook(shell, { path: asset.path ?? asset.name, format: asset.format ?? '' }, signal, values)
  } catch (e) {
    if (mode === 'studio' && e instanceof PreviewLookError) return studio
    throw e
  }
  if (look.source === 'scene') return { id: look.id, own: true, mode }
  return mode === 'studio' ? studio : { id: look.id, own: false, mode }
}

/** A `thumb` in `studio` or `preview` drops the background and the screen-wide steps; `full`, a scene's own look and the summary keep them. */
const trims = (choice: ThumbnailChoice, kind: 'thumb' | 'summary') => kind === 'thumb' && !choice.own && choice.mode !== 'full'

/** The look as a thumbnail draws it (`forThumbnail`). */
function trimmed(r: Resolved): Resolved {
  const raw = forThumbnail(r.raw)
  return { ...r, raw, doc: checkLookdev(raw) }
}

/**
 * Build the chosen look on the prepared stage (replacing the one it had). A `thumb` in `studio` or `preview` drops the
 * background and the screen-wide steps (`forThumbnail`); `full`, a scene's own look and the summary keep the whole preset.
 */
async function buildLook(p: Prepared, asset: LookAsset, choice: ThumbnailChoice, kind: 'thumb' | 'summary', shell: ShellApi, signal?: AbortSignal): Promise<LookdevScene> {
  const base = await lookdevStore.get(shell, choice.id)
  const resolved = trims(choice, kind) ? trimmed(base) : base
  const look = await LookdevScene.create(requireHub(), p.stage, resolved, { name: asset.name, path: asset.path ?? asset.name, tags: asset.tags ?? [] }, shell.lookdevContributions?.() ?? [], signal)
  p.look?.dispose()
  p.look = look
  return look
}

/**
 * The LookDev a thumbnail uses (ADR-114, see `thumbnailChoice`), built on `p` — for the grid's hover turntable of a
 * model or an animation, with the cell's shell. A scene is shot instead (`shootScene`): its look is the one of a moment.
 */
export async function thumbnailLook(p: Prepared, asset: LookAsset, kind: 'thumb' | 'summary', shell: ShellApi, signal?: AbortSignal): Promise<LookdevScene> {
  return buildLook(p, asset, await thumbnailChoice(asset, signal, shell), kind, shell, signal)
}

/* ───────────── sizes ───────────── */

/**
 * A low-resolution thumbnail (ADR-114 §5): the largest whole multiple of the internal picture whose long edge is at
 * most `maxEdge`, and never under one times.
 */
export function thumbnailSize(internal: { width: number; height: number }, maxEdge: number): { width: number; height: number } {
  const w = Math.max(1, Math.round(internal.width)), h = Math.max(1, Math.round(internal.height))
  const k = Math.max(1, Math.floor(maxEdge / Math.max(w, h)))
  return { width: w * k, height: h * k }
}

/**
 * The pixels of a thumbnail of `aspect` (w / h) in a look with `resolution`: with `filter: nearest`, a whole multiple of
 * the internal picture the runtime draws at that size (`LookdevScene.render`: a fixed height, or the scale of the
 * 512 px thumbnail); otherwise the long edge at `maxEdge`.
 */
export function thumbnailPixels(resolution: ResolutionConfig | undefined, aspect: number, maxEdge = THUMB_EDGE): { width: number; height: number } {
  const { w, h } = sizeFor(aspect, maxEdge)
  if (!resolution || !resolution.enabled || resolution.filter !== 'nearest') return { width: w, height: h }
  if ('height' in resolution) {
    const ih = Math.max(1, Math.min(4096, resolution.height))
    return thumbnailSize({ width: Math.max(1, Math.min(4096, Math.round(ih * aspect))), height: ih }, maxEdge)
  }
  return thumbnailSize({ width: Math.max(1, Math.round(w * resolution.scale)), height: Math.max(1, Math.round(h * resolution.scale)) }, maxEdge)
}

/** A scene's picture aspect from `defaults.size`, held to 1:2 … 2:1; null without one. */
export function sceneAspect(size: readonly [number, number] | null): number | null {
  if (!size || !(size[0] > 0) || !(size[1] > 0)) return null
  return THREE.MathUtils.clamp(size[0] / size[1], 0.5, 2)
}

function requireHub(): RenderHub {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  return hub
}

/**
 * Render-worker entry points: drawn with the shell the worker passes (`ThumbnailOptions.shell`; one a component of
 * the page remembered when an older shell passes none), so the library's settings and a scene's members are read
 * through it. Without either the task fails as retryable (`LookSettingsError`) rather than draw a guess. Failures
 * follow the shell's convention: a sentence and `retryable` (see failure.ts).
 */
async function forWorker<R>(options: ThumbnailOptions | undefined, work: (shell: ShellApi) => Promise<R>): Promise<R> {
  try {
    requireHub()
    const shell = options?.shell ?? currentShell()
    if (!shell) throw new LookSettingsError('noShell')
    return await work(shell)
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw toRenderFailure(e, t)
  }
}

export interface Framing { camera: THREE.PerspectiveCamera; aspect: number; distance: number }

function corners(b: THREE.Box3): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  for (let k = 0; k < 8; k++) out.push(new THREE.Vector3(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z))
  return out
}

/**
 * A camera at azimuth `th`, polar `ph` that frames the bounding box: the picture's aspect follows the model
 * (clamped to 1:2 … 2:1, or fixed when `aspect` is given), the box fills 88 % and sits in the middle.
 */
export function frame(info: Pick<Framed, 'bounds' | 'center' | 'radius'>, th = HOME.th, ph = HOME.ph, aspect?: number, fill = 0.88): Framing {
  const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 100)
  const d = info.radius / Math.sin((30 * Math.PI) / 360) * 1.1
  const c = info.center
  cam.position.set(c.x + d * Math.sin(ph) * Math.sin(th), c.y + d * Math.cos(ph), c.z + d * Math.sin(ph) * Math.cos(th))
  cam.lookAt(c)
  cam.near = d * 0.01; cam.far = d * 10
  cam.updateProjectionMatrix(); cam.updateMatrixWorld(true)
  const ext = () => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const p of corners(info.bounds)) { const q = p.clone().project(cam); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y) }
    return { x0, x1, y0, y1 }
  }
  const e = ext()
  const dx = Math.max(1e-3, e.x1 - e.x0), dy = Math.max(1e-3, e.y1 - e.y0)
  const A = aspect ?? THREE.MathUtils.clamp(dx / dy, 0.5, 2)
  cam.aspect = A
  cam.zoom = fill * Math.min((2 * A) / dx, 2 / dy)
  cam.updateProjectionMatrix()
  const e2 = ext()
  const W = 1000 * A, H = 1000
  cam.setViewOffset(W, H, ((e2.x0 + e2.x1) / 2) * (W / 2), (-(e2.y0 + e2.y1) / 2) * (H / 2), W, H)
  cam.updateProjectionMatrix()
  return { camera: cam, aspect: A, distance: d }
}

function sizeFor(aspect: number, long = THUMB_EDGE): { w: number; h: number } {
  return aspect >= 1 ? { w: long, h: Math.round(long / aspect) } : { w: Math.round(long * aspect), h: long }
}

export function renderStill(p: Prepared, w: number, h: number, cam: THREE.Camera, target: HTMLCanvasElement | null, time = 0): void {
  const hub = requireHub()
  hub.draw(target, w, h, r => {
    r.toneMapping = THREE.ACESFilmicToneMapping
    r.toneMappingExposure = 1
    p.stage.render(r, cam, [{ channel: 'full', look: p.look }], { kind: 'none' }, w, h, time)
  })
}

/* ───────────── a shot: the pose, the look ───────────── */

export interface Shot {
  /** A scene at `defaults.time` (null: a model or an animation, as `prepare` posed it). */
  state: SceneState | null
  /** Seconds, for shaders that read `time`. */
  time: number
  /** The scene's own look, when it has one (it owns `p.look`). */
  sceneLook: SceneLook | null
}

/**
 * Pose `p` for a still and build its look. A scene goes to `defaults.time` (every member's transform and pose, the
 * shadow fixed over the whole timeline as the viewer fixes it); its own look is taken at that moment.
 */
async function shoot(p: Prepared, asset: AssetDetail, choice: ThumbnailChoice, kind: 'thumb' | 'summary', shell: ShellApi): Promise<Shot> {
  if (!p.scene) {
    await buildLook(p, asset, choice, kind, shell)
    return { state: null, time: 0, sceneLook: null }
  }
  const loaded = p.scene, doc = loaded.doc
  const time = doc.defaults.time
  const state = evaluateScene(doc, time)
  applySceneState(loaded, state, doc.coordinates)
  p.shot = framed(p.stage.bounds())
  p.stage.focus = p.shot
  const region = computeShadowRegion(loaded, itemPositionSamples(doc), doc.coordinates)
  // the look per moment the viewer and `bb render` draw (momentLook): the scene's own, or — unless thumbnails are the
  // built-in studio — the preview look with the timeline's values of this moment on it
  const lookId = choice.own || choice.mode === 'studio' ? null : choice.id
  const sceneLook = await momentLook({
    hub: requireHub(), stage: p.stage, shell, scenePath: asset.path ?? asset.name, doc, lookId,
    asset: { name: asset.name, path: asset.path ?? asset.name, tags: asset.tags ?? [] },
    ...(trims(choice, kind) ? { finish: trimmed } : {})
  })
  if (sceneLook) {
    try {
      sceneLook.setShadowRegion(region)
      p.look?.dispose()
      p.look = await sceneLook.at(state)
    } catch (e) { sceneLook.dispose(); p.look = null; throw e }
    return { state, time, sceneLook }
  }
  const look = await buildLook(p, asset, choice, kind, shell)
  look.setShadowRegion(region)
  return { state, time, sceneLook: null }
}

/** Free what `prepare` and `shoot` built: the scene's look per moment (or the look), and the stage. */
export function release(p: Prepared, shot: Shot | null): void {
  if (shot?.sceneLook) shot.sceneLook.dispose()
  else p.look?.dispose()
  p.look = null
  p.stage.dispose()
}

/** How a still is seen: its camera and its pixels. */
export interface StillView { camera: THREE.Camera; width: number; height: number }

/**
 * The camera and pixels of a scene's moment `state` (null: a model or an animation) as its thumbnail sees it, with the
 * long edge at `maxEdge` — the thumbnail, and every moment of the grid's hover preview. A scene whose moment has a
 * camera — the shot playing, else `defaults.camera` (`state.camera`, as the viewer and `bb render` take it) — is seen
 * through it, at the aspect of `defaults.size` (1:1 without one); a scene with a look of its own and a `defaults.size`
 * keeps that aspect when framed automatically; everything else is framed as before (`p.shot`).
 */
export function thumbnailView(p: Prepared, state: SceneState | null, choice: ThumbnailChoice, maxEdge = THUMB_EDGE): StillView {
  const res = p.look?.doc.resolution
  const doc = p.scene?.doc
  const name = doc && state ? state.camera : null
  const def = name && state ? state.cameras[name] ?? null : null
  const fixed = doc ? sceneAspect(doc.defaults.size) : null
  if (doc && def) {
    const px = thumbnailPixels(res, fixed ?? 1, maxEdge)
    return { camera: buildThreeCamera(def, px.width / px.height, doc.coordinates, p.info.radius), ...px }
  }
  const f = choice.own && fixed ? frame(p.shot, HOME.th, HOME.ph, fixed) : frame(p.shot)
  const px = thumbnailPixels(res, f.aspect, maxEdge)
  // a low-resolution size is not the usual one for this aspect: frame again at the aspect it is drawn at
  const usual = sizeFor(f.aspect, maxEdge)
  const same = px.width === usual.w && px.height === usual.h
  return { camera: same ? f.camera : frame(p.shot, HOME.th, HOME.ph, px.width / px.height).camera, ...px }
}

/** A scene shot as its thumbnail is (`shootScene`): the look chosen and the moment taken. */
export interface SceneShot { choice: ThumbnailChoice; shot: Shot }

/**
 * Shoot a prepared scene as its thumbnail is — at `defaults.time`, in the look `thumbnails` gives it (its look per
 * moment when it has one), the ground as the thumbnail shows it — for the grid's hover preview (scene-hover.ts), with
 * the cell's shell. `release` frees it.
 */
export async function shootScene(p: Prepared, asset: AssetDetail, shell: ShellApi): Promise<SceneShot> {
  const choice = await thumbnailChoice(asset, undefined, shell)
  const shot = await shoot(p, asset, choice, 'thumb', shell)
  p.stage.setDisplay({ ground: groundShown(choice) })
  return { choice, shot }
}

/** A thumbnail drawn with a background (the viewer's picture) shows the ground's shadow too, as the viewer does. */
const groundShown = (choice: ThumbnailChoice): boolean => choice.own || choice.mode === 'full'

/** `renderThumbnail`: thumb + aspect, and the complete technical information read in the browser. */
export function renderThumbnail(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<RenderedSet> {
  return forWorker(options, shell => thumbnailOf(asset, source, shell))
}

async function thumbnailOf(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<RenderedSet> {
  const p = await prepare(source, asset, undefined, shell)
  let shot: Shot | null = null
  try {
    const hub = requireHub()
    const choice = await thumbnailChoice(asset, undefined, shell)
    shot = await shoot(p, asset, choice, 'thumb', shell)
    p.stage.setDisplay({ ground: groundShown(choice) })
    const { camera, width: w, height: h } = thumbnailView(p, shot.state, choice)
    renderStill(p, w, h, camera, null, shot.time)
    const picture = hub.snapshot(w, h)
    // nothing in the picture (no mesh, no bones): say so instead of storing an empty image (ADR-087)
    if (isBlank(picture)) throw new BlankRenderError()
    const thumb = await canvasToBlob(picture, 'image/webp', 0.9)
    const set: RenderedSet = { thumb, aspect: w / h }
    // GLB / glTF tech comes from the server; FBX is only lightly read there, so the browser completes it
    // (a model's; an animation's clips, length and frame rate are all in what the server read)
    if (/\.fbx$/i.test(asset.name) && !isAnimationAsset(asset)) set.tech = p.info.tech
    return set
  } finally {
    release(p, shot)
  }
}

/** `renderSummary`: front, side, back, top in a 2 × 2 sheet at one scale (1024 × 1024 WebP). */
export function renderSummary(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<Blob> {
  return forWorker(options, shell => summaryOf(asset, source, shell))
}

async function summaryOf(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<Blob> {
  const p = await prepare(source, asset, undefined, shell)
  let shot: Shot | null = null
  try {
    const hub = requireHub()
    shot = await shoot(p, asset, await thumbnailChoice(asset, undefined, shell), 'summary', shell)
    const cell = 512
    const out = document.createElement('canvas')
    out.width = out.height = cell * 2
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#2a2c31'
    ctx.fillRect(0, 0, out.width, out.height)
    const { bounds, center: c, radius } = p.shot
    const min: [number, number, number] = [bounds.min.x, bounds.min.y, bounds.min.z]
    const max: [number, number, number] = [bounds.max.x, bounds.max.y, bounds.max.z]
    const half = Math.max(...VIEW_ORDER.map(k => { const e = viewExtent(min, max, k); return Math.max(e.xx - e.nx, e.xy - e.ny) })) / 2 / 0.88
    const time = shot.time
    VIEW_ORDER.forEach((k, i) => {
      const { dir, up } = VIEW_DIR[k]
      const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.001, radius * 20)
      cam.position.set(c.x + dir[0] * radius * 4, c.y + dir[1] * radius * 4, c.z + dir[2] * radius * 4)
      cam.up.set(...up)
      cam.lookAt(c)
      cam.updateProjectionMatrix(); cam.updateMatrixWorld(true)
      renderStill(p, cell, cell, cam, null, time)
      ctx.drawImage(hub.snapshot(cell, cell), (i % 2) * cell, Math.floor(i / 2) * cell)
    })
    return await canvasToBlob(out, 'image/webp', 0.9)
  } finally {
    release(p, shot)
  }
}
