/**
 * LookDev documents (ADR-075): one preset of lights, shading, post, background, colour space and coordinates.
 * The same JSON comes from three places — the plugin's built-ins, `*.lookdev.json` files in the library, and web
 * plugins (`LookdevContribution.presets`). `parseLookdev` checks every field and names the one that is wrong;
 * nothing is ignored and nothing falls back. Pure: used by the viewer and by the server (render inputs, §11).
 */

export type Space = 'linear' | 'gamma'
export type Coordinates = 'blender' | 'gltf' | 'unity' | 'babylon' | 'unreal'
export type Vec3 = [number, number, number]
export type Follow = 'world' | 'camera'

interface LightBase { id: string; enabled: boolean; follow: Follow }
/** Shadow map settings of a light (ADR-113): `shadow` may be written as `{ size?, extent?, center? }` instead of `true`. */
export interface ShadowMap {
  /** Edge of the shadow map in pixels: one of `SHADOW_MAP_SIZES`, 2048 when not written. */
  size: number
  /** Half-width the shadow covers, in the LookDev's length unit; computed by the viewer when not written. */
  extent?: number
  /** Where the shadow covers, in the LookDev's coordinates; computed by the viewer when not written. */
  center?: Vec3
}
export const SHADOW_MAP_SIZES = [512, 1024, 2048, 4096, 8192] as const
export interface EnvironmentLight extends LightBase { type: 'environment'; hdr: string; strength: number; rotation: number }
export interface HemisphereLight extends LightBase { type: 'hemisphere'; sky: string; ground: string; strength: number }
/** `shadow` is true when the file writes `true` or a settings object; `shadowMap` is always there (default `{ size: 2048 }`). */
export interface SunLight extends LightBase { type: 'sun'; color: string; strength: number; direction: Vec3; shadow: boolean; shadowMap: ShadowMap }
export interface PointLight extends LightBase { type: 'point'; color: string; power: number; position: Vec3; radius: number; shadow: boolean; shadowMap: ShadowMap }
export interface SpotLight extends LightBase {
  type: 'spot'; color: string; power: number; position: Vec3; radius: number; shadow: boolean; shadowMap: ShadowMap
  direction: Vec3; angle: number; blend: number
}
export type Light = EnvironmentLight | HemisphereLight | SunLight | PointLight | SpotLight
export type LightType = Light['type']

/** A GLSL file in the library (path relative to the document) or a plugin part `<plugin id>:<name>`. */
export interface GlslRef { file: string; entry: string; inputs: string[]; space: Space }
/** Built-in shading, a library shader file, or a plugin part. */
export type ShaderRef = 'pbr' | 'unlit' | GlslRef | { part: string }

export type ParamValue = number | boolean | number[] | string | { texture: string } | { from: string }
export type Params = Record<string, ParamValue>

export interface Match { file?: string; path?: string; tag?: string; material?: string }
export interface ShadingRule { match: Match; shader?: ShaderRef; params?: Params }
export interface Shading { default: { shader: ShaderRef; params: Params }; rules: ShadingRule[] }

export type ToneMode = 'aces' | 'agx' | 'neutral' | 'reinhard' | 'none'
/** A post step; `id` (optional, unique in the document) lets a scene address it as `post.steps.<id>` (ADR-113). */
export type PostStep =
  | { id?: string; type: 'antialias'; enabled: boolean; samples: number; fxaa: boolean }
  | { id?: string; type: 'bloom'; enabled: boolean; threshold: number; strength: number; radius: number; scale: number }
  | { id?: string; type: 'exposure'; enabled: boolean; ev: number }
  | { id?: string; type: 'tonemap'; enabled: boolean; mode: ToneMode }
  | { id?: string; type: 'color'; enabled: boolean; contrast: number; saturation: number }
  | { id?: string; type: 'lut'; enabled: boolean; file: string; strength: number }
  | { id?: string; type: 'vignette'; enabled: boolean; strength: number; radius: number; color: string }
  | { id?: string; type: 'sharpen'; enabled: boolean; edge: number }
  | { id?: string; type: 'shader'; enabled: boolean; shader: GlslRef; params: Params }
  | { id?: string; type: 'part'; enabled: boolean; part: string; params: Params }
export type PostStepType = PostStep['type']

export type PostPreset = 'babylon' | 'three'
export type Post = { steps: PostStep[] } | { preset: PostPreset; values: Record<string, unknown> }

export type ResolutionFilter = 'linear' | 'nearest'
/** Optional internal render-target resolution (by fixed height or viewport scale) and composite sampling filter. */
export type ResolutionConfig =
  | { enabled: boolean; height: number; filter: ResolutionFilter }
  | { enabled: boolean; scale: number; filter: ResolutionFilter }

