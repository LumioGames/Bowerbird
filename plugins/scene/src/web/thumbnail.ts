/**
 * A scene's thumbnail and summary picture (ADR-025, ADR-113), drawn with the kit's stills (`@bowerbird/three-kit/web/thumbnail`).
 * A scene loads every member model and poses animated members at t = 0 (`registerPreparer`, so the compare views
 * load it the same way). It is shot at `defaults.time`, through the camera of that moment when it has one (the shot
 * playing, else `defaults.camera`); a scene with a look of its own is always drawn as the scene — its look at that
 * moment, background and all post, the aspect of `defaults.size`. The grid's hover preview of a scene starts from the
 * same shot (`shootScene`). A picture with nothing in it is a failure, not a thumbnail.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderedSet, ShellApi, ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import { canvasToBlob } from '@bowerbird/three-kit/web/three/hub'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import { buildThreeCamera } from '@bowerbird/three-kit/web/three/camera'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import { HOME } from '@bowerbird/three-kit/web/three/orbit'
import { currentShell } from '@bowerbird/three-kit/web/lookdev/shell'
import { BlankRenderError } from '@bowerbird/three-kit/web/failure'
import {
  buildLook, forWorker, frame, groundShown, isBlank, prepare as prepareStill, registerPreparer, renderStill, requireHub,
  sizeFor, summarySheet, THUMB_EDGE, thumbnailChoice, thumbnailPixels, trimmed, trims,
  type Prepared as StillPrepared, type Shootable, type StillView, type ThumbnailChoice
} from '@bowerbird/three-kit/web/thumbnail'
import { loadScene, type LoadedScene } from './three/scene-load'
import { applySceneState, computeShadowRegion } from './three/scene-pose'
import { SceneStage } from './three/stage'
import { momentLook, type SceneLook } from './lookdev/scene-look'
import { FORMAT_SCENE } from '../shared/scene/format'
import { evaluateScene, itemPositionSamples } from '../shared/scene/timeline'
import type { SceneState } from '../shared/scene/state'
import { t } from './i18n'
// a scene's look (`scene:<path>`, its own look) and its errors, known to the kit before anything is drawn
import './lookdev/catalog'
import './failure'

export type { StillView, ThumbnailChoice } from '@bowerbird/three-kit/web/thumbnail'

/** A still prepared in this plugin: a scene with its members (`scene`), or a model or animation the kit loaded (null). */
export interface Prepared extends StillPrepared { scene: LoadedScene | null }

/** Load a scene for stills: every member model, animated members posed at t = 0. */
async function prepareScene(source: FileSource, detail: AssetDetail, shell: ShellApi | null, signal?: AbortSignal): Promise<Prepared> {
  const loadedScene = await loadScene(detail, source, shell, { signal })
  const info = analyze(loadedScene.model)
  const stage = new SceneStage(loadedScene.model, info, loadedScene.items)
  stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })
  if (stage.hasSceneClips) stage.poseScene(0)
  const shot = framed(stage.bounds())
  stage.focus = shot
  return { stage, info, look: null, shot, scene: loadedScene }
}

registerPreparer(FORMAT_SCENE, prepareScene)

/** Load an asset for stills (`prepare` of the kit; a scene as `prepareScene` loads it). */
export async function prepare(source: FileSource, asset: Shootable, signal?: AbortSignal, shell: ShellApi | null = currentShell()): Promise<Prepared> {
  const p = await prepareStill(source, asset, signal, shell) as Prepared
  if (p.scene === undefined) p.scene = null
  return p
}

/** A scene's picture aspect from `defaults.size`, held to 1:2 … 2:1; null without one. */
export function sceneAspect(size: readonly [number, number] | null): number | null {
  if (!size || !(size[0] > 0) || !(size[1] > 0)) return null
  return THREE.MathUtils.clamp(size[0] / size[1], 0.5, 2)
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

/** `renderThumbnail`: thumb + aspect. */
export function renderThumbnail(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<RenderedSet> {
  return forWorker(options, shell => thumbnailOf(asset, source, shell), t)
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
    return { thumb, aspect: w / h }
  } finally {
    release(p, shot)
  }
}

/** `renderSummary`: front, side, back, top in a 2 × 2 sheet at one scale (1024 × 1024 WebP), at `defaults.time`. */
export function renderSummary(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<Blob> {
  return forWorker(options, shell => summaryOf(asset, source, shell), t)
}

async function summaryOf(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<Blob> {
  const p = await prepare(source, asset, undefined, shell)
  let shot: Shot | null = null
  try {
    requireHub()
    shot = await shoot(p, asset, await thumbnailChoice(asset, undefined, shell), 'summary', shell)
    return await summarySheet(p, shot.time)
  } finally {
    release(p, shot)
  }
}
