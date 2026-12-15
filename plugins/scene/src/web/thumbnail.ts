/**
 * A scene's thumbnail and summary picture (ADR-025, ADR-113), drawn with the kit's stills (`@bowerbird/three-kit/web/thumbnail`).
 * A scene loads on its runtime (any version, read as version 3), every member model, as its file places them
 * (`registerPreparer`, so the compare views load it the same way and show it so). It is shot at `defaults.time`, through the camera of that moment when it has one (the shot
 * playing, else `defaults.camera`); a scene with a look of its own is always drawn as the scene — its look at that
 * moment, background and all post, the aspect of `defaults.size`. The grid's hover preview of a scene starts from the
 * same shot (`shootScene`). Only scenes with model members must have visible content.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderedSet, ShellApi, ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import { canvasToBlob } from '@bowerbird/three-kit/web/three/hub'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import { HOME } from '@bowerbird/three-kit/web/three/orbit'
import { currentShell } from '@bowerbird/three-kit/web/lookdev/shell'
import { BlankRenderError } from '@bowerbird/three-kit/web/failure'
import {
  buildLook, forWorker, frame, groundShown, isBlank, prepare as prepareStill, registerPreparer, renderStill, requireHub,
  sizeFor, summarySheet, THUMB_EDGE, thumbnailChoice, thumbnailPixels, trimmed, trims,
  type Prepared as StillPrepared, type Shootable, type StillView, type ThumbnailChoice
} from '@bowerbird/three-kit/web/thumbnail'
import { SceneStage } from './three/stage'
import { createSceneRuntime, readSceneJson, type SceneRuntime } from './runtime/index'
import { drawsMomentLook, RuntimeLook } from './runtime/look'
import { FORMAT_SCENE } from '../shared/scene/format'
import { openingTime } from '../shared/v3/evaluate'
import './i18n'
// a scene's look (`scene:<path>`, its own look) and its errors, known to the kit before anything is drawn
import './lookdev/catalog'
import './failure'

export type { StillView, ThumbnailChoice } from '@bowerbird/three-kit/web/thumbnail'

/** A still prepared in this plugin: a scene on its runtime (`scene`), or a model or animation the kit loaded (null). */
export interface Prepared extends StillPrepared { scene: SceneRuntime | null }

/**
 * Load a scene for stills: every member model where the file puts it — its own transform, no timeline evaluated, a
 * version 1 or 2 `clip` at 0 — as the compare views showed it before the runtime (2020bf3). A thumbnail, the summary
 * and the grid's hover take it to `defaults.time` themselves (`shoot`, `shootScene`).
 */
export async function prepareScene(source: FileSource, detail: AssetDetail, shell: ShellApi | null, signal?: AbortSignal): Promise<Prepared> {
  const rt = await createSceneRuntime(await readSceneJson(detail, source, signal), { shell, signal })
  let stage: SceneStage
  let info: ReturnType<typeof analyze>
  try {
    info = analyze(rt.model)
    stage = new SceneStage(rt.model, info)
  } catch (e) { rt.model.dispose(); throw e }
  stage.setDisplay({ ground: false, grid: false, box: false, skeleton: false })
  const shot = framed(stage.bounds())
  stage.focus = shot
  return { stage, info, look: null, shot, scene: rt }
}

registerPreparer(FORMAT_SCENE, prepareScene)

/** Load an asset for stills (`prepare` of the kit; a scene as `prepareScene` loads it). */
export async function prepare(source: FileSource, asset: Shootable, signal?: AbortSignal, shell: ShellApi | null = currentShell()): Promise<Prepared> {
  const p = await prepareStill(source, asset, signal, shell) as Prepared
  if (p.scene === undefined) p.scene = null
  return p
}

/** A scene's picture aspect from `defaults.size`, held to 1:2 … 2:1; null without one. */
export function sceneAspect(size: readonly [number, number] | null | undefined): number | null {
  if (!size || !(size[0] > 0) || !(size[1] > 0)) return null
  return THREE.MathUtils.clamp(size[0] / size[1], 0.5, 2)
}

/* ───────────── a shot: the pose, the look ───────────── */

export interface Shot {
  /** A scene's moment, `defaults.time` (null: a model or an animation, as `prepare` posed it). */
  moment: number | null
  /** Seconds, for shaders that read `time`. */
  time: number
  /** The scene's look per moment, when it has one (it owns `p.look`). */
  sceneLook: RuntimeLook | null
}

/**
 * Pose `p` for a still and build its look. A scene goes to `defaults.time` (every object's transform and pose, the
 * shadow fixed over the whole timeline as the viewer fixes it); its look is taken at that moment through the camera
 * of that moment.
 */
