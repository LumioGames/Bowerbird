// 出自 LGAsset plugin/framework/geom/boolean.ts（feat/lga-v6 e1e41bd）
// 布尔：subtract、union、intersect。
//
// 做法：
// 1. 两个物体的面各自拆成凸多边形（凹面用耳切法拆成三角形），换到目标的空间里，用 BSP 树做布尔（bsp.ts）。
//    每块碎片记着来自哪个物体的哪一组面（同名、共面的面并成一组）。两两不相碰的几个工具放在一次 BSP 里做。
// 2. BSP 的结果是一堆碎片，有重复的点和「T 形接头」。收拾成干净的网格：按容差焊点、去掉退化的碎片、
//    把落在别的碎片边上的点插进去，然后查每条边正好两个面、方向相反；不是就报错（不悄悄返回坏网格）。
// 3. 同一个原面的碎片拼回去：取这块区域的边界圈，去掉只夹在两块区域之间的共线点；一圈就是一个面，
//    带洞的拆成三角形再贪心地两两合并成简单多边形（面上不加新点）。
// 4. 起名：目标的面和边名字不变；工具留下的面叫 cut、留带物体名的写法、去掉普通名；
//    目标和工具相交处的边叫 cut 并带上工具的物体名；union 各自保留全部名字，两块的接缝边叫 weld（放样、扫掠的 seam 另有所指，不撞名），
//    并带上两侧物体的带物体名写法（a.weld、b.weld），硬边。
//
// 已知处理不了的（报 GEOM-008，不返回坏网格）：目标和工具有重合或贴得极近（小于容差）的面、边，
// 导致碎片拼不成封闭网格的情况。

import type { ModelingErrorCode, MeshData, MeshEdge, Many, Name, OpName, Solid, Vec2, Vec3 } from "../types.js";
import { ModelingError } from "../core/error.js";
import { assertUsable, callerSite, consume, copyDecl, newObjectBase, opRecord } from "../core/life.js";
import { makeMesh, PLAIN_NAME_PATTERN, qualifyName } from "../core/mesh.js";
import type { EdgeInput } from "../core/mesh.js";
import { add3, cross3, dot3, length3, normalize3, scale3, sqrt, sub3 } from "../core/math.js";
import { scopeNames } from "../core/scope.js";
import { assertNamedMesh } from "../core/select.js";
import { pointToLocal, pointToParent } from "./frame.js";
import {
  area2, bridgeHoles, greedyMerge, insidePolygon, newell, planeBasis, project, pseudoAngle, orient, runBsp, triangulate,
  type BPoly, type BVert, type BoolOp,
} from "./bsp.js";
import { geomError } from "./profile.js";
import { setShapeOrigin, shapeOriginOf, UV_ISLAND_GAP } from "./solid.js";

// 布尔结果拼不成干净的封闭网格。
const GEOM_DIRTY: ModelingErrorCode = "GEOM-008";

// 一个模型最多几次布尔（每个工具算一次）；每个工具不超过几个面。
export const MAX_BOOLEANS = 8;
export const MAX_TOOL_FACES = 64;
const SIMPLE_TOOL_OPS: ReadonlySet<OpName> = new Set<OpName>(["box", "cylinder", "extrude"]);

// 这次生成里已经做了几次布尔：按生成范围的「物体名表」（每次 runInScope 一张新的）作键，范围结束就丢掉。
const booleanCounts = new WeakMap<Set<string>, number>();


// ===================== 输入：面拆成凸碎片 =====================

// 布尔两边的「原面组」：来自目标（0）还是工具（1）、名字、平面。同一个物体上名字相同、又在同一个平面上的面并成一组
// （比如上一次布尔把顶面切成的几块），碎片按组拼回去，组内的边不起名。
interface SourceGroup {
  readonly origin: 0 | 1;
  readonly owner: string;
  readonly names: readonly Name[];
  readonly n: Vec3;
  readonly w: number;
}

// 一个 Solid 换到目标空间里的点。
function placedPositions(s: Solid, target: Solid): Vec3[] {
  if (s === target) return s.mesh.positions.map((p) => [p[0], p[1], p[2]]);
  return s.mesh.positions.map((p) => pointToLocal(target.placement, pointToParent(s.placement, p)));
}

