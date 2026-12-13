// 出自 LGAsset plugin/framework/assembly/triangulate.ts（feat/lga-v6 e1e41bd）
// 多边形面三角化和法线。
// 三角化：每块面按它的 Newell 法线投到主平面上做耳切，结果是面内的角的下标三元组，
// 点序和面一致（从外面看逆时针）。凹多边形、边上带共线点的面都能切；切不出来（自相交、退化）报 CORE-001。
// 法线：硬边两侧断开、软边两侧平滑（MeshEdge.hard）。每个点周围的面按软边连成组，组内按角的内角加权平均。

import type { MeshData, MeshFace, Vec2, Vec3 } from "../types.js";
import { ModelingError } from "../core/error.js";
import { acos, clamp, dot3, length3, normalize3 } from "../core/math.js";

// 面的 Newell 法线，没有单位化：长度是面积的两倍，朝外。
export function newellNormal(positions: readonly Vec3[], verts: readonly number[]): Vec3 {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = positions[verts[i]!]!;
    const q = positions[verts[(i + 1) % verts.length]!]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return [nx, ny, nz];
}

function cross2(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function badFace(object: string, face: number, problem: string): ModelingError {
  return new ModelingError({
    code: "CORE-001",
    object,
    problem: `第 ${face} 块面${problem}，三角化切不出来`,
    fix: "这是内核的 bug：带着报错、物体名和这一步上报；源代码这边先查造出这块面的那一步尺寸是不是退化（为 0 或太小）",
  });
}

// 二维多边形耳切：返回角的下标三元组（逆时针）。pts 的朝向任意，按有向面积统一。
// 每轮取下标最小的合格的耳：凸角、三角形里（含边上）没有别的点。
export function earClip(pts: readonly Vec2[], object: string, face: number): number[] {
  const n = pts.length;
  if (n < 3) throw badFace(object, face, "不到 3 个点");
  let area = 0;
  let scale = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!, q = pts[(i + 1) % n]!;
    area += p[0] * q[1] - q[0] * p[1];
    scale = Math.max(scale, Math.abs(p[0] - pts[0]![0]), Math.abs(p[1] - pts[0]![1]));
  }
  const o = area >= 0 ? 1 : -1;
  const eps = 1e-12 * scale * scale;
  if (Math.abs(area) <= eps) throw badFace(object, face, "面积为 0");
  const idx: number[] = [];
  for (let i = 0; i < n; i++) idx.push(i);
  const tris: number[] = [];
  const same = (a: Vec2, b: Vec2): boolean => a[0] === b[0] && a[1] === b[1];
  while (idx.length > 3) {
    const m = idx.length;
    let found = -1;
    for (let i = 0; i < m && found < 0; i++) {
      const ia = idx[(i + m - 1) % m]!, ib = idx[i]!, ic = idx[(i + 1) % m]!;
      const a = pts[ia]!, b = pts[ib]!, c = pts[ic]!;
      if (cross2(a, b, c) * o <= eps) continue;
      let blocked = false;
      for (let j = 0; j < m && !blocked; j++) {
        const ip = idx[j]!;
        if (ip === ia || ip === ib || ip === ic) continue;
        const p = pts[ip]!;
        if (same(p, a) || same(p, b) || same(p, c)) continue;
        if (cross2(a, b, p) * o >= -eps && cross2(b, c, p) * o >= -eps && cross2(c, a, p) * o >= -eps) blocked = true;
      }
      if (!blocked) found = i;
    }
    if (found < 0) throw badFace(object, face, "自相交或退化");
    tris.push(idx[(found + m - 1) % m]!, idx[found]!, idx[(found + 1) % m]!);
    idx.splice(found, 1);
  }
  if (cross2(pts[idx[0]!]!, pts[idx[1]!]!, pts[idx[2]!]!) * o <= eps) throw badFace(object, face, "切到最后剩下一个退化的三角形");
  tris.push(idx[0]!, idx[1]!, idx[2]!);
  return tris;
}