export type Background =
  | { type: 'environment'; opacity: number; blur: number; strength: number; color: string; post: boolean }
  | { type: 'color'; color: string; post: boolean }
  | { type: 'transparent' }
  | { type: 'shader'; shader: GlslRef | { part: string }; params: Params; post: boolean }

export interface LookdevDoc {
  bowerbird: 'lookdev'
  version: 1
  name: string
  space: Space
  coordinates: Coordinates
  resolution?: ResolutionConfig
  lights: Light[]
  shading: Shading
  post: Post
  background: Background
}

/** Fields a custom shading function can ask for (ADR-075 §5), with their GLSL types. */
export const SURFACE_FIELDS = {
  baseColor: 'vec3', alpha: 'float', normal: 'vec3', geometryNormal: 'vec3', viewDir: 'vec3', position: 'vec3',
  uv: 'vec2', uv1: 'vec2', vertexColor: 'vec4', roughness: 'float', metalness: 'float', occlusion: 'float',
  emissive: 'vec3', shadow: 'float', time: 'float'
} as const
/** Fields a custom post step can ask for: the previous image, uv, resolution, colour, opaque depth, view normal, time. */
export const POST_FIELDS = {
  source: 'sampler2D', uv: 'vec2', resolution: 'vec2', color: 'vec4',
  depth: 'sampler2D', normal: 'sampler2D', time: 'float'
} as const
/** Fields a custom background can ask for. */
export const BACKGROUND_FIELDS = { viewDir: 'vec3', uv: 'vec2', resolution: 'vec2', time: 'float' } as const

/* ───────────── errors ───────────── */

/** Why a document was refused; the viewer turns `code` into a sentence in the page language. */
export type LookdevErrorCode =
  | 'json' | 'notLookdev' | 'version' | 'unknownField' | 'required' | 'type' | 'enum' | 'range'
  | 'duplicateId' | 'unknownLight' | 'unknownLightField' | 'unknownParam' | 'unknownStep' | 'resolutionConflict'
  | 'duplicateStepId'

export class LookdevError extends Error {
  constructor(readonly field: string, readonly code: LookdevErrorCode, readonly detail: Record<string, string | number> = {}) {
    super(`${field || '(document)'}: ${code}${Object.keys(detail).length ? ' ' + JSON.stringify(detail) : ''}`)
    this.name = 'LookdevError'
  }
}

/* ───────────── helpers ───────────── */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function obj(v: unknown, f: string): Obj { if (!isObj(v)) throw new LookdevError(f, 'type', { expected: 'object' }); return v }
function known(o: Obj, f: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new LookdevError(join(f, k), 'unknownField', { allowed: keys.join(', ') })
}
function join(f: string, k: string | number): string { return typeof k === 'number' ? `${f}[${k}]` : f ? `${f}.${k}` : k }

function num(v: unknown, f: string, min = -Infinity, max = Infinity): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new LookdevError(f, 'type', { expected: 'number' })
  if (v < min || v > max) throw new LookdevError(f, 'range', { min, max })
  return v
}
function optNum(o: Obj, k: string, f: string, def: number, min?: number, max?: number): number {
  return o[k] === undefined ? def : num(o[k], join(f, k), min, max)
}
function str(v: unknown, f: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new LookdevError(f, 'type', { expected: 'string' })
  return v
}
function bool(v: unknown, f: string): boolean { if (typeof v !== 'boolean') throw new LookdevError(f, 'type', { expected: 'boolean' }); return v }
function optBool(o: Obj, k: string, f: string, def: boolean): boolean { return o[k] === undefined ? def : bool(o[k], join(f, k)) }
function oneOf<T extends string>(v: unknown, f: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new LookdevError(f, 'enum', { allowed: list.join(', ') })
  return v as T
}
const HEX = /^#[0-9a-f]{6}$/i
export function isColor(v: unknown): v is string { return typeof v === 'string' && HEX.test(v) }
function color(v: unknown, f: string): string { if (!isColor(v)) throw new LookdevError(f, 'type', { expected: '#RRGGBB' }); return v.toUpperCase() }
function vec3(v: unknown, f: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new LookdevError(f, 'type', { expected: 'number[3]' })
  return v.map((x, i) => num(x, join(f, i))) as Vec3
}
function required(o: Obj, k: string, f: string): unknown { if (o[k] === undefined) throw new LookdevError(join(f, k), 'required'); return o[k] }

/* ───────────── parts ───────────── */

