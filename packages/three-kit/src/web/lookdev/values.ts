/**
 * Values of a LookDev that change without rebuilding it (ADR-113): a scene's keyframed look reaches the runtime as a
 * new document of the same shape, possibly every frame. These helpers list a document's values by the path a scene's
 * `set` writes, find which changed, say whether two documents build the same scene objects, and read light values
 * the way `{ from }` params see them. Pure: no renderer, so they run anywhere.
 */
import {
  isColor, LIGHT_FIELDS, PRESET_VALUES,
  type Background, type Coordinates, type Light, type LookdevDoc, type ParamValue, type Params, type Post, type PostPreset, type PostStep, type Vec3
} from '../../shared/lookdev/format'
import { normalize3, toThreeDir, toThreePos } from '../../shared/lookdev/space'

/** A value a scene can `set`: a number, a boolean, numbers, or a `#RRGGBB` colour (other strings are structure). */
function isValue(v: unknown): v is ParamValue {
  return typeof v === 'number' || typeof v === 'boolean' || isColor(v) || (Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'number'))
}

const isFrom = (v: ParamValue | undefined): v is { from: string } => typeof v === 'object' && v !== null && !Array.isArray(v) && 'from' in v

/**
 * Every value of the document by its `set` path: lights by id (`lights.sun.direction`, their shadow settings as
 * `lights.sun.shadow.size`), shading params (`shading.default.params.x`, `shading.rules[2].params.x`), post step
 * fields and params (`post.steps[0].saturation`, `post.steps[1].params.x`) or engine preset values
 * (`post.values.exposure`), the background (`background.opacity`, `background.params.x`) and `resolution`.
 * Params are listed whatever their kind (`{ texture }` and `{ from }` too); types, ids, files and modes are not.
 */
export function uniformValues(doc: LookdevDoc): Map<string, ParamValue> {
  const out = new Map<string, ParamValue>()
  const fields = (at: string, o: object) => { for (const [k, v] of Object.entries(o)) if (isValue(v)) out.set(`${at}.${k}`, v) }
  const params = (at: string, p: Params | undefined) => { for (const [k, v] of Object.entries(p ?? {})) out.set(`${at}.${k}`, v) }
  for (const l of doc.lights) {
    fields(`lights.${l.id}`, l)
    if ('shadowMap' in l) fields(`lights.${l.id}.shadow`, l.shadowMap)
  }
  params('shading.default.params', doc.shading.default.params)
  doc.shading.rules.forEach((r, i) => params(`shading.rules[${i}].params`, r.params))
  if ('steps' in doc.post) {
    doc.post.steps.forEach((s, i) => {
      fields(`post.steps[${i}]`, s)
      if (s.type === 'shader' || s.type === 'part') params(`post.steps[${i}].params`, s.params)
    })
  } else fields('post.values', doc.post.values)
  fields('background', doc.background)
  if (doc.background.type === 'shader') params('background.params', doc.background.params)
  if (doc.resolution) fields('resolution', doc.resolution)
  return out
}

/**
 * The paths whose value differs between two documents, plus every `{ from }` param whose light field changed (its
 * uniform reads the light, so it changes with it).
 */
export function changedValues(a: LookdevDoc, b: LookdevDoc): Set<string> {
  const va = uniformValues(a), vb = uniformValues(b)
  const out = new Set<string>()
  for (const k of new Set([...va.keys(), ...vb.keys()])) if (!deepEqual(va.get(k), vb.get(k))) out.add(k)
  for (const [k, v] of vb) if (isFrom(v) && out.has(`lights.${v.from}`)) out.add(k)
  return out
}

/**
 * A light field as a `{ from: "<id>.<field>" }` param reads it, in three.js space before a camera-following light
 * turns with the camera: directions normalised, positions in metres; colours as written. Undefined when the document
 * has no such light or field.
 */
export function boundLightValue(doc: LookdevDoc, from: string): ParamValue | undefined {
  const [id, field] = from.split('.') as [string, string]
  const l = doc.lights.find(x => x.id === id)
  if (!l || !LIGHT_FIELDS[l.type].includes(field)) return undefined
  const v = (l as unknown as Record<string, ParamValue>)[field]
  if (field === 'direction') return normalize3(toThreeDir(v as Vec3, doc.coordinates))
  if (field === 'position') return toThreePos(v as Vec3, doc.coordinates)
  return v
}

/** A length written in `c` in three.js metres (scaled as `toThreePos` scales positions, e.g. Unreal centimetres). */
function lengthToThree(v: number, c: Coordinates): number {
  const [x, y, z] = toThreePos([v, 0, 0], c)
  return Math.hypot(x, y, z)
}

/**
 * The shadow region a light's own settings fix, in three.js space: `center` (a position) and `extent` (the
 * half-width). Each is absent when not written; the viewer then works it out.
 */