// 一块面的三角形：面内角的下标，每三个一组，点序和面一致。
export function triangulateFace(mesh: MeshData, f: MeshFace, object: string, faceIndex: number): number[] {
  if (f.verts.length === 3) return [0, 1, 2];
  const n = newellNormal(mesh.positions, f.verts);
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  // 投到法线分量最大的那根轴的垂直平面上；分量为负时换两个坐标的先后，保持朝向。
  const pick: (p: Vec3) => Vec2 =
    az >= ax && az >= ay
      ? (n[2] >= 0 ? (p) => [p[0], p[1]] : (p) => [p[1], p[0]])
      : ax >= ay
        ? (n[0] >= 0 ? (p) => [p[1], p[2]] : (p) => [p[2], p[1]])
        : (n[1] >= 0 ? (p) => [p[2], p[0]] : (p) => [p[0], p[2]]);
  return earClip(f.verts.map((v) => pick(mesh.positions[v]!)), object, faceIndex);
}

// 角的内角（弧度），给法线加权用。
function cornerAngle(positions: readonly Vec3[], verts: readonly number[], k: number): number {
  const m = verts.length;
  const p = positions[verts[k]!]!, a = positions[verts[(k + m - 1) % m]!]!, b = positions[verts[(k + 1) % m]!]!;
  const u: Vec3 = [a[0] - p[0], a[1] - p[1], a[2] - p[2]];
  const v: Vec3 = [b[0] - p[0], b[1] - p[1], b[2] - p[2]];
  const lu = length3(u), lv = length3(v);
  if (!(lu > 0 && lv > 0)) return 0;
  return acos(clamp(dot3(u, v) / (lu * lv), -1, 1));
}

// 每块面每个角的法线（单位长度，物体自己的空间）。组内按角的内角加权平均（大面小面混在一起时不偏向大面）。
export function cornerNormals(mesh: MeshData, object: string): Vec3[][] {
  const faceN = mesh.faces.map((f) => newellNormal(mesh.positions, f.verts));
  const unitN = faceN.map((n) => (length3(n) > 0 ? normalize3(n) : n));
  // 角的编号：第 f 块面的第 k 个角是 base[f] + k。
  const base: number[] = [];
  let total = 0;
  for (const f of mesh.faces) {
    base.push(total);
    total += f.verts.length;
  }
  const parent: number[] = [];
  for (let i = 0; i < total; i++) parent.push(i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const join = (a: number, b: number): void => {
    const ra = root(a), rb = root(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  // 每条边被哪些面的哪两个角用到。
  const soft = new Set<string>();
  for (const e of mesh.edges) if (!e.hard) soft.add(`${e.a}:${e.b}`);
  // 每条软边被哪些面用到：面、这块面在小下标那一头的角、在大下标那一头的角。
  const users = new Map<string, { face: number; lo: number; hi: number }[]>();
  mesh.faces.forEach((f, fi) => {
    const m = f.verts.length;
    for (let k = 0; k < m; k++) {
      const a = f.verts[k]!, b = f.verts[(k + 1) % m]!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!soft.has(key)) continue;
      const list = users.get(key) ?? [];
      const ca = base[fi]! + k, cb = base[fi]! + ((k + 1) % m);
      list.push(a < b ? { face: fi, lo: ca, hi: cb } : { face: fi, lo: cb, hi: ca });
      users.set(key, list);
    }
  });
  for (const list of users.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const p = list[i]!, q = list[j]!;
        join(p.lo, q.lo);
        join(p.hi, q.hi);
      }
    }
  }
  const sums = new Map<number, Vec3>();
  mesh.faces.forEach((f, fi) => {
    for (let k = 0; k < f.verts.length; k++) {
      const r = root(base[fi]! + k);
      const s = sums.get(r) ?? [0, 0, 0];
      const n = unitN[fi]!;
      const w = cornerAngle(mesh.positions, f.verts, k);
      sums.set(r, [s[0] + n[0] * w, s[1] + n[1] * w, s[2] + n[2] * w]);
    }
  });
  return mesh.faces.map((f, fi) =>
    f.verts.map((_, k) => {
      const s = sums.get(root(base[fi]! + k))!;
      if (!(length3(s) > 0)) throw badFace(object, fi, "的法线长度为 0（面积为 0，或两侧平滑的面正好背对背）");
      return normalize3(s);
    }),
  );
}