const SPACES: readonly Space[] = ['linear', 'gamma']
const COORDS: readonly Coordinates[] = ['blender', 'gltf', 'unity', 'babylon', 'unreal']
const TONES: readonly ToneMode[] = ['aces', 'agx', 'neutral', 'reinhard', 'none']
const PRESETS: readonly PostPreset[] = ['babylon', 'three']
const LIGHT_TYPES: readonly LightType[] = ['environment', 'hemisphere', 'sun', 'point', 'spot']
/** A plugin part name: `<plugin id>:<name>`. */
const PART = /^[a-z0-9][a-z0-9._-]*:[A-Za-z0-9._-]+$/

function glslRef(v: unknown, f: string, fields: Record<string, string>): GlslRef {
  const o = obj(v, f)
  known(o, f, ['file', 'entry', 'inputs', 'space'])
  const file = str(required(o, 'file', f), join(f, 'file'))
  const entry = str(required(o, 'entry', f), join(f, 'entry'))
  if (!/^[A-Za-z_]\w*$/.test(entry)) throw new LookdevError(join(f, 'entry'), 'type', { expected: 'GLSL identifier' })
  const inputs = required(o, 'inputs', f)
  if (!Array.isArray(inputs)) throw new LookdevError(join(f, 'inputs'), 'type', { expected: 'string[]' })
  const names = Object.keys(fields)
  inputs.forEach((x, i) => oneOf(x, join(join(f, 'inputs'), i), names))
  return { file, entry, inputs: inputs as string[], space: oneOf(o.space ?? 'linear', join(f, 'space'), SPACES) }
}

function partRef(v: unknown, f: string): { part: string } {
  const o = obj(v, f)
  known(o, f, ['part'])
  const p = str(required(o, 'part', f), join(f, 'part'))
  if (!PART.test(p)) throw new LookdevError(join(f, 'part'), 'type', { expected: '<plugin id>:<name>' })
  return { part: p }
}

function shaderRef(v: unknown, f: string): ShaderRef {
  if (v === 'pbr' || v === 'unlit') return v
  if (typeof v === 'string') throw new LookdevError(f, 'enum', { allowed: 'pbr, unlit, { file… }, { part }' })
  return isObj(v) && 'part' in v ? partRef(v, f) : glslRef(v, f, SURFACE_FIELDS)
}

function paramValue(v: unknown, f: string): ParamValue {
  if (typeof v === 'number') return num(v, f)
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') return color(v, f)
  if (Array.isArray(v)) {
    if (v.length < 2 || v.length > 4) throw new LookdevError(f, 'type', { expected: 'number[2..4]' })
    return v.map((x, i) => num(x, join(f, i)))
  }
  const o = obj(v, f)
  if ('texture' in o) { known(o, f, ['texture']); return { texture: str(o.texture, join(f, 'texture')) } }
  if ('from' in o) {
    known(o, f, ['from'])
    const from = str(o.from, join(f, 'from'))
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z]+$/.test(from)) throw new LookdevError(join(f, 'from'), 'type', { expected: '<light id>.<field>' })
    return { from }
  }
  throw new LookdevError(f, 'type', { expected: 'number | boolean | number[] | #RRGGBB | { texture } | { from }' })
}

function params(v: unknown, f: string): Params {
  if (v === undefined) return {}
  const o = obj(v, f)
  const out: Params = {}
  for (const [k, x] of Object.entries(o)) {
    if (!/^[A-Za-z_]\w*$/.test(k)) throw new LookdevError(join(f, k), 'type', { expected: 'GLSL identifier' })
    out[k] = paramValue(x, join(f, k))
  }
  return out
}

/** Fields each light type may carry, for `{ from: "<id>.<field>" }`. */
export const LIGHT_FIELDS: Record<LightType, readonly string[]> = {
  environment: ['strength', 'rotation'],
  hemisphere: ['sky', 'ground', 'strength'],
  sun: ['color', 'strength', 'direction'],
  point: ['color', 'power', 'position', 'radius'],
  spot: ['color', 'power', 'position', 'radius', 'direction', 'angle', 'blend']
}

