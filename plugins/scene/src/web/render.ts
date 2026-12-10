/**
 * `bb render` for 3D scenes (ADR-077, scenes.md「出图」): pictures drawn with the viewer's code in a headless browser,
 * handed over one by one (`renderStream`: `sink.plan`, then `sink.frame` for each frame, the next drawn only once the
 * last is stored). Parameters are a model's (`@bowerbird/three-kit/web/render`) without `clip`, and:
 *   lookdev     default the scene's own look, else the preview look
 *   camera      saved camera name in `*.scene.json`; conflicts with `view` / `projection`
 *   time        time in seconds (≥ 0; default `defaults.time`); drives the timeline and LookDev shader `time`
 *   fps         frames per second of a sequence (default the timeline's fps)
 *   range       all | default | <from>..<to> seconds of the timeline
 *   shot        a shot name, or a list of them drawn one after another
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
import type { CameraDef } from '@bowerbird/three-kit/shared/camera'
import { getHub, canvasToBlob, type RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import type { ModelStage } from '@bowerbird/three-kit/web/three/stage'
import { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import { lookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import { rememberShell } from '@bowerbird/three-kit/web/lookdev/shell'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { matches } from '@bowerbird/three-kit/shared/lookdev/space'
import { describeFailure, NoWebGLError } from '@bowerbird/three-kit/web/failure'
import {
  abortError, autoCamera, buildLook, chooseLook, isAbort, lookLabel, lookLine, MODEL_PARAMS, noCamera, outputSize,
  parseCommon, RenderParamError, seconds, type LookChoice
} from '@bowerbird/three-kit/web/render'
import { SceneStage } from './three/stage'
import { createSceneRuntime, readSceneJson, type SceneRuntime } from './runtime/index'
import { drawsMomentLook, RuntimeLook } from './runtime/look'
import { checkScene, type SceneDoc } from '../shared/scene/format'
import { openingTime } from '../shared/v3/evaluate'
import { idleClips, idleClipsV3, isSequence, lookChanges, planFps, planFrames, shotRuns, type PlannedFrame } from './render-plan'
import { t } from './i18n'
import './failure'

export { RenderParamError } from '@bowerbird/three-kit/web/render'

/** A scene without `defaults.size`, drawn at the caller's default size: this. */
const DEFAULT_SIZE: [number, number] = [1024, 1024]

const SCENE_PARAMS = [...MODEL_PARAMS, 'range', 'shot']

/* ───────────── the look ───────────── */

/** The look drawn at each moment: a scene's look follows the timeline and the camera; any other look stays as it is. */
interface MomentLook {
  at(time: number, camera: string | null): Promise<LookdevScene>
  setShadowRegion(region: Parameters<LookdevScene['setShadowRegion']>[0]): void
  dispose(): void
}

function fixedLook(look: LookdevScene): MomentLook {
  return { at: async () => look, setShadowRegion: r => look.setShadowRegion(r), dispose: () => look.dispose() }
}

interface SceneLookRun { look: MomentLook; choice: LookChoice; line: string; data: Record<string, unknown> }

/**
 * The scene's look (scenes.md「画面设定」): the `lookdev` parameter as a whole, else the look per moment the viewer
 * and thumbnails take too (the scene's own look, or the preview look with the scene's changes on it), else the preview
 * look as it is. `legacy`: the file as version 1 or 2 wrote it, whose summary says its changes as before.
 */