// 面拆成凸碎片，记上所属的组；faceGroup[fi] 返回这个面的组号（全局编号）。
function toPolys(
  mesh: MeshData, positions: readonly Vec3[], uvMap: (uv: Vec2) => Vec2, origin: 0 | 1, owner: string, groups: SourceGroup[], faceGroup: number[], tol: number, step: string,
): BPoly[] {
  const out: BPoly[] = [];
  mesh.faces.forEach((f, fi) => {
    const pts = f.verts.map((v) => positions[v]!);
    const raw = newell(pts);
    const len = length3(raw);
    if (!(len > 0)) throw dirty(step, `原网格第 ${fi + 1} 个面面积为 0`);
    let n = scale3(raw, 1 / len);
    let w = dot3(n, pts[0]!);
    const key = f.names.join(",");
    let tag = groups.findIndex((g) => g.owner === owner && g.origin === origin && g.names.join(",") === key && length3(sub3(g.n, n)) <= 1e-9 && Math.abs(g.w - w) <= tol);
    if (tag === -1) {
      tag = groups.length;
      groups.push({ origin, owner, names: f.names, n, w });
    } else {
      n = groups[tag]!.n;
      w = groups[tag]!.w;
    }
    faceGroup.push(tag);
    const verts: BVert[] = pts.map((p, k) => ({ p, uv: uvMap(f.uvs[k]!) }));
    const basis = planeBasis(n);
    const p2 = pts.map((p) => project(p, basis));
    // 凸的（容差内）直接进 BSP；凹的拆成三角形。
    const convex = p2.every((_, k) => {
      const a = p2[k]!, b = p2[(k + 1) % p2.length]!, c = p2[(k + 2) % p2.length]!;
      const o = orient(a, b, c);
      return o >= 0 || o * o <= tol * tol * ((c[0] - a[0]) * (c[0] - a[0]) + (c[1] - a[1]) * (c[1] - a[1]));
    });
    if (convex) {
      out.push({ verts, n, w, tag });
      return;
    }
    const tris = triangulate((i) => p2[i]!, p2.map((_, k) => k), tol);
    if (tris === null) throw dirty(step, `原网格第 ${fi + 1} 个面拆不成三角形`);
    for (const t of tris) out.push({ verts: t.map((k) => verts[k]!), n, w, tag });
  });
  return out;
}

function dirty(step: string, detail: string): ModelingError {
  return new ModelingError({
    code: GEOM_DIRTY,
    step,
    problem: `布尔的结果拼不成干净的封闭网格（${detail}）：这两个形状有重合的面，或者贴得太近`,
    fix: "这两个形状有重合的面，把其中一个挪开一点或改成一个形状（工具要明显穿出目标，不要和目标的面平齐）",
  });
}

// ===================== 收拾碎片 =====================

interface Frag {
  ids: number[];
  uvs: Vec2[];
  readonly tag: number;
  readonly n: Vec3;
}

// 按容差焊点：空间网格加邻格查找，代表点取先到的那个（顺序固定）。
class Welder {
  readonly positions: Vec3[] = [];
  private readonly cells = new Map<string, number[]>();
  private readonly tol: number;

  constructor(tol: number) {
    this.tol = tol;
  }

  private cell(p: Vec3): [number, number, number] {
    return [Math.floor(p[0] / this.tol), Math.floor(p[1] / this.tol), Math.floor(p[2] / this.tol)];
  }

  id(p: Vec3): number {
    const [cx, cy, cz] = this.cell(p);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const i of this.cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
            const q = this.positions[i]!;
            if (Math.abs(q[0] - p[0]) <= this.tol && Math.abs(q[1] - p[1]) <= this.tol && Math.abs(q[2] - p[2]) <= this.tol) return i;
          }
        }
      }
    }
    const i = this.positions.length;
    this.positions.push([p[0] === 0 ? 0 : p[0], p[1] === 0 ? 0 : p[1], p[2] === 0 ? 0 : p[2]]);
    const key = `${cx},${cy},${cz}`;
    const list = this.cells.get(key);
    if (list === undefined) this.cells.set(key, [i]);
    else list.push(i);
    return i;
  }
}

