/**
 * Coordinates, units and rule matching for LookDev documents (ADR-075 §5, §7). Pure.
 * Everything is turned into three.js world space (glTF: +Y up, right-handed, metres) — the space the viewer, the
 * normals and the view direction handed to custom shaders are in.
 */
import type { Coordinates, Match, Vec3 } from './format.js'

/** A direction written in `c` as a three.js / glTF direction. */
export function toThreeDir(v: Vec3, c: Coordinates): Vec3 {
  const [x, y, z] = v
  switch (c) {
    case 'gltf': return [x, y, z]
    case 'blender': return [x, z, -y]             // Z up, right-handed → Y up: (x, y, z) → (x, z, −y)
    case 'unity': case 'babylon': return [x, y, -z] // Y up, left-handed: mirror z
    case 'unreal': return [y, z, -x]               // X forward, Y right, Z up, left-handed
  }
}

/** A position written in `c` (Unreal in centimetres) as metres in three.js / glTF. */
export function toThreePos(v: Vec3, c: Coordinates): Vec3 {
  const d = toThreeDir(v, c)
  return c === 'unreal' ? [d[0] / 100, d[1] / 100, d[2] / 100] : d
}

export function normalize3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, -1, 0]
}

/**
 * Light units as in Blender (ADR-075 §7): a sun's Strength is irradiance (W/m²), the same number three.js uses for a
 * directional light; a point or spot light's Power in watts is radiant intensity P / 4π for three.js.
 */
export function blenderPowerToIntensity(watts: number): number { return watts / (4 * Math.PI) }

/** `*` and `?` glob, whole string, case-insensitive. */
export function globMatch(pattern: string, value: string): boolean {
  let re = '^'
  for (const ch of pattern) re += ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\/]/g, '\\$&')
  return new RegExp(re + '$', 'i').test(value)
}

export interface MatchTarget { file: string; path: string; tags: readonly string[]; material: string }

/** Every condition given must hold. `path` matches the library path; a pattern without `*` also matches a folder prefix. */
export function matches(m: Match, t: MatchTarget): boolean {
  if (m.file !== undefined && !globMatch(m.file, t.file)) return false
  if (m.path !== undefined) {
    const p = m.path.replace(/\/+$/, '')
    const inFolder = !/[*?]/.test(p) && t.path.toLowerCase().startsWith(p.toLowerCase() + '/')
    if (!inFolder && !globMatch(p, t.path)) return false
  }
  if (m.tag !== undefined && !t.tags.some(x => x.toLowerCase() === m.tag!.toLowerCase())) return false
  if (m.material !== undefined && !globMatch(m.material, t.material)) return false
  return true
}

/** `#RRGGBB` as 0–1 numbers, as written (sRGB-encoded values). */
export function hexToRgb(h: string): Vec3 {
  return [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]
}

/** sRGB transfer (exact curve) both ways. */
export function srgbToLinear(c: number): number { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
export function linearToSrgb(c: number): number { return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055 }

/** The inverse of `toThreeDir`: a three.js direction written in `c` (for edits made in the viewer). */
export function fromThreeDir(v: Vec3, c: Coordinates): Vec3 {
  const [x, y, z] = v
  switch (c) {
    case 'gltf': return [x, y, z]
    case 'blender': return [x, -z, y]
    case 'unity': case 'babylon': return [x, y, -z]
    case 'unreal': return [-z, x, y]
  }
}

/** A light direction (from the light towards the scene) from the viewer's dial: azimuth around +Y from +Z, elevation, degrees. */
export function dirFromAzEl(az: number, el: number): Vec3 {
  const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180
  return [-Math.sin(a) * Math.cos(e), -Math.sin(e), -Math.cos(a) * Math.cos(e)]
}

/** The dial's azimuth and elevation of a three.js light direction. */
export function azElFromDir(d: Vec3): { az: number; el: number } {
  const [x, y, z] = normalize3(d)
  const el = (Math.asin(Math.max(-1, Math.min(1, -y))) * 180) / Math.PI
  let az = (Math.atan2(-x, -z) * 180) / Math.PI
  if (az < 0) az += 360
  return { az, el }
}
