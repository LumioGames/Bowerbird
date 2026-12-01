/**
 * The viewer's render loop: orbit camera, animation time, panel offset, channel passes, captures.
 * React owns the controls and hands the whole view state over; per-frame overlays (size lines, view cube)
 * are updated through `onFrame` without going through React.
 *
 * What is posed (ADR-085, ADR-089): the rest pose (`clip` −1), a clip, or a transition from the clip to another
 * (`blend`). Each has a timeline — a clip its length, a transition lead + fade + tail — that play, seek and frame
 * steps share. The camera looks at the volume the timeline sweeps; the size box follows the frame on screen.
 */
import * as THREE from 'three'
import type { RenderHub } from '../three/hub'
import type { ModelStage, Region, StagePass } from '../three/stage'
import { Orbit } from '../three/orbit'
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

export interface FrameInfo { cam: THREE.Camera; W: number; H: number; pw: number; stage: ModelStage }

export interface EngineOptions {
  compact: boolean
  pixelRatio: () => number
  onFrame?(f: FrameInfo): void
  onTime?(t: number, playing: boolean): void
  /** The turntable stopped by a drag (the tool bar button follows). */
  onTurnChange?(on: boolean): void
  /** Drawing threw (a LookDev that broke after it was built). */
  onDrawError?(e: unknown, st: ViewState): void
}

export class ViewerEngine {
  stage: ModelStage | null = null
  orbit: Orbit | null = null
  readonly persp = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
  readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  st: ViewState
  time = 0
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
  looks: StageLooks | null = null

  constructor(private hub: RenderHub, private canvas: HTMLCanvasElement, initial: ViewState, private opts: EngineOptions) {
    this.st = initial
  }

  private homeFor(f: Framed): number { return f.radius / Math.sin((this.st.fov * Math.PI) / 360) * 1.25 }

  attach(stage: ModelStage): void {
    this.stage = stage
    this.time = 0
    const f = this.volume()
    stage.focus = f
    this.orbit = new Orbit(this.homeFor(f), f.center)
    this.applyPose()
    this.applyState()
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
    const plan = this.plan()
    if (plan && this.st.blend) s.poseTransition(this.st.clip, this.st.blend.to, plan, this.time)
    else s.pose(this.st.clip, this.time)
    this.poseDirty = true
    this.dirty = true
  }

  setState(st: ViewState): void {
    const prev = this.st
    this.st = st
    const reposed = prev.clip !== st.clip || prev.blend?.to !== st.blend?.to || prev.blend?.fade !== st.blend?.fade
    if (reposed && this.stage) {
      this.time = 0
      this.applyPose()
      this.refocus()
      this.opts.onTime?.(0, st.play)
    }
    if (st.play && !prev.play && this.stage && !st.loop && this.time >= this.span() - 1e-3) { this.time = 0; this.applyPose() }
    this.applyState()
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
    this.looks?.want(this.lookIds())
    this.dirty = true
  }

  /** The LookDev presets on screen now. */
  lookIds(): string[] {
    const st = this.st
    const keys = this.opts.compact || st.mode === 'single' ? [st.ch] : st.mode === 'wipe' ? st.wipe.ch : st.strips
    return [...new Set([st.look, ...keys.map(k => lookOf(k, st.look))])]
  }

  private passes(keys: string[]): StagePass[] {
    return keys.map(k => ({ channel: channelOnly(k), look: this.looks?.get(lookOf(k, this.st.look)) ?? null }))
  }

  resize(w: number, h: number): void {
    this.W = Math.max(1, w); this.H = Math.max(1, h)
    this.dirty = true
  }

  invalidate(): void { this.dirty = true }

  camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera { return this.st.ortho ? this.ortho : this.persp }

