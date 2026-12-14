/**
 * Small helpers on the contract's shapes (contract.ts) that every card needs the same way: column-major 4×4 matrices,
 * a node's matrix in model space, the parts of a model, and a part's box in model space.
 */
import type { Box3, BuiltModel, BuiltNode, Vec3 } from './contract.js'

/** The column-major 4×4 identity. */
export const IDENTITY: readonly number[] = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

/** `a × b`, both column-major 4×4: the result applies `b` first, then `a`. A fresh array. */
export function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16)
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[col * 4 + k]!
      out[col * 4 + row] = sum
    }
  }
  return out
}

function nodeAt(model: BuiltModel, node: number): BuiltNode {
  const n = Number.isInteger(node) ? model.nodes[node] : undefined
  if (!n) throw new Error(`模型 ${model.name} 没有第 ${node} 个节点：节点的下标是 0 到 ${model.nodes.length - 1}`)
  return n
}

/** The node's matrix in model space: its own matrix after each parent's, up to the root. A fresh array. */
export function worldMatrix(model: BuiltModel, node: number): number[] {
  let at = node
  let n = nodeAt(model, at)
  let m = [...n.matrix]
  while (n.parent !== null) {
    if (n.parent >= at) throw new Error(`模型 ${model.name} 的节点 ${n.path} 的父节点（第 ${n.parent} 个）排在它后面：父节点要排在前面`)
    at = n.parent
    n = nodeAt(model, at)
    m = multiply(n.matrix, m)
  }
  return m
}

/** The point `p` moved by the affine column-major matrix `m`. */
export function transformPoint(m: readonly number[], p: Vec3): Vec3 {
  const [x, y, z] = p
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
  ]
}

/** The indices of the nodes whose kind is `part`, in the order they appear. */
export function partNodes(model: BuiltModel): number[] {
  const out: number[] = []
  model.nodes.forEach((n, i) => { if (n.kind === 'part') out.push(i) })
  return out
}

/** The box around the node's mesh in model space: every vertex moved by `worldMatrix`, then the smallest and largest. */
export function worldBounds(model: BuiltModel, node: number): Box3 {
  const n = nodeAt(model, node)
  if (!n.mesh) throw new Error(`模型 ${model.name} 的节点 ${n.path} 没有网格（它是 ${n.kind}），取不了包围盒`)
  const pos = n.mesh.positions
  if (pos.length < 3) throw new Error(`模型 ${model.name} 的部件 ${n.path} 的网格没有顶点，取不了包围盒`)
  const m = worldMatrix(model, node)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const q = transformPoint(m, [pos[i]!, pos[i + 1]!, pos[i + 2]!])
    for (let k = 0; k < 3; k++) {
      if (q[k]! < min[k]!) min[k] = q[k]!
      if (q[k]! > max[k]!) max[k] = q[k]!
    }
  }
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] }
}
