/**
 * The viewer's render loop: orbit camera, animation time, panel offset, channel passes, captures.
 * React owns the controls and hands the whole view state over; per-frame overlays (size lines, view cube)
 * are updated through `onFrame` without going through React.
 *
 * What is posed (ADR-085, ADR-089): the rest pose (`clip` −1), a clip, or a transition from the clip to another
 * (`blend`). Each has a timeline — a clip its length, a transition lead + fade + tail — that play, seek and frame
 * steps share. The camera looks at the volume the timeline sweeps; the size box follows the frame on screen.
 *
 * A viewer of something else drawn on this stage (a scene, scenes.md「打开即所见」) extends the engine and takes over
 * through the protected hooks: what is set up when attached, the pose at rest, its own timeline, the camera, picking.
 */
import * as THREE from 'three'
import type { RenderHub } from '../three/hub'
import type { ModelStage, Region, StagePass } from '../three/stage'
import { Orbit } from '../three/orbit'
import { buildThreeCamera, cameraFromThree } from '../three/camera'
import type { Coordinates, Vec3 } from '../../shared/lookdev/format'
import { toThreePos } from '../../shared/lookdev/space'
import type { CameraDef } from '../../shared/camera'
import type { LookdevScene } from '../lookdev/runtime'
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
  /** The view was moved by hand and has come to rest (a drag ended, a wheel turn, a view cube face, framing). */
  onViewMoved?(): void
}

export class ViewerEngine {
  stage: ModelStage | null = null
  orbit: Orbit | null = null
  readonly persp = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
  readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  st: ViewState
  time = 0
  clockPlaying = true
  protected W = 1
  protected H = 1
  protected pw = 0
  private raf = 0
  protected last = 0
  protected dirty = true
  /** The pose changed since the size box was measured; `exact`: the last measurement read every vertex. */
  protected poseDirty = false
  private exact = true
  private turnBeforeDrag = false
  protected activeCam: { def: CameraDef; coordinates: Coordinates } | null = null
  private lastCam: THREE.PerspectiveCamera | THREE.OrthographicCamera | null = null
  private lastClockActive = false
  private pointerStart: { x: number; y: number } | null = null
  private moved = false
  /** The picture fills a frame of its own (defaults.size): no panel offset. */
  private framed = false
  /** The look to draw is decided (the asset's preview look is known): nothing is drawn with a guess before. */
  protected lookDecided = true
  looks: StageLooks | null = null

  constructor(protected hub: RenderHub, protected canvas: HTMLCanvasElement, initial: ViewState, protected opts: EngineOptions) {
    this.st = initial
  }

  private homeFor(f: Framed): number { return f.radius / Math.sin((this.st.fov * Math.PI) / 360) * 1.25 }

  attach(stage: ModelStage): void {
    this.stage = stage
    this.time = 0
    this.activeCam = null
    this.attaching()
    const f = this.volume()
    stage.focus = f
    this.orbit = new Orbit(this.homeFor(f), f.center)
    this.attached()
    this.applyPose()
    this.applyState()
    this.notifyClock()
    this.start()
  }

  /** Hook: `attach` is setting up a stage (before it is framed); `this.time` may be set here. */
  protected attaching(): void {}

  /** Hook: the stage is framed and the orbit made (before the first pose). */
  protected attached(): void {}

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
  protected applyPose(): void {
    const s = this.stage
    if (!s) return
    const plan = this.plan()
    if (plan && this.st.blend) s.poseTransition(this.st.clip, this.st.blend.to, plan, this.time)
    else if (this.st.clip >= 0) s.pose(this.st.clip, this.time)
    else {
      s.pose(-1, this.time)
      this.poseRest(this.time)
    }
    this.poseDirty = true
    this.dirty = true
  }

  /** Hook: the rest pose at `time` was set; pose what else moves on the clock. True when something was posed. */
  protected poseRest(_time: number): boolean { return false }

