// 出自 LGAsset plugin/framework/model/edit.ts（feat/lga-v6 e1e41bd）
// 传统建模的编辑操作：extrudeFaces、inset、loopCut。
// 收 Solid 或 ControlCage，返回同一种；用掉输入；选不到、参数不合法、做不出来都直接报错。
// 挤出、内插的做法参照 LGAsset 更早的 legacy/src/lga/bmesh.ts 的 extrudeBMeshFaces、insetBMeshFaces，加线参照 loopCutBMesh；
// 旧代码里把宽度悄悄压小的地方改成报错并写出允许的最大值。

import type { Editable, FaceSelector, MeshData, Name, Vec2, Vec3 } from "../types.js";
import { assertUsable, callerSite, consume, opRecord } from "../core/life.js";
import type { FaceInput } from "../core/mesh.js";
import { selectFaces } from "../core/select.js";
import { add3, cross3, dot3, lerp, length3, normalize3, scale3, sub3 } from "../core/math.js";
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

// 两个单位法线算同一个方向的容差。
const SAME_NORMAL = 1 - 1e-9;

// 宽度、距离的上限：结果里每条边保持原来的走向（不翻过来）。点的位置是 p + amount × dir，
// 对边 (a, b) 要 |b - a|² + amount × ((dir_b - dir_a)·(b - a)) > 0；返回 amount 能取的最大值（取不到上限时是无穷大）。
function edgeBound(pa: Vec3, pb: Vec3, da: Vec3, db: Vec3, sign: number): number {
  const ab = sub3(pb, pa);
  const k = sign * dot3(sub3(db, da), ab);
  return k < 0 ? dot3(ab, ab) / -k : Number.POSITIVE_INFINITY;
}

function tooLarge(ctx: StepContext, what: string, value: number, max: number, fix: string): never {
  throw fail(ctx, {
    code: "MODEL-001",
    problem: `${what}太大，面会翻过来或互相重叠`,
    actual: numText(value),
    allowed: `小于 ${numText(max)}`,
    fix,
  });
}

// ---------- extrudeFaces ----------

