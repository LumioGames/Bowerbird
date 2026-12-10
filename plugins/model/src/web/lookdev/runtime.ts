/**
 * One LookDev on one loaded model (ADR-075): its lights in the stage's scene, a material for each of the model's
 * materials (by the shading rules), its background, and its post chain. `render` draws the model with it into an
 * off-screen image and runs the post; the stage then puts that image on screen (in its region, when split).
 * `applyValues` takes another document of the same structure (a scene's look at another moment, ADR-113) by changing
 * values only; `setShadowRegion` fixes where the suns' shadows fall so their edges hold still while things move.
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import type { LookdevContribution } from '@bowerbird/plugin-sdk/web'
import {
  BACKGROUND_FIELDS, type Background, type GlslRef, type Light, type LookdevDoc, type Params, type PointLight, type ShaderRef, type Space,
  type SpotLight, type SunLight, type Vec3
} from '../../shared/lookdev/format'
import { blenderPowerToIntensity, matches, type MatchTarget } from '../../shared/lookdev/space'
import type { RenderHub } from '../three/hub'
import { hdrEnvironment } from '../three/env'
import { patchMaterial, U } from '../three/materials'
import type { Resolved } from './catalog'
import { buildChain, parseCube, type Chain, type Encoding, type StepFiles } from './post'
import { gbufferClearMaterial, gbufferMaterial, surfaceMaterial, UNLIT_GLSL, type ShaderSource, type SurfaceMaterial } from './shading'
import { bindParams, checkEntry, shaderError, uniformValue, ShaderFileError, USER_BEGIN } from './glsl'
import { boundLightValue, changedValues, sameStructure, shadowRegionOf } from './values'

/** What the stage gives a LookDev: the model and its scene. */
export interface StageLike {
  scene: THREE.Scene
  root: THREE.Object3D
  info: { center: THREE.Vector3; radius: number }
  /** What is looked at now (a clip's volume, ADR-085); absent: `info`, the rest pose. */
  focus?: { center: THREE.Vector3; radius: number }
  meshes: Array<THREE.Mesh & { isSkinnedMesh?: boolean }>
  originalsOf(m: THREE.Mesh): THREE.Material[]
  /** Per-mesh owning asset info (for scene files so shading rules match each member model's own file/path/tags). */
  assetOf?(m: THREE.Mesh): AssetInfo | null
  /** Fill the `bbVcol` attribute with the first vertex colour set (or white) before a LookDev pass. */
  vertexColors(): void
}

export interface AssetInfo { name: string; path: string; tags: readonly string[] }

/** Result of `LookdevScene.render`: the display-encoded texture, plus composite sampling metadata from `resolution`. */
export interface LookdevRenderResult { tex: THREE.Texture; nearest: boolean; width: number; height: number }

const HIDDEN_GBUF = new THREE.MeshBasicMaterial({ visible: false })

type Parts = Array<{ plugin: string; contribution: LookdevContribution }>

interface Built {
  sm: SurfaceMaterial | null
  extra: Array<{ sm: SurfaceMaterial; side: THREE.Side }>
  /** The shading rule it was built for (-1: the default). */
  ri: number
  /** Take new values of the params it was built with (see `paramsFor`): uniforms only. */
  set(params: Params): void
}

/** A light with a three.js light of its own that can cast a shadow. */
type Caster = SunLight | PointLight | SpotLight

/** The params a material gets: its rule's alone when the rule brings another shader, else the default's with the rule's on top. */
function paramsFor(d: LookdevDoc, ri: number): Params {
  const rule = ri >= 0 ? d.shading.rules[ri]! : null
  return rule?.shader !== undefined && rule.shader !== d.shading.default.shader ? { ...(rule.params ?? {}) } : { ...d.shading.default.params, ...(rule?.params ?? {}) }
}

/** Indexes of the post steps that have a changed value. */
function changedSteps(changed: Set<string>): Set<number> {
  const out = new Set<number>()
  for (const k of changed) { const m = /^post\.steps\[(\d+)\]/.exec(k); if (m) out.add(Number(m[1])) }
  return out
}

/** Loads everything a document needs, then can draw. Throws errors that name the file, field or line. */
export class LookdevScene {
  readonly group = new THREE.Group()
  private env: THREE.Texture | null = null
  private envLight: Extract<Light, { type: 'environment' }> | null = null
  /** Suns, point and spot lights; `index` is the light's place in the document's `lights`. */
  private suns: Array<{ light: THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight; def: Caster; index: number }> = []
  private hemis: Array<{ light: THREE.HemisphereLight; index: number }> = []
  /** Where the suns' shadows fall when fixed by the caller (`setShadowRegion`). */
  private region: { center: THREE.Vector3; radius: number } | null = null
  private built = new Map<string, Built>()
  private perMesh = new Map<THREE.Mesh, Array<THREE.Material | null>>()
  private gbufBuilt = new Map<string, THREE.ShaderMaterial | null>()
  private perMeshGbuf = new Map<THREE.Mesh, Array<THREE.Material | null>>()
  private gbufClear: THREE.ShaderMaterial | null = null
  private gbufRT: THREE.WebGLRenderTarget | null = null
  private extraMeshes: THREE.Mesh[] = []
  private surfaces: SurfaceMaterial[] = []
  private chain: Chain | null = null
  private sceneRT: THREE.WebGLRenderTarget | null = null
  private bg: {
    mat: THREE.ShaderMaterial; screen: THREE.ShaderMaterial; post: boolean; usesTime: boolean
    update(cam: THREE.Camera, w: number, h: number, time?: number): void
    /** Take the values of a background of the same type and shader (bound lights read again): uniforms only. */
    set(b: Background): void
  } | null = null
  private quad = new FullScreenQuad()
  private textures = new Map<string, THREE.Texture>()
  private glsl = new Map<string, string>()
  private luts = new Map<string, THREE.Data3DTexture>()
  private camQuat = new THREE.Quaternion()
  private checked = false
  /** A sun casts a shadow (the ground is shown only then). */
  hasShadow = false

