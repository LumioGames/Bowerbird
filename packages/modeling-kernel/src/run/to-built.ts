/**
 * 把展开好的装配树（assembly/build.ts）转成 contract.ts 的 BuiltModel：组是 group，Solid 是 part，挂点是 anchor，转轴是 joint。
 * 网格：每块面用搬来的耳切三角化，法线在硬边两侧断开、软边两侧平滑，UV 用每块面每个角自带的；同一个点、同一条法线、
 * 同一个 UV 的角合成一个顶点。triFace、faces 照面的顺序，faces[].step 是造出这块面的那一步；edges 照网格的边，一条不落。
 * 导入的网格（importGlb）法线用底模自己的，不交出边（它的边没有名字）。
 * 材质按名字合并，按第一次用到的先后编号；贴图按路径从这次运行的 files 里取，底模带来的材质的贴图就是底模里的那张，
 * 路径是「<底模的路径>#<图片的下标>」。同样的输入，结果的每个数组逐字节相同。
 */
import type { BuiltImage, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode, Vec3 as ContractVec3 } from '../contract.js'
import type { FrameData, MaterialRef, MeshData, Vec3 } from '../types.js'
import { cornerNormals, materialSpec, triangulateFace, type MaterialSpec, type TreeNode } from '../assembly/index.js'
import { ModelingError, quote } from '../core/error.js'
import { directionVector } from '../core/select.js'
import { dirToLocal, pointToParent } from '../geom/frame.js'
import { resolveSourcePath } from '../static/read-source.js'

export interface ToBuiltInput {
  readonly name: string
  readonly params: Readonly<Record<string, number>>
  readonly nodes: readonly TreeNode[]
  /** 一份网格里每块面是第几步造的；不知道时为 undefined。 */
  readonly faceSteps: (mesh: MeshData) => readonly number[] | undefined
  /** 入口源的路径：认不出 defineMaterial 在哪份源里时，贴图路径相对它。 */
  readonly entry: string
  readonly files: Readonly<Record<string, Uint8Array>>
}

/** A frame as a column-major 4×4 matrix: the three axes, then the origin. */
export function frameMatrix(f: FrameData): number[] {
  const z = (v: number): number => (v === 0 ? 0 : v)
  return [z(f.x[0]), z(f.x[1]), z(f.x[2]), 0, z(f.y[0]), z(f.y[1]), z(f.y[2]), 0, z(f.z[0]), z(f.z[1]), z(f.z[2]), 0, z(f.origin[0]), z(f.origin[1]), z(f.origin[2]), 1]
}

