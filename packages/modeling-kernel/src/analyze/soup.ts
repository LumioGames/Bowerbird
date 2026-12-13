/**
 * One part's triangles in model space, for the part checks (parts.ts): the corners moved by the part's `worldMatrix`,
 * each triangle's outward normal, whether the surface is closed, and a box tree over the triangles (built the first
 * time a query needs it) that answers "is any triangle this close to the point", "is the point inside" and "which
 * triangle pairs of two parts come this close".
 */
import type { BuiltModel } from '../contract.js'
import { worldMatrix } from '../contract-util.js'
import { pointTriDist2, type Tri } from './triangle.js'

/** Triangles per leaf of the box tree. */
const LEAF = 4
/** Twice the area under which a triangle is a line or a point and is left out (m²). */
const DEGENERATE = 1e-15
/**
 * A surface is closed when its triangles' areas, each taken along its normal, add up to nothing; this is how far
 * from nothing (as a share of the total area) still counts, which covers rounding and seams that do not quite meet.
 */
const OPEN = 1e-4

/**
 * Three ray directions for the inside test, chosen to line up with no axis, diagonal or simple slope, so a ray from a
 * corner of a hand-built or kernel-built mesh does not run along an edge or through a corner.
 */
const RAYS: ReadonlyArray<readonly [number, number, number]> = ([
  [0.5773502691896258 + 0.0123, 0.5773502691896258 - 0.0457, 0.5773502691896258 + 0.0311],
  [-0.2672612419124244 - 0.0219, 0.8017837257372732 + 0.0173, -0.5345224838248488 + 0.0381],
  [0.7071067811865476 - 0.0291, -0.3162277660168379 - 0.0137, 0.6324555320336759 + 0.0243]
] as const).map(([x, y, z]) => {
  const l = Math.hypot(x, y, z)
  return [x / l, y / l, z / l] as const
})

interface Tree {
  /** Node boxes: 3 numbers each. */
  readonly lo: Float64Array
  readonly hi: Float64Array
  /** First child of an inner node (the second is `right`); -1 for a leaf. */
  readonly left: Int32Array
  readonly right: Int32Array
  /** A leaf's triangles: `order[start .. start + size)`. */
  readonly start: Int32Array
  readonly size: Int32Array
  readonly order: Int32Array
  /** Each triangle's own box: 3 numbers each. */
  readonly tlo: Float64Array
  readonly thi: Float64Array
}

export class Soup {
  /** Box tree, built on first use. */
  #tree: Tree | null = null

  private constructor(
    /** The part's full name. */
    readonly path: string,
    /** Corners in model space, 3 numbers each. */
    readonly pos: Float64Array,
    /** Corner indices, 3 per triangle; degenerate triangles are left out. */
    readonly tris: Uint32Array,
    /** Outward unit normal per triangle, 3 numbers each. */
    readonly normal: Float64Array,
    /** Corners used by some triangle, in index order. */
    readonly used: Uint32Array,
    /** The box round all triangles. */
    readonly lo: Float64Array,
    readonly hi: Float64Array,
    /**
     * Whether the surface is closed, so has an inside: false for a lone sheet, or a cup without a lid. Nothing is
     * ever inside an open part, and which way its normals point is a guess.
     */
    readonly solid: boolean
  ) {}

  get count(): number {
    return this.tris.length / 3
  }

