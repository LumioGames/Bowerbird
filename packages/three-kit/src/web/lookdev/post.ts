/**
 * Full-screen post of a LookDev (ADR-075 §6, ADR-079): a list of steps run in order on the scene image.
 *
 * The image carries an encoding: `linear` (scene light, before tone mapping) or `display` (sRGB-encoded, what the
 * screen shows). A linear LookDev starts linear, a gamma one starts display. Each step says which it works on and
 * converts around itself; whatever is still linear at the end is encoded (clamped) for the screen.
 *
 * Engine presets expand into the engine's own steps with the engine's own maths:
 *   babylon — DefaultRenderingPipeline, hdr = false (Babylon 7.54.3): image processing per pixel (in the materials
 *             there, so before bloom) → bloom (extract at full size, blur and merge at `bloomScale`) → sharpen → FXAA.
 *   three   — EffectComposer: RenderPass → UnrealBloomPass → OutputPass (tone mapping with exposure, sRGB).
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js'
import { POST_FIELDS, type LookdevDoc, type PostStep, type ToneMode } from '../../shared/lookdev/format'
import { hexToRgb } from '../../shared/lookdev/space'
import { checkEntry, bindParams, uniformValue, uniformsOf, USER_BEGIN, shaderError, ShaderFileError } from './glsl'

export type Encoding = 'linear' | 'display'

/** GLSL shared by the passes: the exact sRGB curve both ways, and the encoding switch. */
const COMMON = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 bbRes;
uniform int bbEnc;
varying vec2 vUv;
vec3 bbEncode(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
vec3 bbDecode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 bbToDisplay(vec3 c) { return bbEnc == 0 ? bbEncode(c) : c; }
vec3 bbFromDisplay(vec3 c) { return bbEnc == 0 ? bbDecode(c) : c; }
vec3 bbToLinear(vec3 c) { return bbEnc == 1 ? bbDecode(c) : c; }
vec3 bbFromLinear(vec3 c) { return bbEnc == 1 ? bbEncode(c) : c; }
float bbLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`
const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

/** GLSL type of a uniform value. */
function glslType(v: unknown): string | null {
  if (typeof v === 'number') return 'float'
  if (typeof v === 'boolean') return 'bool'
  if (v instanceof THREE.Vector2) return 'vec2'
  if (v instanceof THREE.Vector3) return 'vec3'
  if (v instanceof THREE.Vector4) return 'vec4'
  if (v instanceof THREE.Data3DTexture) return 'highp sampler3D'
  if (v instanceof THREE.Texture || v === null) return 'sampler2D'
  return null
}

/** Materials made while a chain is built, so the chain can tell when one of them does not compile. */
let collecting: THREE.ShaderMaterial[] | null = null

/**
 * A full-screen pass. Uniforms not declared in `fragment` are declared from their values (after COMMON, before the
 * rest), so a step only writes its maths.
 */
function mat(fragment: string, uniforms: Record<string, THREE.IUniform> = {}, defines: Record<string, string | number> = {}): THREE.ShaderMaterial {
  // declared in the source, or by a three.js chunk it includes (tone mapping)
  const have = new Set([...uniformsOf(fragment).map(u => u.name), 'toneMappingExposure'])
  const declared = (name: string) => have.has(name)
  const decls = Object.entries(uniforms).filter(([n]) => !declared(n)).map(([n, u]) => { const t = glslType(u.value); return t ? `uniform ${t} ${n};` : '' }).join('\n')
  const at = fragment.indexOf(COMMON)
  const fs = at >= 0 ? fragment.slice(0, at + COMMON.length) + decls + '\n' + fragment.slice(at + COMMON.length) : decls + '\n' + fragment
  const m = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: fs, defines,
    uniforms: { tSrc: { value: null }, bbRes: { value: new THREE.Vector2(1, 1) }, bbEnc: { value: 0 }, ...uniforms },
    depthTest: false, depthWrite: false, toneMapped: false
  })
  collecting?.push(m)
  return m
}

/* ───────────── render targets ───────────── */

export type Precision = 'half' | 'byte'

class Targets {
  private pool = new Map<string, THREE.WebGLRenderTarget[]>()
  private used: THREE.WebGLRenderTarget[] = []
  get(w: number, h: number, p: Precision): THREE.WebGLRenderTarget {
    w = Math.max(1, w | 0); h = Math.max(1, h | 0)
    const key = `${w}x${h}:${p}`
    const free = this.pool.get(key) ?? []
    this.pool.set(key, free)
    const rt = free.pop() ?? new THREE.WebGLRenderTarget(w, h, { type: p === 'half' ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
    ;(rt as THREE.WebGLRenderTarget & { bbKey?: string }).bbKey = key
    this.used.push(rt)
    return rt
  }
  /** Give back every target taken this frame except `keep`. */
  release(keep: THREE.WebGLRenderTarget | null): void {
    for (const rt of this.used) if (rt !== keep) this.pool.get((rt as THREE.WebGLRenderTarget & { bbKey?: string }).bbKey!)!.push(rt)
    this.used = keep ? [keep] : []
  }
  dispose(): void { for (const l of this.pool.values()) l.forEach(t => t.dispose()); for (const t of this.used) t.dispose(); this.pool.clear(); this.used = [] }
}

/* ───────────── steps ───────────── */

interface Ctx {
  r: THREE.WebGLRenderer
  quad: FullScreenQuad
  targets: Targets
  w: number
  h: number
  precision: Precision
  depth: THREE.Texture | null
  normal: THREE.Texture | null
  time: number
}
interface Image { tex: THREE.Texture; w: number; h: number; enc: Encoding; rt: THREE.WebGLRenderTarget | null }

/** One post step, ready to run. */
interface Pass {
  run(c: Ctx, img: Image): Image
  dispose(): void
  /** Files a step compiled (for error reports after the first frame). */
  check?(r: THREE.WebGLRenderer): ShaderFileError | null
  /** Whether this pass samples the opaque depth or view-space normal G-buffer. */
  needsGBuffer?: boolean
  /** Whether this pass uses `time`. */
  usesTime?: boolean
  /** Take new values of its step (same type, switches and files): only uniforms change, nothing is compiled again. */
  set?(s: PostStep): void
}

function draw(c: Ctx, m: THREE.ShaderMaterial, src: Image, enc: Encoding, out: { w: number; h: number; p?: Precision; enc: Encoding }): Image {
  const rt = c.targets.get(out.w, out.h, out.p ?? c.precision)
  m.uniforms.tSrc!.value = src.tex
  m.uniforms.bbRes!.value.set(out.w, out.h)
  m.uniforms.bbEnc!.value = enc === 'linear' ? 0 : 1
  c.quad.material = m
  c.r.setRenderTarget(rt)
  c.quad.render(c.r)
  return { tex: rt.texture, w: out.w, h: out.h, enc: out.enc, rt }
}

function simple(fragmentBody: string, outEnc: (e: Encoding) => Encoding, uniforms: Record<string, THREE.IUniform> = {}, defines: Record<string, string | number> = {}, head = ''): Pass & { m: THREE.ShaderMaterial } {
  const m = mat(`${COMMON}\n${head}\nvoid main() { vec4 src = texture2D(tSrc, vUv); vec3 c = src.rgb; ${fragmentBody} gl_FragColor = vec4(c, src.a); }`, uniforms, defines)
  return { m, run: (c, img) => draw(c, m, img, img.enc, { w: c.w, h: c.h, enc: outEnc(img.enc) }), dispose: () => m.dispose() }
}

const same = (e: Encoding) => e

function exposurePass(ev: number): Pass {
  const p = simple('c = bbFromLinear(bbToLinear(c) * bbK);', same, { bbK: { value: Math.pow(2, ev) } })
  return { ...p, set: s => { if (s.type === 'exposure') p.m.uniforms.bbK!.value = Math.pow(2, s.ev) } }
}

const TONE_FN: Record<ToneMode, string> = {
  aces: 'ACESFilmicToneMapping(c)', agx: 'AgXToneMapping(c)', neutral: 'NeutralToneMapping(c)', reinhard: 'ReinhardToneMapping(c)', none: 'c'
}

/** Tone mapping with three.js's own curves (exposure 1 here: exposure is its own step), then sRGB. */
function tonemapPass(mode: ToneMode, exposure = 1): Pass & { m: THREE.ShaderMaterial } {
  return simple(`if (bbEnc == 0) { c = ${TONE_FN[mode]}; c = bbEncode(clamp(c, 0.0, 1.0)); }`, () => 'display',
    { toneMappingExposure: { value: exposure } }, {}, '#include <common>\n#include <tonemapping_pars_fragment>')
}

function colorPass(contrast: number, saturation: number): Pass {
  const p = simple('vec3 d = bbToDisplay(c); d = (d - 0.5) * bbContrast + 0.5; d = mix(vec3(bbLuma(d)), d, bbSat); c = bbFromDisplay(d);', same,
    { bbContrast: { value: contrast }, bbSat: { value: saturation } })
  return { ...p, set: s => { if (s.type === 'color') { p.m.uniforms.bbContrast!.value = s.contrast; p.m.uniforms.bbSat!.value = s.saturation } } }
}

function vignettePass(strength: number, radius: number, color: string): Pass {
  const [r, g, b] = hexToRgb(color)
  const p = simple(`
    vec2 p = (vUv - 0.5) * vec2(bbRes.x / bbRes.y, 1.0);
    float d = length(p) / length(vec2(bbRes.x / bbRes.y, 1.0) * 0.5);
    float w = clamp((d - bbRadius) / max(1.0 - bbRadius, 1e-4), 0.0, 1.0);
    vec3 dsp = bbToDisplay(c);
    dsp = mix(dsp, bbColor, w * w * bbStrength);
    c = bbFromDisplay(dsp);`, same, { bbStrength: { value: Math.min(1, strength) }, bbRadius: { value: radius }, bbColor: { value: new THREE.Vector3(r, g, b) } })
  return {
    ...p,
    set: s => {
      if (s.type !== 'vignette') return
      const u = p.m.uniforms
      u.bbStrength!.value = Math.min(1, s.strength)
      u.bbRadius!.value = s.radius
      u.bbColor!.value.set(...hexToRgb(s.color))
    }
  }
}

/** Edge sharpening as Babylon's SharpenPostProcess: colour × colorAmount − edge × (four neighbours − 4 × colour), ≥ 0. */
function sharpenPass(edge: number, colorAmount = 1): Pass & { amounts(edge: number, colorAmount: number): void } {
  const m = mat(`${COMMON}
uniform vec2 bbAmounts;
void main() {
  vec2 px = 1.0 / bbRes;
  vec4 color = texture2D(tSrc, vUv);
  vec4 e = texture2D(tSrc, vUv + px * vec2(0, -1)) + texture2D(tSrc, vUv + px * vec2(-1, 0)) +
           texture2D(tSrc, vUv + px * vec2(1, 0)) + texture2D(tSrc, vUv + px * vec2(0, 1)) - color * 4.0;
  gl_FragColor = max(vec4(color.rgb * bbAmounts.y, color.a) - (bbAmounts.x * vec4(e.rgb, 0.0)), 0.0);
}`, { bbAmounts: { value: new THREE.Vector2(edge, colorAmount) } })
  const amounts = (e: number, ca: number) => { m.uniforms.bbAmounts!.value.set(e, ca) }
  return {
    run: (c, img) => draw(c, m, img, img.enc, { w: c.w, h: c.h, enc: img.enc }), dispose: () => m.dispose(),
    amounts, set: s => { if (s.type === 'sharpen') amounts(s.edge, 1) }
  }
}

function fxaaPass(): Pass {
  const m = new THREE.ShaderMaterial({ ...FXAAShader, uniforms: THREE.UniformsUtils.clone(FXAAShader.uniforms), depthTest: false, depthWrite: false })
  return {
    run(c, img) {
      const rt = c.targets.get(c.w, c.h, c.precision)
      m.uniforms.tDiffuse!.value = img.tex
      m.uniforms.resolution!.value.set(1 / c.w, 1 / c.h)
      c.quad.material = m
      c.r.setRenderTarget(rt)
      c.quad.render(c.r)
      return { tex: rt.texture, w: c.w, h: c.h, enc: img.enc, rt }
    },
    dispose: () => m.dispose()
  }
}

/* bloom: extract → blur x → blur y → merge (Babylon's BloomEffect; the generic step uses the same shape) */

/** Babylon ThinBlurPostProcess: the nearest «best» odd kernel and its normalised Gaussian weights (σ = 1/3 over [−1, 1]). */
export function babylonKernel(ideal: number): { offsets: number[]; weights: number[] } {
  const v = Math.round(Math.max(ideal, 1))
  let N = Math.max(v, 3)
  for (const k of [v, v - 1, v + 1, v - 2, v + 2]) if (k % 2 !== 0 && Math.floor(k / 2) % 2 === 0 && k > 0) { N = Math.max(k, 3); break }
  const centre = (N - 1) / 2, sigma = 1 / 3
  const g = (x: number) => (1 / (Math.sqrt(2 * Math.PI) * sigma)) * Math.exp(-(x * x) / (2 * sigma * sigma))
  const offsets: number[] = [], weights: number[] = []
  let total = 0
  for (let i = 0; i < N; i++) { const w = g((i / (N - 1)) * 2 - 1); offsets.push(i - centre); weights.push(w); total += w }
  return { offsets, weights: weights.map(w => w / total) }
}

function blurMaterial(dir: [number, number], kernel: { offsets: number[]; weights: number[] }): THREE.ShaderMaterial {
  const taps = kernel.offsets.map((o, i) => `s += texture2D(tSrc, vUv + bbDelta * ${o.toFixed(8)}) * ${kernel.weights[i]!.toFixed(8)};`).join('\n  ')
  return mat(`${COMMON}
uniform vec2 bbDelta;
void main() { vec4 s = vec4(0.0);\n  ${taps}\n  gl_FragColor = s; }`, { bbDelta: { value: new THREE.Vector2(dir[0], dir[1]) } })
}

interface BloomSpec { threshold: number; exposure: number; weight: number; kernelPx: number; scale: number }

/** The bloom numbers that are uniforms (the kernel and scale are written into the blur shader). */
type BloomValues = Pick<BloomSpec, 'threshold' | 'exposure' | 'weight'>

function bloomPass(spec: BloomSpec): Pass & { values(v: BloomValues): void } {
  const extract = mat(`${COMMON}
uniform float bbThreshold; uniform float bbExposure;
void main() { vec4 c = texture2D(tSrc, vUv); float l = bbLuma(c.rgb * bbExposure); gl_FragColor = vec4(step(bbThreshold, l) * c.rgb, c.a); }`,
  { bbThreshold: { value: spec.threshold }, bbExposure: { value: spec.exposure } })
  const k = babylonKernel(spec.kernelPx * spec.scale)
  const bx = blurMaterial([1, 0], k), by = blurMaterial([0, 1], k)
  const merge = mat(`${COMMON}
uniform sampler2D tBlur; uniform float bbWeight;
void main() { vec4 c = texture2D(tSrc, vUv); gl_FragColor = vec4(c.rgb + texture2D(tBlur, vUv).rgb * bbWeight, c.a); }`,
  { tBlur: { value: null }, bbWeight: { value: spec.weight } })
  return {
    run(c, img) {
      const sw = (c.w * spec.scale) | 0, sh = (c.h * spec.scale) | 0
      const ex = draw(c, extract, img, img.enc, { w: c.w, h: c.h, enc: img.enc })
      bx.uniforms.bbDelta!.value.set(1 / sw, 0)
      const x = draw(c, bx, ex, img.enc, { w: sw, h: sh, enc: img.enc })
      by.uniforms.bbDelta!.value.set(0, 1 / sh)
      const y = draw(c, by, x, img.enc, { w: sw, h: sh, enc: img.enc })
      merge.uniforms.tBlur!.value = y.tex
      return draw(c, merge, img, img.enc, { w: sw, h: sh, enc: img.enc })
    },
    dispose: () => { extract.dispose(); bx.dispose(); by.dispose(); merge.dispose() },
    values: v => {
      extract.uniforms.bbThreshold!.value = v.threshold
      extract.uniforms.bbExposure!.value = v.exposure
      merge.uniforms.bbWeight!.value = v.weight
    }
  }
}

/** The generic bloom at full output size: threshold on luminance as stored, blur radius in output pixels. */
function genericBloom(s: Extract<PostStep, { type: 'bloom' }>): Pass {
  const inner = bloomPass({ threshold: s.threshold, exposure: 1, weight: s.strength, kernelPx: s.radius, scale: s.scale })
  return {
    run(c, img) {
      const half = inner.run(c, img)
      if (half.w === c.w && half.h === c.h) return half
      const up = mat(`${COMMON}\nvoid main() { gl_FragColor = texture2D(tSrc, vUv); }`)
      const out = draw(c, up, half, half.enc, { w: c.w, h: c.h, enc: half.enc })
      up.dispose()
      return out
    },
    dispose: () => inner.dispose(),
    set: x => { if (x.type === 'bloom') inner.values({ threshold: x.threshold, exposure: 1, weight: x.strength }) }
  }
}

/* ───────────── LUT (.cube) ───────────── */

export function parseCube(text: string, file: string): THREE.Data3DTexture {
  let size = 0
  const data: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^LUT_3D_SIZE\s+(\d+)/i.exec(line)
    if (m) { size = Number(m[1]); continue }
    if (/^[A-Z_]/i.test(line)) continue
    const v = line.split(/\s+/).map(Number)
    if (v.length === 3 && v.every(Number.isFinite)) data.push(v[0]!, v[1]!, v[2]!, 1)
  }
  if (!size || data.length !== size * size * size * 4) throw new ShaderFileError(file, null, 'LUT_3D_SIZE', 'type')
  const tex = new THREE.Data3DTexture(new Float32Array(data), size, size, size)
  tex.type = THREE.FloatType
  tex.minFilter = tex.magFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping
  tex.unpackAlignment = 1
  tex.needsUpdate = true
  return tex
}

function lutPass(tex: THREE.Data3DTexture, strength: number): Pass {
  const n = tex.image.width
  const p = simple('vec3 d = clamp(bbToDisplay(c), 0.0, 1.0); vec3 g = texture(bbLut, d * bbScale + bbOffset).rgb; c = bbFromDisplay(mix(d, g, bbStrength));', same,
    { bbLut: { value: tex }, bbScale: { value: (n - 1) / n }, bbOffset: { value: 0.5 / n }, bbStrength: { value: strength } }, {}, 'uniform highp sampler3D bbLut; uniform float bbScale; uniform float bbOffset; uniform float bbStrength;')
  return { ...p, set: s => { if (s.type === 'lut') p.m.uniforms.bbStrength!.value = s.strength } }
}

/* ───────────── Babylon image processing ───────────── */

/** Babylon ColorCurves → the three uniforms its shader takes (positive, neutral, negative). */
export function babylonCurves(v: Record<string, unknown>): { pos: number[]; neu: number[]; neg: number[] } {
  const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b)
  const nonlinear = (x: number) => { x /= 100; let y = Math.abs(x) ** 2; if (x < 0) y = -y; return y * 100 }
  const hsb = (h: number, s: number, b: number): number[] => {
    h = clamp(h, 0, 360); s = clamp(s / 100, 0, 1); const val = clamp(b / 100, 0, 1)
    if (s === 0) return [val, val, val]
    h /= 60
    const i = Math.floor(h), f = h - i, p = val * (1 - s), q = val * (1 - s * f), t = val * (1 - s * (1 - f))
    return [[val, t, p], [q, val, p], [p, val, t], [p, q, val], [t, p, val], [val, p, q]][Math.min(i, 5)]!
  }
  const data = (hue: number, density: number, sat: number, exp: number): number[] => {
    hue = clamp(hue, 0, 360); density = clamp(density, -100, 100); sat = clamp(sat, -100, 100); exp = clamp(exp, -100, 100)
    density = nonlinear(density) * 0.5
    exp = nonlinear(exp)
    if (density < 0) { density *= -1; hue = (hue + 180) % 360 }
    const c = hsb(hue, density, 50 + 0.25 * exp).map(x => x * 2)
    return [...c, 1 + 0.01 * sat]
  }
  const n = (k: string) => Number(v[k])
  const g = data(n('globalHue'), n('globalDensity'), n('globalSaturation'), n('globalExposure'))
  const mul = (a: number[]) => a.map((x, i) => x * g[i]!)
  const hi = mul(data(n('highlightsHue'), n('highlightsDensity'), n('highlightsSaturation'), n('highlightsExposure')))
  const mid = mul(data(n('midtonesHue'), n('midtonesDensity'), n('midtonesSaturation'), n('midtonesExposure')))
  const sh = mul(data(n('shadowsHue'), n('shadowsDensity'), n('shadowsSaturation'), n('shadowsExposure')))
  return { pos: hi.map((x, i) => x - mid[i]!), neu: mid, neg: mid.map((x, i) => x - sh[i]!) }
}

/** Babylon applyImageProcessing (imageProcessingFunctions.fx): linear in (2.2), exposure, vignette, tone map, gamma out, contrast, curves. */
function babylonImageProcessing(first: Record<string, unknown>): Pass & { values(v: Record<string, unknown>): void } {
  let v = first
  const tone = v.toneMappingEnabled ? ({ standard: 1, aces: 2, khr_pbr_neutral: 3 } as Record<string, number>)[String(v.toneMappingType)] ?? 1 : 0
  const curves = babylonCurves(v)
  const vc = hexToRgb(String(v.vignetteColor))
  const u = {
    bbExposure: { value: Number(v.exposure) },
    bbContrast: { value: Number(v.contrast) },
    bbVig1: { value: new THREE.Vector4() },
    bbVig2: { value: new THREE.Vector4(vc[0], vc[1], vc[2], -2 * Number(v.vignetteWeight)) },
    bbCurvePos: { value: new THREE.Vector4(...curves.pos) },
    bbCurveNeu: { value: new THREE.Vector4(...curves.neu) },
    bbCurveNeg: { value: new THREE.Vector4(...curves.neg) },
    toneMappingExposure: { value: 0.6 } // three's ACES divides by 0.6; Babylon's ACESFitted does not
  }
  const defines: Record<string, number> = { BB_TONE: tone }
  if (v.vignetteEnabled) defines[v.vignetteBlendMode === 'opaque' ? 'BB_VIG_OPAQUE' : 'BB_VIG_MULTIPLY'] = 1
  if (v.colorCurvesEnabled) defines.BB_CURVES = 1
  const p = simple(`
    vec3 r = bbEnc == 1 ? pow(max(c, 0.0), vec3(2.2)) : c;
    r *= bbExposure;
    #if defined(BB_VIG_MULTIPLY) || defined(BB_VIG_OPAQUE)
      vec2 xy = vUv * 2.0 - 1.0;
      vec3 v1 = vec3(xy * bbVig1.xy + bbVig1.zw, 1.0);
      float vig = pow(dot(v1, v1), bbVig2.w);
      #ifdef BB_VIG_MULTIPLY
        r *= mix(bbVig2.rgb, vec3(1.0), vig);
      #else
        r = mix(bbVig2.rgb, r, vig);
      #endif
    #endif
    #if BB_TONE == 3
      r = NeutralToneMapping(r);
    #elif BB_TONE == 2
      r = ACESFilmicToneMapping(r);
    #elif BB_TONE == 1
      r = 1.0 - exp2(-1.590579 * r);
    #endif
    r = clamp(pow(max(r, 0.0), vec3(1.0 / 2.2)), 0.0, 1.0);
    vec3 hc = r * r * (3.0 - 2.0 * r);
    r = bbContrast < 1.0 ? mix(vec3(0.5), r, bbContrast) : mix(r, hc, bbContrast - 1.0);
    #ifdef BB_CURVES
      float luma = clamp(bbLuma(r), 0.0, 1.0);
      vec2 cm = clamp(vec2(luma * 3.0 - 1.5, luma * -3.0 + 1.5), vec2(0.0), vec2(1.0));
      vec4 cc = bbCurveNeu + cm.x * bbCurvePos - cm.y * bbCurveNeg;
      r *= cc.rgb;
      r = mix(vec3(luma), r, cc.a);
    #endif
    c = r;`, () => 'display', u, defines,
  '#include <common>\n#include <tonemapping_pars_fragment>\nuniform float bbExposure; uniform float bbContrast; uniform vec4 bbVig1; uniform vec4 bbVig2; uniform vec4 bbCurvePos; uniform vec4 bbCurveNeu; uniform vec4 bbCurveNeg;')
  return {
    run(c, img) {
      // vignetteSettings1 from ImageProcessingConfiguration.bind: scale by camera fov and aspect, stretched to the geometric mean
      const aspect = c.w / c.h
      let sy = Math.tan(Number(v.vignetteCameraFov) * 0.5), sx = sy * aspect
      const gm = Math.sqrt(sx * sy), st = Number(v.vignetteStretch)
      sx = sx + (gm - sx) * st; sy = sy + (gm - sy) * st
      u.bbVig1.value.set(sx, sy, -sx * Number(v.vignetteCenterX), -sy * Number(v.vignetteCenterY))
      return p.run(c, img)
    },
    dispose: () => p.dispose(),
    // the switches and modes are defines (structure); the numbers are uniforms or read at each run
    values: next => {
      v = next
      const k = babylonCurves(v)
      const col = hexToRgb(String(v.vignetteColor))
      u.bbExposure.value = Number(v.exposure)
      u.bbContrast.value = Number(v.contrast)
      u.bbVig2.value.set(col[0], col[1], col[2], -2 * Number(v.vignetteWeight))
      u.bbCurvePos.value.set(...(k.pos as [number, number, number, number]))
      u.bbCurveNeu.value.set(...(k.neu as [number, number, number, number]))
      u.bbCurveNeg.value.set(...(k.neg as [number, number, number, number]))
    }
  }
}

/* ───────────── custom GLSL steps ───────────── */

export interface StepFiles {
  /** GLSL source of a step's file, already read. */
  glsl(file: string): string
  texture(path: string): THREE.Texture
  lut(path: string): THREE.Data3DTexture
  part(name: string): { passes: Array<{ glsl: string; entry: string; inputs: string[]; space: 'linear' | 'gamma'; params?: Record<string, unknown>; scale?: number; reads?: string[] }> } | null
  /** Light values a param can be bound to (`{ from }`), as uniform values. */
  light(from: string, space: 'linear' | 'gamma'): unknown
}

function glslPass(file: string, src: string, entry: string, inputs: string[], space: 'linear' | 'gamma', params: Record<string, unknown>, files: StepFiles, extra: { scale?: number; reads?: string[] } = {}): Pass & { reads: string[]; scale: number; params(next: Record<string, unknown>): void } {
  const sig = checkEntry(file, src, entry, inputs, POST_FIELDS)
  const binds = bindParams(file, src, params as never)
  const uniforms: Record<string, THREE.IUniform> = {}
  const color = (h: string) => { const c = hexToRgb(h); return space === 'linear' ? c.map(x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)) as [number, number, number] : c }
  const live: Array<() => void> = []
  for (const [name, { decl, bound }] of binds) {
    if (bound.kind === 'texture') uniforms[name] = { value: files.texture(bound.path) }
    else if (bound.kind === 'light') { const u = { value: files.light(bound.from, space) }; uniforms[name] = u; live.push(() => { u.value = files.light(bound.from, space) }) }
    else uniforms[name] = { value: uniformValue(decl.type, bound.value, color) }
  }
  const args = inputs.map(i => (
    i === 'source' ? 'tSrc' : i === 'uv' ? 'vUv' : i === 'resolution' ? 'bbRes'
      : i === 'depth' ? 'bbDepth' : i === 'normal' ? 'bbNormal' : i === 'time' ? 'bbTime' : 'bbIn'
  ))
  const wantDepth = inputs.includes('depth')
  const wantNormal = inputs.includes('normal')
  const wantTime = inputs.includes('time')
  if (wantDepth) uniforms.bbDepth = { value: null }
  if (wantNormal) uniforms.bbNormal = { value: null }
  if (wantTime) uniforms.bbTime = { value: 0 }
  const call = `${entry}(${args.join(', ')})`
  const toSpace = space === 'gamma' ? 'bbToDisplay' : 'bbToLinear', fromSpace = space === 'gamma' ? 'bbFromDisplay' : 'bbFromLinear'
  const reads = extra.reads ?? ['source']
  /** New values of the params (same names and kinds): uniforms only. */
  const setParams = (next: Record<string, unknown>) => {
    for (const [name, { decl, bound }] of binds) {
      if (bound.kind === 'value' && next[name] !== undefined) m.uniforms[name]!.value = uniformValue(decl.type, next[name], color)
    }
    live.forEach(f => f())
  }
  const m = mat(`${COMMON}
${USER_BEGIN}
${src}
// ---- bowerbird lookdev: user file ends ----
void main() {
  vec4 s = texture2D(tSrc, vUv);
  vec4 bbIn = vec4(${toSpace}(s.rgb), s.a);
  ${sig.ret === 'vec4' ? `vec4 o = ${call};` : `vec4 o = vec4(${call}, s.a);`}
  gl_FragColor = vec4(${fromSpace}(o.rgb), o.a);
}`, uniforms)
  return {
    reads, scale: extra.scale ?? 1,
    needsGBuffer: wantDepth || wantNormal,
    usesTime: wantTime,
    run: (c, img) => {
      live.forEach(f => f())
      if (wantDepth) m.uniforms.bbDepth!.value = c.depth
      if (wantNormal) m.uniforms.bbNormal!.value = c.normal
      if (wantTime) m.uniforms.bbTime!.value = c.time
      return draw(c, m, img, img.enc, { w: Math.max(1, (c.w * (extra.scale ?? 1)) | 0), h: Math.max(1, (c.h * (extra.scale ?? 1)) | 0), enc: img.enc })
    },
    check: r => shaderError(r, m, file),
    dispose: () => m.dispose(),
    params: setParams,
    set: s => { if (s.type === 'shader') setParams(s.params) }
  }
}

function partPass(name: string, params: Record<string, unknown>, files: StepFiles): Pass {
  const def = files.part(name)
  if (!def) throw new ShaderFileError(name, null, name, 'entry')
  const passes = def.passes.map((p, i) => glslPass(`${name}#${i}`, p.glsl, p.entry, p.inputs, p.space, { ...(p.params ?? {}), ...params }, files, p))
  return {
    needsGBuffer: passes.some(p => p.needsGBuffer),
    usesTime: passes.some(p => p.usesTime),
    run(c, img) {
      const outs: Image[] = []
      let cur = img
      for (const p of passes) {
        const from = p.reads[0]?.startsWith('pass:') ? outs[Number(p.reads[0].slice(5))] ?? img : cur
        cur = p.run(c, from)
        outs.push(cur)
      }
      if (cur.w !== c.w || cur.h !== c.h) {
        const up = mat(`${COMMON}\nvoid main() { gl_FragColor = texture2D(tSrc, vUv); }`)
        cur = draw(c, up, cur, cur.enc, { w: c.w, h: c.h, enc: cur.enc })
        up.dispose()
      }
      return cur
    },
    check: r => { for (const p of passes) { const e = p.check?.(r); if (e) return e } return null },
    dispose: () => passes.forEach(p => p.dispose()),
    set: s => { if (s.type === 'part') passes.forEach((p, i) => p.params({ ...(def.passes[i]!.params ?? {}), ...s.params })) }
  }
}

