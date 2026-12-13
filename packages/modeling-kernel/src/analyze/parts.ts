/**
 * What the report tells an Agent about the parts of a built model (plan 2026-12-13 card A1): each part's statistics,
 * the parts that touch nothing, and the pairs of parts that go into each other. All in model space, every part moved
 * by its `worldMatrix`. Pure functions of the model; results sorted by full name, so the same model gives the same
 * answer.
 *
 * How the checks decide (a part's surface is its triangles; only parts with at least one triangle take part):
 * - Two parts touch when their surfaces come within the tolerance of each other, or when one lies inside the other.
 *   Pairs whose boxes are further apart than that are skipped; the rest go triangle pair by triangle pair.
 * - Two parts intersect when the surface of one goes into the other deeper than the tolerance: some point of it is
 *   inside the other and further than the tolerance from the other's surface. Every such point is checked exactly
 *   (its distance to the nearest triangle, and whether it is inside); what changes is where the points come from:
 *   the corners of each part (a box pressed in, a part wholly inside); and, where a triangle of one crosses a
 *   triangle of the other and goes more than the tolerance behind it, points of the crossing triangle at halving
 *   depths behind the other (beams crossing with no corner inside). Faces that only lie on each other face opposite
 *   ways and go behind nothing. Last, two faces lying in one plane and facing the same way intersect when the point
 *   just under their overlap is deeper than the tolerance in both parts (a part copied onto the same place, where
 *   no surface goes into the other).
 * - Only a closed surface has an inside. An open part (a lone sheet, a cup without a lid) touches like any other; its
 *   surface can go into a closed part, never the other way, and two open parts never intersect.
 */
import type { Box3, BuiltModel, PartStats } from '../contract.js'
import { partNodes, transformPoint, worldBounds, worldMatrix } from '../contract-util.js'
import { Soup } from './soup.js'
import { depthSamples, overlapMiddle, partBehind, trianglesWithin, type Tri } from './triangle.js'

/** How close two surfaces have to come to touch, and how deep one has to go into another to intersect (metres). */
const DEFAULT_TOLERANCE = 0.001
/** Below this, a difference in metres is rounding (the meshes are single precision). */
const EPS = 1e-6
/** Two faces whose unit normals' dot product is above this face the same way. */
const SAME_WAY = 1 - 1e-6

/** One entry per part, sorted by full name. `faces` is `mesh.faces.length`, `triangles` the number of triangles. */
export function partStats(model: BuiltModel): PartStats[] {
  const stats = partNodes(model).map((i): PartStats => {
    const n = model.nodes[i]!
    const mesh = n.mesh
    let materialName: string | null = null
    if (n.material !== null) {
      const m = model.materials[n.material]
      if (!m) throw new Error(`模型 ${model.name} 的部件 ${n.path} 用的材质是第 ${n.material} 个，可模型只有 ${model.materials.length} 个材质`)
      materialName = m.name
    }
    const bounds: Box3 = mesh && mesh.positions.length >= 3 ? worldBounds(model, i) : pointBox(transformPoint(worldMatrix(model, i), [0, 0, 0]))
    return { path: n.path, material: materialName, bounds, faces: mesh ? mesh.faces.length : 0, triangles: mesh ? Math.floor(mesh.indices.length / 3) : 0 }
  })
  return stats.sort((a, b) => byName(a.path, b.path))
}

/** 不和任何别的部件接触的部件。两个部件表面最近处不超过 tolerance 就算接触。只有一个部件时返回空。 */
export function floatingParts(model: BuiltModel, opts?: { tolerance?: number }): string[] {
  const tol = toleranceOf('floatingParts', opts)
  const parts = soups(model)
  if (parts.length < 2) return []
  const touched = new Array<boolean>(parts.length).fill(false)
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      if (touched[i] && touched[j]) continue
      if (touches(parts[i]!, parts[j]!, tol)) touched[i] = touched[j] = true
    }
  }
  return parts.filter((_, i) => !touched[i]).map(p => p.path)
}

/** 互相穿插的部件对：一个的表面进到另一个里面，深过 tolerance。只是贴着的不算。 */
export function intersectingParts(model: BuiltModel, opts?: { tolerance?: number }): Array<[string, string]> {
  const tol = toleranceOf('intersectingParts', opts)
  const parts = soups(model)
  const pairs: Array<[string, string]> = []
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      if (penetrates(parts[i]!, parts[j]!, tol)) pairs.push([parts[i]!.path, parts[j]!.path])
    }
  }
  return pairs
}

/** Full names in a fixed order: by UTF-16 code unit, the same everywhere (no locale). */
function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function pointBox(p: readonly [number, number, number]): Box3 {
  return { min: [p[0], p[1], p[2]], max: [p[0], p[1], p[2]] }
}

function toleranceOf(fn: string, opts: { tolerance?: number } | undefined): number {
  const t = opts?.tolerance ?? DEFAULT_TOLERANCE
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
    throw new Error(`${fn} 的 tolerance 要是不小于 0 的有限数（米），收到的是 ${String(t)}`)
  }
  return t
}

