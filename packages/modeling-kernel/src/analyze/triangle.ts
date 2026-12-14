/**
 * Triangle primitives for the part checks (parts.ts), on plain numbers: the closest distance from a point, or between
 * two segments, or between two triangles; a triangle cut down to the part of it that lies over another; and where to
 * look for depth behind a face. Written for this card from the textbook constructions (the closest point on a
 * triangle by the region the point falls in, the closest points of two segments, clipping a polygon by planes).
 */

/** A triangle as 9 numbers: x, y, z of its first, second and third corner. */
export type Tri = Float64Array

/** Squared distance from the point (px, py, pz) to the triangle t (its inside and its edges). */
export function pointTriDist2(px: number, py: number, pz: number, t: Tri): number {
  const ax = t[0]!, ay = t[1]!, az = t[2]!
  const bx = t[3]!, by = t[4]!, bz = t[5]!
  const cx = t[6]!, cy = t[7]!, cz = t[8]!
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const acx = cx - ax, acy = cy - ay, acz = cz - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz
  const bpx = px - bx, bpy = py - by, bpz = pz - bz
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3)
    return dist2(apx - v * abx, apy - v * aby, apz - v * abz)
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    return dist2(apx - w * acx, apy - w * acy, apz - w * acz)
  }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    return dist2(bpx - w * (cx - bx), bpy - w * (cy - by), bpz - w * (cz - bz))
  }
  const denom = 1 / (va + vb + vc)
  const v = vb * denom, w = vc * denom
  return dist2(apx - abx * v - acx * w, apy - aby * v - acy * w, apz - abz * v - acz * w)
}

function dist2(x: number, y: number, z: number): number {
  return x * x + y * y + z * z
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)

/** Squared closest distance between the segment from corner i to corner j of s and the one from corner k to corner l of t. */
export function segSegDist2(s: Tri, i: number, j: number, t: Tri, k: number, l: number): number {
  const p1x = s[i * 3]!, p1y = s[i * 3 + 1]!, p1z = s[i * 3 + 2]!
  const p2x = t[k * 3]!, p2y = t[k * 3 + 1]!, p2z = t[k * 3 + 2]!
  const d1x = s[j * 3]! - p1x, d1y = s[j * 3 + 1]! - p1y, d1z = s[j * 3 + 2]! - p1z
  const d2x = t[l * 3]! - p2x, d2y = t[l * 3 + 1]! - p2y, d2z = t[l * 3 + 2]! - p2z
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z
  const a = d1x * d1x + d1y * d1y + d1z * d1z
  const e = d2x * d2x + d2y * d2y + d2z * d2z
  const f = d2x * rx + d2y * ry + d2z * rz
  let sp: number, tp: number
  if (a <= 0 && e <= 0) return rx * rx + ry * ry + rz * rz
  if (a <= 0) {
    sp = 0
    tp = clamp01(f / e)
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz
    if (e <= 0) {
      tp = 0
      sp = clamp01(-c / a)
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z
      const denom = a * e - b * b
      sp = denom > 0 ? clamp01((b * f - c * e) / denom) : 0
      tp = (b * sp + f) / e
      if (tp < 0) {
        tp = 0
        sp = clamp01(-c / a)
      } else if (tp > 1) {
        tp = 1
        sp = clamp01((b - c) / a)
      }
    }
  }
  return dist2(rx + d1x * sp - d2x * tp, ry + d1y * sp - d2y * tp, rz + d1z * sp - d2z * tp)
}

/**
 * Whether the segment from corner i to corner j of s passes through the plane of t at a point within √r2 of t: the
 * one way two triangles can meet that the corner and edge distances miss (an edge through the other's inside).
 */
function segThroughTri(s: Tri, i: number, j: number, t: Tri, r2: number): boolean {
  const ax = t[0]!, ay = t[1]!, az = t[2]!
  const ux = t[3]! - ax, uy = t[4]! - ay, uz = t[5]! - az
  const vx = t[6]! - ax, vy = t[7]! - ay, vz = t[8]! - az
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
  const px = s[i * 3]!, py = s[i * 3 + 1]!, pz = s[i * 3 + 2]!
  const qx = s[j * 3]!, qy = s[j * 3 + 1]!, qz = s[j * 3 + 2]!
  const d0 = nx * (px - ax) + ny * (py - ay) + nz * (pz - az)
  const d1 = nx * (qx - ax) + ny * (qy - ay) + nz * (qz - az)
  if ((d0 > 0 && d1 > 0) || (d0 < 0 && d1 < 0) || d0 === d1) return false
  const k = d0 / (d0 - d1)
  return pointTriDist2(px + (qx - px) * k, py + (qy - py) * k, pz + (qz - pz) * k, t) <= r2
}