  private place(W: number, H: number, pw: number): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    const cam = this.camera()
    this.orbit!.place(cam, W / H, this.st.fov)
    if (pw > 0.5) cam.setViewOffset(W, H, pw / 2, 0, W, H)
    else cam.clearViewOffset()
    cam.updateProjectionMatrix()
    return cam
  }

  private channels(): { list: string[]; region: Region } {
    const st = this.st
    const dpr = this.opts.pixelRatio()
    if (this.opts.compact || st.mode === 'single') return { list: [st.ch], region: { kind: 'none' } }
    if (st.mode === 'wipe') return { list: st.wipe.ch, region: { kind: 'wipe', x: st.wipe.x * this.W * dpr, y: st.wipe.y * this.H * dpr, angle: st.wipe.ang } }
    return { list: st.strips, region: { kind: 'strips' } }
  }

  private draw(): void {
    const s = this.stage
    if (!s || !this.orbit) return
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
    this.hub.draw(this.canvas, wd, hd, r => {
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.toneMappingExposure = 1
      try { s.render(r, cam, this.passes(list), region, wd, hd) } catch (e) { this.opts.onDrawError?.(e, this.st) }
    })
    this.opts.onFrame?.({ cam, W: this.W, H: this.H, pw: this.pw, stage: s })
  }

  start(): void {
    if (this.raf) return
    this.last = performance.now()
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop)
      const dt = Math.min(0.05, (now - this.last) / 1000)
      this.last = now
      let moving = false
      const s = this.stage
      const st = this.st
      if (s && st.play) {
        const span = this.span()
        if (span > 0) {
          let t = this.time + dt * st.speed
          if (t >= span) {
            if (st.loop) t %= span
            else { t = span; this.opts.onTime?.(t, false) }
          }
          this.time = t
          this.applyPose()
          this.opts.onTime?.(t, st.play && (st.loop || t < span))
          moving = true
        }
      }
      if (this.orbit && this.orbit.step(dt, st.turn && !this.orbit.drag)) moving = true
      const pwT = st.panel && !this.opts.compact ? PANEL_W : 0
      if (Math.abs(this.pw - pwT) > 0.5) { this.pw += (pwT - this.pw) * (1 - Math.exp(-dt * 12)); moving = true }
      else if (this.pw !== pwT) { this.pw = pwT; moving = true }
      if (moving || this.dirty) { this.dirty = false; this.draw() }
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop(): void { cancelAnimationFrame(this.raf); this.raf = 0 }

  /* ───────────── time ───────────── */

  setTime(t: number): void {
    this.time = Math.min(Math.max(0, t), this.span())
    this.applyPose()
    this.opts.onTime?.(this.time, false)
  }

  /** `frames` whole frames forward (negative: back), landing on the frame grid; at the ends it stays. */
  stepFrame(frames: number): void {
    const span = this.span()
    if (span > 0) this.setTime(stepFrames(this.time, frames, this.fps(), span))
  }

  /* ───────────── input ───────────── */

  pointerDown(x: number, y: number, pan: boolean): void {
    if (!this.orbit) return
    this.turnBeforeDrag = this.st.turn
    this.orbit.begin(x, y, pan)
    if (this.st.turn) this.opts.onTurnChange?.(false)
  }

  pointerMove(x: number, y: number): void {
    if (!this.orbit?.drag) return
    this.orbit.move(x, y, this.camera())
    this.dirty = true
  }

  pointerUp(): void {
    if (!this.orbit?.drag) return
    const flicked = this.orbit.end()
    if (this.turnBeforeDrag && !flicked) this.opts.onTurnChange?.(true)
  }

  wheel(deltaY: number): void { this.orbit?.zoom(deltaY); this.dirty = true }
  setView(key: string): void { this.orbit?.setView(key); this.dirty = true }
  frameAll(): void { this.orbit?.frameAll(); this.dirty = true }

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
    const cam = this.camera()
    this.orbit!.place(cam, 1, st.fov)
    cam.clearViewOffset()
    cam.updateProjectionMatrix()
    const ch = st.mode === 'single' ? channelOnly(st.ch) : 'full'
    const look = this.looks?.get(st.mode === 'single' ? lookOf(st.ch, st.look) : st.look) ?? null
    this.hub.draw(null, px, px, r => {
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.toneMappingExposure = 1
      s.render(r, cam, [{ channel: ch, look, transparent }], { kind: 'none' }, px, px)
    })
    const out = this.hub.snapshot(px, px)
    s.setDisplay(keep)
    this.dirty = true
    return out
  }

  dispose(): void {
    this.stop()
    this.looks?.dispose()
    this.looks = null
    this.stage?.dispose()
    this.stage = null
  }
}
