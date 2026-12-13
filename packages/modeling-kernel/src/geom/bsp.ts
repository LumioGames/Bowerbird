// 出自 LGAsset plugin/framework/geom/bsp.ts（feat/lga-v6 e1e41bd）
// 布尔用的 BSP 树和平面多边形的小工具：BSP 切分、耳切、洞的桥接、贪心合并。
// BSP 布尔搬自旧代码 legacy/src/code/csg.ts（csg.js 的写法）；改了两处：碎片沿用原面的平面，节点有没有分割平面单独记
// （旧代码拿「节点上还有没有碎片」判断，碎片被裁光后平面就丢了，结果会错）。
// 耳切、桥接搬自 legacy/src/code/sketch2d.ts 的 triangulateRegion2D 的思路，改成：切不下去就返回 null 由调用方报错，不放宽条件硬切。

import type { Vec2, Vec3 } from "../types.js";
import { cross3, dot3, normalize3, scale3, sub3 } from "../core/math.js";

export type BoolOp = "subtract" | "union" | "intersect";

// ===================== BSP 布尔（搬自 legacy/src/code/csg.ts） =====================

export interface BVert {
  readonly p: Vec3;
  readonly uv: Vec2;
}

// 凸多边形碎片：tag 是它来自的原面（全局编号）。
export interface BPoly {
  readonly verts: readonly BVert[];
  readonly n: Vec3;
  readonly w: number;
  readonly tag: number;
}

const COPLANAR = 0;
const FRONT = 1;
const BACK = 2;
const SPANNING = 3;

export function flipPoly(p: BPoly): BPoly {
  return { verts: [...p.verts].reverse(), n: scale3(p.n, -1), w: -p.w, tag: p.tag };
}

export function lerpVert(a: BVert, b: BVert, t: number): BVert {
  return {
    p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
    uv: [a.uv[0] + (b.uv[0] - a.uv[0]) * t, a.uv[1] + (b.uv[1] - a.uv[1]) * t],
  };
}

export class Bsp {
  n: Vec3 = [0, 1, 0];
  w = 0;
  // 这个节点有没有分割平面。旧代码拿「节点上还有没有碎片」来判断，碎片被裁光以后平面就丢了，结果错（这里改掉）。
  hasPlane = false;
  polys: BPoly[] = [];
  front: Bsp | null = null;
  back: Bsp | null = null;

  private readonly eps: number;

  constructor(eps: number, polys?: BPoly[]) {
    this.eps = eps;
    if (polys !== undefined && polys.length > 0) this.build(polys);
  }

