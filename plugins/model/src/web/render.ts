/**
 * `bb render` for models, animations and 3D scenes (ADR-077): one picture (or a time-stepped sequence) with the
 * viewer's code, in a headless browser. Parameters:
 *   lookdev     built-in name, library path or plugin preset; default the library's default
 *   camera      saved camera name (in `*.scene.json` or `.bmeta`); conflicts with `view` / `projection`
 *   view        front | three-quarter | side | back | top (default three-quarter)
 *   projection  ortho | persp (default: ortho for front / side / back / top, persp for three-quarter)
 *   clip        animation clip (its name in the file, display name, or index; single models / animations only)
 *   time        time in seconds (≥ 0, default 0); drives animation clips AND LookDev shader `time`
 *   channel     a channel key (default full render)
 *   background  lookdev (default) | transparent
 *   frames      optional frame count (1..600) for sequence rendering
 *   fps         frames per second (> 0, default 12; only valid with `frames`)
 * Pixel ratio 1; waits for the asset, its textures, member models and every file of the LookDev. A bad parameter,
 * missing camera, missing scene member or broken LookDev throws a sentence naming what is wrong.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderOptions } from '@bowerbird/plugin-sdk/web'
import { getHub, canvasToBlob } from './three/hub'
import { prepare, frame, type Prepared } from './thumbnail'
import { framed } from './three/bounds'
import { buildThreeCamera } from './three/camera'
import { clipNotes } from './anim/clips'
import { HOME } from './three/orbit'
import { VIEW_DIR, viewExtent } from './lib/turnaround'
import { CHANNEL_ORDER } from './lib/channels'
import { LookdevScene } from './lookdev/runtime'
import { lookdevStore } from './lookdev/store'
import { rememberShell } from './lookdev/shell'
import { describeLookdevError } from './lookdev/errors'
import { settingToId } from '../shared/lookdev/builtin'
import { modelCameras, SceneError, type CameraDef } from '../shared/scene/format'
import type { Coordinates } from '../shared/lookdev/format'
import { loadSettings } from './settings'
import { describeFailure, NoWebGLError } from './failure'
import { t } from './i18n'

const VIEWS = ['front', 'three-quarter', 'side', 'back', 'top'] as const
type View = (typeof VIEWS)[number]

export const MAX_SEQUENCE_FRAMES = 600
export const DEFAULT_SEQUENCE_FPS = 12

export class RenderParamError extends Error { constructor(m: string) { super(m); this.name = 'RenderParamError' } }

function oneOf<T extends string>(v: unknown, name: string, list: readonly T[], def: T): T {
  if (v === undefined || v === null || v === '') return def
  if (typeof v !== 'string' || !list.includes(v as T)) throw new RenderParamError(t('render.badParam', { name, allowed: list.join(', ') }))
  return v as T
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

interface ParsedRender {
  cameraName: string | null
  view: View
  projection: 'ortho' | 'persp'
  background: 'lookdev' | 'transparent'
  channel: string
  clip: string | null
  time: number
  timeGiven: boolean
  lookdev: string | null
  frames: number | null
  fps: number
  W: number
  H: number
}

function parseParams(options: RenderOptions): ParsedRender {
  const pr = options.params
  const known = ['lookdev', 'view', 'projection', 'camera', 'clip', 'time', 'channel', 'background', 'frames', 'fps']
  for (const k of Object.keys(pr)) if (!known.includes(k)) throw new RenderParamError(t('render.unknownParam', { name: k, allowed: known.join(', ') }))

  const cameraName = present(pr.camera) ? String(pr.camera).trim() : null
  if (cameraName !== null) {
    if (present(pr.view)) throw new RenderParamError(t('render.cameraConflict', { other: 'view' }))
    if (present(pr.projection)) throw new RenderParamError(t('render.cameraConflict', { other: 'projection' }))
  }
  const view = oneOf(pr.view, 'view', VIEWS, 'three-quarter')
  const projection = oneOf(pr.projection, 'projection', ['ortho', 'persp'] as const, view === 'three-quarter' ? 'persp' : 'ortho')
  const background = oneOf(pr.background, 'background', ['lookdev', 'transparent'] as const, 'lookdev')
  const channel = typeof pr.channel === 'string' && pr.channel ? pr.channel : 'full'
  if (!CHANNEL_ORDER.includes(channel.split(/[.:@]/)[0] as never)) throw new RenderParamError(t('render.badParam', { name: 'channel', allowed: CHANNEL_ORDER.join(', ') }))
  const timeGiven = present(pr.time)
  const time = timeGiven ? Number(pr.time) : 0
  if (!Number.isFinite(time) || time < 0) throw new RenderParamError(t('render.badParam', { name: 'time', allowed: '≥ 0' }))

  let frames: number | null = null
  if (present(pr.frames)) {
    const n = Number(pr.frames)
    if (!Number.isInteger(n) || n < 1 || n > MAX_SEQUENCE_FRAMES) {
      throw new RenderParamError(t('render.badParam', { name: 'frames', allowed: `1..${MAX_SEQUENCE_FRAMES}` }))
    }
    frames = n
  }
  let fps = DEFAULT_SEQUENCE_FPS
  if (present(pr.fps)) {
    if (frames === null) throw new RenderParamError(t('render.badParam', { name: 'fps', allowed: 'frames > 0' }))
    const f = Number(pr.fps)
    if (!Number.isFinite(f) || f <= 0) throw new RenderParamError(t('render.badParam', { name: 'fps', allowed: '> 0' }))
    fps = f
  }

  const clip = present(pr.clip) ? String(pr.clip) : null
  const lookdev = typeof pr.lookdev === 'string' && pr.lookdev.trim() ? pr.lookdev.trim() : null
  const W = Math.max(1, Math.round(options.width))
  const H = Math.max(1, Math.round(options.height))
  return { cameraName, view, projection, background, channel, clip, time, timeGiven, lookdev, frames, fps, W, H }
}

function resolveSavedCamera(asset: AssetDetail, p: Prepared, name: string): { def: CameraDef; coordinates: Coordinates } {
  let cams: Record<string, CameraDef>
  let coordinates: Coordinates
  if (p.scene) {
    cams = p.scene.doc.cameras
    coordinates = p.scene.doc.coordinates
  } else {
    try {
      cams = modelCameras(asset.fields, true)
    } catch (e) {
      if (e instanceof SceneError) throw new RenderParamError(describeFailure(e, t).detail ?? e.message)
      throw e
    }
    coordinates = 'gltf'
  }
  const def = cams[name]
  if (!def) {
    const names = Object.keys(cams)
    throw new RenderParamError(names.length
      ? t('render.noCamera', { camera: name, cameras: names.join(', ') })
      : t('render.noCameras', { camera: name }))
  }
  return { def, coordinates }
}

function autoCamera(info: Prepared['shot'], view: View, projection: 'ortho' | 'persp', W: number, H: number): THREE.Camera {
  if (view === 'three-quarter' && projection === 'persp') return frame(info, HOME.th, HOME.ph, W / H).camera
  const key = view === 'three-quarter' ? 'front' : view
  const { dir: d0, up } = VIEW_DIR[key]
  const dir = view === 'three-quarter'
    ? new THREE.Vector3(Math.sin(HOME.ph) * Math.sin(HOME.th), Math.cos(HOME.ph), Math.sin(HOME.ph) * Math.cos(HOME.th))
    : new THREE.Vector3(...d0)
  const c = info.center, dist = info.radius * 4
  let cam: THREE.Camera
  if (projection === 'ortho') {
    const min: [number, number, number] = [info.bounds.min.x, info.bounds.min.y, info.bounds.min.z]
    const max: [number, number, number] = [info.bounds.max.x, info.bounds.max.y, info.bounds.max.z]
    const e = view === 'three-quarter' ? { nx: -info.radius, xx: info.radius, ny: -info.radius, xy: info.radius } : viewExtent(min, max, key)
    let hw = Math.max(e.xx - e.nx, 1e-3) / 2 / 0.88, hh = Math.max(e.xy - e.ny, 1e-3) / 2 / 0.88
    if (hw / hh > W / H) hh = hw / (W / H); else hw = hh * (W / H)
    const o = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 0.001, info.radius * 20)
    o.position.copy(c).addScaledVector(dir, dist)
    o.up.set(...up); o.lookAt(c)
    o.updateProjectionMatrix()
    cam = o
  } else {
    const pc = new THREE.PerspectiveCamera(30, W / H, info.radius * 0.01, info.radius * 40)
    const d = info.radius / Math.sin((30 * Math.PI) / 360) * 1.15
    pc.position.copy(c).addScaledVector(dir, d)
    pc.up.set(...up); pc.lookAt(c)
    pc.updateProjectionMatrix()
    cam = pc
  }
  cam.updateMatrixWorld(true)
  return cam
}

async function renderFrames(asset: AssetDetail, source: FileSource, options: RenderOptions, times: number[]): Promise<Blob[]> {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  const shell = options.shell ?? null
  if (shell) { rememberShell(shell); lookdevStore.attach(shell) }
  const cfg = parseParams(options)

  let p: Prepared
  try {
    p = await prepare(source, asset, options.signal, shell)
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    const f = describeFailure(e, t)
    throw new RenderParamError(f.detail ? `${f.title}: ${f.detail}` : f.title)
  }

  let look: LookdevScene | null = null
  try {
    /* clip resolution */
    let clipIdx = -1
    if (p.scene) {
      if (cfg.clip !== null) throw new RenderParamError(t('render.sceneClip'))
    } else {
      const clips = p.stage.clips
      if (cfg.clip !== null) {
        const want = cfg.clip
        const notes = clipNotes(asset.fields)
        const byName = clips.findIndex(c => c.name === want)
        const byTitle = byName >= 0 ? byName : clips.findIndex(c => !!c.name && notes[c.name]?.title === want)
        const idx = byTitle >= 0 ? byTitle : /^\d+$/.test(want) ? Number(want) : -1
        if (idx < 0 || idx >= clips.length) throw new RenderParamError(t('render.noClip', { clip: want, clips: clips.map(c => c.name || '—').join(', ') || t('none') }))
        clipIdx = idx
      } else if ((cfg.timeGiven || times.length > 1) && clips.length && p.stage.entries[0]) {
        clipIdx = 0
      }
    }

    const poseAt = (sec: number, refitBounds: boolean) => {
      if (p.scene) {
        if (p.stage.hasSceneClips) {
          p.stage.poseScene(sec)
          if (refitBounds) { p.shot = framed(p.stage.bounds()); p.stage.focus = p.shot }
        }
      } else if (clipIdx >= 0) {
        p.stage.pose(clipIdx, sec)
        if (refitBounds) { p.shot = framed(p.stage.bounds()); p.stage.focus = p.shot }
      }
    }

    poseAt(times[0]!, true)

    /* named camera vs auto-framed view */
    const savedCam = cfg.cameraName !== null ? resolveSavedCamera(asset, p, cfg.cameraName) : null
    // Saved cameras match the viewer (ground shadow on unless transparent); legacy orthographic turnaround views hide ground.
    const showGround = savedCam
      ? cfg.background !== 'transparent'
      : cfg.background !== 'transparent' && cfg.projection === 'persp'
    p.stage.setDisplay({ ground: showGround })

    /* LookDev */
    const s = shell ? await loadSettings(shell).catch(() => null) : null
    const id = cfg.lookdev ? settingToId(cfg.lookdev) : s?.lookdev ?? 'builtin:studio'
    try {
      const r = await lookdevStore.get(shell ?? ({ library: { id: '' }, api: { search: () => Promise.reject(new Error(id)), assets: { fileUrl: () => '' } }, lookdevContributions: () => [] } as never), id)
      look = await LookdevScene.create(hub, p.stage, r, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, shell?.lookdevContributions?.() ?? [], options.signal)
    } catch (e) { throw new RenderParamError(describeLookdevError(e, t)) }

    /* camera fixed across all frames of a sequence */
    const cam = savedCam
      ? buildThreeCamera(savedCam.def, cfg.W / cfg.H, savedCam.coordinates, p.info.radius)
      : autoCamera(p.shot, cfg.view, cfg.projection, cfg.W, cfg.H)

    /* draw each frame */
    const blobs: Blob[] = []
    for (let i = 0; i < times.length; i++) {
      if (options.signal?.aborted) { const ae = new Error('aborted'); ae.name = 'AbortError'; throw ae }
      const sec = times[i]!
      if (i > 0) poseAt(sec, false)
      hub.draw(null, cfg.W, cfg.H, r => {
        r.toneMapping = THREE.ACESFilmicToneMapping
        r.toneMappingExposure = 1
        p.stage.render(r, cam, [{ channel: cfg.channel, look, transparent: cfg.background === 'transparent' }], { kind: 'none' }, cfg.W, cfg.H, sec)
      })
      if (i === 0) {
        const e = look.checkPost(hub.renderer)
        if (e) throw new RenderParamError(describeLookdevError(e, t))
      }
      blobs.push(await canvasToBlob(hub.snapshot(cfg.W, cfg.H), 'image/png'))
    }
    return blobs
  } finally {
    look?.dispose()
    p.stage.dispose()
  }
}

export async function renderModel(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  const cfg = parseParams(options)
  const blobs = await renderFrames(asset, source, options, [cfg.time])
  return blobs[0]!
}

export async function renderModelSequence(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]> {
  const cfg = parseParams(options)
  const count = cfg.frames ?? 1
  const times = Array.from({ length: count }, (_, i) => cfg.time + i / cfg.fps)
  return renderFrames(asset, source, options, times)
}