  private constructor(readonly hub: RenderHub, readonly stage: StageLike, private current: Resolved, readonly asset: AssetInfo, private parts: Parts) {
    this.group.visible = false
    this.group.name = 'lookdev:' + current.id
  }

  /** The preset drawn now: the one it was built from, or the last one `applyValues` took. */
  get resolved(): Resolved { return this.current }
  get doc(): LookdevDoc { return this.current.doc }

  /** Read the document's files and build the scene objects. */
  static async create(hub: RenderHub, stage: StageLike, resolved: Resolved, asset: AssetInfo, parts: Parts, signal?: AbortSignal): Promise<LookdevScene> {
    const s = new LookdevScene(hub, stage, resolved, asset, parts)
    try {
      await s.load(signal)
      s.build()
      s.warm()
    } catch (e) { s.dispose(); throw e }
    return s
  }

  /* ───────────── files ───────────── */

  private async load(signal?: AbortSignal): Promise<void> {
    const d = this.doc
    const jobs: Array<Promise<void>> = []
    const glslRefs: GlslRef[] = []
    const texPaths = new Set<string>()
    const addParams = (p: Params | undefined) => { for (const v of Object.values(p ?? {})) if (v && typeof v === 'object' && !Array.isArray(v) && 'texture' in v) texPaths.add(v.texture) }
    const addShader = (s: ShaderRef | undefined) => { if (s && typeof s === 'object' && 'file' in s) glslRefs.push(s) }
    addShader(d.shading.default.shader); addParams(d.shading.default.params)
    for (const r of d.shading.rules) { addShader(r.shader); addParams(r.params) }
    if ('steps' in d.post) for (const st of d.post.steps) {
      if (st.type === 'shader') { glslRefs.push(st.shader); addParams(st.params) }
      if (st.type === 'part') addParams(st.params)
      if (st.type === 'lut') jobs.push(this.resolved.fetchFile(st.file, signal).then(b => b.text()).then(t => { this.luts.set(st.file, parseCube(t, st.file)) }))
    }
    if (d.background.type === 'shader') { if ('file' in d.background.shader) glslRefs.push(d.background.shader); addParams(d.background.params) }
    for (const g of glslRefs) if (!this.glsl.has(g.file)) {
      this.glsl.set(g.file, '')
      jobs.push(this.resolved.fetchFile(g.file, signal).then(b => b.text()).then(t => { this.glsl.set(g.file, t) }))
    }
    for (const p of texPaths) jobs.push(this.resolved.fileUrl(p, signal).then(u => new THREE.TextureLoader().loadAsync(u)).then(t => { t.colorSpace = THREE.NoColorSpace; this.textures.set(p, t) }))
    const env = d.lights.find((l): l is Extract<Light, { type: 'environment' }> => l.type === 'environment' && l.enabled) ?? null
    this.envLight = env
    if (env) jobs.push(this.resolved.fileUrl(env.hdr, signal).then(u => hdrEnvironment(this.hub, u.startsWith('blob:') || env.hdr.startsWith('builtin:') ? u : `${u}#${this.resolved.epoch}`)).then(h => { this.env = h.env }))
    await Promise.all(jobs)
  }

  /* ───────────── building ───────────── */

  private color(hex: string, space: Space): THREE.Vector3 {
    const c = new THREE.Color(hex) // linear
    if (space === 'gamma') c.convertLinearToSRGB()
    return new THREE.Vector3(c.r, c.g, c.b)
  }

  /** A light value for `{ from: "<id>.<field>" }`, in three.js space; colours in the shader's space, strengths as written. */
  lightValue(from: string, space: Space): unknown {
    const v = boundLightValue(this.doc, from)
    if (v === undefined) return 0
    const [id, field] = from.split('.') as [string, string]
    const camera = this.doc.lights.find(x => x.id === id)?.follow === 'camera'
    if (field === 'direction') {
      const d = new THREE.Vector3(...(v as Vec3))
      if (camera) d.applyQuaternion(this.camQuat)
      return d.normalize()
    }
    if (field === 'position') {
      const p = new THREE.Vector3(...(v as Vec3))
      if (camera) p.sub(this.stage.info.center).applyQuaternion(this.camQuat).add(this.stage.info.center)
      return p
    }
    if (typeof v === 'string') return this.color(v, space)
    return v
  }