/** One solid's (or, in a replay, one cage's) mesh in the contract's flat arrays. */
export function toBuiltMesh(mesh: MeshData, object: string, steps: readonly number[] | undefined): BuiltMesh {
  const normals = mesh.imported?.normals ?? cornerNormals(mesh, object)
  const pos: number[] = []
  const nrm: number[] = []
  const uvs: number[] = []
  const idx: number[] = []
  const triFace: number[] = []
  const seen = new Map<string, number>()
  mesh.faces.forEach((f, fi) => {
    const corner = f.verts.map((v, k) => {
      const n = normals[fi]![k]!
      const uv = f.uvs[k]!
      const key = `${v}|${n[0]},${n[1]},${n[2]}|${uv[0]},${uv[1]}`
      let id = seen.get(key)
      if (id === undefined) {
        id = pos.length / 3
        seen.set(key, id)
        const p = mesh.positions[v]!
        pos.push(p[0], p[1], p[2])
        nrm.push(n[0], n[1], n[2])
        uvs.push(uv[0], uv[1])
      }
      return id
    })
    const tris = triangulateFace(mesh, f, object, fi)
    for (const k of tris) idx.push(corner[k]!)
    for (let t = 0; t < tris.length; t += 3) triFace.push(fi)
  })
  const edges: number[] = []
  const shownEdges = mesh.imported === undefined ? mesh.edges : []
  for (const e of shownEdges) {
    const a = mesh.positions[e.a]!
    const b = mesh.positions[e.b]!
    edges.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  return Object.freeze({
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(idx),
    triFace: new Uint32Array(triFace),
    faces: Object.freeze(mesh.faces.map((f, i) => Object.freeze({ names: Object.freeze([...f.names]), step: steps?.[i] ?? -1 }))),
    edges: new Float32Array(edges),
    edgeNames: Object.freeze(shownEdges.map((e) => Object.freeze([...e.names])))
  })
}

// ===================== 材质和贴图 =====================

interface MaterialTable {
  readonly list: BuiltMaterial[]
  readonly images: BuiltImage[]
  readonly byName: Map<string, { index: number; spec: MaterialSpec; ref: MaterialRef }>
  readonly imageOf: Map<string, number>
}

/** The image's type by its first bytes, or null when it is none of PNG, JPEG, WebP. */
export function imageMime(data: Uint8Array): BuiltImage['mime'] | null {
  const at = (i: number, bytes: readonly number[]): boolean => bytes.every((b, k) => data[i + k] === b)
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp'
  return null
}

function loadImage(t: MaterialTable, spec: MaterialSpec, ref: MaterialRef, key: 'colorMap' | 'normalMap', input: ToBuiltInput): number | null {
  const written = spec[key]
  if (written === null) return null
  // 底模带来的材质：贴图就在底模里，路径是写好的「<底模的路径>#<下标>」，不去 files 里找。
  const embedded = ref.imported?.images[key]
  if (embedded !== undefined) {
    const known = t.imageOf.get(written)
    if (known !== undefined) return known
    t.images.push(Object.freeze({ path: written, mime: embedded.mime, data: embedded.data }))
    t.imageOf.set(written, t.images.length - 1)
    return t.images.length - 1
  }
  const from = spec.site?.file ?? input.entry
  const path = resolveSourcePath(from, written)
  const step = `defineMaterial(${quote(spec.name)}, …)`
  const data = path === null ? undefined : input.files[path]
  if (path === null || data === undefined) {
    throw new ModelingError({
      code: 'missing-file',
      site: spec.site ?? undefined,
      step,
      problem: path === null
        ? `材质 ${spec.name} 的 ${key} 写的路径 ${quote(written)} 不在资产库里（不能是绝对路径、带协议，也不能跑出资产库）`
        : `材质 ${spec.name} 的 ${key} 要的文件 ${path} 找不到（从 ${from} 按 ${quote(written)} 找的）`,
      fix: '把图片放进资产库，路径写成相对这份源的，如 ./oak.png',
    })
  }
  const known = t.imageOf.get(path)
  if (known !== undefined) return known
  const mime = imageMime(data)
  if (mime === null) {
    throw new ModelingError({
      code: 'MAT-001',
      site: spec.site ?? undefined,
      step,
      problem: `材质 ${spec.name} 的 ${key} 文件 ${path} 不是 PNG、JPEG 或 WebP 图片`,
      fix: '换成 PNG、JPEG 或 WebP 图片',
    })
  }
  t.images.push(Object.freeze({ path, mime, data }))
  t.imageOf.set(path, t.images.length - 1)
  return t.images.length - 1
}

function sameValues(a: MaterialSpec, b: MaterialSpec): boolean {
  return a.color === b.color && a.roughness === b.roughness && a.metallic === b.metallic && a.colorMap === b.colorMap && a.normalMap === b.normalMap
}

/** The material's index; name-only and defined materials of the same name merge, the defined one's values win. */
function materialIndex(t: MaterialTable, ref: MaterialRef, input: ToBuiltInput): number {
  const spec = materialSpec(ref)
  const known = t.byName.get(spec.name)
  if (known !== undefined) {
    if (!spec.defined || known.ref === ref) return known.index
    if (known.spec.defined) {
      if (sameValues(known.spec, spec)) return known.index
      const glb = known.ref.imported?.glb ?? ref.imported?.glb
      if (glb !== undefined) {
        throw new ModelingError({
          code: 'MAT-002',
          site: spec.site ?? undefined,
          step: `defineMaterial(${quote(spec.name)}, …)`,
          problem: `材质 ${spec.name} 有两种数值不一样的：底模 ${glb} 里带着一种，又有一种同名的`,
          fix: '给源里定义的材质换个名字；或者用 material(部件, 材质) 把用着底模材质的部件都换掉',
        })
      }
      throw new ModelingError({
        code: 'MAT-002',
        site: spec.site ?? undefined,
        step: `defineMaterial(${quote(spec.name)}, …)`,
        problem: `材质 ${spec.name} 定义了两次，数值不一样`,
        fix: '同一个名字只 defineMaterial 一次，别的地方用它的结果；要两种材质就起两个名字',
      })
    }
  }
  const built: BuiltMaterial = Object.freeze({
    name: spec.name,
    color: spec.color,
    roughness: spec.roughness,
    metallic: spec.metallic,
    colorImage: loadImage(t, spec, ref, 'colorMap', input),
    normalImage: loadImage(t, spec, ref, 'normalMap', input),
    defined: spec.defined
  })
  if (known !== undefined) {
    // 先只给了名字、后来才碰到定义的：换成定义的数值，编号不变。
    t.list[known.index] = built
    t.byName.set(spec.name, { index: known.index, spec, ref })
    return known.index
  }
  t.list.push(built)
  t.byName.set(spec.name, { index: t.list.length - 1, spec, ref })
  return t.list.length - 1
}

// ===================== 节点 =====================

function contractVec(v: Vec3): ContractVec3 {
  return Object.freeze([v[0] === 0 ? 0 : v[0], v[1] === 0 ? 0 : v[1], v[2] === 0 ? 0 : v[2]] as const)
}

/** 装配树转成 BuiltModel。材质数值或贴图不对时抛 ModelingError。 */
export function toBuilt(input: ToBuiltInput): BuiltModel {
  const t: MaterialTable = { list: [], images: [], byName: new Map(), imageOf: new Map() }
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  const nodes: BuiltNode[] = input.nodes.map((n) => {
    let mesh: BuiltMesh | null = null
    let material: number | null = null
    let joint: BuiltNode['joint'] = null
    if (n.kind === 'part' && n.object !== null && n.object.kind !== 'assembly') {
      const m = n.object.mesh
      mesh = toBuiltMesh(m, n.object.name, input.faceSteps(m))
      const ref = n.object.kind === 'solid' || n.object.kind === 'cage' ? n.object.decl.material : null
      material = ref === null ? null : materialIndex(t, ref, input)
      for (const p of m.positions) {
        const q = pointToParent(n.world, p)
        for (let k = 0; k < 3; k++) {
          if (q[k]! < lo[k]!) lo[k] = q[k]!
          if (q[k]! > hi[k]!) hi[k] = q[k]!
        }
      }
    }
    if (n.kind === 'joint' && n.joint !== null) {
      // 轴写在转轴节点自己的空间里（支点的空间）：转动、滑动都乘在这个节点的矩阵后面。
      const axis = dirToLocal(n.joint.pivot, directionVector(n.joint.axis))
      joint = Object.freeze({ kind: n.joint.kind, axis: contractVec(axis), range: Object.freeze([n.joint.range[0], n.joint.range[1]] as const) })
    }
    return Object.freeze({
      name: n.name,
      path: n.path,
      parent: n.parent,
      kind: n.kind,
      matrix: Object.freeze(frameMatrix(n.local)),
      mesh,
      material,
      joint
    })
  })
  const empty = lo[0] === Infinity
  return Object.freeze({
    name: input.name,
    params: input.params,
    nodes: Object.freeze(nodes),
    materials: Object.freeze(t.list),
    images: Object.freeze(t.images),
    bounds: Object.freeze({
      min: empty ? contractVec([0, 0, 0]) : contractVec([lo[0]!, lo[1]!, lo[2]!]),
      max: empty ? contractVec([0, 0, 0]) : contractVec([hi[0]!, hi[1]!, hi[2]!])
    })
  })
}
