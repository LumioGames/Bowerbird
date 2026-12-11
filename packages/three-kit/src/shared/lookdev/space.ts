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

/** The inverse of `toThreePos`: metres in three.js / glTF written back in `c` (Unreal in centimetres). */
export function fromThreePos(v: Vec3, c: Coordinates): Vec3 {
  const d = fromThreeDir(v, c)
  return c === 'unreal' ? [d[0] * 100, d[1] * 100, d[2] * 100] : d
}

/** A scale written in `c` (uniform number or [sx, sy, sz]) in three.js / glTF axes. */
export function toThreeScale(s: number | Vec3, c: Coordinates): Vec3 {
  if (typeof s === 'number') return [s, s, s]
  const [x, y, z] = s
  switch (c) {
    case 'gltf': case 'unity': case 'babylon': return [x, y, z]
    case 'blender': return [x, z, y]
    case 'unreal': return [y, z, x]
  }
}

/** The inverse of `toThreeScale`. */
export function fromThreeScale(v: Vec3, c: Coordinates): Vec3 {
  const [x, y, z] = v
  switch (c) {
    case 'gltf': case 'unity': case 'babylon': return [x, y, z]
    case 'blender': return [x, z, y]
    case 'unreal': return [z, x, y]
  }
}

/** Orthogonal 3×3 basis matrix M (row-major) such that `v_three = M * v_c`. */
function basisMatrix(c: Coordinates): [number, number, number, number, number, number, number, number, number] {
  switch (c) {
    case 'gltf': return [1, 0, 0, 0, 1, 0, 0, 0, 1]
    case 'blender': return [1, 0, 0, 0, 0, 1, 0, -1, 0]
    case 'unity': case 'babylon': return [1, 0, 0, 0, 1, 0, 0, 0, -1]
    case 'unreal': return [0, 1, 0, 0, 0, 1, -1, 0, 0]
  }
}

function mul3(a: readonly number[], b: readonly number[]): [number, number, number, number, number, number, number, number, number] {
  const o = new Array<number>(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!
  return o as [number, number, number, number, number, number, number, number, number]
}

function transpose3(m: readonly number[]): [number, number, number, number, number, number, number, number, number] {
  return [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!]
}

/** Intrinsic XYZ Euler rotation matrix (row-major) for angles in degrees: Rx(x) * Ry(y) * Rz(z). */
function eulerXYZMatrix(deg: Vec3): [number, number, number, number, number, number, number, number, number] {
  const rx = (deg[0] * Math.PI) / 180, ry = (deg[1] * Math.PI) / 180, rz = (deg[2] * Math.PI) / 180
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz)
  return [
    cy * cz, -cy * sz, sy,
    cx * sz + cz * sx * sy, cx * cz - sx * sy * sz, -cy * sx,
    sx * sz - cx * cz * sy, cz * sx + cx * sy * sz, cx * cy
  ]
}

/** Extract intrinsic XYZ Euler angles (degrees) from a row-major 3×3 rotation matrix. */
function matrixToEulerXYZ(m: readonly number[]): Vec3 {
  const sy = Math.max(-1, Math.min(1, m[2]!))
  const ry = Math.asin(sy)
  let rx: number, rz: number
  if (Math.abs(sy) < 0.9999999) {
    rx = Math.atan2(-m[5]!, m[8]!)
    rz = Math.atan2(-m[1]!, m[0]!)
  } else {
    rx = Math.atan2(m[7]!, m[4]!)
    rz = 0
  }
  const toDeg = 180 / Math.PI
  return [rx * toDeg, ry * toDeg, rz * toDeg]
}

/**
 * Convert Euler XYZ angles (degrees) written in `c` into a row-major 3×3 rotation matrix in three.js / glTF space:
 * `R_three = M * R_c * M^T` (always proper, det = +1, exact for all five coordinate systems).
 */
export function toThreeRotMatrix(deg: Vec3, c: Coordinates): [number, number, number, number, number, number, number, number, number] {
  const r = eulerXYZMatrix(deg)
  if (c === 'gltf') return r
  const m = basisMatrix(c)
  return mul3(mul3(m, r), transpose3(m))
}

/** Inverse of `toThreeRotMatrix`: extract XYZ Euler angles (degrees) in `c` from a three.js row-major 3×3 rotation matrix. */
export function fromThreeRotMatrix(rThree: readonly number[], c: Coordinates): Vec3 {
  if (c === 'gltf') return matrixToEulerXYZ(rThree)
  const m = basisMatrix(c)
  return matrixToEulerXYZ(mul3(mul3(transpose3(m), rThree), m))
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