  private part(kind: 'shading' | 'post' | 'background', name: string): unknown {
    const cut = name.indexOf(':')
    const plugin = name.slice(0, cut), key = name.slice(cut + 1)
    return this.parts.find(p => p.plugin === plugin)?.contribution[kind]?.[key] ?? null
  }

  private source(ref: GlslRef): ShaderSource {
    return { file: ref.file, src: this.glsl.get(ref.file) ?? '', entry: ref.entry, inputs: ref.inputs, space: ref.space }
  }

  private build(): void {
    const d = this.doc, st = this.stage
    const { center, radius } = st.info
    /* lights (a sun's shadow camera is sized by `place`) */
    for (const [index, l] of d.lights.entries()) {
      if (!l.enabled || l.type === 'environment') continue
      if (l.type === 'hemisphere') {
        const h = new THREE.HemisphereLight(new THREE.Color(l.sky), new THREE.Color(l.ground), l.strength)
        this.group.add(h)
        this.hemis.push({ light: h, index })
        continue
      }
      let light: THREE.DirectionalLight | THREE.PointLight | THREE.SpotLight
      if (l.type === 'sun') {
        const s = new THREE.DirectionalLight(new THREE.Color(l.color), l.strength)
        s.target.position.copy(center)
        this.group.add(s.target)
        light = s
      } else if (l.type === 'point') {
        light = new THREE.PointLight(new THREE.Color(l.color), blenderPowerToIntensity(l.power), 0, 2)
      } else {
        light = new THREE.SpotLight(new THREE.Color(l.color), blenderPowerToIntensity(l.power), 0, ((l.angle / 2) * Math.PI) / 180, l.blend, 2)
        ;(light as THREE.SpotLight).target.position.copy(center)
        this.group.add((light as THREE.SpotLight).target)
      }
      light.castShadow = l.shadow
      if (l.shadow) {
        light.shadow.mapSize.set(l.shadowMap.size, l.shadowMap.size)
        light.shadow.bias = -0.0005
        light.shadow.normalBias = radius * 0.004
        light.shadow.radius = 3
        if (l.type === 'sun') this.hasShadow = true
      }
      this.group.add(light)
      this.suns.push({ light, def: l, index })
    }
    this.place()
    st.scene.add(this.group)
    /* materials */
    const ctx = { work: d.space, texture: (p: string) => this.textures.get(p)!, light: (f: string, s: Space) => this.lightValue(f, s) }
    for (const mesh of st.meshes) {
      const a = st.assetOf?.(mesh) ?? this.asset
      const list: Array<THREE.Material | null> = []
      for (const o of st.originalsOf(mesh)) {
        const target: MatchTarget = { file: a.name, path: a.path, tags: a.tags, material: o.name ?? '' }
        const ri = d.shading.rules.findIndex(r => matches(r.match, target))
        const rule = ri >= 0 ? d.shading.rules[ri]! : null
        const shader = rule?.shader ?? d.shading.default.shader
        const key = o.uuid + '|' + ri
        let b = this.built.get(key)
        if (!b) {
          b = this.buildFor(o, shader, paramsFor(d, ri), ctx, ri)
          this.built.set(key, b)
        }
        list.push(b.sm ? b.sm.material : null)
        for (const x of b.extra) this.addExtra(mesh, x.sm.material)
      }
      this.perMesh.set(mesh, list)
    }
    /* background and post */
    this.bg = this.buildBackground()
    const files: StepFiles = {
      glsl: f => this.glsl.get(f) ?? '',
      texture: p => this.textures.get(p)!,
      lut: p => this.luts.get(p)!,
      part: n => this.part('post', n) as never,
      light: (f, s) => this.lightValue(f, s)
    }
    this.chain = buildChain(d, files)
    /* opaque depth + view-space normal G-buffer (only built when a post step asks for depth or normal) */
    if (this.chain.needsGBuffer) {
      this.gbufClear = gbufferClearMaterial()
      for (const mesh of st.meshes) {
        const list: Array<THREE.Material | null> = []
        for (const o of st.originalsOf(mesh)) {
          let gm = this.gbufBuilt.get(o.uuid)
          if (gm === undefined) {
            gm = gbufferMaterial(o)
            this.gbufBuilt.set(o.uuid, gm)
          }
          list.push(gm)
        }
        this.perMeshGbuf.set(mesh, list)
      }
    }
  }