  /**
   * The part at `nodes[node]` in model space; null when it has no mesh or no triangle with an area. Normals point the
   * way that gives the mesh a positive volume, so a mirrored part or one wound inside out is still solid inside.
   * Seams need not share corners (a kernel mesh splits its corners face by face, and may leave T-joints).
   */
  static of(model: BuiltModel, node: number): Soup | null {
    const n = model.nodes[node]
    const mesh = n?.mesh
    if (!n || !mesh) return null
    const m = worldMatrix(model, node)
    const src = mesh.positions
    const vertices = Math.floor(src.length / 3)
    const pos = new Float64Array(vertices * 3)
    for (let v = 0; v < vertices; v++) {
      const x = src[v * 3]!, y = src[v * 3 + 1]!, z = src[v * 3 + 2]!
      pos[v * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
      pos[v * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
      pos[v * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
    }
    const idx = mesh.indices
    const triangles = Math.floor(idx.length / 3)
    const keep: number[] = []
    const normals: number[] = []
    let sumX = 0, sumY = 0, sumZ = 0, total = 0
    const lo = new Float64Array([Infinity, Infinity, Infinity])
    const hi = new Float64Array([-Infinity, -Infinity, -Infinity])
    for (let t = 0; t < triangles; t++) {
      const i0 = idx[t * 3]!, i1 = idx[t * 3 + 1]!, i2 = idx[t * 3 + 2]!
      for (const i of [i0, i1, i2]) {
        if (i >= vertices) throw new Error(`模型 ${model.name} 的部件 ${n.path} 的第 ${t} 个三角形用到第 ${i} 个顶点，可它的网格只有 ${vertices} 个顶点`)
      }
      const ux = pos[i1 * 3]! - pos[i0 * 3]!, uy = pos[i1 * 3 + 1]! - pos[i0 * 3 + 1]!, uz = pos[i1 * 3 + 2]! - pos[i0 * 3 + 2]!
      const vx = pos[i2 * 3]! - pos[i0 * 3]!, vy = pos[i2 * 3 + 1]! - pos[i0 * 3 + 1]!, vz = pos[i2 * 3 + 2]! - pos[i0 * 3 + 2]!
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
      if (!(len > DEGENERATE)) continue
      keep.push(i0, i1, i2)
      normals.push(nx / len, ny / len, nz / len)
      sumX += nx; sumY += ny; sumZ += nz; total += len
      for (const i of [i0, i1, i2]) {
        for (let k = 0; k < 3; k++) {
          const c = pos[i * 3 + k]!
          if (c < lo[k]!) lo[k] = c
          if (c > hi[k]!) hi[k] = c
        }
      }
    }
    if (keep.length === 0) return null
    const tris = Uint32Array.from(keep)
    const normal = Float64Array.from(normals)
    // signed volume, measured from the middle of the box so far-off parts lose no precision
    const ox = (lo[0]! + hi[0]!) / 2, oy = (lo[1]! + hi[1]!) / 2, oz = (lo[2]! + hi[2]!) / 2
    let volume = 0
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t]! * 3, b = tris[t + 1]! * 3, c = tris[t + 2]! * 3
      const ax = pos[a]! - ox, ay = pos[a + 1]! - oy, az = pos[a + 2]! - oz
      const bx = pos[b]! - ox, by = pos[b + 1]! - oy, bz = pos[b + 2]! - oz
      const cx = pos[c]! - ox, cy = pos[c + 1]! - oy, cz = pos[c + 2]! - oz
      volume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    }
    if (volume < 0) for (let k = 0; k < normal.length; k++) normal[k] = -normal[k]!
    const mark = new Uint8Array(vertices)
    for (const i of tris) mark[i] = 1
    const used: number[] = []
    mark.forEach((on, i) => { if (on) used.push(i) })
    const solid = Math.sqrt(sumX * sumX + sumY * sumY + sumZ * sumZ) <= OPEN * total
    return new Soup(n.path, pos, tris, normal, Uint32Array.from(used), lo, hi, solid)
  }

  /** Writes the corners of triangle t to `out`. */
  load(t: number, out: Tri): Tri {
    const pos = this.pos
    for (let k = 0; k < 3; k++) {
      const i = this.tris[t * 3 + k]! * 3
      out[k * 3] = pos[i]!
      out[k * 3 + 1] = pos[i + 1]!
      out[k * 3 + 2] = pos[i + 2]!
    }
    return out
  }

  private tree(): Tree {
    if (!this.#tree) this.#tree = buildTree(this)
    return this.#tree
  }

  /** Whether some triangle comes within r of the point (x, y, z). */
  near(x: number, y: number, z: number, r: number): boolean {
    const tree = this.tree()
    const r2 = r * r
    const tri = scratchA
    const stack = [0]
    while (stack.length > 0) {
      const node = stack.pop()!
      if (pointBoxDist2(x, y, z, tree.lo, tree.hi, node) > r2) continue
      if (tree.left[node]! < 0) {
        const end = tree.start[node]! + tree.size[node]!
        for (let k = tree.start[node]!; k < end; k++) {
          if (pointTriDist2(x, y, z, this.load(tree.order[k]!, tri)) <= r2) return true
        }
      } else {
        stack.push(tree.left[node]!, tree.right[node]!)
      }
    }
    return false
  }

  /**
   * Whether the point (x, y, z) is inside the closed surface: a ray from it crosses the surface an odd number of
   * times, taken as the vote of three rays in different directions. Only asked of points away from the surface.
   * Never, for an open part.
   */
  contains(x: number, y: number, z: number): boolean {
    if (!this.solid) return false
    let votes = 0
    for (let k = 0; k < RAYS.length; k++) {
      if (this.crossings(x, y, z, RAYS[k]!) % 2 === 1) votes++
      const left = RAYS.length - 1 - k
      if (votes >= 2 || votes + left < 2) break
    }
    return votes >= 2
  }

  private crossings(x: number, y: number, z: number, dir: readonly [number, number, number]): number {
    const tree = this.tree()
    const [dx, dy, dz] = dir
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz
    const pos = this.pos, tris = this.tris
    let count = 0
    const stack = [0]
    while (stack.length > 0) {
      const node = stack.pop()!
      // the ray against the node's box, slab by slab
      let t0 = 0, t1 = Infinity
      for (let k = 0; k < 3; k++) {
        const o = k === 0 ? x : k === 1 ? y : z
        const inv = k === 0 ? ix : k === 1 ? iy : iz
        let ta = (tree.lo[node * 3 + k]! - o) * inv
        let tb = (tree.hi[node * 3 + k]! - o) * inv
        if (ta > tb) { const s = ta; ta = tb; tb = s }
        if (ta > t0) t0 = ta
        if (tb < t1) t1 = tb
      }
      if (t0 > t1) continue
      if (tree.left[node]! >= 0) {
        stack.push(tree.left[node]!, tree.right[node]!)
        continue
      }
      const end = tree.start[node]! + tree.size[node]!
      for (let k = tree.start[node]!; k < end; k++) {
        const t = tree.order[k]!
        const a = tris[t * 3]! * 3, b = tris[t * 3 + 1]! * 3, c = tris[t * 3 + 2]! * 3
        const e1x = pos[b]! - pos[a]!, e1y = pos[b + 1]! - pos[a + 1]!, e1z = pos[b + 2]! - pos[a + 2]!
        const e2x = pos[c]! - pos[a]!, e2y = pos[c + 1]! - pos[a + 1]!, e2z = pos[c + 2]! - pos[a + 2]!
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
        const det = e1x * px + e1y * py + e1z * pz
        if (det === 0) continue
        const inv = 1 / det
        const sx = x - pos[a]!, sy = y - pos[a + 1]!, sz = z - pos[a + 2]!
        const u = (sx * px + sy * py + sz * pz) * inv
        if (u < 0 || u > 1) continue
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
        const v = (dx * qx + dy * qy + dz * qz) * inv
        if (v < 0 || u + v > 1) continue
        if ((e2x * qx + e2y * qy + e2z * qz) * inv > 0) count++
      }
    }
    return count
  }

  /**
   * Calls `visit(t, u)` for each triangle t of this part and u of `other` whose boxes come within `margin` of each
   * other, until `visit` returns true; returns whether it did.
   */
  somePair(other: Soup, margin: number, visit: (t: number, u: number) => boolean): boolean {
    const a = this.tree(), b = other.tree()
    const m2 = margin * margin
    const stack = [0, 0]
    while (stack.length > 0) {
      const j = stack.pop()!, i = stack.pop()!
      if (boxBoxDist2(a.lo, a.hi, i, b.lo, b.hi, j) > m2) continue
      const leafA = a.left[i]! < 0, leafB = b.left[j]! < 0
      if (leafA && leafB) {
        const endA = a.start[i]! + a.size[i]!, endB = b.start[j]! + b.size[j]!
        for (let p = a.start[i]!; p < endA; p++) {
          const t = a.order[p]!
          for (let q = b.start[j]!; q < endB; q++) {
            const u = b.order[q]!
            if (boxBoxDist2(a.tlo, a.thi, t, b.tlo, b.thi, u) > m2) continue
            if (visit(t, u)) return true
          }
        }
      } else if (leafB || (!leafA && extent(a.lo, a.hi, i) >= extent(b.lo, b.hi, j))) {
        stack.push(a.left[i]!, j, a.right[i]!, j)
      } else {
        stack.push(i, b.left[j]!, i, b.right[j]!)
      }
    }
    return false
  }
}

const scratchA: Tri = new Float64Array(9)

function pointBoxDist2(x: number, y: number, z: number, lo: Float64Array, hi: Float64Array, n: number): number {
  let d2 = 0
  for (let k = 0; k < 3; k++) {
    const c = k === 0 ? x : k === 1 ? y : z
    const below = lo[n * 3 + k]! - c, above = c - hi[n * 3 + k]!
    if (below > 0) d2 += below * below
    else if (above > 0) d2 += above * above
  }
  return d2
}

function boxBoxDist2(alo: Float64Array, ahi: Float64Array, i: number, blo: Float64Array, bhi: Float64Array, j: number): number {
  let d2 = 0
  for (let k = 0; k < 3; k++) {
    const gap = Math.max(blo[j * 3 + k]! - ahi[i * 3 + k]!, alo[i * 3 + k]! - bhi[j * 3 + k]!)
    if (gap > 0) d2 += gap * gap
  }
  return d2
}

function extent(lo: Float64Array, hi: Float64Array, n: number): number {
  return Math.max(hi[n * 3]! - lo[n * 3]!, hi[n * 3 + 1]! - lo[n * 3 + 1]!, hi[n * 3 + 2]! - lo[n * 3 + 2]!)
}

/** A box tree over the soup's triangles: split at the middle triangle along the longest side of their centres. */
function buildTree(s: Soup): Tree {
  const count = s.count
  const pos = s.pos, tris = s.tris
  const tlo = new Float64Array(count * 3), thi = new Float64Array(count * 3), mid = new Float64Array(count * 3)
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const a = pos[tris[t * 3]! * 3 + k]!, b = pos[tris[t * 3 + 1]! * 3 + k]!, c = pos[tris[t * 3 + 2]! * 3 + k]!
      tlo[t * 3 + k] = Math.min(a, b, c)
      thi[t * 3 + k] = Math.max(a, b, c)
      mid[t * 3 + k] = (a + b + c) / 3
    }
  }
  const order = new Int32Array(count)
  for (let t = 0; t < count; t++) order[t] = t
  const capacity = Math.max(1, 2 * count)
  const lo = new Float64Array(capacity * 3), hi = new Float64Array(capacity * 3)
  const left = new Int32Array(capacity), right = new Int32Array(capacity)
  const start = new Int32Array(capacity), size = new Int32Array(capacity)
  let nodes = 0

