/**
 * `bb render` for models, animations and 3D scenes (ADR-077, scenes.md「出图」): pictures drawn with the viewer's code
 * in a headless browser, handed over one by one (`renderStream`: `sink.plan`, then `sink.frame` for each frame, the
 * next drawn only once the last is stored). Parameters:
 *   lookdev     built-in name, library path or plugin preset; default the preview look (a scene's own look first)
 *   camera      saved camera name (in `*.scene.json` or `.bmeta`); conflicts with `view` / `projection`
 *   view        front | three-quarter | side | back | top (default three-quarter)
 *   projection  ortho | persp (default: ortho for front / side / back / top, persp for three-quarter)
 *   clip        animation clip (its name in the file, display name, or index; single models / animations only)
 *   time        time in seconds (≥ 0; a scene's default `defaults.time`, else 0); drives clips, the timeline and
 *               LookDev shader `time`
 *   channel     a channel key (default full render)
 *   background  lookdev (default) | transparent
 *   frames      frame count (1..10000) from `time`
 *   fps         frames per second of a sequence (default 12; a scene's timeline fps)
 *   range       scenes: all | default | <from>..<to> seconds of the timeline
 *   shot        scenes: a shot name, or a list of them drawn one after another
 * A scene with no parameters is drawn as its file says: its look, the camera of the shot playing (else
 * `defaults.camera`), `defaults.time`, and `defaults.size` when the caller gave no size. Every moment comes from
 * `planFrames`; each frame is the timeline evaluated at that moment, applied outright to the members and the look, so
 * a frame of a sequence and a single picture of the same moment are the same bytes. Pixel ratio 1; waits for the
 * asset, its textures, member models and every file of the LookDev. A bad parameter, missing camera, missing scene
 * member or broken LookDev throws a sentence naming what is wrong.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderOptions, RenderSink, RenderSummary, ShellApi } from '@bowerbird/plugin-sdk/web'
import { getHub, canvasToBlob, type RenderHub } from './three/hub'
import { prepare, frame, type Prepared } from './thumbnail'
import { framed, type Framed } from './three/bounds'
import { buildThreeCamera } from './three/camera'
import { analyze } from './three/analyze'
import { ModelStage } from './three/stage'
import { isSceneAsset, loadScene, type LoadedScene } from './three/scene-load'
import { applySceneState, computeShadowRegion } from './three/scene-pose'
import { clipNotes } from './anim/clips'
import { HOME } from './three/orbit'
import { VIEW_DIR, viewExtent } from './lib/turnaround'
import { CHANNEL_ORDER } from './lib/channels'
import { LookdevScene } from './lookdev/runtime'
import { lookdevStore } from './lookdev/store'
import { rememberShell } from './lookdev/shell'
import { describeLookdevError } from './lookdev/errors'
import { sceneBaseId, type Shell } from './lookdev/catalog'
import { forgetLookSettings, previewLook } from './lookdev/preview-look'
import { SceneLook } from './lookdev/scene-look'
import { settingToId } from '../shared/lookdev/builtin'
import { matches } from '../shared/lookdev/space'
import { PreviewLookError, type LookSource } from '../shared/preview-look'
import { modelCameras, SceneError, type CameraDef, type SceneDoc } from '../shared/scene/format'
import { evaluateScene, itemPositionSamples } from '../shared/scene/timeline'
import type { SceneState } from '../shared/scene/state'
import type { Coordinates } from '../shared/lookdev/format'
import { describeFailure, NoWebGLError } from './failure'
import { idleClips, isSequence, lookChanges, MAX_FRAMES, planFps, planFrames, present, shotRuns, type PlannedFrame } from './render-plan'
import { t } from './i18n'

const VIEWS = ['front', 'three-quarter', 'side', 'back', 'top'] as const
type View = (typeof VIEWS)[number]

export const MAX_SEQUENCE_FRAMES = MAX_FRAMES
export const DEFAULT_SEQUENCE_FPS = 12
/** A scene without `defaults.size`, drawn at the caller's default size: this. */
const DEFAULT_SIZE: [number, number] = [1024, 1024]

export class RenderParamError extends Error { constructor(m: string) { super(m); this.name = 'RenderParamError' } }