  private buildFor(o: THREE.Material, shader: ShaderRef, params: Params, ctx: Parameters<typeof surfaceMaterial>[3], ri: number): Built {
    if (shader === 'pbr') return { sm: null, extra: [], ri, set: () => {} }
    let src: ShaderSource
    let extra: Built['extra'] = []
    /** A part's own defaults under the document's params, and its extra passes pushed out by a param. */
    let partOf: { defaults: Record<string, unknown>; extrude: Array<string | number | undefined> } | null = null
    if (shader === 'unlit') src = { file: 'unlit', src: UNLIT_GLSL, entry: 'bbUnlit', inputs: ['baseColor', 'alpha'], space: this.doc.space }
    else if ('part' in shader) {
      const p = this.part('shading', shader.part) as (LookdevContribution['shading'] extends Record<string, infer P> | undefined ? P : never) | null
      if (!p) throw new ShaderFileError(shader.part, null, shader.part, 'entry')
      src = { file: shader.part, src: p.glsl, entry: p.entry, inputs: p.inputs, space: p.space }
      const merged = { ...(p.params ?? {}), ...params }
      extra = (p.passes ?? []).map((pass, i) => {
        const ex = typeof pass.extrude === 'string' ? Number((merged as Record<string, unknown>)[pass.extrude] ?? 0) : pass.extrude ?? 0
        const sm = surfaceMaterial(o, { file: `${shader.part}#${i + 1}`, src: pass.shader.glsl, entry: pass.shader.entry, inputs: pass.shader.inputs, space: pass.shader.space }, { ...(pass.shader.params ?? {}) }, ctx,
          { side: pass.side === 'back' ? THREE.BackSide : pass.side === 'double' ? THREE.DoubleSide : THREE.FrontSide, extrude: ex })
        this.surfaces.push(sm)
        return { sm, side: sm.material.side }
      })
      params = merged as Params
      partOf = { defaults: { ...(p.params ?? {}) }, extrude: (p.passes ?? []).map(pass => pass.extrude) }
    } else src = this.source(shader)
    const sm = surfaceMaterial(o, src, params, ctx)
    this.surfaces.push(sm)
    const set = (next: Params) => {
      if (!partOf) { sm.setParams(next); return }
      const merged = { ...partOf.defaults, ...next } as Record<string, unknown>
      sm.setParams(merged)
      partOf.extrude.forEach((ex, i) => { if (typeof ex === 'string') extra[i]!.sm.material.uniforms.bbExtrude!.value = Number(merged[ex] ?? 0) })
    }
    return { sm, extra, ri, set }
  }

  private addExtra(mesh: THREE.Mesh & { isSkinnedMesh?: boolean }, material: THREE.Material): void {
    let m: THREE.Mesh
    if (mesh.isSkinnedMesh) {
      const sk = mesh as unknown as THREE.SkinnedMesh
      const s = new THREE.SkinnedMesh(sk.geometry, material)
      s.bind(sk.skeleton, sk.bindMatrix)
      s.bindMode = sk.bindMode
      m = s
    } else m = new THREE.Mesh(mesh.geometry, material)
    m.morphTargetInfluences = mesh.morphTargetInfluences
    m.morphTargetDictionary = mesh.morphTargetDictionary
    m.visible = false
    m.renderOrder = mesh.renderOrder + 1
    m.name = 'lookdev pass'
    mesh.add(m)
    this.extraMeshes.push(m)
  }