// 选的面沿各自法线挤出：连在一起的选中面一起挤，只在外圈起侧墙；一个点挨着几块方向不同的选中面时，
// 沿这几个法线的合方向走，走的长度让每块面都正好平移 distance。
export function extrudeFaces<T extends Editable>(obj: T, faces: FaceSelector, distance: number, options?: { readonly as?: Name }): T {
  const ctx = stepContext("extrudeFaces", obj, [faces, distance, options], callerSite());
  assertUsable(obj, ctx.step);
  requireKind(obj, "editable", ctx);
  if (!(typeof distance === "number" && Number.isFinite(distance) && distance !== 0)) {
    throw fail(ctx, {
      code: "GEOM-002",
      problem: "挤出距离不是非 0 的有限数",
      actual: String(distance),
      allowed: "不为 0 的有限数，负数是往里压",
      fix: "检查算出距离的表达式",
    });
  }
  const label = stepLabel(options?.as, "extrude", ctx);
  const mesh = obj.mesh;
  const selected = selectFaces(mesh, faces, ctx);
  const isSel = new Set(selected);
  const P = mesh.positions;
  const normals = new Map<number, Vec3>();
  for (const fi of selected) normals.set(fi, faceNormal(P, mesh.faces[fi]!.verts));

  // 每个选中点挨着的不同法线。
  const vertNormals = new Map<number, Vec3[]>();
  const selHalf = new Set<string>();
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    const n = normals.get(fi)!;
    vs.forEach((v, i) => {
      selHalf.add(`${v}>${vs[(i + 1) % vs.length]}`);
      const list = vertNormals.get(v) ?? [];
      if (!list.some((m) => dot3(m, n) > SAME_NORMAL)) list.push(n);
      vertNormals.set(v, list);
    });
  }
  const verts = [...vertNormals.keys()].sort((a, b) => a - b);
  const offset = new Map<number, Vec3>();
  for (const v of verts) {
    const list = vertNormals.get(v)!;
    let sum: Vec3 = [0, 0, 0];
    for (const n of list) sum = add3(sum, n);
    const dir = normalize3(sum);
    let k = 1;
    for (const n of list) k = Math.min(k, dot3(dir, n));
    if (k < 1e-6) {
      throw fail(ctx, {
        code: "MODEL-001",
        problem: "选的面在同一个点上朝向相反，挤不出去",
        fix: "分两步挤，每步只选朝向相近的面",
      });
    }
    offset.set(v, scale3(dir, 1 / k));
  }

  // 上限：顶盖的边不翻过来；往里压时不压穿物体（不超过物体在这块面背后的厚度）。
  const sign = distance < 0 ? -1 : 1;
  let max = Number.POSITIVE_INFINITY;
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    vs.forEach((a, i) => {
      const b = vs[(i + 1) % vs.length]!;
      max = Math.min(max, edgeBound(P[a]!, P[b]!, offset.get(a)!, offset.get(b)!, sign));
    });
    if (sign < 0) {
      const n = normals.get(fi)!;
      const c = P[vs[0]!]!;
      let depth = 0;
      for (const p of P) depth = Math.max(depth, dot3(sub3(c, p), n));
      max = Math.min(max, depth);
    }
  }
  if (Math.abs(distance) >= max * BOUND_SLACK) tooLarge(ctx, distance < 0 ? "往里压的距离" : "挤出距离", Math.abs(distance), max, distance < 0 ? "压浅一点；要打通用布尔" : "挤短一点");

  const positions: Vec3[] = [...P];
  const dup = new Map<number, number>();
  for (const v of verts) {
    dup.set(v, positions.length);
    positions.push(add3(P[v]!, scale3(offset.get(v)!, distance)));
  }
  const edges = edgeIndex(mesh);
  const attrs = new Map<string, EdgeAttr>();
  const out: FaceInput[] = [];
  mesh.faces.forEach((f, fi) => {
    if (!isSel.has(fi)) {
      out.push(f);
      f.verts.forEach((a, i) => {
        const b = f.verts[(i + 1) % f.verts.length]!;
        const e = inheritEdge(mesh, edges, a, b);
        // 外圈原来的边：另一侧从被选面换成了侧墙，名字、硬度照旧，软硬按新的夹角重新定。
        attrs.set(edgeKey(a, b), selHalf.has(`${b}>${a}`) ? { names: e.names, crease: e.crease } : e);
      });
      return;
    }
    out.push({ verts: f.verts.map((v) => dup.get(v)!), uvs: f.uvs, names: f.names });
    f.verts.forEach((a, i) => {
      const b = f.verts[(i + 1) % f.verts.length]!;
      const inner = selHalf.has(`${b}>${a}`);
      // 两侧都是选中面的边跟着挪，名字不变；外圈新的一圈边挨着被选面，叫被选面的名字。
      attrs.set(edgeKey(dup.get(a)!, dup.get(b)!), inner ? inheritEdge(mesh, edges, a, b) : { names: f.names, crease: 0 });
    });
  });
  const wall = labelNames(obj.name, label);
  for (const fi of selected) {
    const f = mesh.faces[fi]!;
    const n = f.verts.length;
    for (let i = 0; i < n; i++) {
      const a = f.verts[i]!;
      const b = f.verts[(i + 1) % n]!;
      if (selHalf.has(`${b}>${a}`)) continue;
      const ua = f.uvs[i]!;
      const ub = f.uvs[(i + 1) % n]!;
      // 墙从被选面那条 UV 边往被选面那一侧（左手边）铺：墙的点是 a、b、b'、a'，这样从墙的正面看 UV 不镜像，朝里朝外都一样。
      const r = uvOutward(ua, ub);
      const o: Vec2 = [-r[0], -r[1]];
      const ha = length3(sub3(positions[dup.get(a)!]!, P[a]!));
      const hb = length3(sub3(positions[dup.get(b)!]!, P[b]!));
      const uvs: Vec2[] = [ua, ub, [ub[0] + o[0] * hb, ub[1] + o[1] * hb], [ua[0] + o[0] * ha, ua[1] + o[1] * ha]];
      out.push({ verts: [a, b, dup.get(b)!, dup.get(a)!], uvs, names: wall });
      // 墙之间的竖边两侧都是新面，叫标签。
      attrs.set(edgeKey(a, dup.get(a)!), { names: wall, crease: 0 });
      attrs.set(edgeKey(b, dup.get(b)!), { names: wall, crease: 0 });
    }
  }
  const result = finishMesh(positions, out, attrs, isClosedManifold(mesh.faces), ctx);
  const res = editResult(obj, result, "extrudeFaces", ctx);
  consume(obj, opRecord("extrudeFaces", ctx.site), ctx.step);
  return res;
}

// ---------- inset ----------

