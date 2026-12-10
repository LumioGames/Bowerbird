/**
 * The scene around a loaded model, shared by the viewer, thumbnails, the grid turntable and the compare views:
 * ground, grid, bounding box, skeleton, animation, and the passes (single, wipe, slanted strips) drawn with the
 * same camera.
 *
 * Lighting, shading, post and background come from a LookDev (ADR-075): a full-render pass draws the model with
 * one off screen, runs its post, and puts the picture in its region of the screen. Material and inspection
 * channels still draw straight to the screen. Size helpers, grid and skeleton go on top, after the post.
 *
 * Poses (ADR-085, ADR-089): the rest pose (the file's own node transforms), a clip at a time, or two clips mixed.
 * The clips are the file's own and any added from animation assets (ADR-088). `shown` is the bounding box of the
 * pose on screen — the size box draws it — and `clipBounds` the box a whole clip sweeps, for framing.
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { parseChannel } from '../lib/channels'
import { ChannelMaterials, patchMaterial, U, ALL_VISIBLE, type Visibility } from './materials'
import type { LoadedModel } from './load'
import type { LoadedSceneItem } from './scene-load'
import { poseMember } from './scene-pose'
import type { ModelAnalysis } from './analyze'
import type { AssetInfo, LookdevScene, StageLike } from '../lookdev/runtime'
import { framed, posedBounds, PLAYING_BUDGET, type Framed } from './bounds'
import { describeClip, transitionAt, transitionPlan, type ClipEntry, type ClipSource, type Transition } from '../anim/clips'

export interface StageDisplay {
  ground: boolean
  grid: boolean
  box: boolean
  skeleton: boolean
}

export const DEFAULT_DISPLAY: StageDisplay = { ground: true, grid: false, box: false, skeleton: false }

export type Region =
  | { kind: 'none' }
  | { kind: 'wipe'; x: number; y: number; angle: number }
  | { kind: 'strips' }

/**
 * One pass: a channel key and the LookDev that draws it — the full render with it, or for material and inspection
 * channels only its background (null: not ready, left empty).
 */
export interface StagePass { channel: string; look: LookdevScene | null; /** No background (出图 with a transparent background, thumbnails). */ transparent?: boolean }

function niceStep(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const m = v / p
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p
}