/** `shadow`: `true` / `false`, or `{ size?, extent?, center? }` (which means `true`). */
function shadowOf(o: Obj, f: string): { shadow: boolean; shadowMap: ShadowMap } {
  const v = o.shadow
  const sf = join(f, 'shadow')
  if (v === undefined || typeof v === 'boolean') return { shadow: v === true, shadowMap: { size: 2048 } }
  if (!isObj(v)) throw new LookdevError(sf, 'type', { expected: 'boolean | { size, extent, center }' })
  known(v, sf, ['size', 'extent', 'center'])
  const size = v.size === undefined ? 2048 : v.size
  if (typeof size !== 'number' || !(SHADOW_MAP_SIZES as readonly number[]).includes(size)) {
    throw new LookdevError(join(sf, 'size'), 'enum', { allowed: SHADOW_MAP_SIZES.join(', ') })
  }
  const shadowMap: ShadowMap = { size }
  if (v.extent !== undefined) {
    const extent = num(v.extent, join(sf, 'extent'), 0)
    if (extent <= 0) throw new LookdevError(join(sf, 'extent'), 'range', { min: 0, max: Infinity })
    shadowMap.extent = extent
  }
  if (v.center !== undefined) shadowMap.center = vec3(v.center, join(sf, 'center'))
  return { shadow: true, shadowMap }
}

function light(v: unknown, f: string): Light {
  const o = obj(v, f)
  const type = oneOf(required(o, 'type', f), join(f, 'type'), LIGHT_TYPES)
  const id = str(required(o, 'id', f), join(f, 'id'))
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new LookdevError(join(f, 'id'), 'type', { expected: 'letters, digits, - or _' })
  const enabled = optBool(o, 'enabled', f, true)
  const follow = oneOf(o.follow ?? 'world', join(f, 'follow'), ['world', 'camera'] as const)
  const base = { id, enabled, follow }
  const k = (keys: string[]) => known(o, f, ['type', 'id', 'enabled', 'follow', ...keys])
  switch (type) {
    case 'environment':
      k(['hdr', 'strength', 'rotation'])
      return { ...base, type, hdr: str(required(o, 'hdr', f), join(f, 'hdr')), strength: optNum(o, 'strength', f, 1, 0), rotation: optNum(o, 'rotation', f, 0) }
    case 'hemisphere':
      k(['sky', 'ground', 'strength'])
      return { ...base, type, sky: color(required(o, 'sky', f), join(f, 'sky')), ground: color(required(o, 'ground', f), join(f, 'ground')), strength: optNum(o, 'strength', f, 1, 0) }
    case 'sun':
      k(['color', 'strength', 'direction', 'shadow'])
      return {
        ...base, type, color: o.color === undefined ? '#FFFFFF' : color(o.color, join(f, 'color')), strength: optNum(o, 'strength', f, 1, 0),
        direction: vec3(required(o, 'direction', f), join(f, 'direction')), ...shadowOf(o, f)
      }
    case 'point':
    case 'spot': {
      const extra = type === 'spot' ? ['direction', 'angle', 'blend'] : []
      k(['color', 'power', 'position', 'radius', 'shadow', ...extra])
      const p = {
        ...base, color: o.color === undefined ? '#FFFFFF' : color(o.color, join(f, 'color')), power: optNum(o, 'power', f, 100, 0),
        position: vec3(required(o, 'position', f), join(f, 'position')), radius: optNum(o, 'radius', f, 0.1, 0), ...shadowOf(o, f)
      }
      if (type === 'point') return { ...p, type }
      return {
        ...p, type, direction: vec3(required(o, 'direction', f), join(f, 'direction')),
        angle: optNum(o, 'angle', f, 45, 1, 180), blend: optNum(o, 'blend', f, 0.15, 0, 1)
      }
    }
  }
}

function match(v: unknown, f: string): Match {
  const o = obj(v, f)
  known(o, f, ['file', 'path', 'tag', 'material'])
  const m: Match = {}
  for (const k of ['file', 'path', 'tag', 'material'] as const) if (o[k] !== undefined) m[k] = str(o[k], join(f, k))
  if (!Object.keys(m).length) throw new LookdevError(f, 'required', { one: 'file, path, tag, material' })
  return m
}

function shading(v: unknown, f: string): Shading {
  if (v === undefined) return { default: { shader: 'pbr', params: {} }, rules: [] }
  const o = obj(v, f)
  known(o, f, ['default', 'rules'])
  const d = obj(o.default ?? { shader: 'pbr' }, join(f, 'default'))
  known(d, join(f, 'default'), ['shader', 'params'])
  const def = { shader: shaderRef(d.shader ?? 'pbr', join(join(f, 'default'), 'shader')), params: params(d.params, join(join(f, 'default'), 'params')) }
  const rulesRaw = o.rules ?? []
  if (!Array.isArray(rulesRaw)) throw new LookdevError(join(f, 'rules'), 'type', { expected: 'array' })
  const rules = rulesRaw.map((r, i): ShadingRule => {
    const rf = join(join(f, 'rules'), i)
    const ro = obj(r, rf)
    known(ro, rf, ['match', 'shader', 'params'])
    const rule: ShadingRule = { match: match(required(ro, 'match', rf), join(rf, 'match')) }
    if (ro.shader !== undefined) rule.shader = shaderRef(ro.shader, join(rf, 'shader'))
    if (ro.params !== undefined) rule.params = params(ro.params, join(rf, 'params'))
    return rule
  })
  return { default: def, rules }
}