/** The parts that have triangles, in model space, sorted by full name (ties keep node order). */
function soups(model: BuiltModel): Soup[] {
  const out: Soup[] = []
  for (const i of partNodes(model)) {
    const s = Soup.of(model, i)
    if (s) out.push(s)
  }
  return out.sort((a, b) => byName(a.path, b.path))
}

/** The squared gap between the two parts' boxes; 0 when they overlap or touch. */
function boxGap2(a: Soup, b: Soup): number {
  let d2 = 0
  for (let k = 0; k < 3; k++) {
    const gap = Math.max(b.lo[k]! - a.hi[k]!, a.lo[k]! - b.hi[k]!)
    if (gap > 0) d2 += gap * gap
  }
  return d2
}

const triA: Tri = new Float64Array(9)
const triB: Tri = new Float64Array(9)
const probe = new Float64Array(3)
const behind = new Float64Array(27)
const samples = new Float64Array(3 * 64)

/** Whether the surfaces come within tol of each other, or one part lies inside the other. */
function touches(a: Soup, b: Soup, tol: number): boolean {
  if (boxGap2(a, b) > tol * tol) return false
  if (a.somePair(b, tol, (t, u) => trianglesWithin(a.load(t, triA), b.load(u, triB), tol))) return true
  // the surfaces stay further apart than tol, so each part is wholly inside the other or wholly outside it
  return cornerDeepInside(a, b, tol) || cornerDeepInside(b, a, tol)
}

/** Whether the surface of one part goes into the other deeper than tol. */
function penetrates(a: Soup, b: Soup, tol: number): boolean {
  if ((!a.solid && !b.solid) || boxGap2(a, b) > 0) return false
  if (cornerDeepInside(a, b, tol) || cornerDeepInside(b, a, tol)) return true
  const near = Math.max(tol, EPS)
  return a.somePair(b, near, (t, u) => goesDeep(a, t, b, u, tol) || goesDeep(b, u, a, t, tol) || sharesFaceDeep(a, t, b, u, tol, near))
}

/** Whether some corner of a's triangles is inside b, further than tol from b's surface. */
function cornerDeepInside(a: Soup, b: Soup, tol: number): boolean {
  if (!b.solid) return false
  // such a corner is more than tol inside b's box on every side
  const x0 = b.lo[0]! + tol, y0 = b.lo[1]! + tol, z0 = b.lo[2]! + tol
  const x1 = b.hi[0]! - tol, y1 = b.hi[1]! - tol, z1 = b.hi[2]! - tol
  const pos = a.pos
  for (const v of a.used) {
    const x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!
    if (!(x > x0 && x < x1 && y > y0 && y < y1 && z > z0 && z < z1)) continue
    if (b.near(x, y, z, tol)) continue
    if (b.contains(x, y, z)) return true
  }
  return false
}

/**
 * Whether triangle t of a goes deeper than tol into b over triangle u of b: some point of t, behind u, is inside b and
 * further than tol from b's surface. Being behind u's plane by h over u, a point is at most h from b's surface, so only
 * a t that crosses u and goes more than tol behind it is sampled.
 */
function goesDeep(a: Soup, t: number, b: Soup, u: number, tol: number): boolean {
  if (!b.solid) return false
  const ta = a.load(t, triA), tb = b.load(u, triB)
  const bn = b.normal
  const nx = bn[u * 3]!, ny = bn[u * 3 + 1]!, nz = bn[u * 3 + 2]!
  const n = partBehind(ta, tb, nx, ny, nz, tol, EPS, behind)
  if (n === 0) return false
  const count = depthSamples(behind, n, nx, ny, nz, nx * tb[0]! + ny * tb[1]! + nz * tb[2]!, tol, samples)
  for (let k = 0; k < count; k++) {
    const x = samples[k * 3]!, y = samples[k * 3 + 1]!, z = samples[k * 3 + 2]!
    if (!b.near(x, y, z, tol) && b.contains(x, y, z)) return true
  }
  return false
}

/**
 * Whether triangle t of a and triangle u of b lie in one plane (to within `near`), face the same way and overlap, with
 * the point `2 × near` under the middle of the overlap inside both parts and further than tol from both surfaces.
 */
function sharesFaceDeep(a: Soup, t: number, b: Soup, u: number, tol: number, near: number): boolean {
  if (!a.solid || !b.solid) return false
  const an = a.normal, bn = b.normal
  const nx = bn[u * 3]!, ny = bn[u * 3 + 1]!, nz = bn[u * 3 + 2]!
  if (an[t * 3]! * nx + an[t * 3 + 1]! * ny + an[t * 3 + 2]! * nz < SAME_WAY) return false
  const ta = a.load(t, triA), tb = b.load(u, triB)
  const off = nx * tb[0]! + ny * tb[1]! + nz * tb[2]!
  for (let k = 0; k < 3; k++) {
    if (Math.abs(nx * ta[k * 3]! + ny * ta[k * 3 + 1]! + nz * ta[k * 3 + 2]! - off) > near) return false
  }
  if (!overlapMiddle(ta, tb, EPS, probe)) return false
  const x = probe[0]! - nx * 2 * near, y = probe[1]! - ny * 2 * near, z = probe[2]! - nz * 2 * near
  return !a.near(x, y, z, tol) && !b.near(x, y, z, tol) && a.contains(x, y, z) && b.contains(x, y, z)
}