/** Whether the triangles a and b come within r of each other anywhere (meeting or crossing counts as 0). */
export function trianglesWithin(a: Tri, b: Tri, r: number): boolean {
  const r2 = r * r
  for (let k = 0; k < 3; k++) {
    if (pointTriDist2(a[k * 3]!, a[k * 3 + 1]!, a[k * 3 + 2]!, b) <= r2) return true
    if (pointTriDist2(b[k * 3]!, b[k * 3 + 1]!, b[k * 3 + 2]!, a) <= r2) return true
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) if (segSegDist2(a, i, (i + 1) % 3, b, j, (j + 1) % 3) <= r2) return true
  }
  for (let k = 0; k < 3; k++) {
    if (segThroughTri(a, k, (k + 1) % 3, b, r2)) return true
    if (segThroughTri(b, k, (k + 1) % 3, a, r2)) return true
  }
  return false
}

const bufA = new Float64Array(27)
const bufB = new Float64Array(27)

/**
 * The part of triangle a that lies over triangle b: a cut by the three planes that stand upright on b's edges, each
 * moved `inset` into b (so a face that only lies on one of those planes, as two faces meeting at a box's edge do, is
 * cut away whole). Writes the corners of what is left to `out` (3 numbers each; room for 9) and returns how many there
 * are, 0 when nothing.
 */
export function clipToPrism(a: Tri, b: Tri, out: Float64Array, inset = 0): number {
  const ux = b[3]! - b[0]!, uy = b[4]! - b[1]!, uz = b[5]! - b[2]!
  const vx = b[6]! - b[0]!, vy = b[7]! - b[1]!, vz = b[8]! - b[2]!
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
  let src = bufA, dst = bufB
  for (let k = 0; k < 9; k++) src[k] = a[k]!
  let n = 3
  for (let e = 0; e < 3 && n > 0; e++) {
    const f = (e + 1) % 3
    const ox = b[e * 3]!, oy = b[e * 3 + 1]!, oz = b[e * 3 + 2]!
    const ex = b[f * 3]! - ox, ey = b[f * 3 + 1]! - oy, ez = b[f * 3 + 2]! - oz
    // n × edge points into the triangle when its corners run counter-clockwise round n, which they do by construction
    const mx = ny * ez - nz * ey, my = nz * ex - nx * ez, mz = nx * ey - ny * ex
    const shift = inset * Math.sqrt(mx * mx + my * my + mz * mz)
    let m = 0
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n
      const px = src[k * 3]!, py = src[k * 3 + 1]!, pz = src[k * 3 + 2]!
      const qx = src[k2 * 3]!, qy = src[k2 * 3 + 1]!, qz = src[k2 * 3 + 2]!
      const dp = mx * (px - ox) + my * (py - oy) + mz * (pz - oz) - shift
      const dq = mx * (qx - ox) + my * (qy - oy) + mz * (qz - oz) - shift
      if (dp >= 0) {
        dst[m * 3] = px; dst[m * 3 + 1] = py; dst[m * 3 + 2] = pz
        m++
      }
      if ((dp >= 0) !== (dq >= 0)) {
        const t = dp / (dp - dq)
        dst[m * 3] = px + (qx - px) * t; dst[m * 3 + 1] = py + (qy - py) * t; dst[m * 3 + 2] = pz + (qz - pz) * t
        m++
      }
    }
    n = m
    const swap = src
    src = dst
    dst = swap
  }
  for (let k = 0; k < n * 3; k++) out[k] = src[k]!
  return n
}

const poly = new Float64Array(27)

/**
 * The part of triangle a that lies over triangle b (see `clipToPrism`, moved `eps` in from b's edges), when that part
 * both reaches b's plane (to within `eps`) and goes more than `from` behind it: b's plane faces out along the unit
 * normal (nx, ny, nz). Writes its corners to `out` (room for 9) and returns how many; 0 otherwise, and 0 when the part
 * is no wider than `eps` (where two faces only meet at an edge or a corner, a lies on the rim of what is over b).
 */
export function partBehind(a: Tri, b: Tri, nx: number, ny: number, nz: number, from: number, eps: number, out: Float64Array): number {
  const off = nx * b[0]! + ny * b[1]! + nz * b[2]!
  const s0 = nx * a[0]! + ny * a[1]! + nz * a[2]! - off
  const s1 = nx * a[3]! + ny * a[4]! + nz * a[5]! - off
  const s2 = nx * a[6]! + ny * a[7]! + nz * a[8]! - off
  if (Math.max(s0, s1, s2) < -eps || -Math.min(s0, s1, s2) <= from) return 0
  const n = clipToPrism(a, b, out, eps)
  if (thin(out, n, eps)) return 0
  let top = -Infinity, deep = -Infinity
  for (let k = 0; k < n; k++) {
    const s = nx * out[k * 3]! + ny * out[k * 3 + 1]! + nz * out[k * 3 + 2]! - off
    if (s > top) top = s
    if (-s > deep) deep = -s
  }
  return top >= -eps && deep > from ? n : 0
}

