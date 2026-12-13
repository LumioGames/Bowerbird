// 读好的底模（glb-read.ts 的 ImportedScene）变成部件：每个带网格的节点一个部件（网格里有几种材质就按材质分成几个），
// 部件的摆放是节点在模型空间里的框，网格在部件自己的空间里，每个三角形一块面，面名只有 mesh，法线带着底模自己的。
// 只算几何和名字的底子，不碰生成范围：起名查重、造物体由 api/import.ts 做。
//
// - 节点在模型空间里的矩阵 W = 各级父节点的矩阵连乘。部件的框取 W 的平移和正交化后的三根轴（先 X，再 Y 去掉 X 的分量，Z = X × Y，
//   右手系）；W 里剩下的缩放、错切、镜像乘进网格的点：点 p → Rᵀ·L·p（L 是 W 的 3×3 部分，R 是框的三根轴）。所以模型空间里的点和底模里一样。
// - 法线按 L 的余子式矩阵换过去（非等比缩放下仍垂直于面），换到框里再单位化；底模没写法线、或换过去长度为 0 的，用这个三角形自己的朝向。
// - L 的行列式为负（镜像）时三角形的点序反过来，面照旧朝外；为 0（压扁了）的节点没有体积，不出部件。
// - 同一个部件里坐标完全相同的点合成一个（底模在 UV 接缝、硬边处把一个点拆成几份）；合了以后有两个角是同一个点的三角形、
//   面积正好为 0 的三角形不要。
// - 同样的底模，结果逐位相同。

import type { FrameData, MeshData, Vec2, Vec3 } from "../types.js";
import { multiply } from "../contract-util.js";
import { cross3, dot3, length3, normalize3, scale3, sub3 } from "../core/math.js";
import { makeMesh, type FaceInput } from "../core/mesh.js";
import type { ImportedPrimitive, ImportedScene } from "./glb-read.js";

// 导入的网格每块面的名字。
export const IMPORTED_FACE_NAME = "mesh";

// 一个部件的底子。
export interface ImportedPart {
  // 部件名（还没查重）：节点名改成合法的写法，按材质分开的加 _1、_2……
  readonly name: string;
  readonly placement: FrameData;
  readonly mesh: MeshData;
  // ImportedScene.materials 的下标；图元没有材质为 null。
  readonly material: number | null;
}

// 节点名变成部件名：大写换小写，小写英文、数字、下划线以外的字符换成 _；一个字母或数字都不剩的（中文名、没有名字）叫
// node_<节点的下标>，不是字母开头的前面加 node_。
export function partNameOf(name: string | null, index: number): string {
  const s = (name ?? "").toLowerCase().replace(/[^a-z0-9_]/gu, "_");
  if (!/[a-z0-9]/u.test(s)) return `node_${index}`;
  return /^[a-z]/u.test(s) ? s : `node_${s}`;
}

const clean = (v: number): number => (v === 0 ? 0 : v);

interface NodeSpace {
  readonly placement: FrameData;
  readonly flip: boolean;
  point(p: Vec3): Vec3;
  // 换到部件空间里的单位法线；长度为 0 时为 null。
  normal(n: Vec3): Vec3 | null;
}

// 节点矩阵 W（列主序）拆成部件的框和乘进网格的那部分；W 压扁了（行列式为 0 或不是有限数）为 null。
function nodeSpace(w: readonly number[]): NodeSpace | null {
  const c0: Vec3 = [w[0]!, w[1]!, w[2]!];
  const c1: Vec3 = [w[4]!, w[5]!, w[6]!];
  const c2: Vec3 = [w[8]!, w[9]!, w[10]!];
  const det = dot3(c0, cross3(c1, c2));
  if (!Number.isFinite(det) || det === 0) return null;
  const x = normalize3(c0);
  const y = normalize3(sub3(c1, scale3(x, dot3(c1, x))));
  const z = cross3(x, y);
  const sign = det < 0 ? -1 : 1;
  const n0 = scale3(cross3(c1, c2), sign);
  const n1 = scale3(cross3(c2, c0), sign);
  const n2 = scale3(cross3(c0, c1), sign);
  const toFrame = (q: Vec3): Vec3 => [clean(dot3(x, q)), clean(dot3(y, q)), clean(dot3(z, q))];
  return {
    placement: { origin: [clean(w[12]!), clean(w[13]!), clean(w[14]!)], x, y, z },
    flip: det < 0,
    point: (p) => toFrame([
      c0[0] * p[0] + c1[0] * p[1] + c2[0] * p[2],
      c0[1] * p[0] + c1[1] * p[1] + c2[1] * p[2],
      c0[2] * p[0] + c1[2] * p[1] + c2[2] * p[2],
    ]),
    normal: (n) => {
      const q = toFrame([
        n0[0] * n[0] + n1[0] * n[1] + n2[0] * n[2],
        n0[1] * n[0] + n1[1] * n[1] + n2[1] * n[2],
        n0[2] * n[0] + n1[2] * n[1] + n2[2] * n[2],
      ]);
      const len = length3(q);
      return len > 0 && Number.isFinite(len) ? [clean(q[0] / len), clean(q[1] / len), clean(q[2] / len)] : null;
    },
  };
}

