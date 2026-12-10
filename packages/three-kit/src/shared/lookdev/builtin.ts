/**
 * The built-in LookDev presets (ADR-075 §2, ADR-078): one per bundled CC0 HDR, all the same default PBR — linear,
 * the HDR as environment light, an optional key light with shadow, ACES, 0 EV, only anti-aliasing on, the blurred
 * HDR behind. Written in the same JSON as a library file, so a person can copy one and change it.
 */
import { checkLookdev, isLookdevPath, type LookdevDoc } from './format.js'
import { dirFromAzEl } from './space.js'

export const BUILTIN_IDS = ['studio', 'interior', 'outdoor', 'overcast', 'sunset', 'night'] as const
export type BuiltinId = (typeof BUILTIN_IDS)[number]

/** Environment strength per HDR, so the six read at about the same brightness at 0 EV. */
const STRENGTH: Record<BuiltinId, number> = { studio: 1, interior: 1, outdoor: 1, overcast: 1, sunset: 1, night: 1 }

/** The raw JSON of a built-in preset (what「另存到资产库」starts from). */
export function builtinJson(id: BuiltinId, name: string): Record<string, unknown> {
  const dir = dirFromAzEl(40, 42).map(v => Math.round(v * 1e4) / 1e4)
  return {
    bowerbird: 'lookdev',
    version: 1,
    name,
    space: 'linear',
    coordinates: 'gltf',
    lights: [
      { id: 'env', type: 'environment', hdr: `builtin:${id}`, strength: STRENGTH[id], rotation: 0 },
      { id: 'key', type: 'sun', color: '#FFFFFF', strength: 1.6, direction: dir, shadow: true }
    ],
    shading: { default: { shader: 'pbr' } },
    post: { steps: [{ type: 'antialias', samples: 4 }, { type: 'exposure', ev: 0 }, { type: 'tonemap', mode: 'aces' }] },
    background: { type: 'environment', opacity: 1, blur: 0.5, strength: 1, color: '#2A2C31' }
  }
}

export function builtinDoc(id: BuiltinId, name: string): LookdevDoc { return checkLookdev(builtinJson(id, name)) }

export function isBuiltinId(v: string): v is BuiltinId { return (BUILTIN_IDS as readonly string[]).includes(v) }

/** Earlier `defaultEnvironment` values (studio, sunset, overcast, night) are built-in ids of the same name. */
export function legacyEnvironment(v: unknown): string | null { return typeof v === 'string' && isBuiltinId(v) ? `builtin:${v}` : null }

/** The preset id a library setting names: `builtin:…`, `lib:<path>`, a `*.lookdev.json` path, or `<plugin>:<name>`. Empty → the studio. */
export function settingToId(v: string): string {
  const s = v.trim()
  if (!s) return 'builtin:studio'
  if (s.startsWith('builtin:') || s.startsWith('lib:')) return s
  if (isLookdevPath(s)) return 'lib:' + s.replace(/^\/+/, '')
  return s
}

/**
 * A preset for thumbnails (ADR-075 §11): no background, and only the per-pixel post (exposure, tone mapping,
 * colour, LUT) — vignette, bloom and sharpening need a background behind the model to look right.
 */
export function forThumbnail(raw: Record<string, unknown>): Record<string, unknown> {
  const r = structuredClone(raw) as Record<string, unknown>
  r.background = { type: 'transparent' }
  const post = r.post as Record<string, unknown> | undefined
  if (post && Array.isArray(post.steps)) {
    post.steps = (post.steps as Array<Record<string, unknown>>).filter(s => ['antialias', 'exposure', 'tonemap', 'color', 'lut'].includes(String(s.type)))
  } else if (post && typeof post.preset === 'string') {
    const v = { ...((post.values as Record<string, unknown> | undefined) ?? {}) }
    if (post.preset === 'babylon') Object.assign(v, { bloomEnabled: false, sharpenEnabled: false, vignetteEnabled: false, fxaaEnabled: false })
    else v.bloomEnabled = false
    post.values = v
  }
  return r
}
