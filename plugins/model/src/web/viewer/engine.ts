/**
 * The viewer's render loop: orbit camera, animation time, panel offset, channel passes, captures.
 * React owns the controls and hands the whole view state over; per-frame overlays (size lines, view cube)
 * are updated through `onFrame` without going through React.
 *
 * What is posed (ADR-085, ADR-089): the rest pose (`clip` −1), a clip, or a transition from the clip to another
 * (`blend`). Each has a timeline — a clip its length, a transition lead + fade + tail — that play, seek and frame
 * steps share. The camera looks at the volume the timeline sweeps; the size box follows the frame on screen.
 *
 * A scene that moves (ADR-113, scenes.md「打开即所见」) plays its own timeline instead: every frame the moment is
 * evaluated (`evaluateScene`), put on the members (`applySceneState`) and given to the scene's look (`SceneLook.at`);
 * the camera is the shot's (or `defaults.camera`) until one is picked by hand or the view is moved; the shadow covers
 * one region fixed for the whole timeline.
 */
import * as THREE from 'three'
import { TransformControls, type TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import type { RenderHub } from '../three/hub'
import type { ModelStage, Region, StagePass } from '../three/stage'
import { Orbit } from '../three/orbit'
import { buildThreeCamera, cameraFromThree } from '../three/camera'
import { applyItemTransform, readItemTransform, type LoadedScene, type LoadedSceneItem } from '../three/scene-load'
import type { Coordinates, Vec3 } from '../../shared/lookdev/format'
import { toThreePos } from '../../shared/lookdev/space'
import type { CameraDef, SceneDoc } from '../../shared/scene/format'
import type { SceneState } from '../../shared/scene/state'
import { evaluateScene, itemPositionSamples } from '../../shared/scene/timeline'
import { applySceneState, computeShadowRegion } from '../three/scene-pose'
import type { SceneLook, ShadowRegion } from '../lookdev/scene-look'
import type { LookdevScene } from '../lookdev/runtime'
import { advance, cameraFor, sceneMoves, type CameraChoice } from './scene-view'
import { initialStrips } from '../lib/channels'
import { stepFrames, transitionPlan, type Transition } from '../anim/clips'
import { DEFAULT_FPS } from '../../shared/anim'
import type { Framed } from '../three/bounds'
import type { StageLooks } from '../lookdev/looks'

export type SplitMode = 'single' | 'wipe' | 'strips'

export interface ViewState {
  mode: SplitMode
  ch: string
  wipe: { ch: [string, string]; x: number; y: number; ang: number }
  strips: string[]
  /** The LookDev preset of the full render (ADR-075 §9); a wipe side or strip may name another (`full@<id>`). */
  look: string
  ortho: boolean
  fov: number
  ground: boolean
  grid: boolean
  dims: boolean
  skel: boolean
  turn: boolean
  hiddenMeshes: string[]
  hiddenMats: string[]
  solo: { kind: 'mesh' | 'material'; id: string } | null
  /** The clip posed; −1 is the rest pose. */
  clip: number
  /** A transition from `clip` to another clip, `fade` seconds long; null: the clip alone. */
  blend: { to: number; fade: number } | null
  play: boolean
  loop: boolean
  speed: number
  panel: boolean
}

/** `clip`: the clip a viewer opens on — none (the rest pose) for a model, the first for an animation (ADR-085). */
export function initialState(compact: boolean, look = 'builtin:studio', clip = -1): ViewState {
  return {
    mode: 'single', ch: 'full', wipe: { ch: ['full', 'base'], x: 0.5, y: 0.5, ang: 0 }, strips: initialStrips('full'),
    look, ortho: false, fov: 35,
    ground: true, grid: false, dims: !compact, skel: false, turn: compact,
    hiddenMeshes: [], hiddenMats: [], solo: null,
    clip, blend: null, play: false, loop: true, speed: 1, panel: false
  }
}

export const PANEL_W = 272

/** The LookDev a channel key names (`full@builtin:night`), else the viewer's. */
export function lookOf(key: string, current: string): string {
  const at = key.indexOf('@')
  return at >= 0 ? key.slice(at + 1) : current
}
export function channelOnly(key: string): string { const at = key.indexOf('@'); return at >= 0 ? key.slice(0, at) : key }

export interface FrameInfo {
  cam: THREE.Camera; W: number; H: number; pw: number; stage: ModelStage
  /** The LookDev of the full render on screen (null: none yet), and the picture's size in device pixels. */
  look: LookdevScene | null; wd: number; hd: number
}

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

export interface EngineOptions {
  compact: boolean
  pixelRatio: () => number
  onFrame?(f: FrameInfo): void
  onTime?(t: number, playing: boolean): void
  /** Live shader/scene clock update when not driven by a single-model clip timeline. */
  onClock?(t: number, active: boolean, playing: boolean): void
  /** Active saved camera was cleared because the user moved the camera manually. */
  onCameraCleared?(): void
  /** The turntable stopped by a drag (the tool bar button follows). */
  onTurnChange?(on: boolean): void
  /** Drawing threw (a LookDev that broke after it was built). */
  onDrawError?(e: unknown, st: ViewState): void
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
  /** The view was moved by hand and has come to rest (a drag ended, a wheel turn, a view cube face, framing). */
  onViewMoved?(): void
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

export class ViewerEngine {
  stage: ModelStage | null = null
  orbit: Orbit | null = null
  readonly persp = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
  readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  st: ViewState
  time = 0
  clockPlaying = true
  private W = 1
  private H = 1
  private pw = 0
  private raf = 0
  private last = 0
  private dirty = true
  /** The pose changed since the size box was measured; `exact`: the last measurement read every vertex. */
  private poseDirty = false
  private exact = true
  private turnBeforeDrag = false
  private activeCam: { def: CameraDef; coordinates: Coordinates } | null = null
  private lastCam: THREE.PerspectiveCamera | THREE.OrthographicCamera | null = null
  private lastClockActive = false
  private sceneItems: LoadedSceneItem[] = []
  private sceneCoords: Coordinates = 'gltf'
  private transform: TransformControls | null = null
  private selectedItem = -1
  private transformMode: TransformControlsMode = 'translate'
  private gizmoDragging = false
  private pointerStart: { x: number; y: number } | null = null
  private raycaster = new THREE.Raycaster()
  private moved = false
  /** The picture fills a frame of its own (defaults.size): no panel offset. */
  private framed = false
  /** The look to draw is decided (the asset's preview look is known): nothing is drawn with a guess before. */
  private lookDecided = true
  private sc: SceneRun | null = null
  looks: StageLooks | null = null

  constructor(private hub: RenderHub, private canvas: HTMLCanvasElement, initial: ViewState, private opts: EngineOptions) {
    this.st = initial
  }

  private homeFor(f: Framed): number { return f.radius / Math.sin((this.st.fov * Math.PI) / 360) * 1.25 }

  /** `sceneLookId`: the preset id of the scene's look per moment (`momentLookId`), set with `setSceneLook` once it is built. */
  attach(stage: ModelStage, scene: LoadedScene | null = null, sceneLookId: string | null = null): void {
    this.stage = stage
    this.time = 0
    this.activeCam = null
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
    const f = this.volume()
    stage.focus = f
    this.orbit = new Orbit(this.homeFor(f), f.center)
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
        this.opts.onSceneItemChange?.(this.selectedItem, t)
      })
      this.transform = tc
      stage.setTransformHelper(tc.getHelper(), false)
    }
    this.applyPose()
    this.applyState()
    this.notifyClock()
    this.start()
  }

  /** Look at what the timeline sweeps now: the camera glides there, the shadow covers it. */
  private refocus(): void {
    const s = this.stage
    if (!s) return
    const f = this.volume()
    s.focus = f
    this.orbit?.retarget(this.homeFor(f), f.center)
  }

  /** The transition on the timeline, when one is set and both clips exist. */
  private plan(): Transition | null {
    const s = this.stage, b = this.st.blend
    const A = s?.entries[this.st.clip], B = b ? s?.entries[b.to] : undefined
    return A && B && b ? transitionPlan(A.duration, B.duration, b.fade) : null
  }

  /** Length of the timeline in seconds: the transition's, else the clip's; 0 in the rest pose. */
  span(): number { return this.plan()?.length ?? this.stage?.entries[this.st.clip]?.duration ?? 0 }

  /** Frames per second of the timeline (the clip's; a transition counts in its first clip's frames). */
  fps(): number { return this.stage?.entries[this.st.clip]?.fps ?? DEFAULT_FPS }

  /** The volume the timeline sweeps — what the camera frames (ADR-085). */
  private volume(): Framed {
    const s = this.stage!
    const restore = () => this.applyPose()
    const b = this.st.blend
    if (b && this.plan()) return s.transitionBounds(this.st.clip, b.to, b.fade, restore)
    return this.st.clip >= 0 ? s.clipBounds(this.st.clip, restore) : s.rest
  }

  /** Put the scene in the pose of `this.time`. */
  private applyPose(): void {
    const s = this.stage
    if (!s) return
    if (this.sc) { this.sceneMoment(); return }
    const plan = this.plan()
    if (plan && this.st.blend) s.poseTransition(this.st.clip, this.st.blend.to, plan, this.time)
    else if (this.st.clip >= 0) s.pose(this.st.clip, this.time)
    else {
      s.pose(-1, this.time)
      if (s.hasSceneClips) s.poseScene(this.time)
    }
    this.poseDirty = true
    this.dirty = true
  }

  setState(st: ViewState): void {
    const prev = this.st
    this.st = st
    if (this.sc) {
      // a scene's cameras set the projection themselves; only the turntable lets go of them
      if (st.turn && !prev.turn) {
        if (this.activeCam) { this.putOnOrbit(this.activeCam.def); this.st = { ...this.st, turn: true } }
        this.freeCamera()
      }
    } else if (this.activeCam && (st.turn || prev.ortho !== st.ortho || prev.fov !== st.fov)) {
      this.activeCam = null
      this.opts.onCameraCleared?.()
    }
    const reposed = prev.clip !== st.clip || prev.blend?.to !== st.blend?.to || prev.blend?.fade !== st.blend?.fade
    if (reposed && this.stage) {
      this.time = 0
      this.applyPose()
      this.refocus()
      this.opts.onTime?.(0, st.play)
    }
    if (st.play && !prev.play && this.stage && !st.loop && this.time >= this.span() - 1e-3) { this.time = 0; this.applyPose() }
    this.applyState()
    this.notifyClock()
  }

  /**
   * Clips were added to the stage (an animation asset finished loading). Nothing on screen changes — unless the
   * clip the state names has only now arrived: then it is posed and framed.
   */
  clipsChanged(arrived: number[] = []): void {
    const b = this.st.blend
    if (this.stage && (arrived.includes(this.st.clip) || (b && arrived.includes(b.to)))) {
      this.applyPose()
      this.refocus()
      this.opts.onTime?.(this.time, this.st.play)
    }
    this.dirty = true
  }

  private applyState(): void {
    const s = this.stage
    if (!s) return
    const st = this.st
    s.setDisplay({ ground: st.ground, grid: st.grid, box: st.dims && !this.opts.compact, skeleton: st.skel })
    s.vis = { hiddenMeshes: new Set(st.hiddenMeshes), hiddenMaterials: new Set(st.hiddenMats), solo: st.solo }
    // the scene's own look is built per moment (SceneLook), never as a still preset
    if (this.lookDecided) this.looks?.want(this.lookIds().filter(id => id !== this.sc?.lookId))
    if (this.sc?.look && st.look === this.sc.lookId) {
      try { this.askLook(evaluateScene(this.sc.doc, this.time)) } catch (e) { this.sceneFailed(e) }
    }
    this.dirty = true
  }

  /** The LookDev that draws preset `id`: the scene's own look at this moment, or a preset built for the stage. */
  private lookFor(id: string): LookdevScene | null {
    const sc = this.sc
    const look = sc && sc.lookId === id ? sc.look?.look ?? null : this.looks?.get(id) ?? null
    // another look on a scene: its shadow covers the scene's region too
    if (look && sc?.region && look !== sc.look?.look && !sc.regioned.has(look)) { sc.regioned.add(look); look.setShadowRegion(sc.region) }
    return look
  }

  /** The look to draw is known (before: nothing is drawn, so no other look shows for a moment). */
  setLookDecided(on: boolean): void {
    if (this.lookDecided === on) return
    this.lookDecided = on
    this.applyState()
  }

  /** The LookDev presets on screen now. */
  lookIds(): string[] {
    const st = this.st
    const keys = this.opts.compact || st.mode === 'single' ? [st.ch] : st.mode === 'wipe' ? st.wipe.ch : st.strips
    return [...new Set([st.look, ...keys.map(k => lookOf(k, st.look))])]
  }

  private passes(keys: string[]): StagePass[] {
    return keys.map(k => ({ channel: channelOnly(k), look: this.lookFor(lookOf(k, this.st.look)) }))
  }

  resize(w: number, h: number): void {
    this.W = Math.max(1, w); this.H = Math.max(1, h)
    this.dirty = true
  }

  /** Whether any LookDev on screen uses `time` or the scene has animated members (a scene that moves has its own bar). */
  hasClock(): boolean {
    if (this.sc?.moves) return false
    if (this.stage?.hasSceneClips) return true
    return this.lookIds().some(id => this.lookFor(id)?.usesTime === true)
  }

  notifyClock(): void {
    const active = this.hasClock()
    if (active !== this.lastClockActive) {
      this.lastClockActive = active
      this.opts.onClock?.(this.time, active, this.clockPlaying)
    }
  }

  invalidate(): void { this.dirty = true; this.notifyClock() }

  camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera { return this.lastCam ?? (this.st.ortho ? this.ortho : this.persp) }

  private place(W: number, H: number, pw: number): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    let cam: THREE.PerspectiveCamera | THREE.OrthographicCamera
    if (this.activeCam && this.stage) {
      cam = buildThreeCamera(this.activeCam.def, W / H, this.activeCam.coordinates, this.stage.info.radius)
    } else {
      cam = this.st.ortho ? this.ortho : this.persp
      this.orbit!.place(cam, W / H, this.st.fov)
    }
    if (pw > 0.5 && !this.framed) cam.setViewOffset(W, H, pw / 2, 0, W, H)
    else cam.clearViewOffset()
    cam.updateProjectionMatrix()
    this.lastCam = cam
    if (this.transform) this.transform.camera = cam
    return cam
  }

  /** Apply a saved camera exactly (pixel-identical to `bb render --param camera=<name>`). */
  applyCamera(def: CameraDef, coordinates: Coordinates = 'gltf'): void {
    this.activeCam = { def, coordinates }
    const ortho = def.projection === 'ortho'
    const fov = def.projection === 'persp' ? Math.round(def.fov) : this.st.fov
    this.st = { ...this.st, ortho, fov, turn: false }
    if (this.orbit) {
      const p = toThreePos(def.position, coordinates)
      const t = toThreePos(def.target, coordinates)
      const unit = coordinates === 'unreal' ? 0.01 : 1
      this.orbit.setFromPositionTarget(
        new THREE.Vector3(p[0], p[1], p[2]),
        new THREE.Vector3(t[0], t[1], t[2]),
        def.projection === 'ortho' ? def.height * unit : undefined,
        fov
      )
    }
    this.dirty = true
  }

  /** Capture the current view (centered, ignoring side-panel offset) as a `CameraDef`. */
  captureCamera(coordinates: Coordinates = 'gltf'): CameraDef | null {
    if (!this.orbit || !this.stage) return null
    const cam = this.place(this.W, this.H, 0)
    const target = this.activeCam
      ? (() => { const t = toThreePos(this.activeCam.def.target, this.activeCam.coordinates); return new THREE.Vector3(t[0], t[1], t[2]) })()
      : this.orbit.target
    const clip = this.activeCam && this.activeCam.coordinates === coordinates
      ? { near: this.activeCam.def.near, far: this.activeCam.def.far }
      : undefined
    return cameraFromThree(cam, target, coordinates, clip)
  }

  private clearActiveCamera(): void {
    if (this.sc) { this.freeCamera(); return }
    if (!this.activeCam) return
    this.activeCam = null
    this.opts.onCameraCleared?.()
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

  private channels(): { list: string[]; region: Region } {
    const st = this.st
    const dpr = this.opts.pixelRatio()
    if (this.opts.compact || st.mode === 'single') return { list: [st.ch], region: { kind: 'none' } }
    if (st.mode === 'wipe') return { list: st.wipe.ch, region: { kind: 'wipe', x: st.wipe.x * this.W * dpr, y: st.wipe.y * this.H * dpr, angle: st.wipe.ang } }
    return { list: st.strips, region: { kind: 'strips' } }
  }

  /** Nothing is drawn rather than another look: before the look is decided, and while the scene's own look is missing. */
  private held(): boolean {
    const sc = this.sc
    return !this.lookDecided || (!!sc?.lookId && !sc.look && this.lookIds().includes(sc.lookId))
  }

  private draw(): void {
    const s = this.stage
    if (!s || !this.orbit || this.held()) return
    const dpr = this.opts.pixelRatio()
    const wd = Math.round(this.W * dpr), hd = Math.round(this.H * dpr)
    const cam = this.place(this.W, this.H, this.pw)
    const { list, region } = this.channels()
    // the size box follows the frame on screen: an estimate while it moves, every vertex once it stands still
    if (s.getDisplay().box && (this.poseDirty || (!this.st.play && !this.exact))) {
      s.refreshBounds(this.st.play)
      this.exact = !this.st.play
      this.poseDirty = false
    }
    const passes = this.passes(list)
    this.hub.draw(this.canvas, wd, hd, r => {
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.toneMappingExposure = 1
      try { s.render(r, cam, passes, region, wd, hd, this.time) } catch (e) { this.opts.onDrawError?.(e, this.st) }
    })
    this.opts.onFrame?.({ cam, W: this.W, H: this.H, pw: this.pw, stage: s, look: passes[0]?.look ?? null, wd, hd })
  }

  start(): void {
    if (this.raf) return
    this.last = performance.now()
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop)
      const elapsed = Math.max(0, (now - this.last) / 1000)
      const dt = Math.min(0.05, elapsed)
      this.last = now
      let moving = false
      const s = this.stage
      const st = this.st
      const span = this.span()
      const sc = this.sc
      if (s && sc?.moves) {
        if (sc.playing) {
          // a scene plays on the real clock (a slow frame does not slow it down; a long pause does not jump far)
          this.time = advance(this.time, Math.min(0.25, elapsed) * st.speed, sc.range)
          this.sceneMoment()
          moving = true
        }
      } else if (s && span > 0 && st.play) {
        let t = this.time + dt * st.speed
        if (t >= span) {
          if (st.loop) t %= span
          else { t = span; this.opts.onTime?.(t, false) }
        }
        this.time = t
        this.applyPose()
        this.opts.onTime?.(t, st.play && (st.loop || t < span))
        moving = true
      } else if (s && span === 0 && this.hasClock() && this.clockPlaying) {
        this.time += dt * st.speed
        if (s.hasSceneClips) { s.poseScene(this.time); this.poseDirty = true }
        this.opts.onClock?.(this.time, true, true)
        moving = true
      }
      if (this.orbit && this.orbit.step(dt, st.turn && !this.orbit.drag)) moving = true
      const pwT = st.panel && !this.opts.compact && !this.framed ? PANEL_W : 0
      if (Math.abs(this.pw - pwT) > 0.5) { this.pw += (pwT - this.pw) * (1 - Math.exp(-dt * 12)); moving = true }
      else if (this.pw !== pwT) { this.pw = pwT; moving = true }
      if (moving || this.dirty) { this.dirty = false; this.draw() }
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop(): void { cancelAnimationFrame(this.raf); this.raf = 0 }

  /* ───────────── time ───────────── */

  setTime(t: number): void {
    if (this.sc) { this.seekScene(t); return }
    const span = this.span()
    this.time = span > 0 ? Math.min(Math.max(0, t), span) : Math.max(0, t)
    this.applyPose()
    this.opts.onTime?.(this.time, false)
    if (this.hasClock()) this.opts.onClock?.(this.time, true, this.clockPlaying)
  }

  setClockPlaying(on: boolean): void {
    this.clockPlaying = on
    this.opts.onClock?.(this.time, this.hasClock(), this.clockPlaying)
    this.dirty = true
  }

  resetTime(): void {
    this.time = 0
    this.applyPose()
    if (this.span() > 0) this.opts.onTime?.(0, this.st.play)
    this.opts.onClock?.(0, this.hasClock(), this.clockPlaying)
    this.dirty = true
  }

  /** `frames` whole frames forward (negative: back), landing on the frame grid; at the ends it stays. */
  stepFrame(frames: number): void {
    const span = this.span()
    if (span > 0) this.setTime(stepFrames(this.time, frames, this.fps(), span))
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
    this.opts.onSceneError?.(e)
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
    this.opts.onSceneTime?.(m)
    if (!prev || prev.playing !== m.playing || prev.shot !== m.shot || prev.camera !== m.camera || prev.following !== m.following || prev.projection !== m.projection || prev.fov !== m.fov) {
      this.opts.onSceneChange?.(m)
    }
  }

  /** The scene's moment now (null: not a scene). */
  sceneMomentNow(): SceneMoment | null { return this.sc?.last ?? null }

  /** The picture fills a frame of its own (defaults.size): the panel does not shift it. */
  setFramed(on: boolean): void { this.framed = on; this.dirty = true }

  /* ───────────── input ───────────── */

  /** Returns true if orbit claimed the pointer (false if TransformControls gizmo is handling it). */
  pointerDown(x: number, y: number, pan: boolean): boolean {
    if (!this.orbit) return false
    if (this.gizmoDragging || this.transform?.dragging || this.transform?.axis) return false
    // a scene camera moves: the orbit starts from where it is now
    if (this.sc && this.activeCam) this.putOnOrbit(this.activeCam.def)
    this.pointerStart = { x, y }
    this.turnBeforeDrag = this.st.turn
    this.orbit.begin(x, y, pan)
    if (this.st.turn) this.opts.onTurnChange?.(false)
    return true
  }

  pointerMove(x: number, y: number): void {
    if (!this.orbit?.drag) return
    if (this.pointerStart && Math.hypot(x - this.pointerStart.x, y - this.pointerStart.y) > 2) { this.clearActiveCamera(); this.moved = true }
    this.orbit.move(x, y, this.camera())
    this.dirty = true
  }

  pointerUp(clientX?: number, clientY?: number): void {
    if (!this.orbit?.drag) return
    const start = this.pointerStart
    this.pointerStart = null
    const flicked = this.orbit.end()
    if (this.turnBeforeDrag && !flicked) this.opts.onTurnChange?.(true)
    if (this.moved) { this.moved = false; this.opts.onViewMoved?.() }
    if (start && clientX !== undefined && clientY !== undefined && Math.hypot(clientX - start.x, clientY - start.y) < 4 && !this.gizmoDragging && this.sceneItems.length > 0) {
      this.pickSceneItem(clientX, clientY)
    }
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
    this.opts.onSceneItemSelect?.(hitIndex)
  }

  wheel(deltaY: number): void {
    if (this.sc && this.activeCam) this.putOnOrbit(this.activeCam.def)
    this.clearActiveCamera(); this.orbit?.zoom(deltaY); this.dirty = true; this.opts.onViewMoved?.()
  }
  setView(key: string): void { this.clearActiveCamera(); this.orbit?.setView(key); this.dirty = true; this.opts.onViewMoved?.() }
  frameAll(): void { this.clearActiveCamera(); this.orbit?.frameAll(); this.dirty = true; this.opts.onViewMoved?.() }

  /* ───────────── output ───────────── */

  /**
   * A square shot of the current view (出图): one channel (the current one, or 完整渲染 in a split) with the viewer's
   * LookDev, no size lines, grid or skeleton; ground and background only when not transparent.
   */
  capture(px: number, transparent: boolean): HTMLCanvasElement {
    const s = this.stage!
    const st = this.st
    const keep = s.getDisplay()
    s.setDisplay({ grid: false, skeleton: false, box: false, ground: keep.ground && !transparent })
    const cam = this.place(px, px, 0)
    const ch = st.mode === 'single' ? channelOnly(st.ch) : 'full'
    const look = this.lookFor(st.mode === 'single' ? lookOf(st.ch, st.look) : st.look)
    this.hub.draw(null, px, px, r => {
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.toneMappingExposure = 1
      s.render(r, cam, [{ channel: ch, look, transparent }], { kind: 'none' }, px, px, this.time)
    })
    const out = this.hub.snapshot(px, px)
    s.setDisplay(keep)
    this.dirty = true
    return out
  }

  dispose(): void {
    this.stop()
    this.sc?.look?.dispose()
    this.sc = null
    this.transform?.detach()
    this.transform?.dispose()
    this.transform = null
    this.looks?.dispose()
    this.looks = null
    this.stage?.dispose()
    this.stage = null
  }
}