// 一组图元（同一个节点、同一种材质）在部件空间里的网格；一个三角形都不剩为 null。
function groupMesh(prims: readonly ImportedPrimitive[], space: NodeSpace): MeshData | null {
  const positions: Vec3[] = [];
  const welded = new Map<string, number>();
  const faces: FaceInput[] = [];
  const normals: Vec3[][] = [];
  for (const prim of prims) {
    const count = prim.positions.length / 3;
    const vid: number[] = new Array<number>(count);
    for (let v = 0; v < count; v++) {
      const p = space.point([prim.positions[v * 3]!, prim.positions[v * 3 + 1]!, prim.positions[v * 3 + 2]!]);
      const key = `${p[0]},${p[1]},${p[2]}`;
      let id = welded.get(key);
      if (id === undefined) {
        id = positions.length;
        positions.push(p);
        welded.set(key, id);
      }
      vid[v] = id;
    }
    const idx = prim.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const corners = space.flip ? [idx[t]!, idx[t + 2]!, idx[t + 1]!] : [idx[t]!, idx[t + 1]!, idx[t + 2]!];
      const verts = corners.map((c) => vid[c]!);
      if (verts[0] === verts[1] || verts[1] === verts[2] || verts[0] === verts[2]) continue;
      const [pa, pb, pc] = verts.map((v) => positions[v]!) as [Vec3, Vec3, Vec3];
      const flat = cross3(sub3(pb, pa), sub3(pc, pa));
      if (flat[0] === 0 && flat[1] === 0 && flat[2] === 0) continue;
      const own = normalize3(flat);
      const ns = corners.map((c): Vec3 => {
        const n = prim.normals === null ? null : space.normal([prim.normals[c * 3]!, prim.normals[c * 3 + 1]!, prim.normals[c * 3 + 2]!]);
        return n ?? [clean(own[0]), clean(own[1]), clean(own[2])];
      });
      const uvs = corners.map((c): Vec2 => (prim.uvs === null ? [0, 0] : [prim.uvs[c * 2]!, prim.uvs[c * 2 + 1]!]));
      faces.push({ verts, uvs, names: [IMPORTED_FACE_NAME] });
      normals.push(ns);
    }
  }
  if (faces.length === 0) return null;
  const mesh = makeMesh({ positions, faces });
  return Object.freeze({ ...mesh, imported: Object.freeze({ normals: Object.freeze(normals.map((ns) => Object.freeze(ns.map((n) => Object.freeze(n) as Vec3)))) }) });
}

// 底模里的全部部件，按节点的先序，同一个节点里按材质第一次出现的先后。
export function sceneParts(scene: ImportedScene): ImportedPart[] {
  const world: number[][] = [];
  const out: ImportedPart[] = [];
  scene.nodes.forEach((node, i) => {
    const w = node.parent === null ? [...node.matrix] : multiply(world[node.parent]!, node.matrix);
    world.push(w);
    if (node.primitives.length === 0) return;
    const space = nodeSpace(w);
    if (space === null) return;
    const groups = new Map<number, ImportedPrimitive[]>();
    for (const p of node.primitives) {
      const key = p.material ?? -1;
      const list = groups.get(key);
      if (list === undefined) groups.set(key, [p]);
      else list.push(p);
    }
    const base = partNameOf(node.name, i);
    let k = 0;
    for (const [key, prims] of groups) {
      k++;
      const mesh = groupMesh(prims, space);
      if (mesh === null) continue;
      out.push({ name: groups.size > 1 ? `${base}_${k}` : base, placement: space.placement, mesh, material: key < 0 ? null : key });
    }
  });
  return out;
}
