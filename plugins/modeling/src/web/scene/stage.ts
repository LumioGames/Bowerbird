/**
 * The 3D view of a `BuiltModel` (V1): drawn with the page's one WebGL renderer (three-kit's `RenderHub`) and copied
 * into the caller's canvas (an `HTMLCanvasElement` or an `OffscreenCanvas`, through its 2D context), redrawn once a
 * frame after anything changes.
 *
 * - `preview` is three-kit's stage with the library's preview look (a LookDev), as the model viewer and thumbnails draw
 *   it; the look is built again for every model (it binds the meshes it shades), and until it is ready the last
 *   preview picture stays (or, before the first one, `solid` stands in). The look's background is made for a
 *   perspective camera, so the orthographic views (front, side, back, top) leave it out and stand on `BACKGROUND`, as
 *   `solid` and `wire` do; the model is lit by the look all the same.
 * - `solid`, `wire` and `id` draw this plugin's own copy of the holders: grey under one light that follows the camera;
 *   the edges, seen through; flat part colours into a target without multisampling, copied to the screen texel by
 *   texel, so every pixel is a part's colour or transparent.
 * - A highlight (a part, and some of its faces) is drawn over any of them, against the parts' depth.
 *
 * Nothing here knows about the sandbox or React. Sizes and pick coordinates are canvas pixels (the caller multiplies by
 * the device pixel ratio).
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { canvasToBlob } from '@bowerbird/three-kit/web/three/hub'
import { ModelStage as KitStage } from '@bowerbird/three-kit/web/three/stage'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import type { LoadedModel } from '@bowerbird/three-kit/web/three/load'
import type { Framed } from '@bowerbird/three-kit/web/three/bounds'
import { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import { lookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import { buildScene, LAYER_OVERLAY, LAYER_SURFACE, LAYER_WIRE, partsBounds, partsIn, textureKeys, TextureCache, type BuiltScene, type PartEntry } from './build'
import { facesGeometry } from './geometry'
import { frameOf, orthoCamera, perspCamera, zoomedScale, type Orbit, type OrthoKey, type ViewKey } from './framing'
import { idColorsFor } from './palette'
import { EDGE_RADIUS, Picker, type EdgeHit, type PickHit } from './pick'
import type { ModelStage, Shading } from './types'

/** The background of `solid` and `wire`, of `preview` on the orthographic views (and of the sheet). */
export const BACKGROUND = '#2a2c31'
const HIGHLIGHT = '#ffa31a'
const HIGHLIGHT_FACES = '#ffd34d'

export type TargetCanvas = HTMLCanvasElement | OffscreenCanvas
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const NO_MATERIALS: ReadonlySet<string> = new Set()

/** A part-ID colour as a material that writes `#rrggbb` to the pixel unchanged (no colour management, no tone mapping). */
function idMaterial(hex: string): THREE.ShaderMaterial {
  const n = parseInt(hex.slice(1), 16)
  return new THREE.ShaderMaterial({
    uniforms: { bbId: { value: new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255) } },
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 bbId; void main() { gl_FragColor = vec4(bbId, 1.0); }',
    side: THREE.DoubleSide,
    toneMapped: false
  })
}

/** Copies a target texel for texel onto the screen (the viewport starts at 0, 0, as the hub sets it). */
function blitMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tSrc; void main() { gl_FragColor = texelFetch(tSrc, ivec2(gl_FragCoord.xy), 0); }',
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  })
}

export interface ViewportOptions {
  /** The shell, bound to the library the model is in (look/shellFor). */
  shell: ShellApi
  /** The preview look's id; a rejection leaves `preview` drawn as `solid` (and `ready` throws it). */
  lookId: Promise<string>
  /** Redraw by itself once a frame after a change (the interactive stage); off: only `flush` draws. */
  live: boolean
  /** The source's path in the library, handed to the look (no path: the library root). */
  path?: string
}

interface Overlay { part: string; objects: THREE.Object3D[]; own: THREE.BufferGeometry[] }