  const build = (from: number, to: number): number => {
    const node = nodes++
    const clo = [Infinity, Infinity, Infinity], chi = [-Infinity, -Infinity, -Infinity]
    for (let k = 0; k < 3; k++) { lo[node * 3 + k] = Infinity; hi[node * 3 + k] = -Infinity }
    for (let p = from; p < to; p++) {
      const t = order[p]!
      for (let k = 0; k < 3; k++) {
        if (tlo[t * 3 + k]! < lo[node * 3 + k]!) lo[node * 3 + k] = tlo[t * 3 + k]!
        if (thi[t * 3 + k]! > hi[node * 3 + k]!) hi[node * 3 + k] = thi[t * 3 + k]!
        const c = mid[t * 3 + k]!
        if (c < clo[k]!) clo[k] = c
        if (c > chi[k]!) chi[k] = c
      }
    }
    if (to - from <= LEAF) {
      left[node] = -1
      right[node] = -1
      start[node] = from
      size[node] = to - from
      return node
    }
    let axis = 0
    for (let k = 1; k < 3; k++) if (chi[k]! - clo[k]! > chi[axis]! - clo[axis]!) axis = k
    if (chi[axis]! > clo[axis]!) order.subarray(from, to).sort((p, q) => mid[p * 3 + axis]! - mid[q * 3 + axis]!)
    const half = (from + to) >> 1
    left[node] = build(from, half)
    right[node] = build(half, to)
    return node
  }
  build(0, count)
  return { lo, hi, left, right, start, size, order, tlo, thi }
}