  // 用平面切一块碎片；碎片沿用原来的平面。
  split(n: Vec3, w: number, poly: BPoly, cf: BPoly[], cb: BPoly[], front: BPoly[], back: BPoly[]): void {
    let type = 0;
    const types: number[] = [];
    for (const v of poly.verts) {
      const t = dot3(n, v.p) - w;
      const ti = t < -this.eps ? BACK : t > this.eps ? FRONT : COPLANAR;
      type |= ti;
      types.push(ti);
    }
    if (type === COPLANAR) {
      (dot3(n, poly.n) > 0 ? cf : cb).push(poly);
    } else if (type === FRONT) {
      front.push(poly);
    } else if (type === BACK) {
      back.push(poly);
    } else {
      const f: BVert[] = [];
      const b: BVert[] = [];
      const m = poly.verts.length;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const ti = types[i]!;
        const tj = types[j]!;
        const vi = poly.verts[i]!;
        const vj = poly.verts[j]!;
        if (ti !== BACK) f.push(vi);
        if (ti !== FRONT) b.push(vi);
        if ((ti | tj) === SPANNING) {
          const t = (w - dot3(n, vi.p)) / dot3(n, sub3(vj.p, vi.p));
          const mid = lerpVert(vi, vj, Math.min(1, Math.max(0, t)));
          f.push(mid);
          b.push(mid);
        }
      }
      if (f.length >= 3) front.push({ verts: f, n: poly.n, w: poly.w, tag: poly.tag });
      if (b.length >= 3) back.push({ verts: b, n: poly.n, w: poly.w, tag: poly.tag });
    }
  }

  invert(): void {
    const stack: Bsp[] = [this];
    while (stack.length > 0) {
      const node = stack.pop()!;
      node.polys = node.polys.map(flipPoly);
      node.n = scale3(node.n, -1);
      node.w = -node.w;
      const t = node.front;
      node.front = node.back;
      node.back = t;
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
  }

  clipPolygons(polys: readonly BPoly[]): BPoly[] {
    if (!this.hasPlane) return [...polys];
    const out: BPoly[] = [];
    const stack: { node: Bsp; list: readonly BPoly[] }[] = [{ node: this, list: polys }];
    while (stack.length > 0) {
      const { node, list } = stack.pop()!;
      if (!node.hasPlane) {
        out.push(...list);
        continue;
      }
      const front: BPoly[] = [];
      const back: BPoly[] = [];
      for (const p of list) this.split(node.n, node.w, p, front, back, front, back);
      if (front.length > 0) {
        if (node.front) stack.push({ node: node.front, list: front });
        else out.push(...front);
      }
      if (back.length > 0 && node.back) stack.push({ node: node.back, list: back });
    }
    return out;
  }

  clipTo(bsp: Bsp): void {
    const stack: Bsp[] = [this];
    while (stack.length > 0) {
      const node = stack.pop()!;
      node.polys = bsp.clipPolygons(node.polys);
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
  }

  all(): BPoly[] {
    const out: BPoly[] = [];
    const stack: Bsp[] = [this];
    while (stack.length > 0) {
      const node = stack.pop()!;
      out.push(...node.polys);
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
    return out;
  }

  build(polys: BPoly[]): void {
    const queue: { node: Bsp; list: BPoly[] }[] = [{ node: this, list: polys }];
    while (queue.length > 0) {
      const { node, list } = queue.pop()!;
      if (list.length === 0) continue;
      if (!node.hasPlane) {
        // 在几个等距的候选里挑切得最平衡的一个（旧代码的做法），免得树退化成一条链。
        let best = Math.floor(list.length * 0.5);
        if (list.length >= 12) {
          let bestScore = Infinity;
          const stepC = Math.max(1, Math.floor(list.length / 7));
          const stepP = Math.max(1, Math.floor(list.length / 24));
          for (let ci = 0; ci < list.length; ci += stepC) {
            const cand = list[ci]!;
            let f = 0, b = 0, s = 0;
            for (let pi = 0; pi < list.length; pi += stepP) {
              let t = 0;
              for (const v of list[pi]!.verts) {
                const d = dot3(cand.n, v.p) - cand.w;
                t |= d < -this.eps ? BACK : d > this.eps ? FRONT : COPLANAR;
              }
              if (t === FRONT) f++;
              else if (t === BACK) b++;
              else if (t === SPANNING) s++;
            }
            const score = Math.abs(f - b) + s * 3;
            if (score < bestScore) {
              bestScore = score;
              best = ci;
            }
          }
        }
        node.n = list[best]!.n;
        node.w = list[best]!.w;
        node.hasPlane = true;
      }
      const front: BPoly[] = [];
      const back: BPoly[] = [];
      for (const p of list) this.split(node.n, node.w, p, node.polys, node.polys, front, back);
      if (front.length > 0) {
        if (!node.front) node.front = new Bsp(this.eps);
        queue.push({ node: node.front, list: front });
      }
      if (back.length > 0) {
        if (!node.back) node.back = new Bsp(this.eps);
        queue.push({ node: node.back, list: back });
      }
    }
  }
}

export function runBsp(op: BoolOp, aPolys: BPoly[], bPolys: BPoly[], eps: number): BPoly[] {
  const a = new Bsp(eps, aPolys);
  const b = new Bsp(eps, bPolys);
  if (op === "subtract") {
    a.invert();
    a.clipTo(b);
    b.clipTo(a);
    b.invert();
    b.clipTo(a);
    b.invert();
    a.build(b.all());
    a.invert();
  } else if (op === "union") {
    a.clipTo(b);
    b.clipTo(a);
    b.invert();
    b.clipTo(a);
    b.invert();
    a.build(b.all());
  } else {
    a.invert();
    b.clipTo(a);
    b.invert();
    a.clipTo(b);
    b.clipTo(a);
    a.build(b.all());
    a.invert();
  }
  return a.all();
}

// ===================== 平面多边形的小工具 =====================

export function newell(pts: readonly Vec3[]): Vec3 {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return [nx, ny, nz];
}

// 和法线 n 垂直的一对轴 (e1, e2)，e1 × e2 = n：投影到二维后，从法线一侧看逆时针为正。
export function planeBasis(n: Vec3): [Vec3, Vec3] {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  const ref: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const e1 = normalize3(cross3(ref, n));
  return [e1, cross3(n, e1)];
}

export function project(p: Vec3, basis: readonly [Vec3, Vec3]): Vec2 {
  return [dot3(p, basis[0]), dot3(p, basis[1])];
}

// 方向 (x, y) 的「菱形角」：随逆时针角度单调增加，取值 [0, 4)，只用加减除。
export function pseudoAngle(x: number, y: number): number {
  const s = Math.abs(x) + Math.abs(y);
  if (s === 0) return 0;
  const t = y / s;
  if (x >= 0) return y >= 0 ? t : 4 + t;
  return 2 - t;
}

export function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function area2(pts: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

// 耳切法：ring 是逆时针的一圈下标（可以有桥接带来的重复下标），返回三角形（下标）。切不下去返回 null。
export function earClip(pts: (i: number) => Vec2, ringIn: readonly number[]): number[][] | null {
  const ring = [...ringIn];
  const tris: number[][] = [];
  let guard = ring.length * ring.length + 8;
  while (ring.length > 3) {
    if (guard-- <= 0) return null;
    // 在所有能切的耳朵里挑形状最好的（面积除以三边平方和最大），免得留下细长的三角形和贴着别的点擦过的对角线。
    let best = -1;
    let bestQ = 0;
    const m = ring.length;
    for (let i = 0; i < m; i++) {
      const ia = ring[(i - 1 + m) % m]!;
      const ib = ring[i]!;
      const ic = ring[(i + 1) % m]!;
      const a = pts(ia), b = pts(ib), c = pts(ic);
      const o = orient(a, b, c);
      if (!(o > 0)) continue;
      let blocked = false;
      for (let j = 0; j < m; j++) {
        const id = ring[j]!;
        if (id === ia || id === ib || id === ic) continue;
        const p = pts(id);
        if (orient(a, b, p) >= 0 && orient(b, c, p) >= 0 && orient(c, a, p) >= 0) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const sq = (u: Vec2, v: Vec2): number => (u[0] - v[0]) * (u[0] - v[0]) + (u[1] - v[1]) * (u[1] - v[1]);
      const q = o / (sq(a, b) + sq(b, c) + sq(c, a));
      if (best === -1 || q > bestQ) {
        best = i;
        bestQ = q;
      }
    }
    const found = best !== -1;
    if (found) {
      tris.push([ring[(best - 1 + m) % m]!, ring[best]!, ring[(best + 1) % m]!]);
      ring.splice(best, 1);
    }
    if (!found) return null;
  }
  if (ring.length === 3) {
    if (!(orient(pts(ring[0]!), pts(ring[1]!), pts(ring[2]!)) > 0)) return null;
    tris.push(ring);
  }
  return tris;
}

// 去掉近乎共线的点再耳切，切完把去掉的点插回三角形的边上（这些点落在原来的边上，邻面还用着它们）。
export function triangulate(pts: (i: number) => Vec2, ringIn: readonly number[], tol: number): number[][] | null {
  const ring = [...ringIn];
  const chain: number[][] = ring.map(() => []);
  let changed = true;
  while (changed && ring.length > 3) {
    changed = false;
    for (let i = 0; i < ring.length && ring.length > 3; i++) {
      const m = ring.length;
      const ip = (i - 1 + m) % m;
      const a = pts(ring[ip]!), b = pts(ring[i]!), c = pts(ring[(i + 1) % m]!);
      const dx = c[0] - a[0], dy = c[1] - a[1];
      const l2 = dx * dx + dy * dy;
      if (!(l2 > 0)) continue;
      const t = ((b[0] - a[0]) * dx + (b[1] - a[1]) * dy) / l2;
      const o = orient(a, b, c);
      if (!(o * o <= tol * tol * l2 && t > 0 && t < 1)) continue;
      chain[ip]!.push(ring[i]!, ...chain[i]!);
      ring.splice(i, 1);
      chain.splice(i, 1);
      changed = true;
      i--;
    }
  }
  const tris = earClip(pts, ring);
  if (tris === null) return null;
  const between = new Map<string, number[]>();
  ring.forEach((v, k) => {
    if (chain[k]!.length > 0) between.set(`${v}>${ring[(k + 1) % ring.length]}`, chain[k]!);
  });
  return tris.map((t) => {
    const out: number[] = [];
    for (let k = 0; k < 3; k++) out.push(t[k]!, ...(between.get(`${t[k]}>${t[(k + 1) % 3]}`) ?? []));
    return out;
  });
}

// 点在简单多边形里（射线法）。
export function insidePolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

// 把洞桥接到外圈上：洞上 x 最大的点连到外圈上最近的、连线不穿过任何边的点（重复用这两个下标）。
export function bridgeHoles(p: (i: number) => Vec2, outer: number[], holes: number[][], tol: number): number[] | null {
  let ring = [...outer];
  const ordered = holes
    .map((h) => {
      let m = 0;
      for (let k = 1; k < h.length; k++) if (p(h[k]!)[0] > p(h[m]!)[0]) m = k;
      return { h, m };
    })
    .sort((x, y) => p(y.h[y.m]!)[0] - p(x.h[x.m]!)[0] || x.h[x.m]! - y.h[y.m]!);
  for (let hi = 0; hi < ordered.length; hi++) {
    const { h, m } = ordered[hi]!;
    const mv = p(h[m]!);
    const edges: [number, number][] = [];
    for (let k = 0; k < ring.length; k++) edges.push([ring[k]!, ring[(k + 1) % ring.length]!]);
    for (const other of ordered.slice(hi)) for (let k = 0; k < other.h.length; k++) edges.push([other.h[k]!, other.h[(k + 1) % other.h.length]!]);
    const cands = ring
      .map((id, at) => ({ id, at, d: (p(id)[0] - mv[0]) * (p(id)[0] - mv[0]) + (p(id)[1] - mv[1]) * (p(id)[1] - mv[1]) }))
      .sort((x, y) => x.d - y.d || x.at - y.at);
    let chosen: { id: number; at: number } | null = null;
    const ringPts = ring.map(p);
    const others = ordered.slice(hi);
    for (const c of cands) {
      const cv = p(c.id);
      if (c.id === h[m]) continue;
      // 连线不穿过任何边、没有别的点落在连线上、中点在外圈里且不在任何洞里。
      if (edges.some(([e0, e1]) => e0 !== c.id && e1 !== c.id && e0 !== h[m] && e1 !== h[m] && segmentsCross(mv, cv, p(e0), p(e1)))) continue;
      const onBridge = (id: number): boolean => {
        if (id === c.id || id === h[m]) return false;
        const q = p(id);
        const dx = cv[0] - mv[0], dy = cv[1] - mv[1];
        const l2 = dx * dx + dy * dy;
        const t = ((q[0] - mv[0]) * dx + (q[1] - mv[1]) * dy) / l2;
        if (t < 0 || t > 1) return false;
        const ex = mv[0] + dx * t - q[0], ey = mv[1] + dy * t - q[1];
        return ex * ex + ey * ey <= tol * tol;
      };
      if (ring.some(onBridge) || others.some((o) => o.h.some(onBridge))) continue;
      const mid: Vec2 = [(mv[0] + cv[0]) / 2, (mv[1] + cv[1]) / 2];
      if (!insidePolygon(mid, ringPts) || others.some((o) => insidePolygon(mid, o.h.map(p)))) continue;
      // 这个点在圈上出现几次（之前桥接过）时，要选连线落在它这一次的内角里的那一次。
      const prev = p(ring[(c.at - 1 + ring.length) % ring.length]!);
      const next = p(ring[(c.at + 1) % ring.length]!);
      const aOut = pseudoAngle(next[0] - cv[0], next[1] - cv[1]);
      const ccw = (a: number): number => (a - aOut + 4) % 4;
      const toHole = ccw(pseudoAngle(mv[0] - cv[0], mv[1] - cv[1]));
      const toPrev = ccw(pseudoAngle(prev[0] - cv[0], prev[1] - cv[1]));
      if (!(toHole > 0 && toHole < toPrev)) continue;
      chosen = c;
      break;
    }
    if (chosen === null) return null;
    const holeSeq: number[] = [];
    for (let k = 0; k <= h.length; k++) holeSeq.push(h[(m + k) % h.length]!);
    ring = [...ring.slice(0, chosen.at + 1), ...holeSeq, ...ring.slice(chosen.at)];
  }
  return ring;
}

// 两个多边形只共用一条边、别的点都不共用时合成一个（结果仍是简单多边形）。
export function tryMerge(a: readonly number[], b: readonly number[]): number[] | null {
  let shared = -1;
  for (let k = 0; k < a.length; k++) {
    const u = a[k]!;
    const v = a[(k + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      if (b[j] === v && b[(j + 1) % b.length] === u) {
        if (shared !== -1) return null;
        shared = k;
      }
    }
  }
  if (shared === -1) return null;
  const u = a[shared]!;
  const out: number[] = [];
  for (let k = 0; k < a.length; k++) out.push(a[(shared + 1 + k) % a.length]!); // v ... u
  const jb = b.indexOf(u);
  for (let k = 1; k < b.length - 1; k++) out.push(b[(jb + k) % b.length]!); // u 之后到 v 之前
  if (new Set(out).size !== out.length) return null;
  return out;
}

export function greedyMerge(polys: number[][]): number[][] {
  const list = polys.map((p) => [...p]);
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const m = tryMerge(list[i]!, list[j]!);
        if (m === null) continue;
        list[i] = m;
        list.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  return list;
}

