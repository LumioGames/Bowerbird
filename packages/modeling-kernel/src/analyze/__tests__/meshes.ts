/**
 * Hand-built models for the part checks: closed meshes made of flat quads and triangles, each wound counter-clockwise
 * seen from outside (the builder turns a corner list round when it faces the wrong way), and a model that hangs parts
 * under the root. Lengths are metres.
 */
import type { BuiltFace, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode } from '../../contract.js'
import { IDENTITY, worldMatrix } from '../../contract-util.js'

export type P = readonly [number, number, number]

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Collects faces into one mesh. Every vertex carries the normal of the face it belongs to. */
export class MeshBuilder {
  private readonly positions: number[] = []
  private readonly normals: number[] = []
  private readonly indices: number[] = []
  private readonly triFace: number[] = []
  private readonly faces: BuiltFace[] = []

  /** `inward`: wind every triangle the other way round (an inside-out mesh). */
  constructor(private readonly inward = false) {}

  face(name: string): number {
    this.faces.push({ names: [name], step: 0 })
    return this.faces.length - 1
  }

  private vertex(p: P, n: P): number {
    this.positions.push(p[0], p[1], p[2])
    this.normals.push(n[0], n[1], n[2])
    return this.positions.length / 3 - 1
  }

  private triangle(face: number, a: number, b: number, c: number, flip: boolean): void {
    if (flip !== this.inward) this.indices.push(a, c, b)
    else this.indices.push(a, b, c)
    this.triFace.push(face)
  }

  /** A flat quad a → b → c → d (corners in order round it) facing `out`, cut into n × n cells of two triangles. */
  quad(face: number, a: P, b: P, c: P, d: P, out: P, n = 1): this {
    const flip = dot(cross(sub(b, a), sub(d, a)), out) < 0
    const first = this.positions.length / 3
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const u = i / n, v = j / n
        const w = [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v] as const
        const p: P = [0, 1, 2].map(k => w[0] * a[k]! + w[1] * b[k]! + w[2] * c[k]! + w[3] * d[k]!) as unknown as P
        this.vertex(p, out)
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = first + j * (n + 1) + i
        this.triangle(face, k, k + 1, k + n + 2, flip)
        this.triangle(face, k, k + n + 2, k + n + 1, flip)
      }
    }
    return this
  }

  /** One flat triangle facing `out`. */
  tri(face: number, a: P, b: P, c: P, out: P): this {
    const flip = dot(cross(sub(b, a), sub(c, a)), out) < 0
    this.triangle(face, this.vertex(a, out), this.vertex(b, out), this.vertex(c, out), flip)
    return this
  }

  mesh(): BuiltMesh {
    const vertices = this.positions.length / 3
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(vertices * 2),
      indices: new Uint32Array(this.indices),
      triFace: new Uint32Array(this.triFace),
      faces: [...this.faces],
      edges: new Float32Array(0),
      edgeNames: []
    }
  }
}

/** Adds the six sides of the box min..max to `m`, each cut into n × n cells. */
export function addBox(m: MeshBuilder, min: P, max: P, n = 1): MeshBuilder {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  m.quad(m.face('left'), [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], n)
  m.quad(m.face('right'), [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], n)
  m.quad(m.face('bottom'), [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], n)
  m.quad(m.face('top'), [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0], n)
  m.quad(m.face('back'), [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1], n)
  m.quad(m.face('front'), [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], n)
  return m
}

/** A closed box from min to max; each side cut into n × n cells (12 n² triangles). */
export function box(min: P, max: P, n = 1, inward = false): BuiltMesh {
  return addBox(new MeshBuilder(inward), min, max, n).mesh()
}

/**
 * A block [−W, W] × [0, H] × [−W, W] with a square pocket [−w, w] × [floor, H] × [−w, w] sunk into its top: open at
 * the top, closed by the pocket floor. Every flat piece is cut into n × n cells.
 */
