/**
 * Renders made by the page's render worker (ADR-025) and the grid's hover turntable (ADR-022), with the
 * viewer's own scene code (ADR-008): a three-quarter view, framed automatically, in the built-in studio
 * LookDev — or the library's default LookDev when its `thumbnailLookdev` setting is on (ADR-075 §11).
 * `thumb` is WebP with a 512 px long edge, no background; the summary picture is a 2 × 2 sheet of the front,
 * side, back and top views (the same views a turnaround sheet uses), with the LookDev's background.
 *
 * A model is shot in its rest pose. An animation is shot in the middle of its first clip, on the mesh of the model
 * it is paired with, or as bones (ADR-087, ADR-088); framing follows that pose (ADR-085). A picture with nothing in
 * it is a failure, not a thumbnail.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderedSet, ShellApi } from '@bowerbird/plugin-sdk/web'
import { getHub, canvasToBlob, type RenderHub } from './three/hub'
import { framed, type Framed } from './three/bounds'
import { isAnimationAsset, loadShown } from './anim/partners'
import { isSceneAsset, loadScene, type LoadedScene } from './three/scene-load'
import { analyze, type ModelAnalysis } from './three/analyze'
import { ModelStage } from './three/stage'
import { LookdevScene } from './lookdev/runtime'
import { lookdevStore } from './lookdev/store'
import { currentShell } from './lookdev/shell'
import type { Shell } from './lookdev/catalog'
import { checkLookdev } from '../shared/lookdev/format'
import { forThumbnail } from '../shared/lookdev/builtin'
import { loadSettings, modelSettings } from './settings'
import { HOME } from './three/orbit'
import { VIEW_DIR, VIEW_ORDER, viewExtent } from './lib/turnaround'
import { BlankRenderError, NoWebGLError, toRenderFailure } from './failure'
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

/** Without a shell (no page component mounted yet) only built-in presets can be read. */
const NO_SHELL = {
  library: { id: '' },
  api: { search: () => Promise.reject(new Error('no shell')), assets: { fileUrl: () => '' } },
  lookdevContributions: () => []
} as unknown as Shell

/**
 * The LookDev a thumbnail uses: the built-in studio, or the library's default when `thumbnailLookdev` is on.
 * `thumb` drops the background and the screen-wide steps; the summary keeps the whole preset.
 */
export async function thumbnailLook(p: Prepared, asset: { name: string; path?: string; tags?: string[] }, kind: 'thumb' | 'summary', signal?: AbortSignal): Promise<LookdevScene> {
  const shell = currentShell()
  if (shell) await loadSettings(shell).catch(() => null)
  const s = modelSettings()
  const id = shell && s.thumbnailLookdev ? s.lookdev : 'builtin:studio'
  const base = await lookdevStore.get(shell ?? NO_SHELL, id)
  const raw = kind === 'thumb' ? forThumbnail(base.raw) : base.raw
  const resolved = { ...base, raw, doc: checkLookdev(raw) }
  const look = await LookdevScene.create(requireHub(), p.stage, resolved, { name: asset.name, path: asset.path ?? asset.name, tags: asset.tags ?? [] }, shell?.lookdevContributions?.() ?? [], signal)
  p.look?.dispose()
  p.look = look
  return look
}

function requireHub(): RenderHub {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  return hub
}

/** Render-worker entry points fail with the shell's convention: a sentence and `retryable` (see failure.ts). */
async function forWorker<R>(work: () => Promise<R>): Promise<R> {
  try { return await work() } catch (e) {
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

function sizeFor(aspect: number, long = 512): { w: number; h: number } {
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

/** `renderThumbnail`: thumb + aspect, and the complete technical information read in the browser. */
export function renderThumbnail(asset: AssetDetail, source: FileSource): Promise<RenderedSet> {
  return forWorker(() => thumbnailOf(asset, source))
}

async function thumbnailOf(asset: AssetDetail, source: FileSource): Promise<RenderedSet> {
  const p = await prepare(source, asset)
  try {
    const hub = requireHub()
    await thumbnailLook(p, asset, 'thumb')
    const f = frame(p.shot)
    const { w, h } = sizeFor(f.aspect)
    renderStill(p, w, h, f.camera, null)
    const shot = hub.snapshot(w, h)
    // nothing in the picture (no mesh, no bones): say so instead of storing an empty image (ADR-087)
    if (isBlank(shot)) throw new BlankRenderError()
    const thumb = await canvasToBlob(shot, 'image/webp', 0.9)
    const set: RenderedSet = { thumb, aspect: w / h }
    // GLB / glTF tech comes from the server; FBX is only lightly read there, so the browser completes it
    // (a model's; an animation's clips, length and frame rate are all in what the server read)
    if (/\.fbx$/i.test(asset.name) && !isAnimationAsset(asset)) set.tech = p.info.tech
    return set
  } finally {
    p.look?.dispose()
    p.stage.dispose()
  }
}

/** `renderSummary`: front, side, back, top in a 2 × 2 sheet at one scale (1024 × 1024 WebP). */
export function renderSummary(asset: AssetDetail, source: FileSource): Promise<Blob> {
  return forWorker(() => summaryOf(asset, source))
}

async function summaryOf(asset: AssetDetail, source: FileSource): Promise<Blob> {
  const p = await prepare(source, asset)
  try {
    const hub = requireHub()
    await thumbnailLook(p, asset, 'summary')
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
    VIEW_ORDER.forEach((k, i) => {
      const { dir, up } = VIEW_DIR[k]
      const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.001, radius * 20)
      cam.position.set(c.x + dir[0] * radius * 4, c.y + dir[1] * radius * 4, c.z + dir[2] * radius * 4)
      cam.up.set(...up)
      cam.lookAt(c)
      cam.updateProjectionMatrix(); cam.updateMatrixWorld(true)
      renderStill(p, cell, cell, cam, null)
      ctx.drawImage(hub.snapshot(cell, cell), (i % 2) * cell, Math.floor(i / 2) * cell)
    })
    return await canvasToBlob(out, 'image/webp', 0.9)
  } finally {
    p.look?.dispose()
    p.stage.dispose()
  }
}