const STEP_TYPES: readonly PostStepType[] = ['antialias', 'bloom', 'exposure', 'tonemap', 'color', 'lut', 'vignette', 'sharpen', 'shader', 'part']

function step(v: unknown, f: string): PostStep {
  const o = obj(v, f)
  const type = oneOf(required(o, 'type', f), join(f, 'type'), STEP_TYPES)
  const s = stepBody(o, f, type)
  return o.id === undefined ? s : { id: str(o.id, join(f, 'id')), ...s }
}

function stepBody(o: Obj, f: string, type: PostStepType): PostStep {
  const enabled = optBool(o, 'enabled', f, true)
  const k = (keys: string[]) => known(o, f, ['type', 'id', 'enabled', ...keys])
  switch (type) {
    case 'antialias': k(['samples', 'fxaa']); return { type, enabled, samples: optNum(o, 'samples', f, 4, 0, 16), fxaa: optBool(o, 'fxaa', f, false) }
    case 'bloom':
      k(['threshold', 'strength', 'radius', 'scale'])
      return { type, enabled, threshold: optNum(o, 'threshold', f, 1, 0), strength: optNum(o, 'strength', f, 0.3, 0), radius: optNum(o, 'radius', f, 64, 1, 512), scale: optNum(o, 'scale', f, 0.5, 0.05, 1) }
    case 'exposure': k(['ev']); return { type, enabled, ev: optNum(o, 'ev', f, 0, -10, 10) }
    case 'tonemap': k(['mode']); return { type, enabled, mode: oneOf(o.mode ?? 'aces', join(f, 'mode'), TONES) }
    case 'color': k(['contrast', 'saturation']); return { type, enabled, contrast: optNum(o, 'contrast', f, 1, 0, 4), saturation: optNum(o, 'saturation', f, 1, 0, 4) }
    case 'lut': k(['file', 'strength']); return { type, enabled, file: str(required(o, 'file', f), join(f, 'file')), strength: optNum(o, 'strength', f, 1, 0, 1) }
    case 'vignette':
      k(['strength', 'radius', 'color'])
      return { type, enabled, strength: optNum(o, 'strength', f, 0.5, 0, 1), radius: optNum(o, 'radius', f, 0.5, 0, 1), color: o.color === undefined ? '#000000' : color(o.color, join(f, 'color')) }
    case 'sharpen': k(['edge']); return { type, enabled, edge: optNum(o, 'edge', f, 0.3, 0, 4) }
    case 'shader': k(['shader', 'params']); return { type, enabled, shader: glslRef(required(o, 'shader', f), join(f, 'shader'), POST_FIELDS), params: params(o.params, join(f, 'params')) }
    case 'part': {
      k(['part', 'params'])
      const part = partRef({ part: required(o, 'part', f) }, f).part
      return { type, enabled, part, params: params(o.params, join(f, 'params')) }
    }
  }
}

const RES_FILTERS: readonly ResolutionFilter[] = ['linear', 'nearest']

function resolution(v: unknown, f: string): ResolutionConfig | undefined {
  if (v === undefined) return undefined
  const o = obj(v, f)
  known(o, f, ['enabled', 'height', 'scale', 'filter'])
  const hasH = o.height !== undefined
  const hasS = o.scale !== undefined
  if (hasH === hasS) throw new LookdevError(f, 'resolutionConflict')
  const enabled = optBool(o, 'enabled', f, true)
  const filter = oneOf(o.filter ?? 'linear', join(f, 'filter'), RES_FILTERS)
  if (hasH) {
    const h = num(o.height, join(f, 'height'), 1, 4096)
    if (!Number.isInteger(h)) throw new LookdevError(join(f, 'height'), 'type', { expected: 'integer' })
    return { enabled, height: h, filter }
  }
  const s = num(o.scale, join(f, 'scale'), 0.1, 2)
  return { enabled, scale: s, filter }
}