  private buildBackground(): LookdevScene['bg'] {
    const b = this.doc.background
    if (b.type === 'transparent') return null
    const work = this.doc.space
    let bgUsesTime = false
    /* a shader background: its source, entry and params, read once for both materials */
    let shader: { src: ShaderSource; sig: ReturnType<typeof checkEntry>; binds: ReturnType<typeof bindParams> } | null = null
    if (b.type === 'shader') {
      const ref = b.shader
      let src: ShaderSource
      if ('part' in ref) {
        const p = this.part('background', ref.part) as { glsl: string; entry: string; inputs: string[]; space: Space; params?: Params } | null
        if (!p) throw new ShaderFileError(ref.part, null, ref.part, 'entry')
        src = { file: ref.part, src: p.glsl, entry: p.entry, inputs: p.inputs, space: p.space }
      } else src = this.source(ref)
      if (src.inputs.includes('time')) bgUsesTime = true
      const sig = checkEntry(src.file, src.src, src.entry, src.inputs, BACKGROUND_FIELDS)
      shader = { src, sig, binds: bindParams(src.file, src.src, b.params) }
    }
    const shaderColor = (space: Space) => (h: string) => this.color(h, space).toArray() as [number, number, number]
    const make = (target: 'work' | 'display'): THREE.ShaderMaterial => {
      let body: string, head = '', uniforms: Record<string, THREE.IUniform> = {}, defines: Record<string, string | number> = {}
      const outConv = (space: Space) => target === 'display' ? (space === 'linear' ? 'bbEncode(c)' : 'c') : space === work ? 'c' : space === 'gamma' ? 'bbDecode(c)' : 'bbEncode(c)'
      if (b.type === 'color') {
        const c = new THREE.Color(b.color)
        uniforms.bbColor = { value: new THREE.Vector3(c.r, c.g, c.b) }
        head = 'uniform vec3 bbColor;'
        body = `vec3 c = bbColor; c = ${outConv('linear')}; gl_FragColor = vec4(c, 1.0);`
      } else if (b.type === 'environment') {
        const env = this.env
        const c = new THREE.Color(b.color)
        uniforms = { bbColor: { value: new THREE.Vector3(c.r, c.g, c.b) }, bbEnv: { value: env }, bbOpacity: { value: env ? b.opacity : 0 }, bbBlur: { value: b.blur }, bbStrength: { value: b.strength } }
        const hgt = (env?.image as { height?: number } | undefined)?.height ?? 256
        const maxMip = Math.log2(hgt) - 2
        defines = { CUBEUV_TEXEL_WIDTH: 1 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16)), CUBEUV_TEXEL_HEIGHT: 1 / hgt, CUBEUV_MAX_MIP: `${maxMip}.0`, ENVMAP_TYPE_CUBE_UV: 1 }
        head = '#include <common>\n#include <cube_uv_reflection_fragment>\nuniform vec3 bbColor; uniform sampler2D bbEnv; uniform float bbOpacity; uniform float bbBlur; uniform float bbStrength;'
        body = `vec3 e = textureCubeUV(bbEnv, bbRot * bbDir(), bbBlur).rgb * bbStrength; vec3 c = mix(bbColor, e, bbOpacity); c = ${outConv('linear')}; gl_FragColor = vec4(c, 1.0);`
      } else {
        const { src, sig, binds } = shader!
        for (const [name, { decl, bound }] of binds) {
          uniforms[name] = { value: bound.kind === 'texture' ? this.textures.get(bound.path) : bound.kind === 'light' ? this.lightValue(bound.from, src.space) : uniformValue(decl.type, bound.value, shaderColor(src.space)) }
        }
        const args = src.inputs.map(i => (i === 'viewDir' ? 'bbDir()' : i === 'uv' ? 'vUv' : i === 'time' ? 'bbTime' : 'bbRes'))
        head = `${USER_BEGIN}\n${src.src}\n// ---- bowerbird lookdev: user file ends ----`
        body = sig.ret === 'vec4'
          ? `vec4 o = ${src.entry}(${args.join(', ')}); vec3 c = o.rgb; c = ${outConv(src.space)}; gl_FragColor = vec4(c, o.a);`
          : `vec3 c = ${src.entry}(${args.join(', ')}); c = ${outConv(src.space)}; gl_FragColor = vec4(c, 1.0);`
        ;(uniforms as Record<string, unknown>).__file = src.file
      }
      const file = (uniforms as Record<string, unknown>).__file as string | undefined
      delete (uniforms as Record<string, unknown>).__file
      const m = new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }',
        fragmentShader: `uniform mat4 bbInvProj; uniform mat4 bbCamWorld; uniform mat3 bbRot; uniform vec2 bbRes; uniform float bbTime; varying vec2 vUv;
${head}
vec3 bbEncode(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
vec3 bbDecode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 bbDir() { vec4 p = bbInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); return normalize((bbCamWorld * vec4(p.xyz / p.w, 0.0)).xyz); }
void main() { ${body} }`,
        uniforms: { bbInvProj: { value: new THREE.Matrix4() }, bbCamWorld: { value: new THREE.Matrix4() }, bbRot: { value: new THREE.Matrix3() }, bbRes: { value: new THREE.Vector2(1, 1) }, bbTime: { value: 0 }, ...uniforms },
        defines, depthTest: false, depthWrite: false, toneMapped: false
      })
      ;(m as THREE.ShaderMaterial & { bbFile?: string }).bbFile = file
      return m
    }
    const mat = make('work'), screen = patchMaterial(make('display'), 'region') as THREE.ShaderMaterial
    const virt = new THREE.PerspectiveCamera(40, 1, 0.1, 10)
    const rot = new THREE.Matrix4()
    const out: NonNullable<LookdevScene['bg']> = {
      mat, screen, post: b.type === 'shader' || b.type === 'environment' || b.type === 'color' ? b.post : true,
      usesTime: bgUsesTime,
      set: nb => {
        if (nb.type === 'transparent') return
        out.post = nb.post
        for (const m of [mat, screen]) {
          const u = m.uniforms
          if (nb.type === 'color' || nb.type === 'environment') { const c = new THREE.Color(nb.color); u.bbColor!.value.set(c.r, c.g, c.b) }
          if (nb.type === 'environment') {
            u.bbOpacity!.value = this.env ? nb.opacity : 0
            u.bbBlur!.value = nb.blur
            u.bbStrength!.value = nb.strength
          }
          if (nb.type === 'shader' && shader) {
            const { src, binds } = shader
            for (const [name, { decl, bound }] of binds) {
              if (bound.kind === 'value' && nb.params[name] !== undefined) u[name]!.value = uniformValue(decl.type, nb.params[name], shaderColor(src.space))
              else if (bound.kind === 'light') u[name]!.value = this.lightValue(bound.from, src.space)
            }
          }
        }
      },
      update: (cam, w, h, time = 0) => {
        let proj = cam as THREE.PerspectiveCamera
        if ((cam as THREE.OrthographicCamera).isOrthographicCamera) { virt.aspect = w / h; virt.updateProjectionMatrix(); proj = virt }
        const deg = this.envLight?.rotation ?? 0
        rot.makeRotationY((-deg * Math.PI) / 180)
        for (const m of [mat, screen]) {
          m.uniforms.bbInvProj!.value.copy(proj.projectionMatrixInverse)
          m.uniforms.bbCamWorld!.value.copy(cam.matrixWorld)
          m.uniforms.bbRot!.value.setFromMatrix4(rot)
          m.uniforms.bbRes!.value.set(w, h)
          m.uniforms.bbTime!.value = time
        }
      }
    }
    return out
  }

  /* ───────────── per frame ───────────── */

  /**
   * Where a sun's shadow falls, in three.js space: the light's own `extent` / `center` when written, else the region
   * the caller fixed (`setShadowRegion`), else what is on screen — a clip may carry the model out of the rest pose's
   * box. `half` is the half-width of the shadow camera; `reach` sizes the sun's distance and depth range (the radius
   * covered: half-width = reach × 1.6, as when it follows the model).
   */
  private shadowRegion(def: SunLight): { center: THREE.Vector3; half: number; reach: number } {
    const auto = this.region ?? this.stage.focus ?? this.stage.info
    const own = shadowRegionOf(def, this.doc.coordinates)
    const center = own.center ? new THREE.Vector3(...own.center) : auto.center
    return own.extent !== undefined ? { center, half: own.extent, reach: own.extent / 1.6 } : { center, half: auto.radius * 1.6, reach: auto.radius }
  }

  /** Lights placed from their directions (following the camera when asked). */
  private place(): void {
    for (const { light, def } of this.suns) {
      if (def.type === 'sun') {
        // the sun aims at its shadow region and its shadow camera covers that
        const { center, half, reach } = this.shadowRegion(def)
        const d = this.lightValue(def.id + '.direction', 'linear') as THREE.Vector3
        const sun = light as THREE.DirectionalLight
        sun.position.copy(center).addScaledVector(d, -reach * 4)
        sun.target.position.copy(center)
        const c = sun.shadow.camera
        if (c.right !== half || c.near !== reach * 0.05 || c.far !== reach * 10) {
          c.left = c.bottom = -half
          c.right = c.top = half
          c.near = reach * 0.05; c.far = reach * 10
          c.updateProjectionMatrix()
        }
      } else if (def.type === 'point' || def.type === 'spot') {
        light.position.copy(this.lightValue(def.id + '.position', 'linear') as THREE.Vector3)
        if (def.type === 'spot') {
          const d = this.lightValue(def.id + '.direction', 'linear') as THREE.Vector3
          ;(light as THREE.SpotLight).target.position.copy(light.position).add(d)
        }
      }
    }
  }

  /**
   * Fix where the suns' shadows fall (three.js space; half-width = radius × 1.6), e.g. over a scene's whole timeline,
   * so their edges do not move while things play. `null`: follow what is on screen again. A light's own
   * `extent` / `center` still comes first.
   */
  setShadowRegion(region: { center: THREE.Vector3; radius: number } | null): void {
    this.region = region ? { center: region.center.clone(), radius: region.radius } : null
    this.place()
  }

  /**
   * Take the values of `next` — the same LookDev with other numbers, colours and switches, e.g. a scene's look at
   * another moment — in place: light colours, strengths, directions, positions, cone, shadow map size and region;
   * shading, post and background params (`{ from }` params read the lights again); exposure; the internal
   * resolution. No shader is compiled again. Returns false and changes nothing when `next` would build other objects
   * (`sameStructure`: other lights, shaders, steps, switches, files); the caller builds a new scene then.
   */
  applyValues(next: Resolved): boolean {
    const prev = this.doc, doc = next.doc
    if (!sameStructure(prev, doc)) return false
    const changed = changedValues(prev, doc)
    // `follow` is no value but turns a light (and what reads it) with the camera: the built lights must know it
    const turned = prev.lights.some((l, i) => l.follow !== doc.lights[i]!.follow)
    this.current = next
    if (!changed.size && !turned) return true
    const any = (prefix: string) => { for (const k of changed) if (k.startsWith(prefix)) return true; return false }
    const lights = turned || any('lights.')
    if (lights) this.applyLights()
    if (lights || any('shading.')) for (const b of this.built.values()) b.set(paramsFor(doc, b.ri))
    if (any('post.')) this.chain?.update(doc, changedSteps(changed))
    if (lights || any('background.')) this.bg?.set(doc.background)
    // `resolution` is read at each render; the scene, G-buffer and post targets follow its size
    return true
  }

  /** The three.js lights take the current document's values (same lights as built). */
  private applyLights(): void {
    const d = this.doc
    for (const h of this.hemis) {
      const l = d.lights[h.index] as Extract<Light, { type: 'hemisphere' }>
      h.light.color.set(l.sky)
      h.light.groundColor.set(l.ground)
      h.light.intensity = l.strength
    }
    for (const s of this.suns) {
      const l = d.lights[s.index] as Caster
      const size = s.def.shadowMap.size
      s.def = l
      s.light.color.set(l.color)
      if (l.type === 'sun') s.light.intensity = l.strength
      else {
        s.light.intensity = blenderPowerToIntensity(l.power)
        if (l.type === 'spot') {
          const sp = s.light as THREE.SpotLight
          sp.angle = ((l.angle / 2) * Math.PI) / 180
          sp.penumbra = l.blend
        }
      }
      if (l.shadow && l.shadowMap.size !== size) {
        // three makes the map again at the new size on the next draw
        s.light.shadow.mapSize.set(l.shadowMap.size, l.shadowMap.size)
        s.light.shadow.map?.dispose()
        s.light.shadow.map = null
      }
    }
    this.envLight = d.lights.find((l): l is Extract<Light, { type: 'environment' }> => l.type === 'environment' && l.enabled) ?? null
    this.place()
  }

  /** Put this LookDev's materials, lights, environment and extra passes in place. */
  activate(on: boolean): void {
    this.group.visible = on
    for (const m of this.extraMeshes) m.visible = on
    if (!on) return
    const st = this.stage
    st.vertexColors()
    st.scene.environment = this.env
    st.scene.environmentIntensity = this.envLight?.strength ?? 1
    st.scene.environmentRotation.set(0, ((this.envLight?.rotation ?? 0) * Math.PI) / 180, 0)
    for (const mesh of st.meshes) {
      const list = this.perMesh.get(mesh)
      if (!list || !mesh.visible) continue
      const cur = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      const next = cur.map((c, i) => (c.visible === false ? c : list[i] ?? c))
      mesh.material = Array.isArray(mesh.material) ? next : next[0]!
    }
  }

  /** Render opaque + alpha-cutout geometry into the MRT G-buffer (depth + view-space normal) at `iw × ih`. */
  private renderGBuffer(r: THREE.WebGLRenderer, cam: THREE.Camera, iw: number, ih: number, backgroundOnly: boolean): void {
    if (!this.gbufRT || this.gbufRT.width !== iw || this.gbufRT.height !== ih) {
      this.gbufRT?.dispose()
      const floatOk = !!r.extensions.get('EXT_color_buffer_float')
      this.gbufRT = new THREE.WebGLRenderTarget(iw, ih, {
        count: 2,
        type: floatOk ? THREE.FloatType : THREE.HalfFloatType,
        samples: 0,
        depthBuffer: true,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        generateMipmaps: false
      })
      for (const t of this.gbufRT.textures) {
        t.minFilter = THREE.NearestFilter
        t.magFilter = THREE.NearestFilter
        t.generateMipmaps = false
      }
    }
    r.setRenderTarget(this.gbufRT)
    r.clearDepth()
    r.autoClear = false
    this.quad.material = this.gbufClear!
    this.quad.render(r)
    if (backgroundOnly) return
    const saved: Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[]; vis: boolean }> = []
    this.stage.scene.traverse(o => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !m.visible) return
      const gbufList = this.perMeshGbuf.get(m)
      saved.push({ mesh: m, mat: m.material, vis: m.visible })
      if (!gbufList) { m.visible = false; return }
      const cur = Array.isArray(m.material) ? m.material : [m.material]
      const next = cur.map((c, i) => (c.visible === false || !gbufList[i] ? HIDDEN_GBUF : gbufList[i]!))
      if (next.every(x => x === HIDDEN_GBUF)) { m.visible = false; return }
      m.material = Array.isArray(m.material) ? next : next[0]!
    })
    try {
      r.render(this.stage.scene, cam)
    } finally {
      for (const s of saved) { s.mesh.material = s.mat; s.mesh.visible = s.vis }
    }
  }

  /**
   * Draw the model with this LookDev into an off-screen image (at `resolution` when set, else `w × h`),
   * run the post, and return the image (display-encoded, premultiplied alpha). The stage has already shown or hidden meshes.
   */
  render(r: THREE.WebGLRenderer, cam: THREE.Camera, w: number, h: number, transparent = false, backgroundOnly = false, time = 0, warm = false): LookdevRenderResult {
    const chain = this.chain!
    const res = this.doc.resolution
    const resOn = !warm && !!(res && res.enabled)
    let iw = w, ih = h
    if (resOn) {
      if ('height' in res) {
        ih = Math.max(1, Math.min(4096, res.height))
        iw = Math.max(1, Math.min(4096, Math.round(ih * (w / Math.max(1, h)))))
      } else {
        iw = Math.max(1, Math.min(4096, Math.round(w * res.scale)))
        ih = Math.max(1, Math.min(4096, Math.round(h * res.scale)))
      }
    }
    const nearest = resOn && res.filter === 'nearest'
    if (this.suns.some(s => s.def.follow === 'camera') || this.surfaces.length) {
      this.camQuat.copy((cam as THREE.Camera).quaternion)
      this.place()
      this.surfaces.forEach(s => s.update(time))
    }
    const half = chain.precision === 'half'
    if (!this.sceneRT || this.sceneRT.width !== iw || this.sceneRT.height !== ih || this.sceneRT.samples !== chain.samples) {
      this.sceneRT?.dispose()
      this.sceneRT = new THREE.WebGLRenderTarget(iw, ih, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, samples: chain.samples, depthBuffer: true })
    }
    const prevClear = new THREE.Color(); r.getClearColor(prevClear); const prevAlpha = r.getClearAlpha()
    const prevAuto = r.autoClear
    const regMode = U.bbRegMode.value
    U.bbRegMode.value = 0
    /* opaque depth + view-space normal G-buffer pass (runs before color pass, leaving a clean hook for future water shaders) */
    if (chain.needsGBuffer) this.renderGBuffer(r, cam, iw, ih, backgroundOnly)
    r.setRenderTarget(this.sceneRT)
    r.setClearColor(0x000000, 0)
    r.clear(true, true, true)
    if (this.bg?.post && !transparent) {
      this.bg.update(cam, iw, ih, time)
      this.quad.material = this.bg.mat
      this.quad.render(r)
    }
    r.autoClear = false
    if (!backgroundOnly) r.render(this.stage.scene, cam)
    r.autoClear = true
    if (!this.checked) { this.checked = true; this.throwIfBroken(r) }
    const out = chain.run(r, this.sceneRT.texture, iw, ih, (this.doc.space === 'gamma' ? 'display' : 'linear') as Encoding, {
      depth: this.gbufRT?.textures[0] ?? null,
      normal: this.gbufRT?.textures[1] ?? null,
      time
    })
    U.bbRegMode.value = regMode
    r.setClearColor(prevClear, prevAlpha)
    // the caller is drawing several passes into one picture: what it set must hold after this one
    r.autoClear = prevAuto
    return { tex: out.tex, nearest, width: iw, height: ih }
  }

  /** Whether there is a background to draw (material channels show it behind the model too). */
  get hasBackground(): boolean { return !!this.bg }

  /** Whether any surface, post, or background shader reads `time`. */
  get usesTime(): boolean { return this.surfaces.some(s => s.usesTime) || !!this.chain?.usesTime || !!this.bg?.usesTime }

  /** The background when it is not post-processed: drawn on screen (in the current region) before the image. */
  drawScreenBackground(r: THREE.WebGLRenderer, cam: THREE.Camera, w: number, h: number, time = 0): void {
    if (!this.bg || this.bg.post) return
    this.bg.update(cam, w, h, time)
    this.quad.material = this.bg.screen
    const auto = r.autoClear
    r.autoClear = false
    this.quad.render(r)
    r.autoClear = auto
  }

  /**
   * Draw once at a few pixels so every shader compiles now: a file that does not compile fails here, before this
   * scene replaces a working one (ADR-075 §9).
   */
  private warm(): void {
    const { center, radius } = this.stage.info
    const cam = new THREE.PerspectiveCamera(35, 1, radius * 0.01, radius * 100)
    cam.position.set(center.x, center.y, center.z + radius * 3)
    cam.lookAt(center)
    cam.updateMatrixWorld()
    const st = this.stage
    const saved = st.meshes.map(m => m.material)
    const env = st.scene.environment, bg = st.scene.background
    st.scene.background = null
    const r = this.hub.renderer
    try {
      this.activate(true)
      this.render(r, cam, 4, 4, false, false, 0, true)
      const e = this.chain?.check(r)
      if (e) throw e
    } finally {
      this.activate(false)
      st.meshes.forEach((m, i) => { m.material = saved[i]! })
      st.scene.environment = env
      st.scene.background = bg
      r.setRenderTarget(null)
    }
  }

  /** After the first draw: a shader file that did not compile, with its own line number. */
  private throwIfBroken(r: THREE.WebGLRenderer): void {
    for (const s of this.surfaces) { const e = shaderError(r, s.material, s.file); if (e) throw e }
    for (const gm of this.gbufBuilt.values()) if (gm) { const e = shaderError(r, gm, 'lookdev gbuffer'); if (e) throw e }
    if (this.gbufClear) { const e = shaderError(r, this.gbufClear, 'lookdev gbuffer'); if (e) throw e }
    const bgFile = (this.bg?.mat as (THREE.ShaderMaterial & { bbFile?: string }) | undefined)?.bbFile
    if (this.bg && bgFile) {
      this.quad.material = this.bg.mat
      const e = shaderError(r, this.bg.mat, bgFile)
      if (e) throw e
    }
  }

  /** Post steps compile on their first run: check them after it. */
  checkPost(r: THREE.WebGLRenderer): ShaderFileError | null { return this.chain?.check(r) ?? null }

  dispose(): void {
    this.group.removeFromParent()
    for (const m of this.extraMeshes) m.removeFromParent()
    for (const s of this.surfaces) s.material.dispose()
    for (const m of this.gbufBuilt.values()) m?.dispose()
    this.gbufClear?.dispose()
    this.gbufRT?.dispose()
    this.bg?.mat.dispose(); this.bg?.screen.dispose()
    this.chain?.dispose()
    this.sceneRT?.dispose()
    this.quad.dispose()
    for (const t of this.textures.values()) t.dispose()
    for (const t of this.luts.values()) t.dispose()
    for (const { light } of this.suns) light.shadow?.dispose()
  }
}