// 点 p 在线段 ab 内部（不含两头）的参数；不在就返回 null。
function onSegment(p: Vec3, a: Vec3, b: Vec3, tol: number): number | null {
  const ab = sub3(b, a);
  const l2 = dot3(ab, ab);
  if (!(l2 > 0)) return null;
  const t = dot3(sub3(p, a), ab) / l2;
  const len = sqrt(l2);
  if (t * len <= tol || (1 - t) * len <= tol) return null;
  const q = add3(a, scale3(ab, t));
  return length3(sub3(p, q)) <= tol ? t : null;
}

function weldAndFix(polys: readonly BPoly[], tol: number, step: string): { positions: Vec3[]; frags: Frag[] } {
  const welder = new Welder(tol);
  let frags: Frag[] = [];
  for (const poly of polys) {
    const ids: number[] = [];
    const uvs: Vec2[] = [];
    for (const v of poly.verts) {
      const id = welder.id(v.p);
      if (ids.length > 0 && ids[ids.length - 1] === id) continue;
      ids.push(id);
      uvs.push(v.uv);
    }
    while (ids.length > 1 && ids[0] === ids[ids.length - 1]) {
      ids.pop();
      uvs.pop();
    }
    if (ids.length < 3) continue;
    frags.push({ ids, uvs, tag: poly.tag, n: poly.n });
  }
  const pos = welder.positions;
  // 去掉退化成线的碎片：最高的点到最长边的距离不超过容差。
  frags = frags.filter((f) => {
    const pts = f.ids.map((i) => pos[i]!);
    let longest = 0;
    for (let k = 0; k < pts.length; k++) longest = Math.max(longest, length3(sub3(pts[(k + 1) % pts.length]!, pts[k]!)));
    return length3(newell(pts)) / 2 > tol * longest;
  });
  // T 形接头：别的碎片的点落在这条边内部就插进去。点按 x 排序，按边的包围盒取一段来查。
  const used = [...new Set(frags.flatMap((f) => f.ids))].sort((a, b) => pos[a]![0] - pos[b]![0] || a - b);
  const xs = used.map((i) => pos[i]![0]);
  const lowerBound = (x: number): number => {
    let lo = 0, hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (const f of frags) {
    const ids: number[] = [];
    const uvs: Vec2[] = [];
    for (let k = 0; k < f.ids.length; k++) {
      const a = f.ids[k]!;
      const b = f.ids[(k + 1) % f.ids.length]!;
      ids.push(a);
      uvs.push(f.uvs[k]!);
      const pa = pos[a]!;
      const pb = pos[b]!;
      const lo = [Math.min(pa[0], pb[0]) - tol, Math.min(pa[1], pb[1]) - tol, Math.min(pa[2], pb[2]) - tol];
      const hi = [Math.max(pa[0], pb[0]) + tol, Math.max(pa[1], pb[1]) + tol, Math.max(pa[2], pb[2]) + tol];
      const hits: { id: number; t: number }[] = [];
      for (let q = lowerBound(lo[0]!); q < used.length && xs[q]! <= hi[0]!; q++) {
        const id = used[q]!;
        if (id === a || id === b) continue;
        const p = pos[id]!;
        if (p[1] < lo[1]! || p[1] > hi[1]! || p[2] < lo[2]! || p[2] > hi[2]!) continue;
        const t = onSegment(p, pa, pb, tol);
        if (t !== null) hits.push({ id, t });
      }
      hits.sort((x, y) => x.t - y.t || x.id - y.id);
      const ua = f.uvs[k]!;
      const ub = f.uvs[(k + 1) % f.ids.length]!;
      for (const h of hits) {
        ids.push(h.id);
        uvs.push([ua[0] + (ub[0] - ua[0]) * h.t, ua[1] + (ub[1] - ua[1]) * h.t]);
      }
    }
    f.ids = ids;
    f.uvs = uvs;
  }
  // 封闭检查：每条有向边只出现一次，反向的边也在。
  const directed = new Set<string>();
  for (const f of frags) {
    for (let k = 0; k < f.ids.length; k++) {
      const key = `${f.ids[k]}>${f.ids[(k + 1) % f.ids.length]}`;
      if (directed.has(key)) throw dirty(step, "有一条边被同一侧的两块碎片用了");
      directed.add(key);
    }
  }
  for (const key of directed) {
    const [a, b] = key.split(">");
    if (!directed.has(`${b}>${a}`)) throw dirty(step, "有一条边只有一侧有面");
  }
  return { positions: pos, frags };
}

// ===================== 区域：同一个原面的碎片拼回去 =====================

interface Region {
  readonly tag: number;
  readonly n: Vec3;
  loops: number[][];
}

// 每个原面的碎片取边界圈（逆时针）；碰到一个点有几条出边时，取从来路反方向顺时针转过去的第一条，保证每圈是简单的。
function buildRegions(pos: readonly Vec3[], frags: readonly Frag[], step: string): Region[] {
  const byTag = new Map<number, Frag[]>();
  for (const f of frags) {
    const list = byTag.get(f.tag);
    if (list === undefined) byTag.set(f.tag, [f]);
    else list.push(f);
  }
  const regions: Region[] = [];
  for (const tag of [...byTag.keys()].sort((a, b) => a - b)) {
    const list = byTag.get(tag)!;
    const n = list[0]!.n;
    const basis = planeBasis(n);
    const inside = new Set<string>();
    for (const f of list) for (let k = 0; k < f.ids.length; k++) inside.add(`${f.ids[k]}>${f.ids[(k + 1) % f.ids.length]}`);
    const out = new Map<number, number[]>();
    const order: [number, number][] = [];
    for (const f of list) {
      for (let k = 0; k < f.ids.length; k++) {
        const a = f.ids[k]!;
        const b = f.ids[(k + 1) % f.ids.length]!;
        if (inside.has(`${b}>${a}`)) continue;
        order.push([a, b]);
        const l = out.get(a);
        if (l === undefined) out.set(a, [b]);
        else l.push(b);
      }
    }
    const usedEdge = new Set<string>();
    const loops: number[][] = [];
    for (const [a0, b0] of order) {
      if (usedEdge.has(`${a0}>${b0}`)) continue;
      const loop: number[] = [];
      let a = a0;
      let b = b0;
      let guard = order.length + 2;
      while (!usedEdge.has(`${a}>${b}`)) {
        if (guard-- <= 0) throw dirty(step, "区域边界走不成圈");
        usedEdge.add(`${a}>${b}`);
        loop.push(a);
        const cands = (out.get(b) ?? []).filter((c) => !usedEdge.has(`${b}>${c}`));
        if (cands.length === 0) {
          if (b !== a0) throw dirty(step, "区域边界断开了");
          break;
        }
        let next = cands[0]!;
        if (cands.length > 1) {
          const pb = project(pos[b]!, basis);
          const back = project(pos[a]!, basis);
          const ang = (c: number): number => {
            const pc = project(pos[c]!, basis);
            // 从 b→a 顺时针转到 b→c 的角度，用不含三角函数的「菱形角」比较（单调，结果固定）。
            const cw = (pseudoAngle(back[0] - pb[0], back[1] - pb[1]) - pseudoAngle(pc[0] - pb[0], pc[1] - pb[1]) + 4) % 4;
            return cw === 0 ? 4 : cw;
          };
          next = [...cands].sort((x, y) => ang(x) - ang(y) || x - y)[0]!;
        }
        a = b;
        b = next;
      }
      loops.push(loop);
    }
    regions.push({ tag, n, loops });
  }
  return regions;
}

// 去掉只夹在两圈之间、前后是同一对邻点、又共线的点（BSP 在长边上留下的多余点）。
function simplifyLoops(pos: readonly Vec3[], regions: readonly Region[], tol: number): void {
  const loops = regions.flatMap((r) => r.loops);
  let changed = true;
  while (changed) {
    changed = false;
    const occ = new Map<number, { loop: number; at: number }[]>();
    loops.forEach((loop, li) => loop.forEach((v, k) => {
      const l = occ.get(v);
      if (l === undefined) occ.set(v, [{ loop: li, at: k }]);
      else l.push({ loop: li, at: k });
    }));
    for (const v of [...occ.keys()].sort((a, b) => a - b)) {
      const o = occ.get(v)!;
      if (o.length !== 2 || o[0]!.loop === o[1]!.loop) continue;
      const l1 = loops[o[0]!.loop]!;
      const l2 = loops[o[1]!.loop]!;
      if (l1.length <= 3 || l2.length <= 3) continue;
      const p1 = l1[(o[0]!.at - 1 + l1.length) % l1.length]!;
      const n1 = l1[(o[0]!.at + 1) % l1.length]!;
      const p2 = l2[(o[1]!.at - 1 + l2.length) % l2.length]!;
      const n2 = l2[(o[1]!.at + 1) % l2.length]!;
      if (!(p1 === n2 && n1 === p2)) continue;
      if (onSegment(pos[v]!, pos[p1]!, pos[n1]!, tol) === null) continue;
      l1.splice(o[0]!.at, 1);
      l2.splice(o[1]!.at, 1);
      changed = true;
      break;
    }
  }
}

// 一块区域变成一个或几个面（下标圈）。
function regionFaces(pos: readonly Vec3[], region: Region, tol: number, step: string): number[][] {
  const basis = planeBasis(region.n);
  const p = (i: number): Vec2 => project(pos[i]!, basis);
  const outers: { loop: number[]; area: number; holes: number[][] }[] = [];
  const holes: number[][] = [];
  for (const loop of region.loops) {
    const a = area2(loop.map(p));
    if (a > 0) outers.push({ loop, area: a, holes: [] });
    else if (a < 0) holes.push(loop);
  }
  for (const h of holes) {
    let best: (typeof outers)[number] | null = null;
    for (const o of outers) {
      const probe = h.find((v) => !o.loop.includes(v));
      if (probe === undefined) continue;
      if (!insidePolygon(p(probe), o.loop.map(p))) continue;
      if (best === null || o.area < best.area) best = o;
    }
    if (best === null) throw dirty(step, "有一个洞不在任何外圈里");
    best.holes.push(h);
  }
  const faces: number[][] = [];
  for (const o of outers) {
    if (o.holes.length === 0) {
      faces.push(o.loop);
      continue;
    }
    const ring = bridgeHoles(p, o.loop, o.holes, tol);
    if (ring === null) throw dirty(step, "带洞的面找不到能连到洞的点");
    const tris = triangulate(p, ring, tol);
    if (tris === null) throw dirty(step, "带洞的面拆不成三角形");
    faces.push(...greedyMerge(tris));
  }
  return faces;
}

// ===================== 起名和组装 =====================

interface SourceEdge {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly edge: MeshEdge;
}

// 原网格里夹在两个不同组之间的边：键是「组1:组2」（组号从小到大）。
function sourceEdgeTable(mesh: MeshData, positions: readonly Vec3[], faceGroup: readonly number[], table: Map<string, SourceEdge[]>): void {
  const facesOf = new Map<string, number[]>();
  mesh.faces.forEach((f, fi) => {
    for (let k = 0; k < f.verts.length; k++) {
      const a = f.verts[k]!;
      const b = f.verts[(k + 1) % f.verts.length]!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const l = facesOf.get(key);
      if (l === undefined) facesOf.set(key, [fi]);
      else l.push(fi);
    }
  });
  for (const e of mesh.edges) {
    const fs = facesOf.get(`${e.a}:${e.b}`);
    if (fs === undefined || fs.length !== 2) continue;
    const g1 = faceGroup[fs[0]!]!;
    const g2 = faceGroup[fs[1]!]!;
    if (g1 === g2) continue;
    const key = `${Math.min(g1, g2)}:${Math.max(g1, g2)}`;
    const entry: SourceEdge = { a: positions[e.a]!, b: positions[e.b]!, edge: e };
    const l = table.get(key);
    if (l === undefined) table.set(key, [entry]);
    else l.push(entry);
  }
}

// 点 p 落在线段 ab 上（含两头）。
function onClosedSegment(p: Vec3, a: Vec3, b: Vec3, tol: number): boolean {
  const ab = sub3(b, a);
  const l2 = dot3(ab, ab);
  const t = l2 > 0 ? dot3(sub3(p, a), ab) / l2 : 0;
  const q = add3(a, scale3(ab, Math.min(1, Math.max(0, t))));
  return length3(sub3(p, q)) <= tol;
}

function isPlain(n: Name): boolean {
  return PLAIN_NAME_PATTERN.test(n);
}

// 包围盒（目标空间里）。
function boxOf(pts: readonly Vec3[]): { lo: number[]; hi: number[] } {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i]!, p[i]!); hi[i] = Math.max(hi[i]!, p[i]!); }
  return { lo, hi };
}