export function shadowRegionOf(l: Light, c: Coordinates): { center?: Vec3; extent?: number } {
  if (!('shadowMap' in l)) return {}
  const out: { center?: Vec3; extent?: number } = {}
  if (l.shadowMap.center) out.center = toThreePos(l.shadowMap.center, c)
  if (l.shadowMap.extent !== undefined) out.extent = lengthToThree(l.shadowMap.extent, c)
  return out
}

/* ───────────── structure ───────────── */

/** Engine preset numbers the runtime bakes into shader code (a blur kernel): changing one needs a rebuild. */
const PRESET_BAKED: Record<PostPreset, readonly string[]> = { babylon: ['bloomKernel', 'bloomScale'], three: [] }

/**
 * Whether two documents build the same scene objects and shader programs, so the second can be applied to a scene
 * built from the first by changing values only: the same coordinates and space; the same lights (id, type, on/off,
 * shadow on/off, environment image) in order; the same shaders, rule matches and param names and kinds (a value,
 * the same texture, the same light field); the same post steps (type, on/off, tone mapping mode, LUT file, shader,
 * bloom radius and scale) or the same engine preset switches and modes; the same background type and shader.
 */
export function sameStructure(a: LookdevDoc, b: LookdevDoc): boolean {
  if (a.space !== b.space || a.coordinates !== b.coordinates) return false
  if (a.lights.length !== b.lights.length || !a.lights.every((l, i) => sameLight(l, b.lights[i]!))) return false
  const sa = a.shading, sb = b.shading
  if (!deepEqual(sa.default.shader, sb.default.shader) || !sameParams(sa.default.params, sb.default.params)) return false
  if (sa.rules.length !== sb.rules.length) return false
  for (let i = 0; i < sa.rules.length; i++) {
    const x = sa.rules[i]!, y = sb.rules[i]!
    if (!deepEqual(x.match, y.match) || !deepEqual(x.shader, y.shader) || !sameParams(x.params ?? {}, y.params ?? {})) return false
  }
  return samePost(a.post, b.post) && sameBackground(a.background, b.background)
}

function sameLight(x: Light, y: Light): boolean {
  if (x.id !== y.id || x.type !== y.type || x.enabled !== y.enabled) return false
  if ('shadow' in x && x.shadow !== (y as typeof x).shadow) return false
  if (x.type === 'environment' && x.hdr !== (y as typeof x).hdr) return false
  return true
}

/** What a param binds to: a plain value of one GLSL shape, a texture file, or a light field. */
function paramKind(v: ParamValue): string {
  if (typeof v === 'number') return 'number'
  if (typeof v === 'boolean') return 'boolean'
  if (typeof v === 'string') return 'color'
  if (Array.isArray(v)) return `number[${v.length}]`
  return 'texture' in v ? `texture:${v.texture}` : `from:${v.from}`
}

function sameParams(p: Params, q: Params): boolean {
  const kp = Object.keys(p), kq = Object.keys(q)
  return kp.length === kq.length && kp.every(k => k in q && paramKind(p[k]!) === paramKind(q[k]!))
}

function samePost(a: Post, b: Post): boolean {
  if ('preset' in a || 'preset' in b) {
    if (!('preset' in a) || !('preset' in b) || a.preset !== b.preset) return false
    for (const [k, s] of Object.entries(PRESET_VALUES[a.preset])) {
      const fixed = s.kind === 'boolean' || s.kind === 'enum' || PRESET_BAKED[a.preset].includes(k)
      if (fixed && a.values[k] !== b.values[k]) return false
    }
    return true
  }
  return a.steps.length === b.steps.length && a.steps.every((s, i) => sameStep(s, b.steps[i]!))
}

function sameStep(x: PostStep, y: PostStep): boolean {
  if (x.type !== y.type || x.enabled !== y.enabled) return false
  switch (x.type) {
    case 'antialias': return x.fxaa === (y as typeof x).fxaa
    case 'bloom': return x.radius === (y as typeof x).radius && x.scale === (y as typeof x).scale
    case 'tonemap': return x.mode === (y as typeof x).mode
    case 'lut': return x.file === (y as typeof x).file
    case 'shader': return deepEqual(x.shader, (y as typeof x).shader) && sameParams(x.params, (y as typeof x).params)
    case 'part': return x.part === (y as typeof x).part && sameParams(x.params, (y as typeof x).params)
    default: return true
  }
}

function sameBackground(a: Background, b: Background): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'shader') return deepEqual(a.shader, (b as typeof a).shader) && sameParams(a.params, (b as typeof a).params)
  return true
}

/** Structural equality of JSON-like values (key order does not matter). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => deepEqual(x, (b as unknown[])[i]))
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every(k => k in b && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}
