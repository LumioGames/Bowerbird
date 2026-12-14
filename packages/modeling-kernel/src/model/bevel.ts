// 出自 LGAsset plugin/framework/model/bevel.ts（feat/lga-v6 e1e41bd）
// 倒角 bevel。
// 做法参照 LGAsset 更早的 legacy/src/lga/bmesh.ts 的 bevelBMeshEdges：每块面在倒角边旁的角往里收一个宽度，
// 两条倒角边夹着的角取两条偏移线的交点，只挨着一条倒角边的角沿另一条（不倒的）边滑过去；
// 倒角带沿边铺开，多段时端点之间走有理二次贝塞尔圆弧（权重 cos(夹角/2)，旧代码的 evalArcPoint 在 profile 0.5 时的样子）；
// 端点上还连着旁边的面都不挨倒角边的不倒的边时，把它接到这一头的切口上（和倒角面的交点），原来的角点不留；
// 多段时端头那块面沿切口的圆弧走，弧上的点沿倒角边推到这块面的平面上，端头的面仍是平的（flatten）；
// 三条以上倒角边交在一个点时，剩下的洞补一块面：一段时补一块多边形，多段时照 Blender 倒角修改器角上的做法补一块按段数细分的曲面片（cornerPatch）。
// 和旧代码不同的地方：宽度太大时报错并写出允许的最大值，不悄悄压小；不靠焊点求平均，每个新点只由一种规则算出来。

import type { EdgeSelector, Editable, ModelingErrorInit, Name, Vec2, Vec3 } from "../types.js";
import { assertUsable, callerSite, consume, opRecord } from "../core/life.js";
import type { FaceInput } from "../core/mesh.js";
import { selectEdges } from "../core/select.js";
import { bevelSegments } from "../core/scope.js";
import { add3, cross3, dot3, length3, normalize3, scale3, sqrt, sub3 } from "../core/math.js";
import {
  BOUND_SLACK,
  edgeIndex,
  edgeKey,
  editResult,
  fail,
  faceNormal,
  faceUvMap,
  finishMesh,
  inheritEdge,
  isClosedManifold,
  labelNames,
  numText,
  requireCount,
  requireKind,
  requirePositive,
  stepContext,
  stepLabel,
  uvOutward,
} from "./common.js";
import type { EdgeAttr, StepContext } from "./common.js";

// 角块里面的点反复取平均，最多几轮、变化小于多少（相对洞口到滚球中心的平均距离）算停。
const PATCH_MAX_ROUNDS = 10000;
const PATCH_TOLERANCE = 1e-13;
// 角块的四边形格子四个点离开平面超过它大小的这么多倍，就拆成两个三角形。
const PATCH_PLANAR = 1e-9;

// 洞口（从外面看逆时针的一圈点）在切口的两头（anchors）分成一段段圆弧，每段 segs 段；分不成（有一段不是 segs 段、不到三段）返回 null。
function splitArcs(patch: readonly number[], anchors: ReadonlySet<number>, segs: number): number[][] | null {
  const start = patch.findIndex((v) => anchors.has(v));
  if (start < 0) return null;
  const n = patch.length;
  const arcs: number[][] = [];
  let arc: number[] = [patch[start]!];
  for (let j = 1; j <= n; j++) {
    const v = patch[(start + j) % n]!;
    arc.push(v);
    if (anchors.has(v)) {
      if (arc.length !== segs + 1) return null;
      arcs.push(arc);
      arc = [v];
    }
  }
  return arcs.length >= 3 ? arcs : null;
}

// 解 3×3 的线性方程组 A x = b（克拉默法则）；A 按行给。
function solve3(a: readonly (readonly number[])[], b: Vec3): Vec3 {
  const det = (m: readonly (readonly number[])[]): number =>
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const d = det(a);
  const col = (k: number): number[][] => a.map((row, i) => row.map((v, j) => (j === k ? b[i]! : v)));
  return [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d];
}