function post(v: unknown, f: string): Post {
  if (v === undefined) return { steps: [] }
  const o = obj(v, f)
  if ('preset' in o) {
    known(o, f, ['preset', 'values'])
    const preset = oneOf(o.preset, join(f, 'preset'), PRESETS)
    const values = o.values === undefined ? {} : obj(o.values, join(f, 'values'))
    return { preset, values: checkPresetValues(preset, values, join(f, 'values')) }
  }
  known(o, f, ['steps'])
  const raw = o.steps ?? []
  if (!Array.isArray(raw)) throw new LookdevError(join(f, 'steps'), 'type', { expected: 'array' })
  const steps = raw.map((s, i) => step(s, join(join(f, 'steps'), i)))
  const ids = new Set<string>()
  steps.forEach((s, i) => {
    if (s.id === undefined) return
    if (ids.has(s.id)) throw new LookdevError(join(join(join(f, 'steps'), i), 'id'), 'duplicateStepId', { id: s.id })
    ids.add(s.id)
  })
  return { steps }
}

function background(v: unknown, f: string): Background {
  if (v === undefined) return { type: 'environment', opacity: 1, blur: 0.4, strength: 1, color: '#2A2C31', post: true }
  const o = obj(v, f)
  if ('shader' in o && o.type === undefined) o.type = 'shader'
  const type = oneOf(required(o, 'type', f), join(f, 'type'), ['environment', 'color', 'transparent', 'shader'] as const)
  switch (type) {
    case 'environment':
      known(o, f, ['type', 'opacity', 'blur', 'strength', 'color', 'post'])
      return {
        type, opacity: optNum(o, 'opacity', f, 1, 0, 1), blur: optNum(o, 'blur', f, 0, 0, 1), strength: optNum(o, 'strength', f, 1, 0),
        color: o.color === undefined ? '#2A2C31' : color(o.color, join(f, 'color')), post: optBool(o, 'post', f, true)
      }
    case 'color':
      known(o, f, ['type', 'color', 'post'])
      return { type, color: color(required(o, 'color', f), join(f, 'color')), post: optBool(o, 'post', f, true) }
    case 'transparent':
      known(o, f, ['type'])
      return { type }
    case 'shader': {
      known(o, f, ['type', 'shader', 'params', 'post'])
      const s = required(o, 'shader', f)
      const shader = isObj(s) && 'part' in s ? partRef(s, join(f, 'shader')) : glslRef(s, join(f, 'shader'), BACKGROUND_FIELDS)
      return { type, shader, params: params(o.params, join(f, 'params')), post: optBool(o, 'post', f, true) }
    }
  }
}

/* ───────────── engine presets (ADR-075 §6) ───────────── */

/**
 * The parameters an engine preset takes, with their kind and default — named and meant as in that engine, so numbers
 * copy over from the game's code. Babylon: DefaultRenderingPipeline with hdr = false (ADR-079): image processing runs
 * per pixel in the materials, then bloom, then sharpen. three: EffectComposer RenderPass → (UnrealBloomPass) → OutputPass.
 */