async function shoot(p: Prepared, asset: AssetDetail, choice: ThumbnailChoice, kind: 'thumb' | 'summary', shell: ShellApi): Promise<Shot> {
  if (!p.scene) {
    await buildLook(p, asset, choice, kind, shell)
    return { moment: null, time: 0, sceneLook: null }
  }
  const rt = p.scene
  const time = openingTime(rt.doc)
  rt.setTime(time)
  p.shot = framed(p.stage.bounds())
  p.stage.focus = p.shot
  const region = rt.shadowRegion()
  // the look per moment the viewer and `bb render` draw: the scene's own, or — unless thumbnails are the built-in
  // studio — the preview look with the scene's changes at this moment on it
  const preview = choice.own || choice.mode === 'studio' ? null : choice.id
  if (drawsMomentLook(rt, preview)) {
    const sceneLook = await RuntimeLook.create(rt, preview, {
      hub: requireHub(), stage: p.stage, shell,
      asset: { name: asset.name, path: asset.path ?? asset.name, tags: asset.tags ?? [] },
      ...(trims(choice, kind) ? { finish: trimmed } : {})
    })
    try {
      sceneLook.setShadowRegion(region)
      p.look?.dispose()
      p.look = await sceneLook.at(time, rt.cameraAt(time))
    } catch (e) { sceneLook.dispose(); p.look = null; throw e }
    return { moment: time, time, sceneLook }
  }
  const look = await buildLook(p, asset, choice, kind, shell)
  look.setShadowRegion(region)
  return { moment: time, time, sceneLook: null }
}

/** Free what `prepare` and `shoot` built: the scene's look per moment (or the look), and the stage. */
export function release(p: Prepared, shot: Shot | null): void {
  if (shot?.sceneLook) shot.sceneLook.dispose()
  else p.look?.dispose()
  p.look = null
  p.stage.dispose()
}

/**
 * The camera and pixels of a scene's moment `time` (null: a model or an animation) as its thumbnail sees it, with the
 * long edge at `maxEdge` — the thumbnail, and every moment of the grid's hover preview. A scene whose moment has a
 * camera — the shot playing, else `defaults.camera`, as the viewer and `bb render` take it — is seen through it (the
 * scene must be at that moment: `setTime`), at the aspect of `defaults.size` (1:1 without one); a scene with a look of
 * its own and a `defaults.size` keeps that aspect when framed automatically; everything else is framed as before (`p.shot`).
 */
export function thumbnailView(p: Prepared, time: number | null, choice: ThumbnailChoice, maxEdge = THUMB_EDGE): StillView {
  const res = p.look?.doc.resolution
  const rt = p.scene
  const path = rt && time !== null ? rt.cameraAt(time) : null
  const fixed = rt ? sceneAspect(rt.doc.defaults?.size) : null
  if (rt && time !== null && path !== null) {
    const px = thumbnailPixels(res, fixed ?? 1, maxEdge)
    return { camera: rt.threeCamera(time, path, px.width / px.height, p.info.radius), ...px }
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
  return forWorker(options, shell => thumbnailOf(asset, source, shell))
}

async function thumbnailOf(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<RenderedSet> {
  const p = await prepare(source, asset, undefined, shell)
  let shot: Shot | null = null
  try {
    const hub = requireHub()
    const choice = await thumbnailChoice(asset, undefined, shell)
    const empty = p.scene?.members.length === 0
    shot = await shoot(p, asset, choice, empty ? 'summary' : 'thumb', shell)
    const { camera, width: w, height: h } = thumbnailView(p, shot.moment, choice)
    // An opaque look can conceal a camera miss. Check the subject without its backdrop first.
    if (!empty && p.scene && !trims(choice, 'thumb')) {
      const time = shot.time
      hub.draw(null, w, h, r => p.stage.render(r, camera, [{ channel: 'full', look: p.look, transparent: true }], { kind: 'none' }, w, h, time))
      if (isBlank(hub.snapshot(w, h))) throw new BlankRenderError()
    }
    p.stage.setDisplay({ ground: empty || groundShown(choice), grid: empty })
    renderStill(p, w, h, camera, null, shot.time)
    const picture = hub.snapshot(w, h, empty ? ctx => {
      ctx.fillStyle = '#2a2c31'
      ctx.fillRect(0, 0, w, h)
    } : undefined)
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
  return forWorker(options, shell => summaryOf(asset, source, shell))
}

async function summaryOf(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<Blob> {
  const p = await prepare(source, asset, undefined, shell)
  let shot: Shot | null = null
  try {
    requireHub()
    shot = await shoot(p, asset, await thumbnailChoice(asset, undefined, shell), 'summary', shell)
    if (p.scene?.members.length === 0) p.stage.setDisplay({ ground: true, grid: true })
    return await summarySheet(p, shot.time)
  } finally {
    release(p, shot)
  }
}