// 每块选中面各自向内收一圈：每个角沿两条边内法线的角平分线走，走到离两条边都正好 width。
export function inset<T extends Editable>(obj: T, faces: FaceSelector, width: number, options?: { readonly as?: Name }): T {
  const ctx = stepContext("inset", obj, [faces, width, options], callerSite());
  assertUsable(obj, ctx.step);
  requireKind(obj, "editable", ctx);
  requirePositive(width, "内插宽度", ctx);
  const label = stepLabel(options?.as, "inset", ctx);
  const mesh = obj.mesh;
  const selected = new Set(selectFaces(mesh, faces, ctx));
  const P = mesh.positions;

  // 先算每块面每个角的方向和宽度上限。
  const dirs = new Map<number, Vec3[]>();
  let max = Number.POSITIVE_INFINITY;
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    const n = faceNormal(P, vs);
    const k = vs.length;
    const d: Vec3[] = vs.map((v, i) => {
      const prev = P[vs[(i - 1 + k) % k]!]!;
      const cur = P[v]!;
      const next = P[vs[(i + 1) % k]!]!;
      const in1 = normalize3(cross3(n, normalize3(sub3(cur, prev))));
      const in2 = normalize3(cross3(n, normalize3(sub3(next, cur))));
      const bis = normalize3(add3(in1, in2));
      return scale3(bis, 1 / dot3(bis, in1));
    });
    for (let i = 0; i < k; i++) max = Math.min(max, edgeBound(P[vs[i]!]!, P[vs[(i + 1) % k]!]!, d[i]!, d[(i + 1) % k]!, 1));
    dirs.set(fi, d);
  }
  if (width >= max * BOUND_SLACK) tooLarge(ctx, "内插宽度", width, max, "收窄一点");

  const positions: Vec3[] = [...P];
  const edges = edgeIndex(mesh);
  const attrs = new Map<string, EdgeAttr>();
  const ring = labelNames(obj.name, label);
  const out: FaceInput[] = [];
  mesh.faces.forEach((f, fi) => {
    f.verts.forEach((a, i) => {
      const b = f.verts[(i + 1) % f.verts.length]!;
      attrs.set(edgeKey(a, b), inheritEdge(mesh, edges, a, b));
    });
    if (!selected.has(fi)) {
      out.push(f);
      return;
    }
    const k = f.verts.length;
    const uvOf = faceUvMap(P, f.verts, f.uvs);
    const d = dirs.get(fi)!;
    const inner: number[] = [];
    const innerUv: Vec2[] = [];
    for (let i = 0; i < k; i++) {
      const q = add3(P[f.verts[i]!]!, scale3(d[i]!, width));
      inner.push(positions.length);
      innerUv.push(uvOf(q));
      positions.push(q);
    }
    for (let i = 0; i < k; i++) {
      const j = (i + 1) % k;
      out.push({ verts: [f.verts[i]!, f.verts[j]!, inner[j]!, inner[i]!], uvs: [f.uvs[i]!, f.uvs[j]!, innerUv[j]!, innerUv[i]!], names: ring });
      // 斜边两侧都是这一圈，叫标签；内圈的边挨着中间的面，叫被选面的名字。
      attrs.set(edgeKey(f.verts[i]!, inner[i]!), { names: ring, crease: 0 });
      attrs.set(edgeKey(inner[i]!, inner[j]!), { names: f.names, crease: 0 });
    }
    out.push({ verts: inner, uvs: innerUv, names: f.names });
  });
  const result = finishMesh(positions, out, attrs, isClosedManifold(mesh.faces), ctx);
  const res = editResult(obj, result, "inset", ctx);
  consume(obj, opRecord("inset", ctx.site), ctx.step);
  return res;
}

// ---------- loopCut ----------

function notRing(ctx: StepContext, problem: string): never {
  throw fail(ctx, {
    code: "MODEL-002",
    problem: `选的面连不成一圈四边形面带：${problem}`,
    fix: "换一组面：每块都是四边形，每块正好用一对对边和带上的另外两块相连，首尾接成一圈（如方盒、柱子的 side）",
  });
}