export const PRESET_VALUES: Record<PostPreset, Record<string, { kind: 'number' | 'boolean' | 'color' | 'enum'; def: number | boolean | string; enum?: readonly string[]; min?: number; max?: number }>> = {
  babylon: {
    samples: { kind: 'number', def: 1, min: 1, max: 16 },
    fxaaEnabled: { kind: 'boolean', def: false },
    bloomEnabled: { kind: 'boolean', def: false },
    bloomThreshold: { kind: 'number', def: 0.9, min: 0 },
    bloomWeight: { kind: 'number', def: 0.15, min: 0 },
    bloomKernel: { kind: 'number', def: 64, min: 1, max: 512 },
    bloomScale: { kind: 'number', def: 0.5, min: 0.05, max: 1 },
    imageProcessingEnabled: { kind: 'boolean', def: true },
    exposure: { kind: 'number', def: 1, min: 0 },
    contrast: { kind: 'number', def: 1, min: 0, max: 4 },
    toneMappingEnabled: { kind: 'boolean', def: false },
    toneMappingType: { kind: 'enum', def: 'standard', enum: ['standard', 'aces', 'khr_pbr_neutral'] },
    vignetteEnabled: { kind: 'boolean', def: false },
    vignetteWeight: { kind: 'number', def: 1.5, min: 0 },
    vignetteStretch: { kind: 'number', def: 0, min: 0, max: 1 },
    vignetteColor: { kind: 'color', def: '#000000' },
    vignetteCameraFov: { kind: 'number', def: 0.5, min: 0.01, max: 3.1 },
    vignetteCenterX: { kind: 'number', def: 0 },
    vignetteCenterY: { kind: 'number', def: 0 },
    vignetteBlendMode: { kind: 'enum', def: 'multiply', enum: ['multiply', 'opaque'] },
    colorCurvesEnabled: { kind: 'boolean', def: false },
    globalHue: { kind: 'number', def: 30, min: 0, max: 360 },
    globalDensity: { kind: 'number', def: 0, min: -100, max: 100 },
    globalSaturation: { kind: 'number', def: 0, min: -100, max: 100 },
    globalExposure: { kind: 'number', def: 0, min: -100, max: 100 },
    highlightsHue: { kind: 'number', def: 30, min: 0, max: 360 },
    highlightsDensity: { kind: 'number', def: 0, min: -100, max: 100 },
    highlightsSaturation: { kind: 'number', def: 0, min: -100, max: 100 },
    highlightsExposure: { kind: 'number', def: 0, min: -100, max: 100 },
    midtonesHue: { kind: 'number', def: 30, min: 0, max: 360 },
    midtonesDensity: { kind: 'number', def: 0, min: -100, max: 100 },
    midtonesSaturation: { kind: 'number', def: 0, min: -100, max: 100 },
    midtonesExposure: { kind: 'number', def: 0, min: -100, max: 100 },
    shadowsHue: { kind: 'number', def: 30, min: 0, max: 360 },
    shadowsDensity: { kind: 'number', def: 0, min: -100, max: 100 },
    shadowsSaturation: { kind: 'number', def: 0, min: -100, max: 100 },
    shadowsExposure: { kind: 'number', def: 0, min: -100, max: 100 },
    sharpenEnabled: { kind: 'boolean', def: false },
    edgeAmount: { kind: 'number', def: 0.3, min: 0 },
    colorAmount: { kind: 'number', def: 1, min: 0 }
  },
  three: {
    samples: { kind: 'number', def: 4, min: 0, max: 16 },
    toneMapping: { kind: 'enum', def: 'aces', enum: ['aces', 'agx', 'neutral', 'reinhard', 'none'] },
    toneMappingExposure: { kind: 'number', def: 1, min: 0 },
    bloomEnabled: { kind: 'boolean', def: false },
    bloomStrength: { kind: 'number', def: 1, min: 0 },
    bloomRadius: { kind: 'number', def: 0, min: 0, max: 1 },
    bloomThreshold: { kind: 'number', def: 0, min: 0 }
  }
}

function checkPresetValues(preset: PostPreset, v: Obj, f: string): Record<string, unknown> {
  const spec = PRESET_VALUES[preset]
  const out: Record<string, unknown> = {}
  for (const [k, def] of Object.entries(spec)) out[k] = def.def
  for (const [k, x] of Object.entries(v)) {
    const s = spec[k]
    const kf = join(f, k)
    if (!s) throw new LookdevError(kf, 'unknownField', { allowed: Object.keys(spec).join(', ') })
    out[k] = s.kind === 'number' ? num(x, kf, s.min, s.max) : s.kind === 'boolean' ? bool(x, kf) : s.kind === 'color' ? color(x, kf) : oneOf(x, kf, s.enum!)
  }
  return out
}

/* ───────────── document ───────────── */

/** Check a parsed JSON value as a LookDev document; throws `LookdevError` naming the field. */
export function checkLookdev(v: unknown): LookdevDoc {
  const o = obj(v, '')
  known(o, '', ['bowerbird', 'version', 'name', 'space', 'coordinates', 'resolution', 'lights', 'shading', 'post', 'background'])
  if (o.bowerbird !== 'lookdev') throw new LookdevError('bowerbird', 'notLookdev')
  if (o.version !== 1) throw new LookdevError('version', 'version', { supported: 1 })
  const lightsRaw = o.lights ?? []
  if (!Array.isArray(lightsRaw)) throw new LookdevError('lights', 'type', { expected: 'array' })
  const lights = lightsRaw.map((l, i) => light(l, join('lights', i)))
  const ids = new Set<string>()
  lights.forEach((l, i) => { if (ids.has(l.id)) throw new LookdevError(join(join('lights', i), 'id'), 'duplicateId', { id: l.id }); ids.add(l.id) })
  const res = resolution(o.resolution, 'resolution')
  const doc: LookdevDoc = {
    bowerbird: 'lookdev',
    version: 1,
    name: str(required(o, 'name', ''), 'name'),
    space: oneOf(o.space ?? 'linear', 'space', SPACES),
    coordinates: oneOf(o.coordinates ?? 'blender', 'coordinates', COORDS),
    ...(res ? { resolution: res } : {}),
    lights,
    shading: shading(o.shading, 'shading'),
    post: post(o.post, 'post'),
    background: background(o.background, 'background')
  }
  if (doc.space === 'gamma') {
    for (const [i, s] of postSteps(doc).entries()) if (s.type === 'tonemap' && s.enabled && s.mode !== 'none') throw new LookdevError(`post.steps[${i}].mode`, 'enum', { allowed: 'none (gamma)' })
  }
  if (doc.space === 'gamma') {
    // built-in PBR is linear light: in a gamma LookDev it would write linear values as if they were display values
    if (doc.shading.default.shader === 'pbr') throw new LookdevError('shading.default.shader', 'enum', { allowed: 'unlit, { file… }, { part } (gamma)' })
    doc.shading.rules.forEach((r, i) => { if (r.shader === 'pbr') throw new LookdevError(`shading.rules[${i}].shader`, 'enum', { allowed: 'unlit, { file… }, { part } (gamma)' }) })
  }
  checkBindings(doc)
  return doc
}