/* ───────────── the chain ───────────── */

export interface PostInputs { depth?: THREE.Texture | null; normal?: THREE.Texture | null; time?: number }

export interface Chain {
  /** Anti-aliasing samples for the scene target (0 = none). */
  samples: number
  /** Precision of the scene target and of the passes. */
  precision: Precision
  /** Whether any enabled pass reads `depth` or `normal`. */
  needsGBuffer: boolean
  /** Whether any enabled pass reads `time`. */
  usesTime: boolean
  run(r: THREE.WebGLRenderer, scene: THREE.Texture, w: number, h: number, start: Encoding, extra?: PostInputs): { tex: THREE.Texture; rt: THREE.WebGLRenderTarget | null }
  check(r: THREE.WebGLRenderer): ShaderFileError | null
  /**
   * Take the values of a document of the same structure (`sameStructure` in values.ts): uniforms and `samples`
   * change, no shader is compiled again. `steps`: indexes of the explicit steps whose values changed (all when absent).
   */
  update(doc: LookdevDoc, steps?: ReadonlySet<number>): void
  dispose(): void
}

/** Build the post chain of a document. Babylon's chain is 8-bit throughout (hdr = false), as in the engine. */
export function buildChain(doc: LookdevDoc, files: StepFiles): Chain {
  const made: THREE.ShaderMaterial[] = []
  collecting = made
  try { return chainOf(doc, files, made) } finally { collecting = null }
}