// 四边形面带上的「横边」（两块选中面共用的边）：每块面正好一对对边是横边，横边按 count 等分，
// 每块面在等分点之间连出新线，切成 count + 1 块，都留原名；带的两条边界不动。
export function loopCut<T extends Editable>(obj: T, faces: FaceSelector, options?: { readonly count?: number; readonly as?: Name }): T {
  const ctx = stepContext("loopCut", obj, [faces, options], callerSite());
  assertUsable(obj, ctx.step);
  requireKind(obj, "editable", ctx);
  const count = options?.count ?? 1;
  requireCount(count, "加线圈数 count", ctx);
  const label = stepLabel(options?.as, "loop", ctx);
  const mesh: MeshData = obj.mesh;
  const selected = selectFaces(mesh, faces, ctx);
  const isSel = new Set(selected);
  const P = mesh.positions;

  const uses = new Map<string, number>();
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    if (vs.length !== 4) notRing(ctx, `有一块面是 ${vs.length} 边形`);
    vs.forEach((a, i) => {
      const key = edgeKey(a, vs[(i + 1) % 4]!);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    });
  }
  // 每块面的第一条横边是第 0 条还是第 1 条。
  const rot = new Map<number, number>();
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    const shared = [0, 1, 2, 3].filter((i) => uses.get(edgeKey(vs[i]!, vs[(i + 1) % 4]!)) === 2);
    if ([0, 1, 2, 3].some((i) => (uses.get(edgeKey(vs[i]!, vs[(i + 1) % 4]!)) ?? 0) > 2)) notRing(ctx, "有一条边被三块以上的面共用");
    if (shared.length !== 2 || shared[1]! - shared[0]! !== 2) {
      notRing(ctx, shared.length === 2 ? "有一块面和带上相邻的面接在相邻的两条边上（拐弯了）" : `有一块面和带上的其他面共用 ${shared.length} 条边，不是 2 条`);
    }
    rot.set(fi, shared[0]!);
  }

  const positions: Vec3[] = [...P];
  const cuts = new Map<string, number[]>();
  const n1 = count + 1;
  for (const fi of selected) {
    const vs = mesh.faces[fi]!.verts;
    for (const i of [rot.get(fi)!, rot.get(fi)! + 2]) {
      const a = vs[i]!;
      const b = vs[(i + 1) % 4]!;
      const key = edgeKey(a, b);
      if (cuts.has(key)) continue;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const list: number[] = [];
      for (let k = 1; k <= count; k++) {
        list.push(positions.length);
        positions.push(add3(P[lo]!, scale3(sub3(P[hi]!, P[lo]!), k / n1)));
      }
      cuts.set(key, list);
    }
  }
  // 从 a 往 b 走第 k 个等分点（k = 0 是 a，k = count + 1 是 b）。
  const at = (a: number, b: number, k: number): number => {
    if (k === 0) return a;
    if (k === n1) return b;
    const list = cuts.get(edgeKey(a, b))!;
    return a < b ? list[k - 1]! : list[count - k]!;
  };

  const edges = edgeIndex(mesh);
  const attrs = new Map<string, EdgeAttr>();
  const loop = labelNames(obj.name, label);
  const out: FaceInput[] = [];
  mesh.faces.forEach((f, fi) => {
    if (!isSel.has(fi)) {
      out.push(f);
      f.verts.forEach((a, i) => {
        const b = f.verts[(i + 1) % f.verts.length]!;
        attrs.set(edgeKey(a, b), inheritEdge(mesh, edges, a, b));
      });
      return;
    }
    const r = rot.get(fi)!;
    const q = [0, 1, 2, 3].map((i) => f.verts[(i + r) % 4]!);
    const u = [0, 1, 2, 3].map((i) => f.uvs[(i + r) % 4]!);
    const rail1 = (k: number): Vec2 => [lerp(u[0]![0], u[1]![0], k / n1), lerp(u[0]![1], u[1]![1], k / n1)];
    const rail2 = (k: number): Vec2 => [lerp(u[3]![0], u[2]![0], k / n1), lerp(u[3]![1], u[2]![1], k / n1)];
    // 带的两条边界不动。
    attrs.set(edgeKey(q[1]!, q[2]!), inheritEdge(mesh, edges, q[1]!, q[2]!));
    attrs.set(edgeKey(q[3]!, q[0]!), inheritEdge(mesh, edges, q[3]!, q[0]!));
    const railAttr1 = inheritEdge(mesh, edges, q[0]!, q[1]!);
    const railAttr2 = inheritEdge(mesh, edges, q[2]!, q[3]!);
    for (let k = 0; k < n1; k++) {
      const a = at(q[0]!, q[1]!, k);
      const b = at(q[0]!, q[1]!, k + 1);
      const c = at(q[3]!, q[2]!, k + 1);
      const d = at(q[3]!, q[2]!, k);
      out.push({ verts: [a, b, c, d], uvs: [rail1(k), rail1(k + 1), rail2(k + 1), rail2(k)], names: f.names });
      // 横边切开的每一段名字照旧；新线叫标签。
      attrs.set(edgeKey(a, b), railAttr1);
      attrs.set(edgeKey(d, c), railAttr2);
      if (k > 0) attrs.set(edgeKey(a, d), { names: loop, crease: 0 });
    }
  });
  const result = finishMesh(positions, out, attrs, isClosedManifold(mesh.faces), ctx);
  const res = editResult(obj, result, "loopCut", ctx);
  consume(obj, opRecord("loopCut", ctx.site), ctx.step);
  return res;
}