async function sceneLook(hub: RenderHub, stage: ModelStage, shell: ShellApi | null, asset: AssetDetail, rt: SceneRuntime, legacy: SceneDoc | null, given: string | null, signal?: AbortSignal): Promise<SceneLookRun> {
  const info = { name: asset.name, path: asset.path, tags: asset.tags ?? [] }
  const changes = legacy ? lookChanges(legacy) : rt.lookChanges()
  const choice = await chooseLook(shell, asset, given, signal)
  if (choice.source === 'param') {
    const look = fixedLook(await buildLook(hub, stage, shell, choice.id, info, signal))
    const line = changes.count > 0 ? t('render.sum.lookParam', { look: lookLabel(choice.id) }) : lookLine(choice, t)
    return { look, choice, line, data: { ...choice, changes, applied: false } }
  }
  const preview = choice.source === 'scene' ? null : choice.id
  let look: RuntimeLook | null = null
  if (shell && drawsMomentLook(rt, preview)) {
    try {
      look = await RuntimeLook.create(rt, preview, { hub, stage, shell, asset: info, signal })
    } catch (e) {
      if (isAbort(e)) throw e
      throw new RenderParamError(describeLookdevError(e, t))
    }
  }
  if (!look) {
    const still = fixedLook(await buildLook(hub, stage, shell, choice.id, info, signal))
    return { look: still, choice, line: lookLine(choice, t), data: { ...choice, changes, applied: true } }
  }
  const base = rt.ownLook ? rt.baseId()! : choice.id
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
function rulesTaken(rt: SceneRuntime, stage: ModelStage, look: LookdevScene): Array<{ rule: number; match: unknown; shader: unknown; items: string[] }> {
  const rules = look.doc.shading.rules
  const taken = new Map<number, Set<string>>()
  for (const it of rt.members) {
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

/* ───────────── scenes ───────────── */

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

  let rt: SceneRuntime
  let legacy: SceneDoc | null = null
  try {
    const src = await readSceneJson(asset, source, options.signal)
    rt = await createSceneRuntime(src, { shell, signal: options.signal })
    // the summary of a version 1 or 2 file says its changes and members as that file writes them
    if (rt.sourceVersion !== 3) legacy = checkScene(src.json)
  } catch (e) { throw sceneError(e) }
  let stage: SceneStage
  let info: ReturnType<typeof analyze>
  try {
    info = analyze(rt.model)
    stage = new SceneStage(rt.model, info, rt.members)
  } catch (e) { rt.model.dispose(); throw sceneError(e) }
  stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })

  let look: MomentLook | null = null
  try {
    const doc = rt.doc
    const pr = options.params
    const frames: PlannedFrame[] = planFrames(doc, pr)
    const sequence = isSequence(pr)
    const fps = sequence ? planFps(doc, pr) : null
    const size = doc.defaults?.size
    const sizeFrom = options.sizeGiven === false ? (size ? 'scene' : 'default') : 'param'
    const [W, H] = options.sizeGiven === false ? (size ?? DEFAULT_SIZE) : outputSize(options)
    const asked = cfg.cameraName !== null ? rt.cameraNamed(cfg.cameraName) : null
    if (cfg.cameraName !== null && asked === null) throw noCamera(cfg.cameraName, rt.cameras() as unknown as Record<string, CameraDef>)

    const run = await sceneLook(hub, stage, shell, asset, rt, legacy, cfg.lookdev, options.signal)
    look = run.look
    // the shadow covers the whole timeline, fixed for the whole run: its edges do not move between frames
    look.setShadowRegion(rt.shadowRegion())

    // an automatically framed view frames the scene as it opens (defaults.time), whatever moment is drawn
    const pose = (time: number) => {
      try { rt.setTime(time) } catch (e) { throw sceneError(e) }
    }
    pose(openingTime(doc))
    const opening = framed(stage.bounds())
    let auto: THREE.Camera | null = null
    const autoCam = () => (auto ??= autoCamera(opening, cfg.view, cfg.projection, W, H))

    await sink.plan({ frames: frames.length, width: W, height: H, fps })
    const drawn: Array<{ time: number; shot: string | null; camera: string | null }> = []
    const checked = new Set<LookdevScene>()
    let first: LookdevScene | null = null
    for (const f of frames) {
      if (options.signal?.aborted) throw abortError()
      pose(f.time)
      // the camera the picture comes from: the one asked for, else the shot's (else `defaults.camera`); its volume
      // is part of the look of this moment
      const path = cfg.viewGiven ? null : asked ?? rt.cameraAt(f.time)
      let lk: LookdevScene
      try { lk = await look.at(f.time, path) } catch (e) {
        if (isAbort(e)) throw e
        throw new RenderParamError(describeLookdevError(e, t))
      }
      first ??= lk
      const cam = path !== null ? rt.threeCamera(f.time, path, W / H, info.radius) : autoCam()
      stage.setDisplay({ ground: cfg.background !== 'transparent' && (path !== null ? true : cfg.projection === 'persp') })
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
      const camera = path !== null ? rt.nameOf(path) : null
      await sink.frame(png, { time: f.time, ...(f.shot !== null ? { shot: f.shot } : {}), ...(camera !== null ? { camera } : {}) })
      drawn.push({ time: f.time, shot: f.shot, camera })
    }

    /* the summary */
    const runs = shotRuns(drawn)
    const clips = rt.members.map(it => it.model.animations.map((c, i) => c.name || String(i)))
    const idle = legacy ? idleClips(legacy, clips) : idleClipsV3(doc, rt.index, rt.memberPaths, clips, p => rt.nameOf(p))
    const lines = [run.line, sequence
      ? t('render.sum.frames', { width: W, height: H, shots: runs.filter(r => r.shot !== null).length, frames: drawn.length })
      : t('render.sum.still', { width: W, height: H, time: seconds(frames[0]!.time) })]
    return {
      lines,
      data: {
        scene: asset.path, version: rt.sourceVersion,
        look: run.data,
        width: W, height: H, size: sizeFrom, frames: drawn.length, fps,
        camera: cfg.cameraName, view: cfg.viewGiven ? { view: cfg.view, projection: cfg.projection } : null,
        shots: runs,
        items: rt.members.map(it => ({
          name: it.item.name, file: it.item.file, path: it.asset.path, hash: it.asset.hash, tags: it.item.tags,
          clips: rt.clipSources.filter(c => c.item === it.index).map(({ clip, file, implicit }) => ({ clip, file, implicit }))
        })),
        shading: first ? rulesTaken(rt, stage, first) : []
      },
      warnings: idle.map(x => t('render.warn.idleClips', { item: x.item, clips: x.clips.join(t('listSep')) }))
    }
  } finally {
    look?.dispose()
    stage.dispose()
  }
}

/* ───────────── entry points ───────────── */

/** `renderStream` of the scene format: frames to `sink` one by one, then the summary. */
export async function renderSceneStream(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary> {
  return streamScene(asset, source, options, sink)
}

/** Every frame of a render, kept (for callers from before the stream). */
async function collect(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]> {
  const out: Blob[] = []
  await renderSceneStream(asset, source, options, { plan: async () => {}, frame: async png => { out.push(png) } })
  return out
}

/** One picture (`render`, for callers from before the stream): the first frame of the render. */
export async function renderScene(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  return (await collect(asset, source, options))[0]!
}

/** A sequence in one answer (`renderSequence`, for callers from before the stream). */
export async function renderSceneSequence(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]> {
  return collect(asset, source, options)
}