function boxesApart(a: { lo: number[]; hi: number[] }, b: { lo: number[]; hi: number[] }, tol: number): boolean {
  return [0, 1, 2].some((i) => a.hi[i]! < b.lo[i]! - tol || b.hi[i]! < a.lo[i]! - tol);
}

// 一次布尔：目标和一批两两不相碰的工具（BSP 里当一个多壳的实体），结果网格在目标空间里。没碰到、结果为空按 op 报错。
// 每个工具的 UV 整块依次挪到目标 UV 的右边；subtract 留下的工具面朝里翻过来了，UV 也左右翻，从外面看不镜像。
function booleanBatch(op: BoolOp, target: Solid, others: readonly Solid[], step: string): MeshData {
  const tPos = placedPositions(target, target);
  const oPos = others.map((o) => placedPositions(o, target));
  let scale = 0;
  for (const p of [...tPos, ...oPos.flat()]) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  scale = Math.max(1, scale);
  const eps = 1e-9 * scale;
  const tol = 1e-7 * scale;
  const bt = boxOf(tPos);
  others.forEach((o, i) => {
    if (op !== "union" && boxesApart(bt, boxOf(oPos[i]!), tol)) throw missError(op, step, o);
  });
  const sources: SourceGroup[] = [];
  const tGroup: number[] = [];
  const aPolys = toPolys(target.mesh, tPos, (uv) => uv, 0, target.name, sources, tGroup, tol, step);
  const bPolys: BPoly[] = [];
  const oGroups: number[][] = [];
  let shift = uvMaxU(target.mesh) + UV_ISLAND_GAP;
  others.forEach((o, i) => {
    const lo = uvMinU(o.mesh);
    const hi = uvMaxU(o.mesh);
    const at = shift;
    const uvMap = op === "subtract" ? (uv: Vec2): Vec2 => [at + (hi - uv[0]), uv[1]] : (uv: Vec2): Vec2 => [at + (uv[0] - lo), uv[1]];
    const g: number[] = [];
    bPolys.push(...toPolys(o.mesh, oPos[i]!, uvMap, 1, o.name, sources, g, tol, step));
    oGroups.push(g);
    shift += hi - lo + UV_ISLAND_GAP;
  });
  const result = runBsp(op, aPolys, bPolys, eps);
  if (result.length === 0) {
    if (op === "subtract") {
      throw geomError("GEOM-005", step, `布尔的结果是空的：工具把 ${target.name} 整个包住了`, "查工具是不是把目标整个包住了；缩小工具或挪开");
    }
    throw missError(op, step, others[0]!);
  }
  if (op === "subtract") {
    const hit = new Set(result.map((q) => sources[q.tag]!.owner));
    const missed = others.find((o) => !hit.has(o.name));
    if (missed !== undefined) throw missError(op, step, missed);
  }
  const { positions, frags } = weldAndFix(result, tol, step);
  const regions = buildRegions(positions, frags, step);
  simplifyLoops(positions, regions, tol);
  // 每个碎片角的 UV：同一组里同一个点取先到的那个。
  const uvOf = new Map<string, Vec2>();
  for (const f of frags) f.ids.forEach((id, k) => {
    const key = `${f.tag}:${id}`;
    if (!uvOf.has(key)) uvOf.set(key, f.uvs[k]!);
  });
  const faces: { verts: number[]; tag: number }[] = [];
  for (const r of regions) for (const v of regionFaces(positions, r, tol, step)) faces.push({ verts: v, tag: r.tag });
  // 点重新编号：按面的先后第一次出现的顺序。
  const remap = new Map<number, number>();
  const outPos: Vec3[] = [];
  for (const f of faces) for (const v of f.verts) {
    if (!remap.has(v)) {
      remap.set(v, outPos.length);
      outPos.push(positions[v]!);
    }
  }
  const sourceEdges = new Map<string, SourceEdge[]>();
  sourceEdgeTable(target.mesh, tPos, tGroup, sourceEdges);
  others.forEach((o, i) => sourceEdgeTable(o.mesh, oPos[i]!, oGroups[i]!, sourceEdges));
  const cutting = op !== "union";
  const faceNames = (tag: number): Name[] => {
    const src = sources[tag]!;
    if (src.origin === 0 || !cutting) return [...src.names];
    return ["cut", ...src.names.filter((n) => !isPlain(n))];
  };
  // 边：两侧是哪两个面。
  const sides = new Map<string, number[]>();
  faces.forEach((f, fi) => {
    for (let k = 0; k < f.verts.length; k++) {
      const a = remap.get(f.verts[k]!)!;
      const b = remap.get(f.verts[(k + 1) % f.verts.length]!)!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const l = sides.get(key);
      if (l === undefined) sides.set(key, [fi]);
      else l.push(fi);
    }
  });
  const edges: EdgeInput[] = [];
  for (const [key, fs] of sides) {
    if (fs.length !== 2) throw dirty(step, "拼回的面有一条边不是正好挨着两个面");
    const [a, b] = key.split(":").map(Number) as [number, number];
    const t1 = faces[fs[0]!]!.tag;
    const t2 = faces[fs[1]!]!.tag;
    if (t1 === t2) continue;
    const s1 = sources[t1]!;
    const s2 = sources[t2]!;
    if (s1.owner !== s2.owner) {
      const tool = s1.origin === 1 ? s1.owner : s2.owner;
      const names = cutting ? ["cut", tool] : ["weld", qualifyName(s1.owner, "weld"), qualifyName(s2.owner, "weld")];
      edges.push({ a, b, names, hard: true });
      continue;
    }
    const lookup = sourceEdges.get(`${Math.min(t1, t2)}:${Math.max(t1, t2)}`) ?? [];
    const hit = lookup.find((e) => onClosedSegment(outPos[a]!, e.a, e.b, tol) && onClosedSegment(outPos[b]!, e.a, e.b, tol));
    if (hit === undefined) {
      edges.push({ a, b, hard: true });
      continue;
    }
    const names = s1.origin === 1 && cutting ? hit.edge.names.filter((n) => !isPlain(n)) : [...hit.edge.names];
    edges.push({ a, b, names, hard: hit.edge.hard, crease: hit.edge.crease });
  }
  return makeMesh({
    positions: outPos,
    faces: faces.map((f) => ({
      verts: f.verts.map((v) => remap.get(v)!),
      uvs: f.verts.map((v) => uvOf.get(`${f.tag}:${v}`)!),
      names: faceNames(f.tag),
    })),
    edges,
  });
}