function chainOf(doc: LookdevDoc, files: StepFiles, made: THREE.ShaderMaterial[]): Chain {
  const passes: Pass[] = []
  let samples = 0
  let precision: Precision = doc.space === 'gamma' ? 'byte' : 'half'
  let threeBloom: UnrealBloomPass | null = null
  let threeOut: (Pass & { m: THREE.ShaderMaterial }) | null = null
  /** The pass of each explicit step, by its index in the document (none for a step that is off or adds no pass). */
  const byStep: Array<Pass | undefined> = []
  /** Engine presets: put new values into the passes the preset made. */
  let presetValues: ((v: Record<string, unknown>) => void) | null = null
  if ('preset' in doc.post) {
    const v = doc.post.values
    if (doc.post.preset === 'babylon') {
      precision = 'byte'
      samples = Number(v.samples) > 1 ? Number(v.samples) : 0
      const ip = v.imageProcessingEnabled ? babylonImageProcessing(v) : null
      if (ip) passes.push(ip)
      const bloomValues = (x: Record<string, unknown>): BloomValues => ({ threshold: Math.pow(Number(x.bloomThreshold), 1 / 2.2), exposure: Number(x.exposure), weight: Number(x.bloomWeight) })
      const bloom = v.bloomEnabled ? bloomPass({ ...bloomValues(v), kernelPx: Number(v.bloomKernel), scale: Number(v.bloomScale) }) : null
      if (bloom) passes.push(bloom)
      const sharpen = v.sharpenEnabled ? sharpenPass(Number(v.edgeAmount), Number(v.colorAmount)) : null
      if (sharpen) passes.push(sharpen)
      if (v.fxaaEnabled) passes.push(fxaaPass())
      presetValues = x => {
        chain.samples = Number(x.samples) > 1 ? Number(x.samples) : 0
        ip?.values(x)
        bloom?.values(bloomValues(x))
        sharpen?.amounts(Number(x.edgeAmount), Number(x.colorAmount))
      }
    } else {
      samples = Number(v.samples)
      if (v.bloomEnabled) threeBloom = new UnrealBloomPass(new THREE.Vector2(256, 256), Number(v.bloomStrength), Number(v.bloomRadius), Number(v.bloomThreshold))
      threeOut = tonemapPass(String(v.toneMapping) as ToneMode, Number(v.toneMappingExposure))
      presetValues = x => {
        chain.samples = Number(x.samples)
        if (threeBloom) { threeBloom.strength = Number(x.bloomStrength); threeBloom.radius = Number(x.bloomRadius); threeBloom.threshold = Number(x.bloomThreshold) }
        threeOut!.m.uniforms.toneMappingExposure!.value = Number(x.toneMappingExposure)
      }
    }
  } else {
    for (const [i, s] of doc.post.steps.entries()) {
      if (!s.enabled) continue
      let p: Pass | null = null
      switch (s.type) {
        case 'antialias': samples = s.samples > 1 ? s.samples : 0; if (s.fxaa) p = fxaaPass(); break
        case 'bloom': p = genericBloom(s); break
        case 'exposure': p = exposurePass(s.ev); break
        case 'tonemap': p = tonemapPass(s.mode); break
        case 'color': p = colorPass(s.contrast, s.saturation); break
        case 'lut': p = lutPass(files.lut(s.file), s.strength); break
        case 'vignette': p = vignettePass(s.strength, s.radius, s.color); break
        case 'sharpen': p = sharpenPass(s.edge); break
        case 'shader': p = glslPass(s.shader.file, files.glsl(s.shader.file), s.shader.entry, s.shader.inputs, s.shader.space, s.params, files); break
        case 'part': p = partPass(s.part, s.params, files); break
      }
      if (p) { passes.push(p); byStep[i] = p }
    }
  }
  const targets = new Targets()
  const quad = new FullScreenQuad()
  const encode = simple('c = bbToDisplay(clamp(c, 0.0, 1e6)); c = clamp(c, 0.0, 1.0);', () => 'display')
  const needsGBuffer = passes.some(p => p.needsGBuffer)
  const usesTime = passes.some(p => p.usesTime)
  const chain: Chain = {
    samples,
    precision,
    needsGBuffer,
    usesTime,
    run(r, scene, w, h, start, extra = {}) {
      targets.release(null)
      const c: Ctx = { r, quad, targets, w, h, precision, depth: extra.depth ?? null, normal: extra.normal ?? null, time: extra.time ?? 0 }
      let img: Image = { tex: scene, w, h, enc: start, rt: null }
      if (threeBloom) {
        // UnrealBloomPass adds onto its read buffer in place
        const copy = mat(`${COMMON}\nvoid main() { gl_FragColor = texture2D(tSrc, vUv); }`)
        img = draw(c, copy, img, img.enc, { w, h, p: 'half', enc: img.enc }); copy.dispose()
        threeBloom.setSize(w, h)
        threeBloom.render(r, null as never, img.rt!, 0, false)
      }
      for (const p of passes) img = p.run(c, img)
      if (threeOut) img = threeOut.run(c, img)
      if (img.enc === 'linear' || img.rt === null) img = encode.run(c, img)
      targets.release(img.rt)
      return { tex: img.tex, rt: img.rt }
    },
    check(r) {
      for (const p of passes) { const e = p.check?.(r); if (e) return e }
      // the plugin's own passes: a failure here is a bug, reported rather than leaving the picture empty
      for (const m of made) { const e = shaderError(r, m, 'lookdev post'); if (e) return e }
      return null
    },
    update(next, steps) {
      if ('preset' in next.post) { presetValues?.(next.post.values); return }
      let n = 0
      for (const [i, s] of next.post.steps.entries()) {
        if (!s.enabled) continue
        if (s.type === 'antialias') n = s.samples > 1 ? s.samples : 0
        if (!steps || steps.has(i)) byStep[i]?.set?.(s)
      }
      chain.samples = n
    },
    dispose() { passes.forEach(p => p.dispose()); threeOut?.dispose(); encode.dispose(); threeBloom?.dispose(); targets.dispose(); quad.dispose() }
  }
  return chain
}