/** Puts a LookDev's finished picture on screen in the current region (premultiplied alpha, no conversion; nearest-neighbor when `bbNearest != 0`). */
function compositeMaterial(): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, bbNearest: { value: 0 }, bbSrcRes: { value: new THREE.Vector2(1, 1) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D tSrc;
uniform int bbNearest;
uniform vec2 bbSrcRes;
varying vec2 vUv;
void main() {
  if (bbNearest != 0) {
    ivec2 sz = max(ivec2(bbSrcRes), ivec2(1));
    ivec2 tc = clamp(ivec2(floor(vUv * vec2(sz))), ivec2(0), sz - 1);
    gl_FragColor = texelFetch(tSrc, tc, 0);
  } else {
    gl_FragColor = texture2D(tSrc, vUv);
  }
}`,
    depthTest: false, depthWrite: false, transparent: true, premultipliedAlpha: true, blending: THREE.NormalBlending, toneMapped: false
  })
  return patchMaterial(m, 'region') as THREE.ShaderMaterial
}

export class ModelStage implements StageLike {
  readonly scene = new THREE.Scene()
  readonly root: THREE.Object3D
  readonly mats: ChannelMaterials
  readonly ground: THREE.Mesh
  readonly grid: THREE.GridHelper
  readonly box: THREE.Box3Helper
  readonly skeleton: THREE.SkeletonHelper | null = null
  private joints: THREE.Points | null = null
  private mixer: THREE.AnimationMixer | null = null
  private actions: THREE.AnimationAction[] = []
  private active: number[] = []
  /** Every clip that can be played on this model: the file's own first, then the ones added. */
  readonly entries: ClipEntry[] = []
  /** Bounds of the pose on screen (the rest pose until a clip is applied); refreshed by `refreshBounds`. */
  readonly shown = new THREE.Box3()
  /**
   * What the camera frames: the rest pose's box, or the volume of the clip on the timeline. The LookDev aims its sun
   * and sizes its shadow by it, so a clip that carries the model away keeps its shadow (lookdev/runtime.ts).
   */
  focus: { center: THREE.Vector3; radius: number }
  private sweeps = new Map<string, Framed>()
  /** The one transition volume kept (dragging the fade slider asks for a new one at every step). */
  private blendSweep: { key: string; framed: Framed } | null = null
  private display: StageDisplay = { ...DEFAULT_DISPLAY }
  private quad = new FullScreenQuad()
  private composite = compositeMaterial()
  private depthOnly = patchMaterial(new THREE.MeshBasicMaterial({ colorWrite: false })) as THREE.MeshBasicMaterial
  private sceneItems: LoadedSceneItem[] = []
  private transformHelper: THREE.Object3D | null = null
  private transformVisible = false
  vis: Visibility = ALL_VISIBLE

  constructor(readonly model: LoadedModel, readonly info: ModelAnalysis, sceneItems: LoadedSceneItem[] = []) {
    this.sceneItems = sceneItems
    this.root = model.root
    this.scene.add(this.root)
    this.mats = new ChannelMaterials(this.root)
    this.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true } })
    const { bounds, center, radius } = info

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 24, radius * 24),
      patchMaterial(new THREE.ShadowMaterial({ opacity: 0.34, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }))
    )
    this.ground.rotation.x = -Math.PI / 2
    this.ground.position.set(center.x, bounds.min.y, center.z)
    this.ground.receiveShadow = true
    this.scene.add(this.ground)

    const cell = niceStep(radius / 8)
    this.grid = new THREE.GridHelper(cell * 40, 40, 0x9aa0aa, 0x9aa0aa)
    const gm = this.grid.material as THREE.LineBasicMaterial
    gm.transparent = true; gm.opacity = 0.25; gm.toneMapped = false
    patchMaterial(gm)
    this.grid.position.set(center.x, bounds.min.y + radius * 0.0005, center.z)
    this.scene.add(this.grid)

    this.shown.copy(bounds)
    this.focus = { center, radius }
    this.box = new THREE.Box3Helper(this.shown, new THREE.Color(0x8db4ff))
    patchMaterial(this.box.material as THREE.Material)
    ;(this.box.material as THREE.LineBasicMaterial).toneMapped = false
    this.scene.add(this.box)

    if (info.bones > 0) {
      const sk = new THREE.SkeletonHelper(this.root)
      const sm = sk.material as THREE.LineBasicMaterial
      sm.color = new THREE.Color(0xffd166); sm.depthTest = false; sm.transparent = true; sm.toneMapped = false
      sm.vertexColors = false
      patchMaterial(sm)
      sk.renderOrder = 9
      this.skeleton = sk
      this.scene.add(sk)
      const pts = new THREE.Points(sk.geometry, patchMaterial(new THREE.PointsMaterial({ color: 0xffd166, size: 7, sizeAttenuation: false, depthTest: false, transparent: true, toneMapped: false })))
      pts.renderOrder = 9
      this.joints = pts
      this.scene.add(pts)
    }

    this.addClips(model.animations, null, model.frameRate)
  }

  /**
   * More clips for this model: its own at construction, later the clips of animation assets that point at it
   * (`source`). They are bound to this model's nodes by name; a track naming a node it does not have does nothing.
   */
  addClips(clips: THREE.AnimationClip[], source: ClipSource | null, frameRate: number | null = null): void {
    if (!clips.length) return
    this.mixer ??= new THREE.AnimationMixer(this.root)
    for (const c of clips) {
      this.entries.push(describeClip(c, this.root, source, frameRate))
      this.actions.push(this.mixer.clipAction(c))
    }
  }

  get clips(): THREE.AnimationClip[] { return this.entries.map(e => e.clip) }
  /** Some member of a `*.scene.json` is animated at some moment: its own `clip`, or an action track. */
  get hasSceneClips(): boolean { return this.sceneItems.some(it => it.clips.size > 0) }
  get meshes() { return this.mats.meshes }
  originalsOf(m: THREE.Mesh): THREE.Material[] { return this.mats.originalsOf(m) }
  assetOf(m: THREE.Mesh): AssetInfo | null { return (m.userData?.bbAsset as AssetInfo | undefined) ?? null }
  vertexColors(): void { this.mats.firstVertexColors() }

  /** Attach or detach a TransformControls helper rendered in the overlay pass (never inside LookDev/G-buffer). */
  setTransformHelper(obj: THREE.Object3D | null, visible = false): void {
    if (this.transformHelper && this.transformHelper !== obj) this.scene.remove(this.transformHelper)
    this.transformHelper = obj
    this.transformVisible = !!obj && visible
    if (obj && obj.parent !== this.scene) this.scene.add(obj)
    if (obj) obj.visible = false
  }

  /**
   * Pose every member of a `*.scene.json` that has its own `clip` at the shared clock `time` (seconds, looping per
   * member) — the version 1 meaning, and what the timeline gives such a member (scene-pose.ts). Members posed only
   * by an action track are left as they are.
   */
  poseScene(time: number): void {
    for (const it of this.sceneItems) {
      if (it.item.clip === undefined || !it.mixer) continue
      poseMember(it, { clip: it.item.clip, clipFile: it.item.clipFile ?? null, time, loop: true, inPlace: false })
    }
  }

  setDisplay(d: Partial<StageDisplay>): void { this.display = { ...this.display, ...d } }
  getDisplay(): StageDisplay { return this.display }

  /** Which actions take part in the pose; the others stop, which gives their nodes the rest transforms back. */
  private use(list: number[]): void {
    const want = list.filter(i => this.actions[i])
    if (want.length === this.active.length && want.every((i, k) => i === this.active[k])) return
    for (const i of this.active) if (!want.includes(i)) this.actions[i]!.stop()
    for (const i of want) if (!this.active.includes(i)) { const a = this.actions[i]!; a.reset(); a.play(); a.paused = true }
    this.active = want
  }

  /** Clip `clip` at `t` seconds; −1 (or a clip that does not exist) is the rest pose. */
  pose(clip: number, t: number): void {
    if (!this.mixer) return
    this.use(clip >= 0 ? [clip] : [])
    const a = clip >= 0 ? this.actions[clip] : undefined
    if (a) { a.setEffectiveWeight(1); a.time = Math.min(Math.max(0, t), a.getClip().duration) }
    this.mixer.update(0)
  }

  /** Clip `a` at `timeA` mixed with clip `b` at `timeB`: `weightB` of b, the rest of a (ADR-089「过渡预览」). */
  poseBlend(a: number, timeA: number, b: number, timeB: number, weightB: number): void {
    if (!this.mixer) return
    if (a === b || !this.actions[a] || !this.actions[b]) { this.pose(this.actions[a] ? a : b, this.actions[a] ? timeA : timeB); return }
    this.use([a, b])
    const w = Math.min(1, Math.max(0, weightB))
    const A = this.actions[a]!, B = this.actions[b]!
    A.setEffectiveWeight(1 - w); A.time = Math.min(Math.max(0, timeA), A.getClip().duration)
    B.setEffectiveWeight(w); B.time = Math.min(Math.max(0, timeB), B.getClip().duration)
    this.mixer.update(0)
  }

  /** The transition「a → b」at `tau` seconds of its own timeline (anim/clips.ts `transitionPlan`). */
  poseTransition(a: number, b: number, plan: Transition, tau: number): void {
    const A = this.entries[a], B = this.entries[b]
    if (!A || !B) return
    const at = transitionAt(plan, A.duration, tau)
    this.poseBlend(a, at.timeA, b, at.timeB, at.weightB)
  }

  /** Bounds of the pose the scene has now. `moving`: an estimate from at most 20 000 vertices a mesh. */
  bounds(moving = false): THREE.Box3 {
    const b = posedBounds(this.root, moving ? PLAYING_BUDGET : Infinity)
    return b.isEmpty() ? this.info.bounds.clone() : b
  }

  /** Measure the pose on screen into `shown` (the size box and its numbers). */
  refreshBounds(moving = false): void { this.shown.copy(this.bounds(moving)) }

  /** What to frame for the rest pose: the model's own box. */
  get rest(): Framed { return { bounds: this.info.bounds, center: this.info.center, radius: this.info.radius, size: this.info.size } }

  /**
   * The box a whole clip sweeps (every 0.1 s, at most 48 poses), for framing: wherever the clip carries the model,
   * it stays in the picture. The pose is left as `restore` says.
   */
  clipBounds(clip: number, restore: () => void): Framed {
    const e = this.entries[clip]
    if (!e) return this.rest
    const key = `c${clip}`
    let hit = this.sweeps.get(key)
    if (!hit) {
      const steps = Math.min(47, Math.max(1, Math.ceil(e.duration / 0.1)))
      const box = new THREE.Box3()
      for (let i = 0; i <= steps; i++) { this.pose(clip, (i / steps) * e.duration); box.union(posedBounds(this.root, PLAYING_BUDGET)) }
      hit = framed(box.isEmpty() ? this.info.bounds : box)
      this.sweeps.set(key, hit)
      restore()
    }
    return hit
  }

  /** The box the transition「a → b」sweeps. */
  transitionBounds(a: number, b: number, fade: number, restore: () => void): Framed {
    const A = this.entries[a], B = this.entries[b]
    if (!A || !B) return this.rest
    const key = `${a}:${b}:${fade.toFixed(3)}`
    if (this.blendSweep?.key !== key) {
      const plan = transitionPlan(A.duration, B.duration, fade)
      const steps = Math.min(47, Math.max(1, Math.ceil(plan.length / 0.1)))
      const box = new THREE.Box3()
      for (let i = 0; i <= steps; i++) { this.poseTransition(a, b, plan, (i / steps) * plan.length); box.union(posedBounds(this.root, PLAYING_BUDGET)) }
      this.blendSweep = { key, framed: framed(box.isEmpty() ? this.info.bounds : box) }
      restore()
    }
    return this.blendSweep.framed
  }

  private helpers(on: boolean): void {
    const d = this.display
    this.grid.visible = on && d.grid
    this.box.visible = on && d.box
    if (this.skeleton) this.skeleton.visible = on && d.skeleton
    if (this.joints) this.joints.visible = on && d.skeleton
    if (this.transformHelper) this.transformHelper.visible = on && this.transformVisible
  }

  /**
   * A full render with a LookDev: off screen with its post, then into this pass's region. `backgroundOnly` draws just
   * its background (with the post), behind a material or inspection channel.
   */
  private lookPass(r: THREE.WebGLRenderer, cam: THREE.Camera, look: LookdevScene, w: number, h: number, transparent: boolean, backgroundOnly = false, time = 0): void {
    this.mats.apply('full', this.vis)
    this.helpers(false)
    this.ground.visible = this.display.ground && look.hasShadow
    this.scene.background = null
    look.activate(true)
    let res: { tex: THREE.Texture; nearest: boolean; width: number; height: number }
    try { res = look.render(r, cam, w, h, transparent, backgroundOnly, time) } finally { look.activate(false) }
    r.setRenderTarget(null)
    r.autoClear = false
    if (!transparent) look.drawScreenBackground(r, cam, w, h, time)
    this.composite.uniforms.tSrc!.value = res.tex
    this.composite.uniforms.bbNearest!.value = res.nearest ? 1 : 0
    this.composite.uniforms.bbSrcRes!.value.set(res.width, res.height)
    this.quad.material = this.composite
    this.quad.render(r)
  }

  /** Material and inspection channels: the model's own materials (or overrides) straight to the screen. */
  private directPass(r: THREE.WebGLRenderer, cam: THREE.Camera, ch: string): void {
    this.mats.apply(ch, this.vis)
    this.helpers(false)
    this.ground.visible = false
    this.scene.background = null
    this.scene.environment = null
    r.render(this.scene, cam)
  }

  /** The model's depth only (for what is drawn on top: the wireframe overlay, the helpers). */
  private depthPass(r: THREE.WebGLRenderer, cam: THREE.Camera): void {
    this.mats.apply('full', this.vis)
    this.helpers(false)
    this.ground.visible = false
    this.scene.overrideMaterial = this.depthOnly
    r.clearDepth()
    r.render(this.scene, cam)
    this.scene.overrideMaterial = null
  }

  private pass(r: THREE.WebGLRenderer, cam: THREE.Camera, p: StagePass, w: number, h: number, time = 0): void {
    const base = parseChannel(p.channel).base
    if (base === 'full' || base === 'wireover') {
      if (p.look) this.lookPass(r, cam, p.look, w, h, !!p.transparent, false, time)
      if (base === 'wireover') {
        this.depthPass(r, cam)
        this.mats.applyWireOverlay(this.vis)
        this.ground.visible = false
        r.render(this.scene, cam)
      }
    } else {
      // the same background as the full render, so switching channels changes only the model
      if (p.look?.hasBackground && !p.transparent) this.lookPass(r, cam, p.look, w, h, false, true, time)
      this.directPass(r, cam, p.channel)
    }
  }

  /**
   * Draw the passes into the current viewport (`w × h` device pixels): one, a wipe (two) or slanted strips (two to
   * four). All share the camera; each keeps only its region of the screen. Helpers go on top of all of them.
   */
  render(r: THREE.WebGLRenderer, cam: THREE.Camera, passes: StagePass[], region: Region, w: number, h: number, time = 0): void {
    U.bbRes.value.set(w, h)
    r.setClearColor(0x000000, 0)
    r.clear(true, true, true)
    r.autoClear = false
    const split = region.kind !== 'none' && passes.length >= 2
    U.bbRegMode.value = split ? (region.kind === 'wipe' ? 1 : 2) : 0
    if (split && region.kind === 'wipe') {
      U.bbWipeP.value.set(region.x, region.y)
      U.bbWipeN.value.set(Math.cos(region.angle), Math.sin(region.angle))
    }
    U.bbStripN.value = passes.length
    const list = split ? passes : passes.slice(0, 1)
    list.forEach((p, i) => { U.bbRegIdx.value = i; this.pass(r, cam, p, w, h, time) })
    U.bbRegMode.value = 0
    const d = this.display
    const hasTransform = !!this.transformHelper && this.transformVisible
    if (d.grid || d.box || d.skeleton || hasTransform) {
      this.depthPass(r, cam)
      this.mats.restore()
      const vis = this.root.visible
      this.root.visible = false
      this.ground.visible = false
      this.helpers(true)
      r.render(this.scene, cam)
      this.root.visible = vis
      this.helpers(false)
    }
    r.autoClear = true
    this.mats.restore()
  }

  dispose(): void {
    this.mixer?.stopAllAction()
    this.active = []
    if (this.transformHelper) { this.scene.remove(this.transformHelper); this.transformHelper = null }
    this.mats.dispose()
    this.model.dispose()
    this.quad.dispose()
    this.composite.dispose()
    this.depthOnly.dispose()
    this.ground.geometry.dispose(); (this.ground.material as THREE.Material).dispose()
    this.grid.geometry.dispose(); (this.grid.material as THREE.Material).dispose()
    this.box.geometry.dispose(); (this.box.material as THREE.Material).dispose()
    this.skeleton?.dispose()
    ;(this.joints?.material as THREE.Material | undefined)?.dispose()
  }
}