  setState(st: ViewState): void {
    const prev = this.st
    this.st = st
    this.stateCamera(st, prev)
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

  /** Hook: the state changed from `prev` to `st`: a saved camera lets go when the turntable, projection or field of view changes. */
  protected stateCamera(st: ViewState, prev: ViewState): void {
    if (this.activeCam && (st.turn || prev.ortho !== st.ortho || prev.fov !== st.fov)) {
      this.activeCam = null
      this.opts.onCameraCleared?.()
    }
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

  protected applyState(): void {
    const s = this.stage
    if (!s) return
    const st = this.st
    s.setDisplay({ ground: st.ground, grid: st.grid, box: st.dims && !this.opts.compact, skeleton: st.skel })
    s.vis = { hiddenMeshes: new Set(st.hiddenMeshes), hiddenMaterials: new Set(st.hiddenMats), solo: st.solo }
    if (this.lookDecided) this.looks?.want(this.presetIds())
    this.stateApplied()
    this.dirty = true
  }

  /** Hook: the presets to build for the stage (the looks on screen). */
  protected presetIds(): string[] { return this.lookIds() }

  /** Hook: the state was put on the stage (before it is drawn again). */
  protected stateApplied(): void {}

  /** The LookDev that draws preset `id`: a preset built for the stage. */
  protected lookFor(id: string): LookdevScene | null {
    return this.looks?.get(id) ?? null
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

  /** Whether any LookDev on screen uses `time`. */
  hasClock(): boolean {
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

  protected place(W: number, H: number, pw: number): THREE.PerspectiveCamera | THREE.OrthographicCamera {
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
    this.placed(cam)
    return cam
  }

  /** Hook: `cam` is the camera drawing now. */
  protected placed(_cam: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {}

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

  protected clearActiveCamera(): void {
    if (!this.activeCam) return
    this.activeCam = null
    this.opts.onCameraCleared?.()
  }

  private channels(): { list: string[]; region: Region } {
    const st = this.st
    const dpr = this.opts.pixelRatio()
    if (this.opts.compact || st.mode === 'single') return { list: [st.ch], region: { kind: 'none' } }
    if (st.mode === 'wipe') return { list: st.wipe.ch, region: { kind: 'wipe', x: st.wipe.x * this.W * dpr, y: st.wipe.y * this.H * dpr, angle: st.wipe.ang } }
    return { list: st.strips, region: { kind: 'strips' } }
  }

  /** Nothing is drawn rather than another look: before the look is decided. */
  protected held(): boolean {
    return !this.lookDecided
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
      const own = s ? this.ownClock(elapsed) : null
      if (own !== null) {
        if (own) moving = true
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
        if (this.poseRest(this.time)) this.poseDirty = true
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

  /** Hook: a timeline of its own advanced by `elapsed` real seconds; whether it moved, or null when there is none. */
  protected ownClock(_elapsed: number): boolean | null { return null }

  /* ───────────── time ───────────── */

  setTime(t: number): void {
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

  /** The picture fills a frame of its own (defaults.size): the panel does not shift it. */
  setFramed(on: boolean): void { this.framed = on; this.dirty = true }

  /* ───────────── input ───────────── */

  /** Hook: something else has the pointer (a gizmo): the orbit does not take it. */
  protected pointerHeld(): boolean { return false }

  /** Hook: the view is about to be moved by hand (a drag, a wheel turn). */
  protected viewMoving(): void {}

  /** Hook: a click (the pointer went down and up in one place) at client `x`, `y`. */
  protected clicked(_clientX: number, _clientY: number): void {}

  /** Returns true if orbit claimed the pointer (false if something else, such as a gizmo, is handling it). */
  pointerDown(x: number, y: number, pan: boolean): boolean {
    if (!this.orbit) return false
    if (this.pointerHeld()) return false
    this.viewMoving()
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
    if (start && clientX !== undefined && clientY !== undefined && Math.hypot(clientX - start.x, clientY - start.y) < 4) {
      this.clicked(clientX, clientY)
    }
  }

  wheel(deltaY: number): void {
    this.viewMoving()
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

  /** Hook: the engine is being disposed (before its looks and stage). */
  protected disposing(): void {}

  dispose(): void {
    this.stop()
    this.disposing()
    this.looks?.dispose()
    this.looks = null
    this.stage?.dispose()
    this.stage = null
  }
}