const MODEL_PARAMS = ['lookdev', 'view', 'projection', 'camera', 'clip', 'time', 'channel', 'background', 'frames', 'fps']
const SCENE_PARAMS = [...MODEL_PARAMS, 'range', 'shot']

function oneOf<T extends string>(v: unknown, name: string, list: readonly T[], def: T): T {
  if (v === undefined || v === null || v === '') return def
  if (typeof v !== 'string' || !list.includes(v as T)) throw new RenderParamError(t('render.badParam', { name, allowed: list.join(', ') }))
  return v as T
}

function abortError(): Error { const e = new Error('aborted'); e.name = 'AbortError'; return e }
const isAbort = (e: unknown) => (e as Error | null)?.name === 'AbortError'

/** What every asset reads the same way: the view, the look, the channel. */
interface Common {
  cameraName: string | null
  /** `view` or `projection` was given: an automatically framed view, not a saved camera. */
  viewGiven: boolean
  view: View
  projection: 'ortho' | 'persp'
  background: 'lookdev' | 'transparent'
  channel: string
  clip: string | null
  lookdev: string | null
}

function parseCommon(options: RenderOptions, known: string[]): Common {
  const pr = options.params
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
  const clip = present(pr.clip) ? String(pr.clip) : null
  const lookdev = typeof pr.lookdev === 'string' && pr.lookdev.trim() ? pr.lookdev.trim() : null
  return { cameraName, viewGiven: present(pr.view) || present(pr.projection), view, projection, background, channel, clip, lookdev }
}

/** A model's or animation's clock: one picture at `time`, or `frames` from it at `fps`. */
interface ModelTiming { time: number; timeGiven: boolean; frames: number | null; fps: number }

function parseModelTiming(pr: Record<string, unknown>): ModelTiming {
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
  return { time, timeGiven, frames, fps }
}

function outputSize(options: RenderOptions): [number, number] {
  return [Math.max(1, Math.round(options.width)), Math.max(1, Math.round(options.height))]
}

function noCamera(name: string, cams: Record<string, CameraDef>): RenderParamError {
  const names = Object.keys(cams)
  return new RenderParamError(names.length
    ? t('render.noCamera', { camera: name, cameras: names.join(', ') })
    : t('render.noCameras', { camera: name }))
}

function resolveModelCamera(asset: AssetDetail, name: string): { def: CameraDef; coordinates: Coordinates } {
  let cams: Record<string, CameraDef>
  try {
    cams = modelCameras(asset.fields, true)
  } catch (e) {
    if (e instanceof SceneError) throw new RenderParamError(describeFailure(e, t).detail ?? e.message)
    throw e
  }
  const def = cams[name]
  if (!def) throw noCamera(name, cams)
  return { def, coordinates: 'gltf' }
}