// 多段倒角的角块（照 Blender 倒角修改器在角上补「顶点网格」的思路，Blender 是 GPL，这里只参考做法，不搬代码）：
// 洞口是 k 段圆弧 arcs[i]（从角点 i 到角点 i + 1，各 segs 段，控制点 controls[i]），按角点分成 k 块「象限」，每块 m × m 个四边形格子
// （m = segs ÷ 2 取整）；segs 是偶数时各象限在中心汇成一个点，是奇数时相邻两块象限之间夹一条一格宽的带、中间留一块 k 边形。
// 里面的点：先找角上「滚球」的中心 O——过每个角点、沿洞口在那里的法线（两侧圆弧在角点的切线，即指向各自控制点的方向，的叉积）的直线，
// 取到各直线距离平方和最小的点（再往洞口角点的平均拉一点点，免得直线都平行时解不出）；每个点记成从 O 出发的方向和距离，洞口上的点不动，
// 里面的点反复取相邻点的平均方向（单位化）和平均距离，直到不再变（球面上的调和插值）。方盒的直角角上三条倒角同宽时，O 就是倒圆的球心、
// 洞口上的点到 O 都是宽度，补出来的点都落在这个球面上。返回从外面看逆时针的面；四个点不在一个平面上的格子沿第一、三个点的对角线
// （朝中心）拆成两个三角形（同 geom 造形的做法）。新点追加到 positions 里。
function cornerPatch(positions: Vec3[], arcs: readonly (readonly number[])[], controls: readonly Vec3[], segs: number): number[][] {
  const k = arcs.length;
  const m = Math.floor(segs / 2);
  const odd = segs % 2 === 1;
  const own = new Map<string, number>();
  const unknown: number[] = [];
  const fresh = (): number => {
    positions.push([0, 0, 0]);
    unknown.push(positions.length - 1);
    return positions.length - 1;
  };
  const center = odd ? -1 : fresh();
  for (let i = 0; i < k; i++) {
    for (let a = 1; a <= m; a++) {
      for (let b = 1; b <= m; b++) {
        // 偶数段时第 m 行是上一块象限的第 m 列（共用），中心只有一个点。
        if (!odd && a === m) continue;
        own.set(`${i}:${a}:${b}`, fresh());
      }
    }
  }
  // 象限 i 里第 a 行、第 b 列的点：第 0 行沿圆弧 i 从角点 i 往前，第 0 列沿圆弧 i − 1 从角点 i 往回。
  const q = (iRaw: number, a: number, b: number): number => {
    const i = (iRaw + k) % k;
    if (a === 0) return arcs[i]![b]!;
    if (b === 0) return arcs[(i - 1 + k) % k]![segs - a]!;
    if (!odd && a === m) return b === m ? center : q(i - 1, b, m);
    return own.get(`${i}:${a}:${b}`)!;
  };
  const faces: number[][] = [];
  for (let i = 0; i < k; i++) {
    for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) faces.push([q(i, a, b), q(i, a, b + 1), q(i, a + 1, b + 1), q(i, a + 1, b)]);
  }
  if (odd) {
    for (let i = 0; i < k; i++) for (let a = 0; a < m; a++) faces.push([q(i, a, m), q(i + 1, m, a), q(i + 1, m, a + 1), q(i, a + 1, m)]);
    const mid: number[] = [];
    for (let i = 0; i < k; i++) mid.push(q(i, m, m));
    faces.push(mid);
  }

  // 滚球的中心 O：Σ (I − n nᵀ) O = Σ (I − n nᵀ) c，加一点点往角点平均 g 拉的项。
  const rows = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let rhs: Vec3 = [0, 0, 0];
  let g: Vec3 = [0, 0, 0];
  for (let i = 0; i < k; i++) {
    const c = positions[arcs[i]![0]!]!;
    g = add3(g, scale3(c, 1 / k));
    const tn = sub3(controls[i]!, c);
    const tp = sub3(controls[(i - 1 + k) % k]!, c);
    const raw = cross3(tn, tp);
    if (!(length3(raw) > 1e-12 * length3(tn) * length3(tp))) continue;
    const n = normalize3(raw);
    for (let r = 0; r < 3; r++) {
      for (let s = 0; s < 3; s++) rows[r]![s]! -= n[r]! * n[s]!;
      rows[r]![r]! += 1;
    }
    const along = dot3(c, n);
    rhs = add3(rhs, sub3(c, scale3(n, along)));
  }
  const eps = 1e-9 * k;
  for (let r = 0; r < 3; r++) rows[r]![r]! += eps;
  const O = solve3(rows, add3(rhs, scale3(g, eps)));

  // 方向和距离：洞口上的点照实，里面的点先取洞口的平均，再反复取相邻点的平均。
  const dir = new Map<number, Vec3>();
  const rad = new Map<number, number>();
  let sumDir: Vec3 = [0, 0, 0];
  let sumRad = 0;
  let count = 0;
  for (const arc of arcs) {
    for (let j = 0; j < segs; j++) {
      const d = sub3(positions[arc[j]!]!, O);
      const r = length3(d);
      dir.set(arc[j]!, scale3(d, 1 / r));
      rad.set(arc[j]!, r);
      sumDir = add3(sumDir, scale3(d, 1 / r));
      sumRad += r;
      count++;
    }
  }
  const meanRad = sumRad / count;
  const start = normalize3(sumDir);
  for (const v of unknown) {
    dir.set(v, start);
    rad.set(v, meanRad);
  }
  const nbrs = new Map<number, number[]>();
  const link = (a: number, b: number): void => {
    const list = nbrs.get(a) ?? [];
    if (!list.includes(b)) list.push(b);
    nbrs.set(a, list);
  };
  for (const f of faces) {
    for (let j = 0; j < f.length; j++) {
      link(f[j]!, f[(j + 1) % f.length]!);
      link(f[(j + 1) % f.length]!, f[j]!);
    }
  }
  for (let round = 0; round < PATCH_MAX_ROUNDS; round++) {
    let change = 0;
    for (const v of unknown) {
      let sd: Vec3 = [0, 0, 0];
      let sr = 0;
      const list = nbrs.get(v)!;
      for (const w of list) {
        sd = add3(sd, dir.get(w)!);
        sr += rad.get(w)!;
      }
      const nd = normalize3(sd);
      const nr = sr / list.length;
      change = Math.max(change, length3(sub3(nd, dir.get(v)!)) * nr + Math.abs(nr - rad.get(v)!));
      dir.set(v, nd);
      rad.set(v, nr);
    }
    if (change <= PATCH_TOLERANCE * meanRad) break;
  }
  for (const v of unknown) positions[v] = add3(O, scale3(dir.get(v)!, rad.get(v)!));

  const out: number[][] = [];
  for (const f of faces) {
    if (f.length === 4 && !planarQuad(positions, f)) {
      out.push([f[0]!, f[1]!, f[2]!], [f[0]!, f[2]!, f[3]!]);
    } else out.push(f);
  }
  return out;
}