/** Levels at most: the depth halves towards `from` this many times. */
const LEVELS = 16

/**
 * Points of the convex polygon p (n corners) to test for depth behind a plane (unit normal (nx, ny, nz), offset
 * `off`): its deepest corner, then three points (a sixth, a half and five sixths along) on each line where the
 * polygon is a given depth behind the plane, the depth going from the deepest halfway towards `from` each time, until
 * the steps are a quarter of `from` (or `LEVELS` lines). Writes them to `out` (3 numbers each; room for
 * 3 × (1 + 3 × LEVELS)) and returns how many.
 */
export function depthSamples(p: Float64Array, n: number, nx: number, ny: number, nz: number, off: number, from: number, out: Float64Array): number {
  let deepest = 0, max = -Infinity
  for (let k = 0; k < n; k++) {
    const h = off - (nx * p[k * 3]! + ny * p[k * 3 + 1]! + nz * p[k * 3 + 2]!)
    if (h > max) { max = h; deepest = k }
  }
  if (!(max > from)) return 0
  out[0] = p[deepest * 3]!; out[1] = p[deepest * 3 + 1]!; out[2] = p[deepest * 3 + 2]!
  let count = 1
  const ends = [0, 0, 0, 0, 0, 0]
  for (let j = 1; j <= LEVELS; j++) {
    const step = (max - from) / 2 ** j
    const level = from + step
    let found = 0
    for (let k = 0; k < n && found < 2; k++) {
      const k2 = (k + 1) % n
      const g0 = off - (nx * p[k * 3]! + ny * p[k * 3 + 1]! + nz * p[k * 3 + 2]!) - level
      const g1 = off - (nx * p[k2 * 3]! + ny * p[k2 * 3 + 1]! + nz * p[k2 * 3 + 2]!) - level
      if ((g0 >= 0) === (g1 >= 0)) continue
      const t = g0 / (g0 - g1)
      for (let c = 0; c < 3; c++) ends[found * 3 + c] = p[k * 3 + c]! + (p[k2 * 3 + c]! - p[k * 3 + c]!) * t
      found++
    }
    if (found === 2) {
      for (const f of [1 / 6, 1 / 2, 5 / 6]) {
        for (let c = 0; c < 3; c++) out[count * 3 + c] = ends[c]! + (ends[3 + c]! - ends[c]!) * f
        count++
      }
    }
    if (step < Math.max(from, 1e-9) / 4) break
  }
  return count
}

/**
 * Whether the convex polygon of n corners in `p` is no wider than `width` anywhere that counts: twice its area over its
 * perimeter (a strip w wide gives about w) is at most `width`. A line, a point and nothing are thin.
 */
function thin(p: Float64Array, n: number, width: number): boolean {
  if (n < 3) return true
  let ax = 0, ay = 0, az = 0, perimeter = 0
  const x0 = p[0]!, y0 = p[1]!, z0 = p[2]!
  for (let k = 0; k < n; k++) {
    const k2 = (k + 1) % n
    perimeter += Math.hypot(p[k2 * 3]! - p[k * 3]!, p[k2 * 3 + 1]! - p[k * 3 + 1]!, p[k2 * 3 + 2]! - p[k * 3 + 2]!)
    if (k >= 2) {
      const ux = p[(k - 1) * 3]! - x0, uy = p[(k - 1) * 3 + 1]! - y0, uz = p[(k - 1) * 3 + 2]! - z0
      const vx = p[k * 3]! - x0, vy = p[k * 3 + 1]! - y0, vz = p[k * 3 + 2]! - z0
      ax += uy * vz - uz * vy; ay += uz * vx - ux * vz; az += ux * vy - uy * vx
    }
  }
  return Math.sqrt(ax * ax + ay * ay + az * az) <= width * perimeter
}

/**
 * Where a and b overlap when they lie in one plane: the middle of the part of a over b (leaving out the `width` next
 * to b's edges), written to `out` (3 numbers), if that part is wider than `width` (see `thin`). Returns false when
 * there is no such part.
 */
export function overlapMiddle(a: Tri, b: Tri, width: number, out: Float64Array): boolean {
  const n = clipToPrism(a, b, poly, width)
  if (thin(poly, n, width)) return false
  let cx = 0, cy = 0, cz = 0
  for (let k = 0; k < n; k++) {
    cx += poly[k * 3]!; cy += poly[k * 3 + 1]!; cz += poly[k * 3 + 2]!
  }
  out[0] = cx / n; out[1] = cy / n; out[2] = cz / n
  return true
}
