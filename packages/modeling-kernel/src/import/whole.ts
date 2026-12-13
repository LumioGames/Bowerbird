// 整件操作 scaleTo、dropLoose 对一份网格做的事：等比缩放，分出连着的几块、只留一部分面。
// 导入的网格（MeshData.imported）和内核自己造的网格都能用；导入的网格带着的法线跟着走。

import type { MeshData, Vec2, Vec3 } from "../types.js";
import { makeMesh } from "../core/mesh.js";

function withImported(mesh: MeshData, normals: readonly (readonly Vec3[])[] | null): MeshData {
  return normals === null ? mesh : Object.freeze({ ...mesh, imported: Object.freeze({ normals: Object.freeze([...normals]) }) });
}

// 以物体自己的原点等比缩放 s 倍（s > 0）：点乘 s，法线不变。内核造的网格 UV 是按米铺的，跟着乘 s（和直接造这么大的一样）；
// 导入的网格 UV 是贴图上的位置，不动。面名、边名、软硬原样。
export function scaleMesh(mesh: MeshData, s: number): MeshData {
  const scaleUv = mesh.imported === undefined;
  const out = makeMesh({
    positions: mesh.positions.map((p): Vec3 => [p[0] * s, p[1] * s, p[2] * s]),
    faces: mesh.faces.map((f) => ({ verts: f.verts, uvs: scaleUv ? f.uvs.map((uv): Vec2 => [uv[0] * s, uv[1] * s]) : f.uvs, names: f.names })),
    edges: mesh.edges.map((e) => ({ a: e.a, b: e.b, names: e.names, hard: e.hard, crease: e.crease })),
  });
  return withImported(out, mesh.imported?.normals ?? null);
}

// 网格里连着的几块：共用一个点、或有坐标完全相同的点的面算连着。每块是面的下标（升序），块按最小的面下标排。
export function meshPieces(mesh: MeshData): number[][] {
  const parent = mesh.positions.map((_, i) => i);
  const root = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r]!;
    while (parent[i] !== r) {
      const next = parent[i]!;
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const join = (a: number, b: number): void => {
    const ra = root(a);
    const rb = root(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const at = new Map<string, number>();
  mesh.positions.forEach((p, i) => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    const known = at.get(key);
    if (known === undefined) at.set(key, i);
    else join(known, i);
  });
  for (const f of mesh.faces) for (let k = 1; k < f.verts.length; k++) join(f.verts[0]!, f.verts[k]!);
  const pieces = new Map<number, number[]>();
  mesh.faces.forEach((f, i) => {
    const r = root(f.verts[0]!);
    const list = pieces.get(r);
    if (list === undefined) pieces.set(r, [i]);
    else list.push(i);
  });
  return [...pieces.values()];
}

// 只留给的面（升序的下标）：用不到的点去掉，剩下的点照原来的先后；边的名字、软硬、硬度原样。
// 给的面要是整块整块的（meshPieces 分出来的），不会有一条边挨着留下的面、又挨着去掉的面。
export function keepFaces(mesh: MeshData, faces: readonly number[]): MeshData {
  const used = new Array<boolean>(mesh.positions.length).fill(false);
  for (const fi of faces) for (const v of mesh.faces[fi]!.verts) used[v] = true;
  const map = new Array<number>(mesh.positions.length).fill(-1);
  const positions: Vec3[] = [];
  mesh.positions.forEach((p, i) => {
    if (!used[i]) return;
    map[i] = positions.length;
    positions.push(p);
  });
  const out = makeMesh({
    positions,
    faces: faces.map((fi) => {
      const f = mesh.faces[fi]!;
      return { verts: f.verts.map((v) => map[v]!), uvs: f.uvs, names: f.names };
    }),
    edges: mesh.edges.filter((e) => used[e.a] && used[e.b]).map((e) => ({ a: map[e.a]!, b: map[e.b]!, names: e.names, hard: e.hard, crease: e.crease })),
  });
  const normals = mesh.imported?.normals;
  return withImported(out, normals === undefined ? null : faces.map((fi) => normals[fi]!));
}