export function pocketBlock(W: number, H: number, w: number, floor: number, n = 1): BuiltMesh {
  const m = new MeshBuilder()
  m.quad(m.face('bottom'), [-W, 0, -W], [W, 0, -W], [W, 0, W], [-W, 0, W], [0, -1, 0], n)
  m.quad(m.face('left'), [-W, 0, -W], [-W, 0, W], [-W, H, W], [-W, H, -W], [-1, 0, 0], n)
  m.quad(m.face('right'), [W, 0, -W], [W, H, -W], [W, H, W], [W, 0, W], [1, 0, 0], n)
  m.quad(m.face('back'), [-W, 0, -W], [-W, H, -W], [W, H, -W], [W, 0, -W], [0, 0, -1], n)
  m.quad(m.face('front'), [-W, 0, W], [W, 0, W], [W, H, W], [-W, H, W], [0, 0, 1], n)
  const top = m.face('top')
  m.quad(top, [-W, H, w], [W, H, w], [W, H, W], [-W, H, W], [0, 1, 0], n)
  m.quad(top, [-W, H, -W], [W, H, -W], [W, H, -w], [-W, H, -w], [0, 1, 0], n)
  m.quad(top, [-W, H, -w], [-w, H, -w], [-w, H, w], [-W, H, w], [0, 1, 0], n)
  m.quad(top, [w, H, -w], [W, H, -w], [W, H, w], [w, H, w], [0, 1, 0], n)
  const wall = m.face('pocket')
  m.quad(wall, [-w, floor, -w], [-w, floor, w], [-w, H, w], [-w, H, -w], [1, 0, 0], n)
  m.quad(wall, [w, floor, -w], [w, H, -w], [w, H, w], [w, floor, w], [-1, 0, 0], n)
  m.quad(wall, [-w, floor, -w], [-w, H, -w], [w, H, -w], [w, floor, -w], [0, 0, 1], n)
  m.quad(wall, [-w, floor, w], [w, floor, w], [w, H, w], [-w, H, w], [0, 0, -1], n)
  m.quad(m.face('pocket-floor'), [-w, floor, -w], [w, floor, -w], [w, floor, w], [-w, floor, w], [0, 1, 0], n)
  return m.mesh()
}

/**
 * A closed cylinder of radius r round the axis through `centre` along x or z, `length` long: `sides` flat strips round
 * it (a corner line sits straight above and straight below the axis), each cut into `rings` pieces along it, and a
 * fan of `sides` triangles at each end.
 */
export function cylinder(axis: 'x' | 'z', centre: P, r: number, length: number, sides: number, rings = 1): BuiltMesh {
  const at = (t: number, angle: number): P => {
    const across = r * Math.cos(angle), up = r * Math.sin(angle)
    return axis === 'x'
      ? [centre[0] + t, centre[1] + up, centre[2] + across]
      : [centre[0] + across, centre[1] + up, centre[2] + t]
  }
  const along: P = axis === 'x' ? [1, 0, 0] : [0, 0, 1]
  const m = new MeshBuilder()
  const side = m.face('side')
  for (let k = 0; k < sides; k++) {
    const a0 = (2 * Math.PI * k) / sides, a1 = (2 * Math.PI * (k + 1)) / sides, mid = (a0 + a1) / 2
    const c = at(0, mid)
    const out: P = [c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]]
    for (let j = 0; j < rings; j++) {
      const t0 = -length / 2 + (length * j) / rings, t1 = -length / 2 + (length * (j + 1)) / rings
      m.quad(side, at(t0, a0), at(t1, a0), at(t1, a1), at(t0, a1), out)
    }
  }
  for (const end of [-1, 1] as const) {
    const face = m.face(end < 0 ? 'start' : 'end')
    const t = (end * length) / 2
    const c: P = axis === 'x' ? [centre[0] + t, centre[1], centre[2]] : [centre[0], centre[1], centre[2] + t]
    const out: P = [along[0] * end, along[1] * end, along[2] * end]
    for (let k = 0; k < sides; k++) {
      m.tri(face, c, at(t, (2 * Math.PI * k) / sides), at(t, (2 * Math.PI * (k + 1)) / sides), out)
    }
  }
  return m.mesh()
}

// ---- matrices (column-major 4×4) ----