function missError(op: BoolOp, step: string, other: Solid): ModelingError {
  return geomError("GEOM-004", step, op === "intersect" ? `${other.name} 和目标没有共同的部分` : `布尔切空：${other.name} 没碰到目标`, "查工具的摆放：先 at 到目标上要挖的位置");
}

// ===================== 公开的三个操作 =====================

function flatten(items: readonly Many<Solid>[]): Solid[] {
  const out: Solid[] = [];
  for (const it of items) {
    if (Array.isArray(it)) out.push(...(it as readonly Solid[]));
    else out.push(it as Solid);
  }
  return out;
}

function uvMaxU(mesh: MeshData): number {
  let m = -Infinity;
  for (const f of mesh.faces) for (const uv of f.uvs) m = Math.max(m, uv[0]);
  return m === -Infinity ? 0 : m;
}

function uvMinU(mesh: MeshData): number {
  let m = Infinity;
  for (const f of mesh.faces) for (const uv of f.uvs) m = Math.min(m, uv[0]);
  return m === Infinity ? 0 : m;
}

function runBoolean(op: BoolOp, target: Solid, others: readonly Solid[]): Solid {
  const site = callerSite();
  const record = opRecord(op, site);
  const step = `${op}(${[target, ...others].map((s) => s?.name ?? String(s)).join(", ")})`;
  const all = [target, ...others];
  // 先查能不能用、有没有传两次（不标用掉；失败的布尔不用掉输入）。
  const seen = new Set<Solid>();
  for (const s of all) {
    assertUsable(s, step);
    if (seen.has(s)) {
      throw new ModelingError({ code: "CODE-010", site: site ?? undefined, object: s.name, step, problem: `${s.name} 在这一步里传了两次`, fix: "要两份就先 copy(物体, 「新名字」) 一份再传" });
    }
    seen.add(s);
  }
  if (others.length === 0) {
    throw geomError("GEOM-002", step, "布尔没有给工具", "至少给一个工具");
  }
  // 导入的网格是一堆三角形，不一定封闭：第一期不进布尔（IMPORT-003）。
  for (const s of all) assertNamedMesh(s.mesh, { object: s.name, step, site });
  for (const s of all) {
    if (shapeOriginOf(s) === "subdivide") {
      throw geomError("GEOM-007", step, `${s.name} 是细分的结果，不能做布尔`, "布尔放在细分之前，且不进控制笼");
    }
  }
  for (const t of others) {
    const origin = shapeOriginOf(t);
    if (!SIMPLE_TOOL_OPS.has(origin)) {
      throw geomError("GEOM-007", step, `工具 ${t.name} 不是简单形体（由 ${origin} 造出）`, "工具只用 box、cylinder 或一次 extrude 出来的形体", { allowed: "box、cylinder、extrude" });
    }
    if (t.mesh.faces.length > MAX_TOOL_FACES) {
      throw geomError("GEOM-007", step, `工具 ${t.name} 的面数超过上限`, "减少工具的分段数", { actual: t.mesh.faces.length, allowed: `不超过 ${MAX_TOOL_FACES}` });
    }
  }
  const names = scopeNames();
  const done = booleanCounts.get(names) ?? 0;
  if (done + others.length > MAX_BOOLEANS) {
    throw geomError("GEOM-006", step, "这个模型的布尔次数超过上限（每个工具算一次）", "能用 inset 加 extrudeFaces 做的改掉", { actual: done + others.length, allowed: `不超过 ${MAX_BOOLEANS}` });
  }
  // 工具按先后分批：一批里的工具两两不相碰，一次 BSP 做完（同一块面只拼一次，免得一次次切碎）；碰到的放下一批。
  const boxes = others.map((o) => boxOf(placedPositions(o, target)));
  const batches: number[][] = [];
  for (let i = 0; i < others.length; i++) {
    const last = batches[batches.length - 1];
    if (op !== "intersect" && last !== undefined && last.every((j) => boxesApart(boxes[i]!, boxes[j]!, 1e-6))) last.push(i);
    else batches.push([i]);
  }
  let mesh = target.mesh;
  for (const batch of batches) mesh = booleanBatch(op, { ...target, mesh }, batch.map((i) => others[i]!), step);
  consume(all, record, step);
  booleanCounts.set(names, done + others.length);
  const result: Solid = {
    kind: "solid",
    ...newObjectBase(target.name, record, target.placement),
    decl: copyDecl(target.decl),
    mesh,
    uvKey: target.uvKey,
  };
  Object.freeze(result);
  setShapeOrigin(result, op);
  return result;
}

export function subtract(target: Solid, ...tools: readonly Many<Solid>[]): Solid {
  return runBoolean("subtract", target, flatten(tools));
}

export function union(target: Solid, ...others: readonly Many<Solid>[]): Solid {
  return runBoolean("union", target, flatten(others));
}

export function intersect(target: Solid, tool: Solid): Solid {
  return runBoolean("intersect", target, [tool]);
}
