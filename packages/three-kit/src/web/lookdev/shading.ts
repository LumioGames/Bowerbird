/**
 * Custom shading (ADR-075 §5): a GLSL file answers「what colour is this point」, the plugin does the rest — skinning,
 * morph targets, alpha cut-out, both sides, the normal map, the shadow of the first shadow-casting sun — and hands
 * the file the surface fields it asks for, in the space it says it works in.
 */
import * as THREE from 'three'
import { SURFACE_FIELDS, type Space } from '../../shared/lookdev/format'
import { checkEntry, bindParams, uniformValue, USER_BEGIN, type Bound } from './glsl'

export interface ShaderSource { file: string; src: string; entry: string; inputs: string[]; space: Space }

export interface SurfaceContext {
  /** Working space of the LookDev: the material writes its colour in it. */
  work: Space
  texture(path: string): THREE.Texture
  /** A light value for `{ from }` as a uniform value (colours by `space`). */
  light(from: string, space: Space): unknown
}

/** A three.js material that follows one of the model's own, for one shader file. */
export interface SurfaceMaterial {
  material: THREE.ShaderMaterial
  file: string
  /** Whether the shader asks for `time`. */
  usesTime: boolean
  /** Re-read bound light values (lights following the camera, edits) and current clock time. */
  update(time?: number): void
  /**
   * Take new values for the params it was built with (same names and kinds: a scene's look at another moment) and
   * re-read bound lights. Only uniforms change; the shader is not compiled again.
   */
  setParams(params: Record<string, unknown>): void
}

const VERTEX = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#ifndef USE_UV1
attribute vec2 uv1;
#endif
attribute vec4 bbVcol;
uniform float bbExtrude;
varying vec2 vBbUv;
varying vec2 vBbUv1;
varying vec4 vBbVcol;
varying vec3 vBbWorld;
varying vec3 vBbNormal;
varying vec3 vBbView;
void main() {
  vBbUv = uv; vBbUv1 = uv1; vBbVcol = bbVcol;
  #include <beginnormal_vertex>
  #include <morphinstance_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  transformed += normalize(objectNormal) * bbExtrude;
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
  #include <shadowmap_vertex>
  vBbWorld = worldPosition.xyz;
  vBbNormal = normalize(inverseTransformDirection(transformedNormal, viewMatrix));
  vBbView = -mvPosition.xyz;
}
`

/** Surface fields the plugin computes before calling the file (by name → GLSL expression). */
const FIELD_EXPR: Record<keyof typeof SURFACE_FIELDS, string> = {
  baseColor: 'bbBaseColor', alpha: 'bbAlphaV', normal: 'bbN', geometryNormal: 'bbGN', viewDir: 'bbV', position: 'vBbWorld',
  uv: 'vBbUv', uv1: 'vBbUv1', vertexColor: 'bbVcolV', roughness: 'bbRoughV', metalness: 'bbMetalV', occlusion: 'bbAoV',
  emissive: 'bbEmissiveV', shadow: 'bbShadowV', time: 'bbTime'
}

function fragment(s: ShaderSource, ret: string, defines: string[]): string {
  const call = `${s.entry}(${s.inputs.map(i => FIELD_EXPR[i as keyof typeof SURFACE_FIELDS]).join(', ')})`
  return /* glsl */ `${defines.map(d => `#define ${d}`).join('\n')}