function autoCamera(info: Framed, view: View, projection: 'ortho' | 'persp', W: number, H: number): THREE.Camera {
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

/* ───────────── the look ───────────── */

/** Which look a render uses and where it came from (`param`: the `lookdev` parameter). */
interface LookChoice { id: string; source: LookSource | 'param'; folder?: string }

/** How a look is named in the summary: a library file by its path, anything else by its id. */
const lookLabel = (id: string) => (id.startsWith('lib:') ? id.slice(4) : id)

/** One summary line for a look the asset does not change: its name and where it came from. */
function lookLine(c: LookChoice): string {
  const from = c.source === 'folder' && c.folder !== undefined ? `folder ${c.folder || '/'}` : c.source
  return `${t('ld.lookdev')} ${lookLabel(c.id)} (${from})`
}

/** Without a shell (no page around) only built-in presets can be read. */
const NO_SHELL = {
  library: { id: '' },
  api: { search: () => Promise.reject(new Error('no shell')), assets: { fileUrl: () => '' } },
  lookdevContributions: () => []
} as unknown as Shell

/** The look as the parameter names it, else the preview look (read with fresh settings: a change since shows at once). */
async function chooseLook(shell: ShellApi | null, asset: Pick<AssetDetail, 'path' | 'format'>, given: string | null, signal?: AbortSignal): Promise<LookChoice> {
  if (given) return { id: settingToId(given), source: 'param' }
  if (!shell) return { id: 'builtin:studio', source: 'builtin' }
  forgetLookSettings()
  try {
    const l = await previewLook(shell, asset, signal)
    return { id: l.id, source: l.source, ...(l.folder !== undefined ? { folder: l.folder } : {}) }
  } catch (e) {
    if (e instanceof PreviewLookError) throw new RenderParamError(t('look.err.folderTwice', { folder: e.detail.folder }))
    if (isAbort(e)) throw e
    throw new RenderParamError(describeLookdevError(e, t))
  }
}

async function buildLook(hub: RenderHub, stage: Prepared['stage'], shell: ShellApi | null, id: string, asset: { name: string; path: string; tags: readonly string[] }, signal?: AbortSignal): Promise<LookdevScene> {
  try {
    const r = await lookdevStore.get(shell ?? NO_SHELL, id)
    return await LookdevScene.create(hub, stage, r, asset, shell?.lookdevContributions?.() ?? [], signal)
  } catch (e) {
    if (isAbort(e)) throw e
    throw new RenderParamError(describeLookdevError(e, t))
  }
}

/* ───────────── models and animations ───────────── */

async function streamModel(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary> {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  const shell = options.shell ?? null
  if (shell) { rememberShell(shell); lookdevStore.attach(shell) }
  const cfg = parseCommon(options, MODEL_PARAMS)
  const timing = parseModelTiming(options.params)
  const times = timing.frames === null ? [timing.time] : Array.from({ length: timing.frames }, (_, i) => timing.time + i / timing.fps)
  const [W, H] = outputSize(options)

  let p: Prepared
  try {
    p = await prepare(source, asset, options.signal, shell)
  } catch (e) {
    if (isAbort(e)) throw e
    const f = describeFailure(e, t)
    throw new RenderParamError(f.detail ? `${f.title}: ${f.detail}` : f.title)
  }

  let look: LookdevScene | null = null
  try {
    /* clip resolution */
    let clipIdx = -1
    const clips = p.stage.clips
    if (cfg.clip !== null) {
      const want = cfg.clip
      const notes = clipNotes(asset.fields)
      const byName = clips.findIndex(c => c.name === want)
      const byTitle = byName >= 0 ? byName : clips.findIndex(c => !!c.name && notes[c.name]?.title === want)
      const idx = byTitle >= 0 ? byTitle : /^\d+$/.test(want) ? Number(want) : -1
      if (idx < 0 || idx >= clips.length) throw new RenderParamError(t('render.noClip', { clip: want, clips: clips.map(c => c.name || '—').join(', ') || t('none') }))
      clipIdx = idx
    } else if ((timing.timeGiven || times.length > 1) && clips.length && p.stage.entries[0]) {
      clipIdx = 0
    }

    const poseAt = (sec: number, refitBounds: boolean) => {
      if (clipIdx < 0) return
      p.stage.pose(clipIdx, sec)
      if (refitBounds) { p.shot = framed(p.stage.bounds()); p.stage.focus = p.shot }
    }
    poseAt(times[0]!, true)

    /* named camera vs auto-framed view */
    const savedCam = cfg.cameraName !== null ? resolveModelCamera(asset, cfg.cameraName) : null
    // Saved cameras match the viewer (ground shadow on unless transparent); legacy orthographic turnaround views hide ground.
    const showGround = savedCam
      ? cfg.background !== 'transparent'
      : cfg.background !== 'transparent' && cfg.projection === 'persp'
    p.stage.setDisplay({ ground: showGround })

    /* LookDev */
    const choice = await chooseLook(shell, asset, cfg.lookdev, options.signal)
    look = await buildLook(hub, p.stage, shell, choice.id, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, options.signal)

    /* camera fixed across all frames of a sequence */
    const cam = savedCam
      ? buildThreeCamera(savedCam.def, W / H, savedCam.coordinates, p.info.radius)
      : autoCamera(p.shot, cfg.view, cfg.projection, W, H)

    await sink.plan({ frames: times.length, width: W, height: H, fps: timing.frames === null ? null : timing.fps })
    for (let i = 0; i < times.length; i++) {
      if (options.signal?.aborted) throw abortError()
      const sec = times[i]!
      if (i > 0) poseAt(sec, false)
      const lk = look
      hub.draw(null, W, H, r => {
        r.toneMapping = THREE.ACESFilmicToneMapping
        r.toneMappingExposure = 1
        p.stage.render(r, cam, [{ channel: cfg.channel, look: lk, transparent: cfg.background === 'transparent' }], { kind: 'none' }, W, H, sec)
      })
      if (i === 0) {
        const e = look.checkPost(hub.renderer)
        if (e) throw new RenderParamError(describeLookdevError(e, t))
      }
      const png = await canvasToBlob(hub.snapshot(W, H), 'image/png')
      await sink.frame(png, { time: sec, ...(cfg.cameraName !== null ? { camera: cfg.cameraName } : {}) })
    }

    const lines = [lookLine(choice)]
    if (timing.frames === null) lines.push(t('render.sum.still', { width: W, height: H, time: seconds(times[0]!) }))
    return {
      lines,
      data: {
        look: choice,
        width: W, height: H, frames: times.length, fps: timing.frames === null ? null : timing.fps,
        camera: cfg.cameraName, view: savedCam ? null : { view: cfg.view, projection: cfg.projection },
        clip: clipIdx >= 0 ? (clips[clipIdx]!.name || String(clipIdx)) : null
      },
      warnings: []
    }
  } finally {
    look?.dispose()
    p.stage.dispose()
  }
}

/** Seconds as the summary writes them (no float noise). */
const seconds = (s: number) => String(Math.round(s * 1000) / 1000)

/* ───────────── scenes ───────────── */

/** The look drawn at each moment: a scene's look follows the timeline; any other look stays as it is. */
interface MomentLook {
  at(state: SceneState): Promise<LookdevScene>
  setShadowRegion(region: Parameters<LookdevScene['setShadowRegion']>[0]): void
  dispose(): void
}

function fixedLook(look: LookdevScene): MomentLook {
  return { at: async () => look, setShadowRegion: r => look.setShadowRegion(r), dispose: () => look.dispose() }
}

/** The timeline changes values of the look (a shot's `set`, a key track on the look). */
function timelineChangesLook(doc: SceneDoc): boolean {
  return !!doc.timeline && (doc.timeline.shots.some(s => Object.keys(s.set).length > 0) || doc.timeline.tracks.some(k => k.kind === 'lookdev'))
}

interface SceneLookRun { look: MomentLook; choice: LookChoice; line: string; data: Record<string, unknown> }

/**
 * The scene's look (scenes.md「画面设定」): the `lookdev` parameter as a whole, the scene's own look (its base with
 * its changes, and each moment's values), or the preview look — with the timeline's values on it when it has any.
 */
async function sceneLook(hub: RenderHub, stage: ModelStage, shell: ShellApi | null, asset: AssetDetail, doc: SceneDoc, given: string | null, signal?: AbortSignal): Promise<SceneLookRun> {
  const info = { name: asset.name, path: asset.path, tags: asset.tags ?? [] }
  const changes = lookChanges(doc)
  const choice = await chooseLook(shell, asset, given, signal)
  if (choice.source === 'param') {
    const look = fixedLook(await buildLook(hub, stage, shell, choice.id, info, signal))
    const line = changes.count > 0 ? t('render.sum.lookParam', { look: lookLabel(choice.id) }) : lookLine(choice)
    return { look, choice, line, data: { ...choice, changes, applied: false } }
  }
  const moments = choice.source === 'scene' || timelineChangesLook(doc)
  if (!moments || !shell) {
    const look = fixedLook(await buildLook(hub, stage, shell, choice.id, info, signal))
    return { look, choice, line: lookLine(choice), data: { ...choice, changes, applied: true } }
  }
  // a scene without a look of its own whose timeline changes values: those values go on the preview look
  const own = choice.source === 'scene' && doc.lookdev
  const base = own ? sceneBaseId(asset.path, doc.lookdev!.base) : choice.id
  const lookDoc: SceneDoc = own ? doc : { ...doc, version: 2, lookdev: { base: choice.id, lights: [], set: {} } }
  let look: SceneLook
  try {
    // the preview look read first, so a missing one is named as such (not as the scene's lookdev.base, which it has not)
    if (!own) await lookdevStore.get(shell, choice.id)
    look = await SceneLook.create({ hub, stage, shell, scenePath: asset.path, doc: lookDoc, asset: info, signal })
  } catch (e) {
    if (isAbort(e)) throw e
    throw new RenderParamError(describeLookdevError(e, t))
  }
  return {
    look, choice,
    line: t('render.sum.look', { look: lookLabel(base), n: changes.count }),
    data: { ...choice, base: lookLabel(base), changes, applied: true }
  }
}

/**
 * The shading rules of `doc` each member's materials take (the first rule that matches, as the LookDev runtime picks):
 * the rules taken, each with the members that take it.
 */
function rulesTaken(loaded: LoadedScene, stage: ModelStage, look: LookdevScene): Array<{ rule: number; match: unknown; shader: unknown; items: string[] }> {
  const rules = look.doc.shading.rules
  const taken = new Map<number, Set<string>>()
  for (const it of loaded.items) {
    it.wrapper.traverse(o => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const a = stage.assetOf(mesh) ?? { name: it.asset.name, path: it.asset.path, tags: it.asset.tags ?? [] }
      for (const m of stage.originalsOf(mesh)) {
        const ri = rules.findIndex(r => matches(r.match, { file: a.name, path: a.path, tags: a.tags, material: m.name ?? '' }))
        if (ri < 0) continue
        let s = taken.get(ri)
        if (!s) { s = new Set(); taken.set(ri, s) }
        s.add(it.item.name)
      }
    })
  }
  return [...taken.entries()].sort((a, b) => a[0] - b[0]).map(([ri, items]) => ({
    rule: ri, match: rules[ri]!.match, shader: rules[ri]!.shader ?? look.doc.shading.default.shader, items: [...items]
  }))
}

async function streamScene(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary> {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  const shell = options.shell ?? null
  if (shell) { rememberShell(shell); lookdevStore.attach(shell) }
  const cfg = parseCommon(options, SCENE_PARAMS)
  if (cfg.clip !== null) throw new RenderParamError(t('render.sceneClip'))
  const sceneError = (e: unknown) => {
    if (isAbort(e) || e instanceof RenderParamError) return e
    const f = describeFailure(e, t)
    return new RenderParamError(f.detail ? `${f.title}: ${f.detail}` : f.title)
  }

  let loaded: LoadedScene
  try {
    loaded = await loadScene(asset, source, shell, { signal: options.signal })
  } catch (e) { throw sceneError(e) }
  let stage: ModelStage
  let info: ReturnType<typeof analyze>
  try {
    info = analyze(loaded.model)
    stage = new ModelStage(loaded.model, info, loaded.items)
  } catch (e) { loaded.model.dispose(); throw sceneError(e) }
  stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })

  let look: MomentLook | null = null
  try {
    const doc = loaded.doc
    const pr = options.params
    const frames: PlannedFrame[] = planFrames(doc, pr)
    const sequence = isSequence(pr)
    const fps = sequence ? planFps(doc, pr) : null
    const sizeFrom = options.sizeGiven === false ? (doc.defaults.size ? 'scene' : 'default') : 'param'
    const [W, H] = options.sizeGiven === false ? (doc.defaults.size ?? DEFAULT_SIZE) : outputSize(options)
    if (cfg.cameraName !== null && !doc.cameras[cfg.cameraName]) throw noCamera(cfg.cameraName, doc.cameras)

    const run = await sceneLook(hub, stage, shell, asset, doc, cfg.lookdev, options.signal)
    look = run.look
    // the shadow covers the whole timeline, fixed for the whole run: its edges do not move between frames
    look.setShadowRegion(computeShadowRegion(loaded, itemPositionSamples(doc), doc.coordinates))

    // an automatically framed view frames the scene as it opens (defaults.time), whatever moment is drawn
    const pose = (state: SceneState) => {
      try { applySceneState(loaded, state, doc.coordinates) } catch (e) { throw sceneError(e) }
    }
    pose(evaluateScene(doc, doc.defaults.time))
    const opening = framed(stage.bounds())
    let auto: THREE.Camera | null = null
    const autoCam = () => (auto ??= autoCamera(opening, cfg.view, cfg.projection, W, H))

    await sink.plan({ frames: frames.length, width: W, height: H, fps })
    const drawn: Array<{ time: number; shot: string | null; camera: string | null }> = []
    const checked = new Set<LookdevScene>()
    let first: LookdevScene | null = null
    for (const f of frames) {
      if (options.signal?.aborted) throw abortError()
      const state = evaluateScene(doc, f.time)
      pose(state)
      let lk: LookdevScene
      try { lk = await look.at(state) } catch (e) {
        if (isAbort(e)) throw e
        throw new RenderParamError(describeLookdevError(e, t))
      }
      first ??= lk
      const name = cfg.viewGiven ? null : cfg.cameraName ?? state.camera
      const def = name !== null ? state.cameras[name] : undefined
      const cam = def ? buildThreeCamera(def, W / H, doc.coordinates, info.radius) : autoCam()
      stage.setDisplay({ ground: cfg.background !== 'transparent' && (def ? true : cfg.projection === 'persp') })
      hub.draw(null, W, H, r => {
        r.toneMapping = THREE.ACESFilmicToneMapping
        r.toneMappingExposure = 1
        stage.render(r, cam, [{ channel: cfg.channel, look: lk, transparent: cfg.background === 'transparent' }], { kind: 'none' }, W, H, f.time)
      })
      if (!checked.has(lk)) {
        checked.add(lk)
        const e = lk.checkPost(hub.renderer)
        if (e) throw new RenderParamError(describeLookdevError(e, t))
      }
      const png = await canvasToBlob(hub.snapshot(W, H), 'image/png')
      const camera = def ? name : null
      await sink.frame(png, { time: f.time, ...(f.shot !== null ? { shot: f.shot } : {}), ...(camera !== null ? { camera } : {}) })
      drawn.push({ time: f.time, shot: f.shot, camera })
    }

    /* the summary */
    const runs = shotRuns(drawn)
    const idle = idleClips(doc, loaded.items.map(it => it.model.animations.map((c, i) => c.name || String(i))))
    const lines = [run.line, sequence
      ? t('render.sum.frames', { width: W, height: H, shots: runs.filter(r => r.shot !== null).length, frames: drawn.length })
      : t('render.sum.still', { width: W, height: H, time: seconds(frames[0]!.time) })]
    return {
      lines,
      data: {
        scene: asset.path, version: doc.version,
        look: run.data,
        width: W, height: H, size: sizeFrom, frames: drawn.length, fps,
        camera: cfg.cameraName, view: cfg.viewGiven ? { view: cfg.view, projection: cfg.projection } : null,
        shots: runs,
        items: loaded.items.map(it => ({
          name: it.item.name, file: it.item.file, path: it.asset.path, hash: it.asset.hash, tags: it.item.tags,
          clips: loaded.clipSources.filter(c => c.item === it.index).map(({ clip, file, implicit }) => ({ clip, file, implicit }))
        })),
        shading: first ? rulesTaken(loaded, stage, first) : []
      },
      warnings: idle.map(x => t('render.warn.idleClips', { item: x.item, clips: x.clips.join(t('listSep')) }))
    }
  } finally {
    look?.dispose()
    stage.dispose()
  }
}

/* ───────────── entry points ───────────── */

/** `renderStream` of the model, animation and scene formats: frames to `sink` one by one, then the summary. */
export async function renderModelStream(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary> {
  return isSceneAsset(asset) ? streamScene(asset, source, options, sink) : streamModel(asset, source, options, sink)
}

/** Every frame of a render, kept (for callers from before the stream). */
async function collect(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]> {
  const out: Blob[] = []
  await renderModelStream(asset, source, options, { plan: async () => {}, frame: async png => { out.push(png) } })
  return out
}

/** One picture (`render`, for callers from before the stream): the first frame of the render. */
export async function renderModel(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  return (await collect(asset, source, options))[0]!
}

/** A sequence in one answer (`renderSequence`, for callers from before the stream). */
export async function renderModelSequence(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]> {
  return collect(asset, source, options)
}