export const translate = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
export const scale = (x: number, y: number, z: number): number[] => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]
/** Rotation of `deg` degrees about +Y (right-handed: +X turns towards −Z). */
export function rotateY(deg: number): number[] {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r), s = Math.sin(r)
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]
}

/** Rotation of `deg` degrees about the axis (x, y, z) (need not be unit length). */
export function rotate(x: number, y: number, z: number, deg: number): number[] {
  const l = Math.hypot(x, y, z)
  const ux = x / l, uy = y / l, uz = z / l
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r), s = Math.sin(r), t = 1 - c
  return [
    t * ux * ux + c, t * ux * uy + s * uz, t * ux * uz - s * uy, 0,
    t * ux * uy - s * uz, t * uy * uy + c, t * uy * uz + s * ux, 0,
    t * ux * uz + s * uy, t * uy * uz - s * ux, t * uz * uz + c, 0,
    0, 0, 0, 1
  ]
}

// ---- nodes and models ----

/** A part under the root (node 0) unless `over.parent` says otherwise. */
export function part(path: string, mesh: BuiltMesh | null, over: Partial<BuiltNode> = {}): BuiltNode {
  return { name: path.slice(path.lastIndexOf('.') + 1), path, parent: 0, kind: 'part', matrix: IDENTITY, mesh, material: null, joint: null, ...over }
}

export function group(path: string, over: Partial<BuiltNode> = {}): BuiltNode {
  return { name: path.slice(path.lastIndexOf('.') + 1), path, parent: 0, kind: 'group', matrix: IDENTITY, mesh: null, material: null, joint: null, ...over }
}

export function material(name: string): BuiltMaterial {
  return { name, color: '#8c8c8c', roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: false }
}

/** A model whose node 0 is the root group and whose other nodes are `children` in the order given. */
export function modelOf(children: readonly BuiltNode[], materials: readonly BuiltMaterial[] = []): BuiltModel {
  const root: BuiltNode = { name: 'test', path: 'test', parent: null, kind: 'group', matrix: IDENTITY, mesh: null, material: null, joint: null }
  return { name: 'test', params: {}, nodes: [root, ...children], materials, images: [], bounds: { min: [0, 0, 0], max: [0, 0, 0] } }
}

/** A model of parts straight under the root, each with its own mesh. */
export function partsOf(meshes: Readonly<Record<string, BuiltMesh>>): BuiltModel {
  return modelOf(Object.entries(meshes).map(([path, mesh]) => part(path, mesh)))
}

/**
 * The same model with everything below the root moved by `matrix`: a new group right under the root carries it, the
 * other nodes keep their full names.
 */
export function moveAll(model: BuiltModel, matrix: readonly number[]): BuiltModel {
  const [root, ...rest] = model.nodes
  const carrier: BuiltNode = { ...group('carrier'), parent: 0, matrix }
  const shifted = rest.map(n => ({ ...n, parent: n.parent === null ? null : n.parent === 0 ? 1 : n.parent + 1 }))
  return { ...model, nodes: [root!, carrier, ...shifted] }
}

/**
 * The same model with every part's place baked into its corners, in single precision as a mesh stores them, and every
 * matrix below the root the identity: shared faces of two parts no longer meet to the last bit.
 */
export function bake(model: BuiltModel): BuiltModel {
  return {
    ...model,
    nodes: model.nodes.map((n, k) => {
      if (k === 0) return n
      if (!n.mesh) return { ...n, matrix: IDENTITY }
      const w = worldMatrix(model, k), p = n.mesh.positions, q = new Float32Array(p.length)
      for (let v = 0; v + 2 < p.length; v += 3) {
        const x = p[v]!, y = p[v + 1]!, z = p[v + 2]!
        q[v] = w[0]! * x + w[4]! * y + w[8]! * z + w[12]!
        q[v + 1] = w[1]! * x + w[5]! * y + w[9]! * z + w[13]!
        q[v + 2] = w[2]! * x + w[6]! * y + w[10]! * z + w[14]!
      }
      return { ...n, matrix: IDENTITY, mesh: { ...n.mesh, positions: q } }
    })
  }
}