uniform vec3 bbBaseFactor;
uniform float bbOpacity;
uniform float bbAlphaTest;
uniform vec3 bbEmissiveFactor;
uniform float bbRoughness;
uniform float bbMetalness;
uniform float bbAoStrength;
uniform vec2 bbNormalScale;
uniform float bbTime;
uniform sampler2D bbMap; uniform mat3 bbMapM;
uniform sampler2D bbNormalMap; uniform mat3 bbNormalMapM;
uniform sampler2D bbRoughMap; uniform mat3 bbRoughMapM;
uniform sampler2D bbMetalMap; uniform mat3 bbMetalMapM;
uniform sampler2D bbAoMap; uniform mat3 bbAoMapM;
uniform sampler2D bbEmissiveMap; uniform mat3 bbEmissiveMapM;
varying vec2 vBbUv;
varying vec2 vBbUv1;
varying vec4 vBbVcol;
varying vec3 vBbWorld;
varying vec3 vBbNormal;
varying vec3 vBbView;
${USER_BEGIN}
${s.src}
// ---- bowerbird lookdev: user file ends ----
#include <common>
#include <packing>
#include <shadowmap_pars_fragment>
vec3 bbEncode(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
vec3 bbDecode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec2 bbUvOf(mat3 m, int set) { return (m * vec3(set == 1 ? vBbUv1 : vBbUv, 1.0)).xy; }
mat3 bbTangentFrame(vec3 eye, vec3 n, vec2 uv) {
  vec3 q0 = dFdx(eye), q1 = dFdy(eye);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 N = n;
  vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float scale = det == 0.0 ? 0.0 : inversesqrt(det);
  return mat3(T * scale, B * scale, N);
}
void main() {
  vec4 bbTex = vec4(1.0);
  #ifdef BB_MAP
    bbTex = texture2D(bbMap, bbUvOf(bbMapM, BB_MAP_UV));
  #endif
  vec3 bbBaseLin = bbBaseFactor * bbTex.rgb;
  float bbAlphaV = bbOpacity * bbTex.a;
  if (bbAlphaV < bbAlphaTest) discard;
  float bbFace = gl_FrontFacing ? 1.0 : -1.0;
  vec3 bbGN = normalize(vBbNormal) * bbFace;
  vec3 bbN = bbGN;
  #ifdef BB_NORMALMAP
    vec3 bbVN = normalize((viewMatrix * vec4(bbGN, 0.0)).xyz);
    vec2 bbNUv = bbUvOf(bbNormalMapM, BB_NORMALMAP_UV);
    mat3 tbn = bbTangentFrame(-vBbView, bbVN, bbNUv);
    tbn[0] *= bbFace; tbn[1] *= bbFace;
    vec3 mapN = texture2D(bbNormalMap, bbNUv).xyz * 2.0 - 1.0;
    mapN.xy *= bbNormalScale;
    bbN = normalize((vec4(normalize(tbn * mapN), 0.0) * viewMatrix).xyz);
  #endif
  vec3 bbV = isOrthographic ? normalize((vec4(0.0, 0.0, 1.0, 0.0) * viewMatrix).xyz) : normalize(cameraPosition - vBbWorld);
  float bbRoughV = bbRoughness;
  #ifdef BB_ROUGHMAP
    bbRoughV *= texture2D(bbRoughMap, bbUvOf(bbRoughMapM, BB_ROUGHMAP_UV)).g;
  #endif
  float bbMetalV = bbMetalness;
  #ifdef BB_METALMAP
    bbMetalV *= texture2D(bbMetalMap, bbUvOf(bbMetalMapM, BB_METALMAP_UV)).b;
  #endif
  float bbAoV = 1.0;
  #ifdef BB_AOMAP
    bbAoV = (texture2D(bbAoMap, bbUvOf(bbAoMapM, BB_AOMAP_UV)).r - 1.0) * bbAoStrength + 1.0;
  #endif
  vec3 bbEmLin = bbEmissiveFactor;
  #ifdef BB_EMISSIVEMAP
    bbEmLin *= texture2D(bbEmissiveMap, bbUvOf(bbEmissiveMapM, BB_EMISSIVEMAP_UV)).rgb;
  #endif
  float bbShadowV = 1.0;
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    DirectionalLightShadow bbDs = directionalLightShadows[0];
    bbShadowV = getShadow(directionalShadowMap[0], bbDs.shadowMapSize, bbDs.shadowIntensity, bbDs.shadowBias, bbDs.shadowRadius, vDirectionalShadowCoord[0]);
  #endif
  #ifdef BB_GAMMA
    vec3 bbBaseColor = bbEncode(bbBaseLin);
    vec4 bbVcolV = vec4(bbEncode(vBbVcol.rgb), vBbVcol.a);
    vec3 bbEmissiveV = bbEncode(bbEmLin);
  #else
    vec3 bbBaseColor = bbBaseLin;
    vec4 bbVcolV = vBbVcol;
    vec3 bbEmissiveV = bbEmLin;
  #endif
  ${ret === 'vec4' ? `vec4 bbOut = ${call};` : `vec4 bbOut = vec4(${call}, bbAlphaV);`}
  vec3 c = bbOut.rgb;
  #if BB_CONVERT == 1
    c = bbDecode(clamp(c, 0.0, 1.0));
  #elif BB_CONVERT == 2
    c = bbEncode(c);
  #endif
  gl_FragColor = vec4(c, bbOut.a);
}
`
}

type Std = THREE.MeshStandardMaterial & { aoMapIntensity?: number }

function mapUniforms(o: Std): { uniforms: Record<string, THREE.IUniform>; defines: string[] } {
  const uniforms: Record<string, THREE.IUniform> = {}
  const defines: string[] = []
  const add = (name: string, key: keyof Std) => {
    const t = (o as unknown as Record<string, THREE.Texture | null | undefined>)[key as string] ?? null
    t?.updateMatrix()
    uniforms[`bb${name}`] = { value: t }
    uniforms[`bb${name}M`] = { value: t ? t.matrix.clone() : new THREE.Matrix3() }
    if (t) defines.push(`BB_${name.toUpperCase()}`, `BB_${name.toUpperCase()}_UV ${t.channel === 1 ? 1 : 0}`)
  }
  add('Map', 'map'); add('NormalMap', 'normalMap'); add('RoughMap', 'roughnessMap'); add('MetalMap', 'metalnessMap'); add('AoMap', 'aoMap'); add('EmissiveMap', 'emissiveMap')
  return { uniforms, defines }
}

/**
 * The shader material for one of the model's materials and one shader file. `extrude` pushes vertices along the
 * normal (a plugin part's outline pass).
 */
export function surfaceMaterial(orig: THREE.Material, s: ShaderSource, params: Record<string, unknown>, ctx: SurfaceContext, opts: { side?: THREE.Side; extrude?: number } = {}): SurfaceMaterial {
  const sig = checkEntry(s.file, s.src, s.entry, s.inputs, SURFACE_FIELDS)
  const binds = bindParams(s.file, s.src, params as never)
  const o = orig as Std
  const { uniforms: mapU, defines } = mapUniforms(o)
  if (s.space === 'gamma') defines.push('BB_GAMMA')
  defines.push(`BB_CONVERT ${s.space === ctx.work ? 0 : s.space === 'gamma' ? 1 : 2}`)
  const toColor = (h: string): [number, number, number] => {
    const c = new THREE.Color(h)
    if (s.space === 'gamma') c.convertLinearToSRGB()
    return [c.r, c.g, c.b]
  }
  const user: Record<string, THREE.IUniform> = {}
  const live: Array<{ u: THREE.IUniform; b: Extract<Bound, { kind: 'light' }> }> = []
  for (const [name, { decl, bound }] of binds) {
    if (bound.kind === 'texture') user[name] = { value: ctx.texture(bound.path) }
    else if (bound.kind === 'light') { const u = { value: ctx.light(bound.from, s.space) }; user[name] = u; live.push({ u, b: bound }) }
    else user[name] = { value: uniformValue(decl.type, bound.value, toColor) }
  }
  const base = o.color ? o.color.clone() : new THREE.Color(1, 1, 1)
  const material = new THREE.ShaderMaterial({
    name: (orig.name || 'material') + ' · lookdev',
    vertexShader: VERTEX,
    fragmentShader: fragment(s, sig.ret, defines),
    lights: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, {
      bbBaseFactor: { value: new THREE.Vector3(base.r, base.g, base.b) },
      bbOpacity: { value: o.opacity ?? 1 },
      bbAlphaTest: { value: o.alphaTest || 0 },
      bbEmissiveFactor: { value: o.emissive ? new THREE.Vector3(o.emissive.r * (o.emissiveIntensity ?? 1), o.emissive.g * (o.emissiveIntensity ?? 1), o.emissive.b * (o.emissiveIntensity ?? 1)) : new THREE.Vector3() },
      bbRoughness: { value: o.roughness ?? 1 },
      bbMetalness: { value: o.metalness ?? 0 },
      bbAoStrength: { value: o.aoMapIntensity ?? 1 },
      bbNormalScale: { value: o.normalScale ? o.normalScale.clone() : new THREE.Vector2(1, 1) },
      bbExtrude: { value: opts.extrude ?? 0 },
      bbTime: { value: 0 }
    }]),
    side: opts.side ?? orig.side,
    transparent: orig.transparent,
    depthWrite: orig.depthWrite,
    toneMapped: false
  })
  // merge() clones values: put the model's textures and the bound values back by reference
  Object.assign(material.uniforms, mapU, user)
  const usesTime = s.inputs.includes('time')
  return {
    material, file: s.file, usesTime,
    update: (time = 0) => {
      for (const { u, b } of live) u.value = ctx.light(b.from, s.space)
      material.uniforms.bbTime!.value = time
    },
    setParams: next => {
      for (const [name, { decl, bound }] of binds) {
        if (bound.kind !== 'value' || next[name] === undefined) continue
        material.uniforms[name]!.value = uniformValue(decl.type, next[name], toColor)
      }
      for (const { u, b } of live) u.value = ctx.light(b.from, s.space)
    }
  }
}

/* ───────────── opaque G-buffer (depth + view-space normal) ───────────── */

const GBUF_VERTEX = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#ifndef USE_UV1
attribute vec2 uv1;
#endif
varying vec2 vBbUv;
varying vec2 vBbUv1;
varying vec3 vBbViewNormal;
varying vec3 vBbViewPos;
varying float vBbDepth;
void main() {
  vBbUv = uv; vBbUv1 = uv1;
  #include <beginnormal_vertex>
  #include <morphinstance_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vBbViewNormal = normalize(transformedNormal);
  vBbViewPos = -mvPosition.xyz;
  vBbDepth = -mvPosition.z;
}
`

function gbufFragment(defines: string[]): string {
  return /* glsl */ `${defines.map(d => `#define ${d}`).join('\n')}
layout(location = 0) out highp vec4 bbOutDepth;
layout(location = 1) out highp vec4 bbOutNormal;
uniform float bbOpacity;
uniform float bbAlphaTest;
uniform vec2 bbNormalScale;
uniform sampler2D bbMap; uniform mat3 bbMapM;
uniform sampler2D bbNormalMap; uniform mat3 bbNormalMapM;
varying vec2 vBbUv;
varying vec2 vBbUv1;
varying vec3 vBbViewNormal;
varying vec3 vBbViewPos;
varying float vBbDepth;
vec2 bbUvOf(mat3 m, int set) { return (m * vec3(set == 1 ? vBbUv1 : vBbUv, 1.0)).xy; }
mat3 bbTangentFrame(vec3 eye, vec3 n, vec2 uv) {
  vec3 q0 = dFdx(eye), q1 = dFdy(eye);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 N = n;
  vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float scale = det == 0.0 ? 0.0 : inversesqrt(det);
  return mat3(T * scale, B * scale, N);
}
void main() {
  vec4 bbTex = vec4(1.0);
  #ifdef BB_MAP
    bbTex = texture2D(bbMap, bbUvOf(bbMapM, BB_MAP_UV));
  #endif
  if (bbOpacity * bbTex.a < bbAlphaTest) discard;
  float bbFace = gl_FrontFacing ? 1.0 : -1.0;
  #ifdef BB_FLAT_SHADING
    vec3 bbVN = normalize(cross(dFdx(-vBbViewPos), dFdy(-vBbViewPos)));
  #else
    vec3 bbVN = normalize(vBbViewNormal) * bbFace;
  #endif
  #ifdef BB_NORMALMAP
    vec2 bbNUv = bbUvOf(bbNormalMapM, BB_NORMALMAP_UV);
    mat3 tbn = bbTangentFrame(-vBbViewPos, bbVN, bbNUv);
    tbn[0] *= bbFace; tbn[1] *= bbFace;
    vec3 mapN = texture2D(bbNormalMap, bbNUv).xyz * 2.0 - 1.0;
    mapN.xy *= bbNormalScale;
    bbVN = normalize(tbn * mapN);
  #endif
  bbOutDepth = vec4(vBbDepth, vBbDepth, vBbDepth, 1.0);
  bbOutNormal = vec4(bbVN, 1.0);
}
`
}

/**
 * MRT G-buffer material for one of the model's original materials (attachment 0: linear view-space depth in metres;
 * attachment 1: unit view-space normal). Respects skinning, morph targets, alpha cut-out, normal maps and sides.
 * Returns null for alpha-blended (`transparent: true`) materials, which do not write into the opaque G-buffer.
 */
export function gbufferMaterial(orig: THREE.Material): THREE.ShaderMaterial | null {
  if (orig.transparent) return null
  const o = orig as Std
  const uniforms: Record<string, THREE.IUniform> = {
    bbOpacity: { value: o.opacity ?? 1 },
    bbAlphaTest: { value: o.alphaTest || 0 },
    bbNormalScale: { value: o.normalScale ? o.normalScale.clone() : new THREE.Vector2(1, 1) }
  }
  const defines: string[] = []
  if (o.flatShading) defines.push('BB_FLAT_SHADING')
  const add = (name: string, key: 'map' | 'normalMap') => {
    const t = o[key] ?? null
    t?.updateMatrix()
    uniforms[`bb${name}`] = { value: t }
    uniforms[`bb${name}M`] = { value: t ? t.matrix.clone() : new THREE.Matrix3() }
    if (t) defines.push(`BB_${name.toUpperCase()}`, `BB_${name.toUpperCase()}_UV ${t.channel === 1 ? 1 : 0}`)
  }
  add('Map', 'map')
  add('NormalMap', 'normalMap')
  return new THREE.ShaderMaterial({
    name: (orig.name || 'material') + ' · gbuffer',
    glslVersion: THREE.GLSL3,
    vertexShader: GBUF_VERTEX,
    fragmentShader: gbufFragment(defines),
    uniforms,
    side: orig.side,
    transparent: false,
    depthTest: true,
    depthWrite: true,
    toneMapped: false
  })
}

/** Full-screen MRT clear material for the G-buffer (depth = 65000 m, alpha = 0; normal = 0, alpha = 0). */
export const GBUF_EMPTY_DEPTH = 65000.0
export function gbufferClearMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `layout(location = 0) out highp vec4 bbOutDepth;
layout(location = 1) out highp vec4 bbOutNormal;
void main() {
  bbOutDepth = vec4(${GBUF_EMPTY_DEPTH.toFixed(1)}, ${GBUF_EMPTY_DEPTH.toFixed(1)}, ${GBUF_EMPTY_DEPTH.toFixed(1)}, 0.0);
  bbOutNormal = vec4(0.0, 0.0, 0.0, 0.0);
}`,
    depthTest: false, depthWrite: false, toneMapped: false
  })
}

/** The built-in「unlit」shading: the base colour as it is (ADR-075 §5). */
export const UNLIT_GLSL = 'vec4 bbUnlit(vec3 baseColor, float alpha) { return vec4(baseColor, alpha); }'