export class Viewport implements ModelStage {
  private built: BuiltScene | null = null
  /** three-kit's stage and the look, for `built`. */
  private kit: { stage: KitStage; look: LookdevScene } | null = null
  private lookJob: Promise<void> | null = null
  private lookError: unknown = null
  private shading: Shading = 'preview'
  private given: Readonly<Record<string, string>> | null = null
  private colors: Record<string, string> | null = null
  private idMats = new Map<string, THREE.ShaderMaterial>()
  private shown: ReadonlySet<string> | null = null
  private highlight: { part?: string; faces?: readonly number[] } | null = null
  private overlay: Overlay | null = null
  private key: ViewKey = 'persp'
  private orbit: Orbit | null = null
  /** A camera set from outside until the next `view` (the sheet's shared scale). */
  private fixed: THREE.Camera | null = null
  /** What is framed instead of the whole model (`only`). */
  private focus: Framed | null = null
  private w = 1
  private h = 1
  private readonly scene = new THREE.Scene()
  private readonly ambient = new THREE.AmbientLight(0xffffff, 0.9)
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.4)
  private readonly depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false })
  private readonly tint = new THREE.MeshBasicMaterial({ color: new THREE.Color(HIGHLIGHT), transparent: true, opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, side: THREE.DoubleSide, toneMapped: false })
  private readonly outline = new THREE.LineBasicMaterial({ color: new THREE.Color(HIGHLIGHT), transparent: true, opacity: 0.95, depthTest: false, toneMapped: false })
  private readonly faceTint = new THREE.MeshBasicMaterial({ color: new THREE.Color(HIGHLIGHT_FACES), transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide, toneMapped: false })
  private readonly blit = blitMaterial()
  private readonly quad = new FullScreenQuad()
  private idTarget: THREE.WebGLRenderTarget | null = null
  private readonly textures = new TextureCache()
  private dirty = false
  private scheduled: (() => void) | null = null
  /** The canvas holds a preview picture of this size (kept while the next look is built). */
  private previewShown: string | null = null
  private disposed = false

  constructor(private readonly canvas: TargetCanvas, private readonly hub: RenderHub, private readonly opts: ViewportOptions) {
    this.ambient.layers.enableAll()
    this.sun.layers.enableAll()
    this.sun.target.layers.enableAll()
    this.scene.add(this.ambient, this.sun, this.sun.target)
    // a look's id that cannot be had is seen by `ready`; the stage itself draws on
    opts.lookId.catch(() => {})
  }

  /* ───────────── state ───────────── */

  setModel(model: BuiltModel | null): void {
    if (this.disposed) return
    this.dropModel()
    if (model) {
      const built = buildScene(model, { textures: this.textures })
      this.textures.sweep(textureKeys(model))
      this.built = built
      this.scene.add(built.root)
      this.rebuildOverlay()
      if (this.shading === 'preview') this.startLook()
    } else {
      this.textures.sweep(new Set())
    }
    this.invalidate()
  }

  setShading(mode: Shading, idColors?: Readonly<Record<string, string>>): void {
    this.shading = mode
    this.given = idColors ?? null
    this.colors = null
    if (mode === 'preview') this.startLook()
    this.invalidate()
  }

  setVisible(paths: ReadonlySet<string> | null): void {
    this.shown = paths ? new Set(paths) : null
    this.invalidate()
  }

  setHighlight(sel: { part?: string; faces?: readonly number[] } | null): void {
    this.highlight = sel ? { ...(sel.part !== undefined ? { part: sel.part } : {}), ...(sel.faces ? { faces: [...sel.faces] } : {}) } : null
    this.rebuildOverlay()
    this.invalidate()
  }

  /** `orbit` on an orthographic view: only its distance counts, as a zoom (`zoomedScale`). */
  view(key: ViewKey, orbit?: { yaw: number; pitch: number; distance: number }): void {
    this.key = key
    this.orbit = orbit ? { yaw: orbit.yaw, pitch: orbit.pitch, distance: orbit.distance } : null
    this.fixed = null
    this.invalidate()
  }

  resize(width: number, height: number): void {
    this.w = Math.max(1, Math.round(Number.isFinite(width) ? width : 1))
    this.h = Math.max(1, Math.round(Number.isFinite(height) ? height : 1))
    this.invalidate()
  }

  pick(x: number, y: number): PickHit | null { return this.picker()?.pick(x, y) ?? null }

  pickEdge(x: number, y: number, radius = EDGE_RADIUS): EdgeHit | null { return this.picker()?.pickEdge(x, y, radius) ?? null }

  async toPng(): Promise<Blob> {
    await this.ready().catch(() => {})
    this.flush(true)
    return encodePng(this.canvas)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.scheduled?.()
    this.scheduled = null
    this.dropModel()
    this.textures.dispose()
    for (const m of this.idMats.values()) m.dispose()
    this.idMats.clear()
    this.idTarget?.dispose()
    this.quad.dispose()
    for (const m of [this.blit, this.depthOnly, this.tint, this.outline, this.faceTint]) m.dispose()
    this.scene.clear()
  }

  /* ───────────── for renders (renderView, renderSheet) ───────────── */

  /** The canvas drawn into. */
  get target(): TargetCanvas { return this.canvas }

  /** The parts shown now. */
  shownParts(): PartEntry[] { return this.built ? partsIn(this.built, this.shown) : [] }

  /** The model as built (null: none). */
  get scene3d(): BuiltScene | null { return this.built }

  /** Frame `parts` instead of the whole model (null: the model again). */
  frameOn(parts: readonly PartEntry[] | null): void {
    this.focus = parts && parts.length ? frameOf(partsBounds(parts)) : null
    this.invalidate()
  }

  /** What is framed now. */
  framing(): Framed { return this.focus ?? this.built?.frame ?? frameOf(null) }

  /** Draw through `camera` (until the next `view`); `key` says which view it is (the ground shows in `persp` only). */
  useCamera(camera: THREE.Camera, key: ViewKey): void {
    this.fixed = camera
    this.key = key
    this.invalidate()
  }

  /** The camera of the next picture. */
  camera(): THREE.Camera {
    if (this.fixed) return this.fixed
    const f = this.framing()
    if (this.key === 'persp') return perspCamera(f, this.w, this.h, this.orbit)
    const key = this.key as OrthoKey
    return orthoCamera(f, key, this.w, this.h, zoomedScale(f, key, this.w, this.h, this.orbit))
  }

  /** Pixels per metre of the current orthographic view (null in perspective). */
  scale(): number | null {
    const cam = this.camera() as THREE.OrthographicCamera
    return cam.isOrthographicCamera ? this.h / ((cam.top - cam.bottom) / cam.zoom) : null
  }

  /** The look's errors after its first draw (a post step that did not compile), as three-kit's renders check them. */
  checkPost(): Error | null { return this.kit?.look.checkPost(this.hub.renderer) ?? null }

  /** Wait until the images are on their materials and, for `preview`, the look is built; throws the look's error. */
  async ready(): Promise<void> {
    for (;;) {
      const built = this.built
      if (!built) return
      await built.textures
      if (built !== this.built) continue
      if (this.shading !== 'preview') return
      this.startLook()
      if (this.lookJob) { await this.lookJob; continue }
      if (this.lookError) throw this.lookError
      return
    }
  }

  /** Draw now (when something changed, or always with `force`). */
  flush(force = false): void {
    if (force || this.dirty) this.draw()
  }

  /* ───────────── the look ───────────── */

  private startLook(): void {
    const built = this.built
    if (!built || this.kit || this.lookJob || this.lookError || this.disposed) return
    const job = (async () => {
      await built.textures
      const id = await this.opts.lookId
      if (built !== this.built || this.disposed) return
      const loaded: LoadedModel = {
        kind: 'gltf', root: built.kitRoot, animations: [], missing: [], textures: [], fromPhong: false,
        textureSlot: new Map(), frameRate: null, skeletonOnly: false, dispose() {}
      }
      const stage = new KitStage(loaded, analyze(loaded))
      stage.setDisplay({ ground: true, grid: false, box: false, skeleton: false })
      let look: LookdevScene
      try {
        const resolved = await lookdevStore.get(this.opts.shell, id)
        if (built !== this.built || this.disposed) { stage.dispose(); return }
        look = await LookdevScene.create(this.hub, stage, resolved, { name: built.model.name, path: this.opts.path ?? '', tags: [] }, this.opts.shell.lookdevContributions?.() ?? [])
      } catch (e) {
        stage.dispose()
        throw e
      }
      if (built !== this.built || this.disposed) { look.dispose(); stage.dispose(); return }
      this.kit = { stage, look }
    })()
    this.lookJob = job.then(
      () => { this.lookJob = null },
      e => { this.lookJob = null; if (built === this.built) this.lookError = e }
    ).then(() => {
      // a model set while this one was being built: build for that one now
      if (this.built && this.built !== built && this.shading === 'preview') this.startLook()
      this.invalidate()
    })
  }

  private dropModel(): void {
    if (this.kit) { this.kit.look.dispose(); this.kit.stage.dispose(); this.kit = null }
    this.lookError = null
    this.clearOverlay()
    if (this.built) { this.scene.remove(this.built.root); this.built.dispose(); this.built = null }
    this.colors = null
    this.focus = null
  }

  /* ───────────── highlight ───────────── */

  private clearOverlay(): void {
    if (!this.overlay) return
    for (const o of this.overlay.objects) o.removeFromParent()
    for (const g of this.overlay.own) g.dispose()
    this.overlay = null
  }

  private rebuildOverlay(): void {
    this.clearOverlay()
    const sel = this.highlight
    const part = sel?.part !== undefined ? this.built?.byPath.get(sel.part) : undefined
    if (!part) return
    const objects: THREE.Object3D[] = [new THREE.Mesh(part.geometry, this.tint), new THREE.LineSegments(part.lines.geometry, this.outline)]
    const own: THREE.BufferGeometry[] = []
    if (sel?.faces?.length) {
      const g = facesGeometry(part.mesh, sel.faces)
      own.push(g)
      objects.push(new THREE.Mesh(g, this.faceTint))
    }
    objects.forEach((o, i) => { o.layers.set(LAYER_OVERLAY); o.renderOrder = i; part.holder.add(o) })
    this.overlay = { part: part.path, objects, own }
  }

  /* ───────────── drawing ───────────── */

  private invalidate(): void {
    if (this.disposed) return
    if (!this.opts.live) { this.dirty = true; return }
    if (this.dirty) return
    this.dirty = true
    const run = () => { this.scheduled = null; if (this.dirty) this.draw() }
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(run)
      this.scheduled = () => cancelAnimationFrame(id)
    } else {
      const id = setTimeout(run, 16)
      this.scheduled = () => clearTimeout(id)
    }
  }

  private picker(): Picker | null {
    if (!this.built) return null
    return new Picker(this.shownParts(), this.camera(), this.w, this.h, { radius: this.framing().radius, seeThrough: this.shading === 'wire' })
  }

  private idColors(): Record<string, string> {
    return (this.colors ??= idColorsFor(this.built?.parts.map(p => p.path) ?? [], this.given))
  }

  private idMaterialFor(hex: string): THREE.ShaderMaterial {
    let m = this.idMats.get(hex)
    if (!m) { m = idMaterial(hex); this.idMats.set(hex, m) }
    return m
  }

  private draw(): void {
    this.dirty = false
    this.scheduled?.()
    this.scheduled = null
    if (this.disposed) return
    const w = this.w, h = this.h
    const built = this.built
    if (!built) { this.present(null, w, h); this.previewShown = null; return }
    let mode: Shading = this.shading
    if (mode === 'preview' && !this.kit) {
      // the look is being built: keep the last preview picture; draw solid when there is none (or the look failed)
      if (!this.lookError && this.previewShown === `${w}x${h}`) return
      mode = 'solid'
    }
    const cam = this.camera()
    this.hub.draw(null, w, h, r => this.render(r, built, cam, mode, w, h))
    // the look drew no background on an orthographic view: it stands on the solid view's ground
    this.present(this.hub.canvas, w, h, mode === 'preview' && this.key !== 'persp' ? BACKGROUND : null)
    this.previewShown = mode === 'preview' ? `${w}x${h}` : null
  }

  private render(r: THREE.WebGLRenderer, built: BuiltScene, cam: THREE.Camera, mode: Shading, w: number, h: number): void {
    const shown = new Set(this.shownParts().map(p => p.path))
    for (const p of built.parts) { const on = shown.has(p.path); p.object.visible = on; p.lines.visible = on }
    if (this.overlay) for (const o of this.overlay.objects) o.visible = shown.has(this.overlay.part)
    try {
      if (mode === 'preview' && this.kit) {
        const { stage, look } = this.kit
        stage.vis = { hiddenMeshes: new Set(built.parts.filter(p => !shown.has(p.path)).map(p => p.kitObject.uuid)), hiddenMaterials: NO_MATERIALS, solo: null }
        const persp = this.key === 'persp'
        stage.setDisplay({ ground: persp })
        cam.layers.set(0)
        r.toneMapping = THREE.ACESFilmicToneMapping
        r.toneMappingExposure = 1
        // the look's background is made for a perspective camera: the orthographic views leave it out (`present`
        // puts BACKGROUND under them); the model is lit by the look either way
        stage.render(r, cam, [{ channel: 'full', look, ...(persp ? {} : { transparent: true }) }], { kind: 'none' }, w, h)
      } else {
        r.toneMapping = THREE.NoToneMapping
        r.autoClear = false
        if (mode === 'id') this.idPass(r, built, cam, w, h)
        else {
          r.setClearColor(BACKGROUND, 1)
          r.clear(true, true, true)
          if (mode === 'solid') { this.placeLight(cam); cam.layers.set(LAYER_SURFACE) } else cam.layers.set(LAYER_WIRE)
          r.render(this.scene, cam)
        }
      }
      r.autoClear = false
      if (this.overlay && shown.has(this.overlay.part)) {
        r.clearDepth()
        cam.layers.set(LAYER_SURFACE)
        this.scene.overrideMaterial = this.depthOnly
        r.render(this.scene, cam)
        this.scene.overrideMaterial = null
        cam.layers.set(LAYER_OVERLAY)
        r.render(this.scene, cam)
      }
    } finally {
      cam.layers.set(0)
      this.scene.overrideMaterial = null
      r.setRenderTarget(null)
      r.setClearColor(0x000000, 0)
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.autoClear = true
    }
  }

  /** Part colours into a target without multisampling, then texel for texel onto the screen. */
  private idPass(r: THREE.WebGLRenderer, built: BuiltScene, cam: THREE.Camera, w: number, h: number): void {
    if (!this.idTarget || this.idTarget.width !== w || this.idTarget.height !== h) {
      this.idTarget?.dispose()
      this.idTarget = new THREE.WebGLRenderTarget(w, h, { samples: 0, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
    }
    const colors = this.idColors()
    r.setRenderTarget(this.idTarget)
    r.setClearColor(0x000000, 0)
    r.clear(true, true, true)
    cam.layers.set(LAYER_SURFACE)
    for (const p of built.parts) p.object.material = this.idMaterialFor(colors[p.path] ?? '#808080')
    try {
      r.render(this.scene, cam)
    } finally {
      for (const p of built.parts) p.object.material = built.surface
      r.setRenderTarget(null)
    }
    r.clear(true, true, true)
    this.blit.uniforms.tSrc!.value = this.idTarget.texture
    this.quad.material = this.blit
    this.quad.render(r)
  }

  /** The `solid` light: a little above and left of the camera, aimed at what is framed. */
  private placeLight(cam: THREE.Camera): void {
    const f = this.framing()
    const at = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld)
    const d = at.distanceTo(f.center) || f.radius * 4
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion)
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
    this.sun.position.copy(at).addScaledVector(up, d * 0.35).addScaledVector(right, -d * 0.25)
    this.sun.target.position.copy(f.center)
    this.sun.updateMatrixWorld()
    this.sun.target.updateMatrixWorld()
  }

  /** The hub's last `w × h` picture into the caller's canvas (null: clear it), over `background` when given. */
  private present(from: HTMLCanvasElement | null, w: number, h: number, background: string | null = null): void {
    const c = this.canvas
    if (c.width !== w) c.width = w
    if (c.height !== h) c.height = h
    const ctx = c.getContext('2d') as Ctx2D | null
    if (!ctx) return
    ctx.clearRect(0, 0, w, h)
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, w, h)
    }
    if (from) ctx.drawImage(from, 0, from.height - h, w, h, 0, 0, w, h)
  }
}

/** A canvas as PNG, whichever kind it is. */
export function encodePng(canvas: TargetCanvas): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: 'image/png' })
  return canvasToBlob(canvas as HTMLCanvasElement, 'image/png')
}