/** Parse the text of a `*.lookdev.json`. */
export function parseLookdev(text: string): LookdevDoc {
  let v: unknown
  try { v = JSON.parse(text) } catch (e) { throw new LookdevError('', 'json', { reason: (e as Error).message }) }
  return checkLookdev(v)
}

/** `{ from: "<id>.<field>" }` must name a light of this document and one of its fields. */
function checkBindings(doc: LookdevDoc): void {
  const byId = new Map(doc.lights.map(l => [l.id, l]))
  const check = (p: Params, f: string) => {
    for (const [k, v] of Object.entries(p)) {
      if (typeof v !== 'object' || Array.isArray(v) || !('from' in v)) continue
      const [id, field] = v.from.split('.') as [string, string]
      const l = byId.get(id)
      if (!l) throw new LookdevError(`${f}.${k}.from`, 'unknownLight', { id })
      if (!LIGHT_FIELDS[l.type].includes(field)) throw new LookdevError(`${f}.${k}.from`, 'unknownLightField', { field, allowed: LIGHT_FIELDS[l.type].join(', ') })
    }
  }
  check(doc.shading.default.params, 'shading.default.params')
  doc.shading.rules.forEach((r, i) => r.params && check(r.params, `shading.rules[${i}].params`))
  if ('steps' in doc.post) doc.post.steps.forEach((s, i) => { if (s.type === 'shader' || s.type === 'part') check(s.params, `post.steps[${i}].params`) })
  if (doc.background.type === 'shader') check(doc.background.params, 'background.params')
}

/** The explicit steps (engine presets are expanded by the renderer, so they list none here). */
export function postSteps(doc: LookdevDoc): PostStep[] { return 'steps' in doc.post ? doc.post.steps : [] }

/** Library files a document names, relative to the document (shaders, textures, HDRs, LUTs) — the render inputs (§11). */
export function referencedFiles(doc: LookdevDoc): string[] {
  const out = new Set<string>()
  const glsl = (s: unknown) => { if (s && typeof s === 'object' && 'file' in (s as GlslRef)) out.add((s as GlslRef).file) }
  const tex = (p: Params | undefined) => { for (const v of Object.values(p ?? {})) if (v && typeof v === 'object' && !Array.isArray(v) && 'texture' in v) out.add(v.texture) }
  for (const l of doc.lights) if (l.type === 'environment' && !l.hdr.startsWith('builtin:')) out.add(l.hdr)
  glsl(doc.shading.default.shader); tex(doc.shading.default.params)
  for (const r of doc.shading.rules) { glsl(r.shader); tex(r.params) }
  for (const s of postSteps(doc)) { if (s.type === 'lut') out.add(s.file); if (s.type === 'shader') { glsl(s.shader); tex(s.params) } if (s.type === 'part') tex(s.params) }
  if (doc.background.type === 'shader') { glsl(doc.background.shader); tex(doc.background.params) }
  return [...out]
}

/** Resolve a path written in a document against the document's own folder (library paths, `/`-separated). */
export function resolvePath(docPath: string, rel: string): string {
  if (rel.startsWith('/')) return normalize(rel.slice(1))
  const cut = docPath.lastIndexOf('/')
  return normalize((cut >= 0 ? docPath.slice(0, cut + 1) : '') + rel)
}

function normalize(p: string): string {
  const out: string[] = []
  for (const s of p.split('/')) {
    if (!s || s === '.') continue
    if (s === '..') out.pop(); else out.push(s)
  }
  return out.join('/')
}

export const LOOKDEV_SUFFIX = '.lookdev.json'
export function isLookdevPath(p: string): boolean { return p.toLowerCase().endsWith(LOOKDEV_SUFFIX) }
