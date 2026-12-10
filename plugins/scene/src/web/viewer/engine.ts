/**
 * The viewer's render loop for a `*.scene.json` (the kit's `ViewerEngine` with the scene's runtime on top).
 *
 * A scene plays its own timeline (ADR-113, scenes.md「打开即所见」): every frame the runtime puts every object, model
 * and pose where the moment says (`SceneRuntime.setTime`) and the scene's look takes the look of that moment through
 * the camera drawing it (`RuntimeLook.at`); the camera is the shot's (or `defaults.camera`) until one is picked by hand
 * or the view is moved; the shadow covers one region fixed for the whole timeline. Objects are picked in the picture
 * (a member's model; cameras and lights through their handles, which the viewer draws) and moved with a gizmo.
 * Other plugins' components with a `gizmo(fields)` have their helper shapes drawn on top, with the transform gizmo
 * (viewer/gizmos.ts).
 */
import * as THREE from 'three'
import { TransformControls, type TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { ViewerEngine, type EngineOptions, type ViewState } from '@bowerbird/three-kit/web/viewer/engine'
import type { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import type { CameraDef } from '@bowerbird/three-kit/shared/camera'
import { toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import { advance, openingTime, scale3, sceneMoves } from '../../shared/v3/evaluate'
import type { Vec3 } from '../../shared/v3/types'
import { applyItemTransform, readItemTransform } from '../three/scene-load'
import type { SceneRuntime } from '../runtime/index'
import type { RuntimeLook, ShadowRegion } from '../runtime/look'
import type { SceneStage } from '../three/stage'
import type { SceneMoment } from './clock'
import { cameraFor, type CameraChoice } from './scene-view'
import { ComponentGizmos } from './gizmos'
import type { SceneComponentView } from '../components'

export type { SceneMoment } from './clock'

/** An object's own transform, in the scene's coordinates, relative to its parent. */
export interface HeldTransform { position: Vec3; rotation: Vec3; scale: Vec3; visible?: boolean }

export interface SceneEngineOptions extends EngineOptions {
  /** An object was clicked in the picture (null: the background). */
  onPick?(path: string | null): void
  /** The gizmo moved the selected object; `done` once the drag ended. */
  onObjectMoved?(path: string, t: HeldTransform, done: boolean): void
  /** The moment changed (every frame while it plays): for what follows the time without the whole viewer. */
  onMoment?(m: SceneMoment): void
  /** What a scene's view is changed: playing, the shot, the camera or its following, the projection. */
  onSceneChange?(m: SceneMoment): void
  /** A moment of the scene could not be shown (a clip, a look value): playing stops, the last picture stays. */
  onSceneError?(e: unknown): void
  /** Other plugins' web parts per component type: their `gizmo` shapes are drawn for the objects carrying them. */
  componentViews?: ReadonlyMap<string, SceneComponentView>
}

interface SceneRun {
  rt: SceneRuntime
  /** It has a timeline or an animator playing its own clip: time runs. */
  moves: boolean
  playing: boolean
  range: [number, number] | null
  /** null: follow the shots; free: the orbit (its pose as `def` when it came from the address). */
  choice: CameraChoice | null
  /** The path of the scene camera drawing now (null: free). */
  camPath: string | null
  /** That camera turns with its object (no `target`): the picture takes the object's turn, roll included. */
  camTurns: boolean
  look: RuntimeLook | null
  /** The preset id its look per moment stands for: its own `scene:<path>`, or the preview look it changes; null: none. */
  lookId: string | null
  /** The moment's look asked for last (`RuntimeLook.keyAt`), one at a time. */
  lookKey: string | null
  lookBusy: boolean
  lookNext: { t: number; camera: string | null } | null
  region: ShadowRegion
  regioned: WeakSet<LookdevScene>
  last: SceneMoment | null
}

/**
 * The object a ray hits first among the member models (`userData.scenePath` of the node it is under); a model hidden
 * at this moment, or under a hidden parent, is not picked. null: none.
 */
export function pickObject(ray: THREE.Raycaster, members: ReadonlyArray<{ wrapper: THREE.Object3D }>): string | null {
  const shown = (o: THREE.Object3D | null): boolean => { for (let at = o; at; at = at.parent) if (!at.visible) return false; return true }
  for (const h of ray.intersectObjects(members.map(it => it.wrapper).filter(w => shown(w)), true)) {
    if (!shown(h.object)) continue
    for (let at: THREE.Object3D | null = h.object; at; at = at.parent) {
      const p = at.userData?.scenePath
      if (typeof p === 'string') return p
    }
  }
  return null
}

export class SceneViewerEngine extends ViewerEngine {
  private sc: SceneRun | null = null
  private transform: TransformControls | null = null
  /** What is drawn over the picture with the helpers: the transform gizmo and the components' gizmos. */
  private overlay: THREE.Group | null = null
  private gizmos: ComponentGizmos | null = null
  private selected: string | null = null
  private transformMode: TransformControlsMode = 'translate'
  private gizmoDragging = false
  private raycaster = new THREE.Raycaster()
  /** Objects put by hand whose new transform the runtime has not read back from the file yet. */
  private kept = new Map<string, HeldTransform>()
  /** What `attach` was given, read by the hooks it calls. */
  private pending: { rt: SceneRuntime | null; lookId: string | null } = { rt: null, lookId: null }

  constructor(hub: RenderHub, canvas: HTMLCanvasElement, initial: ViewState, private sopts: SceneEngineOptions) {
    super(hub, canvas, initial, sopts)
  }

  /** `lookId`: the preset id of the scene's look per moment, set with `setSceneLook` once it is built. */
  override attach(stage: SceneStage, rt: SceneRuntime | null = null, lookId: string | null = null): void {
    this.pending = { rt, lookId }
    super.attach(stage)
  }

  get runtime(): SceneRuntime | null { return this.sc?.rt ?? null }

  protected override attaching(): void {
    const { rt, lookId } = this.pending
    this.selected = null
    this.kept.clear()
    this.sc = rt ? {
      rt, moves: sceneMoves(rt.doc, rt.index), playing: false, range: null, choice: null, camPath: null, camTurns: false,
      look: null, lookId, lookKey: null, lookBusy: false, lookNext: null, region: null, regioned: new WeakSet(), last: null
    } : null
    if (rt) {
      this.time = openingTime(rt.doc)
      rt.setTime(this.time)
      // one region for the whole timeline, so the shadow's edges hold still while things move (scenes.md「阴影」)
      this.sc!.region = rt.shadowRegion()
    }
  }

  protected override attached(): void {
    const stage = this.stage!
    if (this.opts.compact || !this.sc) return
    const tc = new TransformControls(this.persp, this.canvas)
    tc.setMode(this.transformMode)
    tc.addEventListener('change', () => { this.dirty = true })
    tc.addEventListener('dragging-changed', e => {
      const on = Boolean((e as { value?: unknown }).value)
      this.gizmoDragging = on
      if (!on) this.gizmoMoved(true)
    })
    tc.addEventListener('objectChange', () => this.gizmoMoved(false))
    this.transform = tc
    this.gizmos?.clear()
    this.overlay = new THREE.Group()
    this.overlay.name = 'scene-overlay'
    this.overlay.add(tc.getHelper())
    const views = this.sopts.componentViews
    this.gizmos = views?.size ? new ComponentGizmos(views) : null
    if (this.gizmos) {
      this.overlay.add(this.gizmos.root)
      this.gizmos.update(this.sc.rt, this.time)
    }
    this.showOverlay()
  }

  /** The overlay is drawn while the transform gizmo is on an object or a component has a gizmo to show. */
  private showOverlay(): void {
    if (!this.stage || !this.overlay) return
    this.stage.setTransformHelper(this.overlay, !!this.transform?.object || (this.gizmos?.count ?? 0) > 0)
  }

  /** The components' gizmos follow the moment (and what was moved by hand). */
  private placeGizmos(): void {
    if (!this.gizmos || !this.sc) return
    this.gizmos.update(this.sc.rt, this.time)
    this.showOverlay()
  }

  /** How many component gizmos are drawn now (for tests). */
  get gizmoCount(): number { return this.gizmos?.count ?? 0 }

  /** The gizmo moved the selected object: it stays there (`kept`) and the viewer hears of it. */
  private gizmoMoved(done: boolean): void {
    const sc = this.sc, path = this.selected, node = path ? sc?.rt.objectOf(path) : undefined
    if (!sc || !path || !node) return
    node.updateMatrixWorld(true)
    const r4 = (v: Vec3): Vec3 => v.map(n => Math.round(n * 1e4) / 1e4 + 0) as Vec3
    const t = readItemTransform(node, sc.rt.doc.coordinates)
    const now: HeldTransform = { position: r4(t.position), rotation: r4(t.rotation), scale: r4(t.scale) }
    this.kept.set(path, { ...this.kept.get(path), ...now })
    this.poseDirty = true
    this.dirty = true
    this.placeGizmos()
    this.sopts.onObjectMoved?.(path, now, done)
  }

  protected override applyPose(): void {
    if (this.stage && this.sc) { this.sceneMoment(); return }
    super.applyPose()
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

  /** The scene's look is built per moment (RuntimeLook), never as a still preset. */
  protected override presetIds(): string[] {
    return this.lookIds().filter(id => id !== this.sc?.lookId)
  }

  protected override stateApplied(): void {
    const sc = this.sc
    if (sc?.look && this.st.look === sc.lookId) this.askLook(this.time, sc.camPath)
  }

  /** The LookDev that draws preset `id`: the scene's own look at this moment, or a preset built for the stage. */
  protected override lookFor(id: string): LookdevScene | null {
    const sc = this.sc
    const look = sc && sc.lookId === id ? sc.look?.look ?? null : this.looks?.get(id) ?? null
    // another look on a scene: its shadow covers the scene's region too
    if (look && sc?.region && look !== sc.look?.look && !sc.regioned.has(look)) { sc.regioned.add(look); look.setShadowRegion(sc.region) }
    return look
  }

  /** Whether any LookDev on screen uses `time` (a scene that moves has its own timeline). */
  override hasClock(): boolean {
    if (this.sc?.moves) return false
    return super.hasClock()
  }

  /** A scene camera without `target` turns with its object, roll included (as `bb render` draws it). */
  protected override place(W: number, H: number, pw: number): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    const cam = super.place(W, H, pw)
    const sc = this.sc
    if (sc && this.activeCam && sc.camPath && sc.camTurns) {
      const node = sc.rt.objectOf(sc.camPath)
      if (node) { cam.quaternion.copy(node.getWorldQuaternion(new THREE.Quaternion())); cam.updateMatrixWorld(true) }
    }
    return cam
  }

  protected override placed(cam: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    if (this.transform) this.transform.camera = cam
  }

  protected override clearActiveCamera(): void {
    if (this.sc) { this.freeCamera(); return }
    super.clearActiveCamera()
  }

  /* ───────────── the selected object and its gizmo ───────────── */

  /** The object selected (null: none); `gizmo`: it can be moved by hand in the current mode. */
  select(path: string | null, gizmo: boolean): void {
    this.selected = path
    const node = path && gizmo ? this.sc?.rt.objectOf(path) : undefined
    this.gizmos?.select(path)
    if (!this.transform || !this.stage) return
    if (node) this.transform.attach(node)
    else this.transform.detach()
    this.showOverlay()
    this.dirty = true
  }

  setTransformMode(mode: TransformControlsMode): void {
    this.transformMode = mode
    this.transform?.setMode(mode)
    this.dirty = true
  }

  /** Put `path` as `t` says (an edit not read back from the file yet): it stays there until `refresh`. */
  hold(path: string, t: { position?: Vec3; rotation?: Vec3; scale?: number | Vec3; visible?: boolean }): void {
    const sc = this.sc
    if (!sc) return
    const now = this.kept.get(path) ?? sc.rt.moment(this.time).transforms[path]
    if (!now) return
    this.kept.set(path, {
      position: t.position ?? now.position, rotation: t.rotation ?? now.rotation, scale: t.scale !== undefined ? scale3(t.scale) : now.scale,
      ...(t.visible !== undefined ? { visible: t.visible } : now.visible !== undefined ? { visible: now.visible } : {})
    })
    this.sceneMoment()
  }

  /**
   * The runtime read the file again (`SceneRuntime.reread`): what was kept goes, the moment and the shadow's region
   * are worked out from what it says now, the look of the moment asked for again.
   */
  refresh(): void {
    const sc = this.sc
    if (!sc) return
    this.kept.clear()
    sc.moves = sceneMoves(sc.rt.doc, sc.rt.index)
    sc.playing = sc.playing && sc.moves
    try {
      sc.rt.setTime(this.time)
      sc.region = sc.rt.shadowRegion()
    } catch (e) { this.sceneFailed(e); return }
    sc.look?.setShadowRegion(sc.region)
    sc.regioned = new WeakSet()
    sc.lookKey = null
    this.sceneMoment()
  }

  /* ───────────── time ───────────── */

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

  override setTime(t: number): void {
    if (this.sc) { this.seekScene(t); return }
    super.setTime(t)
  }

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

  /** The scene's look per moment and the preset id it stands for; a null look with an id: held till it is built. */
  setSceneLook(look: RuntimeLook | null, id: string | null): void {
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

  get sceneLook(): RuntimeLook | null { return this.sc?.look ?? null }

  /** The preset id the scene's look per moment stands for; null: none. */
  get sceneLookId(): string | null { return this.sc?.lookId ?? null }

  playScene(on: boolean): void {
    const sc = this.sc
    if (!sc) return
    sc.playing = on && sc.moves
    this.last = performance.now()
    this.notify()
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
    sc.choice = { kind: 'free', def: this.captureCamera(sc.rt.doc.coordinates) ?? { projection: 'persp', position: [0, 0, 1], target: [0, 0, 0], fov: this.st.fov } }
    this.activeCam = null
    sc.camPath = null
    this.notify()
  }

  /** Put the orbit (and the projection) where `def` is, so moving on from it starts there. */
  private putOnOrbit(def: CameraDef): void {
    if (!this.orbit || !this.sc) return
    const c = this.sc.rt.doc.coordinates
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
    const d = this.sc?.rt.doc.timeline?.duration
    const v = Number.isFinite(t) ? Math.max(0, t) : 0
    return d === undefined ? v : Math.min(v, d)
  }

  /**
   * Show the scene at `this.time`: every object put there by the runtime (what is kept by hand on top), its camera
   * (the shot's unless one was picked by hand), the look of that moment asked of the scene's look; then the moment.
   */
  private sceneMoment(): void {
    const sc = this.sc
    if (!sc || !this.stage) return
    const rt = sc.rt
    const coords = rt.doc.coordinates
    let shot: string | null
    try {
      rt.setTime(this.time)
      shot = rt.shotAt(this.time)?.name ?? null
    } catch (e) { this.sceneFailed(e); return }
    for (const [p, t] of this.kept) { const n = rt.objectOf(p); if (n) applyItemTransform(n, t, coords) }
    this.placeGizmos()
    this.poseDirty = true
    this.dirty = true
    const cam = cameraFor(rt.cameraAt(this.time), sc.choice, name => rt.cameraNamed(name))
    sc.camPath = cam.path
    let def: CameraDef | null = null
    if (cam.path !== null) {
      try {
        def = rt.cameraDef(this.time, cam.path)
        sc.camTurns = rt.valuesAt(this.time, cam.path).camera?.target === undefined
      } catch (e) { this.sceneFailed(e); return }
    }
    this.activeCam = def ? { def, coordinates: coords } : null
    if (sc.look && this.st.look === sc.lookId) this.askLook(this.time, cam.path)
    this.notify(shot, def)
  }

  /** The moment's look, asked one at a time (a newer moment waits; the latest one wins). */
  private askLook(t: number, camera: string | null): void {
    const sc = this.sc!
    const look = sc.look!
    let key: string
    try { key = look.keyAt(t, camera) } catch (e) { this.sceneFailed(e); return }
    if (sc.lookBusy) { sc.lookNext = key === sc.lookKey ? null : { t, camera }; return }
    if (key === sc.lookKey) return
    sc.lookKey = key
    sc.lookBusy = true
    look.at(t, camera).then(() => {
      if (this.sc !== sc || sc.look !== look) return
      sc.lookBusy = false
      this.dirty = true
      const next = sc.lookNext
      sc.lookNext = null
      if (next) this.askLook(next.t, next.camera)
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
    this.notify()
  }

  private notify(shot?: string | null, def?: CameraDef | null): void {
    const sc = this.sc
    if (!sc) return
    const prev = sc.last
    const d = def !== undefined ? def : this.activeCam?.def ?? null
    const m: SceneMoment = {
      time: this.time,
      playing: sc.playing,
      shot: shot !== undefined ? shot : prev?.shot ?? null,
      camera: sc.choice?.kind === 'free' ? null : sc.camPath,
      following: sc.choice === null,
      projection: d ? d.projection : this.st.ortho ? 'ortho' : 'persp',
      fov: d && d.projection === 'persp' ? Math.round(d.fov) : this.st.fov
    }
    sc.last = m
    this.sopts.onMoment?.(m)
    if (!prev || prev.playing !== m.playing || prev.shot !== m.shot || prev.camera !== m.camera || prev.following !== m.following || prev.projection !== m.projection || prev.fov !== m.fov) {
      this.sopts.onSceneChange?.(m)
    }
  }

  /** The scene's moment now (null: not a scene). */
  sceneMomentNow(): SceneMoment | null { return this.sc?.last ?? null }

  /** Whether the scene moves (a timeline, or an animator playing its own clip). */
  get moves(): boolean { return this.sc?.moves ?? false }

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
    if (!this.gizmoDragging && this.sc) this.sopts.onPick?.(this.pickAt(clientX, clientY))
  }

  /** The object of the member model under client `x`, `y` (one hidden at this moment is not picked); null: none. */
  pickAt(clientX: number, clientY: number): string | null {
    const sc = this.sc
    const rect = this.canvas.getBoundingClientRect()
    if (!sc || !(rect.width > 0 && rect.height > 0)) return null
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    const cam = this.place(this.W, this.H, this.pw)
    this.raycaster.setFromCamera(ndc, cam)
    return pickObject(this.raycaster, sc.rt.members)
  }

  /** Where the object at `path` is in a `W × H` picture seen by `cam` (CSS pixels), or null when it is not in front. */
  screenOf(path: string, cam: THREE.Camera, W: number, H: number, out = new THREE.Vector3()): { x: number; y: number } | null {
    const node = this.sc?.rt.objectOf(path)
    if (!node) return null
    node.getWorldPosition(out)
    out.project(cam)
    if (out.z < -1 || out.z > 1) return null
    return { x: (out.x + 1) / 2 * W, y: (1 - out.y) / 2 * H }
  }

  protected override disposing(): void {
    this.sc?.look?.dispose()
    this.sc = null
    this.transform?.detach()
    this.transform?.dispose()
    this.transform = null
    this.gizmos?.clear()
    this.gizmos = null
    this.overlay = null
  }
}