function planarQuad(positions: readonly Vec3[], f: readonly number[]): boolean {
  const n = faceNormal(positions, f);
  const p0 = positions[f[0]!]!;
  let size = 0;
  for (const v of f) size = Math.max(size, length3(sub3(positions[v]!, p0)));
  return f.every((v) => Math.abs(dot3(sub3(positions[v]!, p0), n)) <= PATCH_PLANAR * size);
}

function notClosed(ctx: StepContext): never {
  throw fail(ctx, {
    code: "CORE-001",
    problem: "要倒的边不是正好两个面共用（网格不封闭）",
    fix: "这是内核的 bug：带着报错、物体名和这一步上报",
  });
}

export function bevel<T extends Editable>(
  obj: T,
  edges: EdgeSelector,
  width: number,
  options?: { readonly segments?: number; readonly as?: Name },
): T {
  const ctx = stepContext("bevel", obj, [edges, width, options], callerSite());
  assertUsable(obj, ctx.step);
  requireKind(obj, "editable", ctx);
  requirePositive(width, "倒角宽度", ctx);
  const written = options?.segments ?? 1;
  requireCount(written, "倒角段数 segments", ctx);
  const label = stepLabel(options?.as, "bevel", ctx);
  const mesh = obj.mesh;
  const picked = selectEdges(mesh, edges, ctx);
  const segs = bevelSegments(written);
  // 这一档不倒角（只有内部的粗档会这样）：网格原样，名字原样。
  if (segs === 0) {
    const res = editResult(obj, mesh, "bevel", ctx);
    consume(obj, opRecord("bevel", ctx.site), ctx.step);
    return res;
  }

  const P = mesh.positions;
  const F = mesh.faces;
  const B = new Set(picked.map((i) => `${mesh.edges[i]!.a}:${mesh.edges[i]!.b}`));
  const isB = (a: number, b: number): boolean => B.has(edgeKey(a, b));
  const half = new Map<string, { fi: number; i: number }>();
  F.forEach((f, fi) => f.verts.forEach((v, i) => half.set(`${v}>${f.verts[(i + 1) % f.verts.length]}`, { fi, i })));
  for (const i of picked) {
    const e = mesh.edges[i]!;
    if (!half.has(`${e.a}>${e.b}`) || !half.has(`${e.b}>${e.a}`)) notClosed(ctx);
  }
  const normals = F.map((f) => faceNormal(P, f.verts));
  const bevelVerts = new Set<number>();
  for (const key of B) for (const v of key.split(":").map(Number)) bevelVerts.add(v);

  // 每单位宽度的位移：两条倒角边夹着的角（F:面:角）、沿不倒的边滑的点（S:点:边的另一头，几块面算出的取平均）。
  const cornerDir = new Map<string, Vec3>();
  const slideDirs = new Map<string, Vec3[]>();
  const slideKey = (v: number, w: number): string => `S:${v}:${w}`;
  const addSlide = (v: number, w: number, d: Vec3): void => {
    const list = slideDirs.get(slideKey(v, w)) ?? [];
    list.push(d);
    slideDirs.set(slideKey(v, w), list);
  };
  F.forEach((f, fi) => {
    const k = f.verts.length;
    f.verts.forEach((v, i) => {
      if (!bevelVerts.has(v)) return;
      const prev = f.verts[(i - 1 + k) % k]!;
      const next = f.verts[(i + 1) % k]!;
      const bIn = isB(prev, v);
      const bOut = isB(v, next);
      if (!bIn && !bOut) return;
      const n = normals[fi]!;
      const dIn = normalize3(sub3(P[v]!, P[prev]!));
      const dOut = normalize3(sub3(P[next]!, P[v]!));
      const inIn = normalize3(cross3(n, dIn));
      const inOut = normalize3(cross3(n, dOut));
      if (bIn && bOut) {
        const bis = normalize3(add3(inIn, inOut));
        const c = dot3(bis, inIn);
        if (c < 1e-6) throw fail(ctx, { code: "MODEL-001", problem: "两条要倒的边在一个面上折回来了，角上算不出倒角", fix: "分开倒这两条边" });
        cornerDir.set(`F:${fi}:${i}`, scale3(bis, 1 / c));
        return;
      }
      // 只挨着一条倒角边：沿这块面在这个角上的另一条边滑到离倒角边正好一个宽度的地方。
      const along = bIn ? dOut : scale3(dIn, -1);
      const toward = bIn ? next : prev;
      const c = dot3(along, bIn ? inIn : inOut);
      if (c < 1e-6) {
        const init: ModelingErrorInit = {
          code: "MODEL-007",
          problem: "要倒的边在端点处和一条不倒的边接成一条直线（或折回去），算不出倒角在这一头停在哪",
          fix: "把这条线上相连的边一起倒（它们通常同名），或者换一组边",
        };
        throw fail(ctx, init);
      }
      addSlide(v, toward, scale3(along, 1 / c));
    });
  });
  const slideDir = new Map<string, Vec3>();
  for (const [key, list] of slideDirs) {
    let s: Vec3 = [0, 0, 0];
    for (const d of list) s = add3(s, d);
    slideDir.set(key, scale3(s, 1 / list.length));
  }

  // 一块面在某个角上靠倒角边的那个点（键）。
  const cornerKey = (fi: number, i: number): string => {
    const f = F[fi]!.verts;
    const k = f.length;
    const v = f[i]!;
    const prev = f[(i - 1 + k) % k]!;
    const next = f[(i + 1) % k]!;
    const bIn = isB(prev, v);
    const bOut = isB(v, next);
    if (bIn && bOut) return `F:${fi}:${i}`;
    return bIn ? slideKey(v, next) : slideKey(v, prev);
  };
  const dirOf = (key: string): Vec3 => (key.startsWith("F:") ? cornerDir.get(key)! : slideDir.get(key)!);

  // 上限：不倒的边两头滑进去的长度加起来不超过边长；倒角带两侧的边不翻过来。
  let max = Number.POSITIVE_INFINITY;
  for (const e of mesh.edges) {
    if (B.has(`${e.a}:${e.b}`)) {
      for (const [u, v] of [[e.a, e.b], [e.b, e.a]] as const) {
        const h = half.get(`${u}>${v}`)!;
        const k = F[h.fi]!.verts.length;
        const du = dirOf(cornerKey(h.fi, h.i));
        const dv = dirOf(cornerKey(h.fi, (h.i + 1) % k));
        const ab = sub3(P[v]!, P[u]!);
        const kk = dot3(sub3(dv, du), ab);
        if (kk < 0) max = Math.min(max, dot3(ab, ab) / -kk);
      }
      continue;
    }
    const ta = slideDir.get(slideKey(e.a, e.b));
    const tb = slideDir.get(slideKey(e.b, e.a));
    const trim = (ta === undefined ? 0 : length3(ta)) + (tb === undefined ? 0 : length3(tb));
    if (trim > 0) max = Math.min(max, length3(sub3(P[e.b]!, P[e.a]!)) / trim);
  }
  if (width >= max * BOUND_SLACK) {
    throw fail(ctx, {
      code: "MODEL-001",
      problem: "倒角宽度太大，旁边的边会被切没或翻过来",
      actual: numText(width),
      allowed: `小于 ${numText(max)}`,
      fix: "倒窄一点",
    });
  }

  // 造新点：先角上的交点，再滑出来的点，都按面、角的先后。
  const positions: Vec3[] = [...P];
  const ids = new Map<string, number>();
  const newPoint = (key: string, p: Vec3): number => {
    const id = positions.length;
    positions.push(p);
    ids.set(key, id);
    return id;
  };
  F.forEach((f, fi) =>
    f.verts.forEach((v, i) => {
      const key = `F:${fi}:${i}`;
      const d = cornerDir.get(key);
      if (d !== undefined) newPoint(key, add3(P[v]!, scale3(d, width)));
    }),
  );
  for (const [key, d] of slideDir) {
    const v = Number(key.split(":")[1]);
    newPoint(key, add3(P[v]!, scale3(d, width)));
  }

  const edgesIdx = edgeIndex(mesh);
  const attrs = new Map<string, EdgeAttr>();
  const tag = (a: number, b: number, attr: EdgeAttr): void => {
    const key = edgeKey(a, b);
    if (!attrs.has(key)) attrs.set(key, attr);
  };
  const strip = labelNames(obj.name, label);
  const fresh: EdgeAttr = { names: strip, crease: 0 };
  const smooth: EdgeAttr = segs > 1 ? { names: strip, hard: false, crease: 0 } : fresh;
  const out: FaceInput[] = [];
  const stripFaces: FaceInput[] = [];

  // 切口：倒角带一头的那串点，从 L 面那侧到 R 面那侧（nodes）；端点上不倒的边接上来时插进去的点也在 full 里。
  // 两条倒角带在同一对端点之间的切口共用。along 是这条倒角边的方向，control 是圆弧的控制点（两头的切线都指向它）；直切口都没有。
  interface Cut {
    readonly from: number;
    readonly nodes: readonly number[];
    readonly full: number[];
    readonly along: Vec3 | null;
    readonly control: Vec3 | null;
  }
  const cuts = new Map<string, Cut>();
  const cutsAt = new Map<number, Cut[]>();
  const addCut = (end: number, x: number, y: number, cut: Cut): void => {
    cuts.set(edgeKey(x, y), cut);
    const list = cutsAt.get(end) ?? [];
    list.push(cut);
    cutsAt.set(end, list);
  };
  const oriented = (cut: Cut, x: number): number[] => (cut.from === x ? cut.full : [...cut.full].reverse());
  const chain = (x: number, y: number, end: number, nL: Vec3, nR: Vec3, tA: Vec3, tB: Vec3, along: Vec3): readonly number[] => {
    const key = edgeKey(x, y);
    const hit = cuts.get(key);
    if (hit !== undefined) return hit.from === x ? hit.nodes : [...hit.nodes].reverse();
    const A = positions[x]!;
    const Bp = positions[y]!;
    // 两条切线（各自面内、垂直于边）的最近点取中点当控制点；两面平行时取弦的中点。
    const w0 = sub3(A, Bp);
    const b = dot3(tA, tB);
    const denom = 1 - b * b;
    let C: Vec3;
    if (denom < 1e-12) C = scale3(add3(A, Bp), 0.5);
    else {
      const d = dot3(tA, w0);
      const e = dot3(tB, w0);
      const s = (b * e - d) / denom;
      const r = (e - b * d) / denom;
      C = scale3(add3(add3(A, scale3(tA, s)), add3(Bp, scale3(tB, r))), 0.5);
    }
    const wgt = sqrt(Math.max(0, (1 + dot3(nL, nR)) * 0.5));
    const list = [x];
    for (let s = 1; s < segs; s++) {
      const t = s / segs;
      const o = 1 - t;
      const den = o * o + 2 * wgt * o * t + t * t;
      const p = scale3(add3(add3(scale3(A, o * o), scale3(C, 2 * wgt * o * t)), scale3(Bp, t * t)), 1 / den);
      const id = positions.length;
      positions.push(p);
      list.push(id);
    }
    list.push(y);
    addCut(end, x, y, { from: x, nodes: list, full: [...list], along, control: C });
    return list;
  };
  interface StripEnd {
    readonly lu: number;
    readonly lv: number;
    readonly cu: readonly number[];
    readonly cv: readonly number[];
    readonly fL: number;
  }
  const ends: StripEnd[] = [];
  for (const ei of picked) {
    const e = mesh.edges[ei]!;
    const u = e.a;
    const v = e.b;
    const hL = half.get(`${u}>${v}`)!;
    const hR = half.get(`${v}>${u}`)!;
    const kL = F[hL.fi]!.verts.length;
    const kR = F[hR.fi]!.verts.length;
    const lu = ids.get(cornerKey(hL.fi, hL.i))!;
    const lv = ids.get(cornerKey(hL.fi, (hL.i + 1) % kL))!;
    const rv = ids.get(cornerKey(hR.fi, hR.i))!;
    const ru = ids.get(cornerKey(hR.fi, (hR.i + 1) % kR))!;
    const nL = normals[hL.fi]!;
    const nR = normals[hR.fi]!;
    const dir = normalize3(sub3(P[v]!, P[u]!));
    const tA = scale3(normalize3(cross3(nL, dir)), -1);
    const tB = scale3(normalize3(cross3(nR, scale3(dir, -1))), -1);
    ends.push({ lu, lv, cu: chain(lu, ru, u, nL, nR, tA, tB, dir), cv: chain(lv, rv, v, nL, nR, tA, tB, dir), fL: hL.fi });
  }

  // 端点上还连着不倒的边、而它旁边的面都不挨着倒角边时（宝箱箱口那一圈在顶角处的斜边），这条边没有滑出来的点。
  // 原来的角点不能留：在它两侧找到最近的、已经有滑出点的边，这两个点之间就是这一头的切口（通常正是一条倒角带的端头），
  // 把这条边接到切口上——和倒角面（多段时是这一段所在的平面）的交点，插进切口那串点里。旁边的面沿切口走，角真的被削掉。
  const outgoing = new Map<number, number[]>();
  for (const key of half.keys()) {
    const [a, b] = key.split(">").map(Number) as [number, number];
    const list = outgoing.get(a) ?? [];
    list.push(b);
    outgoing.set(a, list);
  }
  const attach = new Map<string, number>();
  const pointOn = (v: number, w: number): number | undefined => ids.get(slideKey(v, w)) ?? attach.get(`A:${v}:${w}`);
  // 绕着点 v 从边 (v, start) 往一侧走过不倒、没有滑出点的边，直到碰上有滑出点的边，返回那个点。
  const sideOf = (v: number, start: number, forward: boolean): number => {
    let cur = start;
    for (let guard = 0; guard <= outgoing.get(v)!.length; guard++) {
      const h = forward ? half.get(`${v}>${cur}`) : half.get(`${cur}>${v}`);
      if (h === undefined) notClosed(ctx);
      const f = F[h.fi]!.verts;
      const k = f.length;
      const vi = forward ? h.i : (h.i + 1) % k;
      const nb = forward ? f[(vi - 1 + k) % k]! : f[(vi + 1) % k]!;
      const s = ids.get(slideKey(v, nb));
      if (s !== undefined) return s;
      if (isB(v, nb)) notClosed(ctx);
      cur = nb;
    }
    return notClosed(ctx);
  };
  for (const v of [...bevelVerts].sort((a, b) => a - b)) {
    for (const w of [...outgoing.get(v)!].sort((a, b) => a - b)) {
      if (isB(v, w) || ids.has(slideKey(v, w))) continue;
      const pa = sideOf(v, w, true);
      const pb = sideOf(v, w, false);
      let cut = cuts.get(edgeKey(pa, pb));
      if (cut === undefined) {
        cut = { from: pa, nodes: [pa, pb], full: [pa, pb], along: null, control: null };
        addCut(v, pa, pb, cut);
      }
      const V = P[v]!;
      const D = sub3(P[w]!, V);
      let best: { t: number; j: number; X: Vec3 } | null = null;
      for (let j = 0; j + 1 < cut.full.length; j++) {
        const A = positions[cut.full[j]!]!;
        const AB = sub3(positions[cut.full[j + 1]!]!, A);
        const ab2 = dot3(AB, AB);
        let t: number;
        let X: Vec3;
        let lam: number;
        if (cut.along !== null) {
          // 和这一段倒角面（过这段弦、沿倒角边方向的平面）的交点。落没落在这一段上，沿倒角边的方向看（去掉沿倒角边的分量）：
          // 弦的两头沿倒角边前后错开时，按三维量会把落在弦的延长线上的交点也算进来，端头那块面就沿到了别的面上的弧点。
          const along = cut.along;
          const m = cross3(AB, along);
          const den = dot3(D, m);
          if (length3(m) < 1e-12 || Math.abs(den) < 1e-12 * length3(m) * length3(D)) continue;
          t = dot3(sub3(A, V), m) / den;
          X = add3(V, scale3(D, t));
          const perp = (p: Vec3): Vec3 => sub3(p, scale3(along, dot3(p, along)));
          const abp = perp(AB);
          lam = dot3(perp(sub3(X, A)), abp) / dot3(abp, abp);
        } else {
          // 直切口：取切口上离这条边最近的点。
          const lam0 = (dot3(sub3(V, A), AB) * dot3(D, D) - dot3(sub3(V, A), D) * dot3(D, AB)) / (ab2 * dot3(D, D) - dot3(D, AB) * dot3(D, AB));
          X = add3(A, scale3(AB, Math.min(1, Math.max(0, lam0))));
          t = dot3(sub3(X, V), D) / dot3(D, D);
          lam = dot3(sub3(X, A), AB) / ab2;
        }
        if (lam < -1e-9 || lam > 1 + 1e-9 || !(t > 1e-12)) continue;
        if (best === null || t < best.t) best = { t, j, X };
      }
      if (best === null) {
        throw fail(ctx, {
          code: "CORE-001",
          problem: "倒角边的端点上连着一条不倒的边，算不出它接到倒角切口的哪里",
          fix: "这是内核的 bug：带着报错、物体名和这一步上报；源代码这边可以先换一组边或改小宽度",
        });
      }
      if (best.t >= BOUND_SLACK) {
        throw fail(ctx, {
          code: "MODEL-001",
          problem: "倒角宽度太大，端点上连着的边会被切没",
          actual: numText(width),
          allowed: `小于 ${numText(width / best.t)}`,
          fix: "倒窄一点",
        });
      }
      // 交点和弦的一头重合（三维里，差在弦长的十亿分之一以内）就用那一头的点，否则插进切口。
      const ja = cut.full[best.j]!;
      const jb = cut.full[best.j + 1]!;
      const near = 1e-9 * length3(sub3(positions[jb]!, positions[ja]!));
      let id: number;
      if (length3(sub3(best.X, positions[ja]!)) <= near) id = ja;
      else if (length3(sub3(best.X, positions[jb]!)) <= near) id = jb;
      else {
        id = positions.length;
        positions.push(best.X);
        cut.full.splice(best.j + 1, 0, id);
      }
      attach.set(`A:${v}:${w}`, id);
    }
  }

  // 原来的面在每个角上换成的那串点：挨着倒角边的角换成角上的点；不挨着的沿这一头的切口走（多段时是圆弧），原来的角点不留。
  // 多段时切口的圆弧按倒角带的截面算（两条切线都垂直于倒角边），倒角边和端头那块面不垂直时，弧上的点不在那块面的平面上（面不平）。
  // 所以把这块面沿切口走的那几个弧上的点，沿倒角边的方向推到这块面的平面上：从倒角边方向看截面的形状不变，倒角带每一段仍是平的
  // （推的方向在这一段的平面里），端头那块面落回原来的平面。切口两头的点和接上来的点本来就在这块面的边上，不动。
  const flatten = (g: readonly number[], fi: number, v: number, along: Vec3): void => {
    if (g.length <= 2) return;
    const n = normals[fi]!;
    const den = dot3(along, n);
    if (Math.abs(den) < 1e-6) {
      throw fail(ctx, {
        code: "MODEL-007",
        problem: "倒角边端头的一块面和倒角边平行，多段倒角的圆弧落不到这块面上",
        fix: "这条边改用一段倒角，或者换一组边",
      });
    }
    for (let j = 1; j + 1 < g.length; j++) {
      const p = positions[g[j]!]!;
      positions[g[j]!] = sub3(p, scale3(along, dot3(sub3(p, P[v]!), n) / den));
    }
  };
  const faceGroups: number[][][] = F.map((f, fi) => {
    const k = f.verts.length;
    return f.verts.map((v, i) => {
      if (!bevelVerts.has(v)) return [v];
      const prev = f.verts[(i - 1 + k) % k]!;
      const next = f.verts[(i + 1) % k]!;
      if (isB(prev, v) || isB(v, next)) return [ids.get(cornerKey(fi, i))!];
      const pIn = pointOn(v, prev);
      const pOut = pointOn(v, next);
      if (pIn === undefined || pOut === undefined) notClosed(ctx);
      for (const cut of cutsAt.get(v) ?? []) {
        const a = cut.full.indexOf(pIn);
        const b = cut.full.indexOf(pOut);
        if (a < 0 || b < 0) continue;
        const g = a <= b ? cut.full.slice(a, b + 1) : cut.full.slice(b, a + 1).reverse();
        if (cut.along !== null) flatten(g, fi, v, cut.along);
        return g;
      }
      return [pIn, pOut];
    });
  });

  // 倒角带：每一段是一块面，两头沿切口走（切口上插进去的点也在面上）。
  for (const end of ends) {
    const fullU = oriented(cuts.get(edgeKey(end.cu[0]!, end.cu[segs]!))!, end.cu[0]!);
    const fullV = oriented(cuts.get(edgeKey(end.cv[0]!, end.cv[segs]!))!, end.cv[0]!);
    // 展开 UV：从 L 面那侧的边往外，按三维的弧长铺。
    const fL = F[end.fL]!;
    const uvL = faceUvMap(P, fL.verts, fL.uvs);
    const uvU0 = uvL(positions[end.lu]!);
    const uvV0 = uvL(positions[end.lv]!);
    const o = uvOutward(uvU0, uvV0);
    const unfold = (c: readonly number[], uv0: Vec2): Map<number, Vec2> => {
      let run = 0;
      const m = new Map<number, Vec2>();
      c.forEach((id, s) => {
        if (s > 0) run += length3(sub3(positions[id]!, positions[c[s - 1]!]!));
        m.set(id, [uv0[0] + o[0] * run, uv0[1] + o[1] * run]);
      });
      return m;
    };
    const uvU = unfold(fullU, uvU0);
    const uvV = unfold(fullV, uvV0);
    for (let j = 0; j + 1 < fullU.length; j++) tag(fullU[j]!, fullU[j + 1]!, fresh);
    for (let j = 0; j + 1 < fullV.length; j++) tag(fullV[j]!, fullV[j + 1]!, fresh);
    const { cu, cv } = end;
    for (let s = 0; s < segs; s++) {
      const sliceU = fullU.slice(fullU.indexOf(cu[s]!), fullU.indexOf(cu[s + 1]!) + 1);
      const sliceV = fullV.slice(fullV.indexOf(cv[s]!) + 1, fullV.indexOf(cv[s + 1]!) + 1).reverse();
      const verts = [cv[s]!, ...sliceU, ...sliceV];
      stripFaces.push({ verts, uvs: verts.map((id) => uvU.get(id) ?? uvV.get(id)!), names: strip });
      if (s > 0) tag(cv[s]!, cu[s]!, smooth);
    }
    tag(cv[segs]!, cu[segs]!, smooth);
  }

  // 原来的面：角上的点换掉，名字不变。切掉的角沿这一头的切口走（多段时是圆弧），和倒角带对上；原来的角点不留。
  F.forEach((f, fi) => {
    const k = f.verts.length;
    const uvOf = faceUvMap(P, f.verts, f.uvs);
    const loop: number[] = [];
    const uvs: Vec2[] = [];
    const groups = faceGroups[fi]!;
    groups.forEach((g, i) => {
      const v = f.verts[i]!;
      const prev = f.verts[(i - 1 + k) % k]!;
      const next = f.verts[(i + 1) % k]!;
      for (let j = 0; j < g.length; j++) {
        loop.push(g[j]!);
        uvs.push(g[j] === v ? f.uvs[i]! : uvOf(positions[g[j]!]!));
        if (j + 1 < g.length) {
          const a = g[j]!;
          const b = g[j + 1]!;
          // 角里面的一段：沿着原来的边的那段名字照旧；切掉角的新边叫标签。
          if (b === v) tag(a, b, inheritEdge(mesh, edgesIdx, prev, v));
          else if (a === v) tag(a, b, inheritEdge(mesh, edgesIdx, v, next));
          else tag(a, b, fresh);
        }
      }
      const last = g[g.length - 1]!;
      const first = groups[(i + 1) % k]![0]!;
      // 两个角之间沿原来的边：倒掉的边变成倒角带的一侧，叫标签；没倒的缩短了，名字照旧。
      tag(last, first, isB(v, next) ? smooth : inheritEdge(mesh, edgesIdx, v, next));
    });
    out.push({ verts: loop, uvs, names: f.names });
  });
  out.push(...stripFaces);

  // 补洞：没有对面的半边围成的圈，只补带新点的（原网格本来的开口不动）。
  const halfOut = new Set<string>();
  for (const f of out) f.verts.forEach((v, i) => halfOut.add(`${v}>${f.verts[(i + 1) % f.verts.length]}`));
  const nextOf = new Map<number, number>();
  for (const key of halfOut) {
    const [a, b] = key.split(">").map(Number) as [number, number];
    if (halfOut.has(`${b}>${a}`)) continue;
    if (nextOf.has(a)) notClosed(ctx);
    nextOf.set(a, b);
  }
  const vertUv = new Map<number, Vec2>();
  for (const f of out) f.verts.forEach((v, i) => vertUv.has(v) || vertUv.set(v, f.uvs[i]!));
  const done = new Set<number>();
  // 角点和滑出来的点（ids 里的）是切口的两头：洞口在它们那里分成一段段圆弧。
  const anchors = new Set<number>(ids.values());
  for (const startVert of [...nextOf.keys()].sort((a, b) => a - b)) {
    if (done.has(startVert)) continue;
    const ring: number[] = [];
    let cur = startVert;
    while (!done.has(cur)) {
      done.add(cur);
      ring.push(cur);
      const nx = nextOf.get(cur);
      if (nx === undefined) notClosed(ctx);
      cur = nx;
    }
    if (cur !== startVert) notClosed(ctx);
    if (!ring.some((v) => v >= P.length)) continue;
    const patch = [...ring].reverse();
    // 补的面按它自己的平面铺 UV（单位米）：u 沿第一条边，v 是法线叉 u，从正面看不镜像；原点接在第一个点已有的 UV 上。
    const p0 = positions[patch[0]!]!;
    const pn = faceNormal(positions, patch);
    const tu = normalize3(sub3(positions[patch[1]!]!, p0));
    const tv = cross3(pn, tu);
    const uv0 = vertUv.get(patch[0]!)!;
    const planarUv = (p: Vec3): Vec2 => [uv0[0] + dot3(sub3(p, p0), tu), uv0[1] + dot3(sub3(p, p0), tv)];
    const patchUv = patch.map((v) => planarUv(positions[v]!));
    if (segs > 1) {
      // 多段：洞口是几段圆弧（三条以上倒角带在一个角上），补一块按段数细分的曲面片（cornerPatch）。
      const arcs = splitArcs(patch, anchors, segs);
      const controls = arcs?.map((arc) => cuts.get(edgeKey(arc[0]!, arc[segs]!))?.control ?? null) ?? [];
      if (arcs === null || controls.some((c) => c === null)) {
        throw fail(ctx, {
          code: "CORE-001",
          problem: "倒角的角上留下的洞口不是几段完整的圆弧，补不出角块",
          fix: "这是内核的 bug：带着报错、物体名和这一步上报；源代码这边可以先把这几条边改用一段倒角",
        });
      }
      for (const face of cornerPatch(positions, arcs, controls as Vec3[], segs)) {
        out.push({ verts: face, uvs: face.map((v) => planarUv(positions[v]!)), names: strip });
        for (let j = 0; j < face.length; j++) tag(face[j]!, face[(j + 1) % face.length]!, smooth);
      }
    } else {
      out.push({ verts: patch, uvs: patchUv, names: strip });
    }
  }

  const result = finishMesh(positions, out, attrs, isClosedManifold(F), ctx);
  const res = editResult(obj, result, "bevel", ctx);
  consume(obj, opRecord("bevel", ctx.site), ctx.step);
  return res;
}
