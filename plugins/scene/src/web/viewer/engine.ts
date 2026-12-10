/**
 * The viewer's render loop for a `*.scene.json` (the kit's `ViewerEngine` with the scene's timeline on top).
 *
 * A scene that moves (ADR-113, scenes.md「打开即所见」) plays its own timeline instead of a clip: every frame the moment is
 * evaluated (`evaluateScene`), put on the members (`applySceneState`) and given to the scene's look (`SceneLook.at`);
 * the camera is the shot's (or `defaults.camera`) until one is picked by hand or the view is moved; the shadow covers
 * one region fixed for the whole timeline. Members can be picked in the picture and moved with a gizmo.
 */
import * as THREE from 'three'
import { TransformControls, type TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { ViewerEngine, type EngineOptions, type ViewState } from '@bowerbird/three-kit/web/viewer/engine'
import type { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import type { Coordinates, Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import { toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import { applyItemTransform, readItemTransform, type LoadedScene, type LoadedSceneItem } from '../three/scene-load'
import type { CameraDef, SceneDoc } from '../../shared/scene/format'
import type { SceneState } from '../../shared/scene/state'
import { evaluateScene, itemPositionSamples } from '../../shared/scene/timeline'
import { applySceneState, computeShadowRegion } from '../three/scene-pose'
import type { SceneLook, ShadowRegion } from '../lookdev/scene-look'
import type { SceneStage } from '../three/stage'
import { advance, cameraFor, sceneMoves, type CameraChoice } from './scene-view'

/** Where a scene's timeline is: its time, whether it plays, the shot there and the camera drawing it. */
export interface SceneMoment {
  time: number
  playing: boolean
  shot: string | null
  /** The named camera drawing it; null: a free camera. */
  camera: string | null
  /** The camera follows the shots (nothing picked by hand). */
  following: boolean
  projection: 'persp' | 'ortho'
  fov: number
}

export interface SceneEngineOptions extends EngineOptions {
  /** Scene member clicked in viewport (-1 when background clicked). */
  onSceneItemSelect?(index: number): void
  /** Scene member moved/rotated/scaled via 3D gizmo (values in scene's coordinates). */
  onSceneItemChange?(index: number, transform: { position: Vec3; rotation: Vec3; scale: Vec3 }): void
  /** A scene's time moved (every frame while it plays): for read-outs written without React. */
  onSceneTime?(m: SceneMoment): void
  /** What a scene's view is changed: playing, the shot, the camera or its following. */
  onSceneChange?(m: SceneMoment): void
  /** A moment of the scene could not be shown (a clip, a look value): playing stops, the last picture stays. */
  onSceneError?(e: unknown): void
}

interface SceneRun {
  loaded: LoadedScene
  doc: SceneDoc
  coords: Coordinates
  /** It has a timeline or a member playing a clip: time runs. */
  moves: boolean
  playing: boolean
  range: [number, number] | null
  /** null: follow the shots; free: the orbit (its pose as `def` when it came from the address). */
  choice: CameraChoice | null
  look: SceneLook | null
  /**
   * The preset id its look per moment stands for (`momentLookId`): its own `scene:<path>`, or the preview look when
   * the timeline changes that one; null: none.
   */
  lookId: string | null
  /** The moment's look values asked for last (JSON of `SceneState.set`), one at a time. */
  lookKey: string | null
  lookBusy: boolean
  lookNext: SceneState | null
  region: ShadowRegion
  regioned: WeakSet<LookdevScene>
  last: SceneMoment | null
  /** Members moved by hand (gizmo, the「场景成员」fields) since the file was read: they stay where they were put. */
  edits: Map<number, { position: Vec3; rotation: Vec3; scale: Vec3; visible?: boolean }>
}

export class SceneViewerEngine extends ViewerEngine {
  private sceneItems: LoadedSceneItem[] = []
  private sceneCoords: Coordinates = 'gltf'
  private transform: TransformControls | null = null
  private selectedItem = -1
  private transformMode: TransformControlsMode = 'translate'
  private gizmoDragging = false
  private raycaster = new THREE.Raycaster()
  private sc: SceneRun | null = null
  /** What `attach` was given, read by the hooks it calls. */
  private pending: { scene: LoadedScene | null; lookId: string | null } = { scene: null, lookId: null }

  constructor(hub: RenderHub, canvas: HTMLCanvasElement, initial: ViewState, private sopts: SceneEngineOptions) {
    super(hub, canvas, initial, sopts)
  }

  /** `sceneLookId`: the preset id of the scene's look per moment (`momentLookId`), set with `setSceneLook` once it is built. */
  override attach(stage: SceneStage, scene: LoadedScene | null = null, sceneLookId: string | null = null): void {
    this.pending = { scene, lookId: sceneLookId }
    super.attach(stage)
  }

  protected override attaching(): void {
    const { scene, lookId: sceneLookId } = this.pending
    this.sceneItems = scene?.items ?? []
    this.sceneCoords = scene?.doc.coordinates ?? 'gltf'
    this.selectedItem = -1
    this.sc = scene ? {
      loaded: scene, doc: scene.doc, coords: scene.doc.coordinates, moves: sceneMoves(scene.doc),
      playing: false, range: null, choice: null, look: null, lookId: sceneLookId,
      lookKey: null, lookBusy: false, lookNext: null, region: null, regioned: new WeakSet(), last: null, edits: new Map()
    } : null
    if (this.sc) {
      this.time = scene!.doc.defaults.time
      // one region for the whole timeline, so the shadow's edges hold still while things move (scenes.md「阴影」)
      this.sc.region = computeShadowRegion(scene!, itemPositionSamples(scene!.doc), scene!.doc.coordinates)
    }
  }

  protected override attached(): void {
    const stage = this.stage!
    if (!this.opts.compact && this.sceneItems.length > 0) {
      const tc = new TransformControls(this.persp, this.canvas)
      tc.setMode(this.transformMode)
      tc.addEventListener('change', () => { this.dirty = true })
      tc.addEventListener('dragging-changed', e => {
        this.gizmoDragging = Boolean((e as { value?: unknown }).value)
      })
      tc.addEventListener('objectChange', () => {
        const it = this.sceneItems[this.selectedItem]
        if (!it) return
        it.wrapper.updateMatrixWorld(true)
        this.poseDirty = true
        this.dirty = true
        const t = readItemTransform(it.wrapper, this.sceneCoords)
        this.sc?.edits.set(this.selectedItem, { ...this.sc.edits.get(this.selectedItem), ...t })
        this.sopts.onSceneItemChange?.(this.selectedItem, t)
      })
      this.transform = tc
      stage.setTransformHelper(tc.getHelper(), false)
    }
  }

  private get sceneStage(): SceneStage | null { return this.stage as SceneStage | null }

  protected override applyPose(): void {
    if (this.stage && this.sc) { this.sceneMoment(); return }
    super.applyPose()
  }

  protected override poseRest(time: number): boolean {
    const s = this.sceneStage
    if (!s?.hasSceneClips) return false
    s.poseScene(time)
    return true
  }

  protected override stateCamera(st: ViewState, prev: ViewState): void {
    if (this.sc) {
      // a scene's cameras set the projection themselves; only the turntable lets go of them
      if (st.turn && !prev.turn) {
        if (this.activeCam) { this.putOnOrbit(this.activeCam.def); this.st = { ...this.st, turn: true } }
        this.freeCamera()
      }
      return
    }
    super.stateCamera(st, prev)
  }

  /** The scene's own look is built per moment (SceneLook), never as a still preset. */
  protected override presetIds(): string[] {
    return this.lookIds().filter(id => id !== this.sc?.lookId)
  }

  protected override stateApplied(): void {
    if (this.sc?.look && this.st.look === this.sc.lookId) {
      try { this.askLook(evaluateScene(this.sc.doc, this.time)) } catch (e) { this.sceneFailed(e) }
    }
  }

  /** The LookDev that draws preset `id`: the scene's own look at this moment, or a preset built for the stage. */
  protected override lookFor(id: string): LookdevScene | null {
    const sc = this.sc
    const look = sc && sc.lookId === id ? sc.look?.look ?? null : this.looks?.get(id) ?? null
    // another look on a scene: its shadow covers the scene's region too
    if (look && sc?.region && look !== sc.look?.look && !sc.regioned.has(look)) { sc.regioned.add(look); look.setShadowRegion(sc.region) }
    return look
  }

  /** Whether any LookDev on screen uses `time` or the scene has animated members (a scene that moves has its own bar). */
  override hasClock(): boolean {
    if (this.sc?.moves) return false
    if (this.sceneStage?.hasSceneClips) return true
    return super.hasClock()
  }

  protected override placed(cam: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    if (this.transform) this.transform.camera = cam
  }

  protected override clearActiveCamera(): void {
    if (this.sc) { this.freeCamera(); return }
    super.clearActiveCamera()
  }

  /* ───────────── scene editing (TransformControls) ───────────── */

  selectSceneItem(index: number): void {
    this.selectedItem = index >= 0 && index < this.sceneItems.length ? index : -1
    if (!this.transform || !this.stage) return
    if (this.selectedItem >= 0) {
      this.transform.attach(this.sceneItems[this.selectedItem]!.wrapper)
      this.stage.setTransformHelper(this.transform.getHelper(), true)
    } else {
      this.transform.detach()
      this.stage.setTransformHelper(this.transform.getHelper(), false)
    }
    this.dirty = true
  }

  setTransformMode(mode: TransformControlsMode): void {
    this.transformMode = mode
    this.transform?.setMode(mode)
    this.dirty = true
  }

  updateSceneItem(index: number, patch: { position: Vec3; rotation: Vec3; scale: Vec3; visible?: boolean }): void {
    const it = this.sceneItems[index]
    if (!it) return
    this.sc?.edits.set(index, patch)
    applyItemTransform(it.wrapper, patch, this.sceneCoords)
    this.poseDirty = true
    this.dirty = true
  }

  /** Nothing is drawn rather than another look: before the look is decided, and while the scene's own look is missing. */
  protected override held(): boolean {
    const sc = this.sc
    return !this.lookDecided || (!!sc?.lookId && !sc.look && this.lookIds().includes(sc.lookId))
  }

  protected override ownClock(elapsed: number): boolean | null {
    const sc = this.sc
    if (!sc?.moves) return null
    if (!sc.playing) return false
    // a scene plays on the real clock (a slow frame does not slow it down; a long pause does not jump far)
    this.time = advance(this.time, Math.min(0.25, elapsed) * this.st.speed, sc.range)
    this.sceneMoment()
    return true
  }

  /* ───────────── time ───────────── */

  override setTime(t: number): void {
    if (this.sc) { this.seekScene(t); return }
    super.setTime(t)
  }

  /* ───────────── a scene's timeline ───────────── */

  /**
   * Where a scene starts: at `time`, playing or not (a scene that does not move never plays), looping `range`, with
   * the camera picked by hand (null: the shots'; a free one is put on the orbit).
   */
  startScene(o: { time: number; playing: boolean; range: [number, number] | null; choice: CameraChoice | null }): void {
    const sc = this.sc
    if (!sc) return
    sc.range = o.range
    sc.playing = o.playing && sc.moves
    this.time = this.clampScene(o.time)
    this.setChoice(o.choice)
  }

  /** The scene's look per moment and the preset id it stands for (`momentLookId`); a null look with an id: held till it is built. */
  setSceneLook(look: SceneLook | null, id: string | null): void {
    const sc = this.sc
    if (!sc) { look?.dispose(); return }
    if (sc.look && sc.look !== look) sc.look.dispose()
    sc.look = look
    sc.lookId = id
    sc.lookKey = null
    sc.lookBusy = false
    sc.lookNext = null
    if (look && sc.region) look.setShadowRegion(sc.region)
    this.applyState()
    if (!look || this.st.look !== id) this.sceneMoment()
  }

  get sceneLook(): SceneLook | null { return this.sc?.look ?? null }

  /** The preset id the scene's look per moment stands for (its own `scene:<path>`, or its preview look); null: none. */
  get sceneLookId(): string | null { return this.sc?.lookId ?? null }

  playScene(on: boolean): void {
    const sc = this.sc
    if (!sc) return
    sc.playing = on && sc.moves
    this.last = performance.now()
    this.sceneNotify()
  }

  /** Loop `range` (null: on and on); the time comes inside it. */
  loopScene(range: [number, number] | null): void {
    const sc = this.sc
    if (!sc) return
    sc.range = range
    if (range && (this.time < range[0] || this.time > range[1])) this.seekScene(range[0])
  }

  /** Stop at `t` seconds (inside the timeline) and show that moment. */
  seekScene(t: number): void {
    if (!this.sc) return
    this.time = this.clampScene(t)
    this.sceneMoment()
  }

  /**
   * The scene file as it is now written (after the viewer saved it: members, cameras, defaults): moments are evaluated
   * from it. Members moved by hand stay where they were put (`keepEdits`), else go back to what it says.
   */
  setSceneDoc(doc: SceneDoc, keepEdits = false): void {
    const sc = this.sc
    if (!sc) return
    sc.doc = doc
    if (!keepEdits) sc.edits.clear()
    this.sceneMoment()
  }

  /** Pick a camera by hand (null: follow the shots again); a free one is put on the orbit. */
  chooseCamera(choice: CameraChoice | null): void { this.setChoice(choice) }

  /** The camera the scene's view uses: null, the shots'. */
  sceneChoice(): CameraChoice | null { return this.sc?.choice ?? null }

  private setChoice(choice: CameraChoice | null): void {
    const sc = this.sc
    if (!sc) return
    sc.choice = choice
    if (choice?.kind === 'free') this.putOnOrbit(choice.def)
    this.sceneMoment()
  }

  /** The view was moved by hand: the camera there becomes a free one (the orbit starts where the camera was). */
  private freeCamera(): void {
    const sc = this.sc
    if (!sc || sc.choice?.kind === 'free') return
    sc.choice = { kind: 'free', def: this.captureCamera(sc.coords) ?? { projection: 'persp', position: [0, 0, 1], target: [0, 0, 0], fov: this.st.fov } }
    this.activeCam = null
    this.sceneNotify()
  }

  /** Put the orbit (and the projection) where `def` is, so moving on from it starts there. */
  private putOnOrbit(def: CameraDef): void {
    if (!this.orbit || !this.sc) return
    const c = this.sc.coords
    const p = toThreePos(def.position, c)
    const t = toThreePos(def.target, c)
    const unit = c === 'unreal' ? 0.01 : 1
    const ortho = def.projection === 'ortho'
    const fov = def.projection === 'persp' ? Math.round(def.fov) : this.st.fov
    this.st = { ...this.st, ortho, fov }
    this.orbit.setFromPositionTarget(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Vector3(t[0], t[1], t[2]), ortho ? def.height * unit : undefined, fov)
    this.dirty = true
  }

  private clampScene(t: number): number {
    const d = this.sc?.doc.timeline?.duration
    const v = Number.isFinite(t) ? Math.max(0, t) : 0
    return d === undefined ? v : Math.min(v, d)
  }

  /**
   * Show the scene at `this.time`: the moment evaluated, put on the members, its camera (the shot's unless one was
   * picked by hand), its look values asked of the scene's look; then the read-outs.
   */
  private sceneMoment(): void {
    const sc = this.sc
    if (!sc || !this.stage) return
    let state: SceneState
    try {
      state = evaluateScene(sc.doc, this.time)
      applySceneState(sc.loaded, state, sc.coords)
    } catch (e) { this.sceneFailed(e); return }
    for (const [i, t] of sc.edits) { const it = this.sceneItems[i]; if (it) applyItemTransform(it.wrapper, t, sc.coords) }
    this.poseDirty = true
    this.dirty = true
    const cam = cameraFor(state.camera, sc.choice)
    const def = cam.name !== null ? state.cameras[cam.name] ?? null : null
    this.activeCam = def ? { def, coordinates: sc.coords } : null
    if (sc.look && this.st.look === sc.lookId) this.askLook(state)
    this.sceneNotify(state.shot, cam.name, cam.following, def)
  }

  /** The moment's look values, asked one at a time (a newer moment waits; the latest one wins). */
  private askLook(state: SceneState): void {
    const sc = this.sc!
    const key = JSON.stringify(state.set)
    if (sc.lookBusy) { sc.lookNext = key === sc.lookKey ? null : state; return }
    if (key === sc.lookKey) return
    sc.lookKey = key
    sc.lookBusy = true
    const look = sc.look!
    look.at(state).then(() => {
      if (this.sc !== sc || sc.look !== look) return
      sc.lookBusy = false
      this.dirty = true
      const next = sc.lookNext
      sc.lookNext = null
      if (next) this.askLook(next)
    }, e => {
      if (this.sc !== sc || sc.look !== look) return
      sc.lookBusy = false
      sc.lookNext = null
      this.sceneFailed(e)
    })
  }

  private sceneFailed(e: unknown): void {
    const sc = this.sc
    if (!sc) return
    sc.playing = false
    this.sopts.onSceneError?.(e)
    this.sceneNotify()
  }

  private sceneNotify(shot?: string | null, camera?: string | null, following?: boolean, def?: CameraDef | null): void {
    const sc = this.sc
    if (!sc) return
    const prev = sc.last
    const name = camera !== undefined ? camera : prev?.camera ?? null
    const d = def !== undefined ? def : this.activeCam?.def ?? null
    const m: SceneMoment = {
      time: this.time,
      playing: sc.playing,
      shot: shot !== undefined ? shot : prev?.shot ?? null,
      camera: sc.choice?.kind === 'free' ? null : name,
      following: sc.choice === null && (following ?? true),
      projection: d ? d.projection : this.st.ortho ? 'ortho' : 'persp',
      fov: d && d.projection === 'persp' ? Math.round(d.fov) : this.st.fov
    }
    sc.last = m
    this.sopts.onSceneTime?.(m)
    if (!prev || prev.playing !== m.playing || prev.shot !== m.shot || prev.camera !== m.camera || prev.following !== m.following || prev.projection !== m.projection || prev.fov !== m.fov) {
      this.sopts.onSceneChange?.(m)
    }
  }

  /** The scene's moment now (null: not a scene). */
  sceneMomentNow(): SceneMoment | null { return this.sc?.last ?? null }

  /* ───────────── input ───────────── */

  /** The TransformControls gizmo is handling the pointer. */
  protected override pointerHeld(): boolean {
    return this.gizmoDragging || !!this.transform?.dragging || !!this.transform?.axis
  }

  /** A scene camera moves: the orbit starts from where it is now. */
  protected override viewMoving(): void {
    if (this.sc && this.activeCam) this.putOnOrbit(this.activeCam.def)
  }

  protected override clicked(clientX: number, clientY: number): void {
    if (!this.gizmoDragging && this.sceneItems.length > 0) this.pickSceneItem(clientX, clientY)
  }

  private pickSceneItem(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    )
    const cam = this.place(this.W, this.H, this.pw)
    this.raycaster.setFromCamera(ndc, cam)
    const roots = this.sceneItems.filter(it => it.wrapper.visible).map(it => it.wrapper)
    const hits = this.raycaster.intersectObjects(roots, true)
    let hitIndex = -1
    for (const h of hits) {
      let cur: THREE.Object3D | null = h.object
      while (cur) {
        if (typeof cur.userData?.bbSceneItem === 'number') { hitIndex = cur.userData.bbSceneItem; break }
        cur = cur.parent
      }
      if (hitIndex >= 0) break
    }
    this.sopts.onSceneItemSelect?.(hitIndex)
  }

  protected override disposing(): void {
    this.sc?.look?.dispose()
    this.sc = null
    this.transform?.detach()
    this.transform?.dispose()
    this.transform = null
  }
}
