// 出自 LGAsset plugin/framework/geom/solid.ts（feat/lga-v6 e1e41bd）
// 造形：extrude、box、cylinder、revolve、loft、sweep，以及 geom 里共用的 Solid 构造。
// 起名照 sand3d 的做法（阅读报告 3.1）：每个面带普通名和带物体名的写法；挨着盖子的边叫盖子的名字，
// 两面墙之间的尖角边叫这个操作自己的种类（挤出 side、旋转 rim、放样和扫掠 seam），同一张光滑曲面里的边不起名、是软边。
// 网格的点、面顺序由构造顺序决定（固定），边表由 core/mesh.ts 的 makeMesh 排好。

import type { MeshData, Name, ObjectName, OpName, Path, Profile, SegmentsOption, Solid, SourceSite, Station, Vec2, Vec3 } from "../types.js";
import { ModelingError } from "../core/error.js";
import { callerSite, declareObjectName, newObjectBase, opRecord } from "../core/life.js";
import { makeMesh, qualifyName } from "../core/mesh.js";
import type { EdgeInput } from "../core/mesh.js";
import { add3, atan2, cos, cosDeg, cross3, dot3, length3, normalize3, PI, radToDeg, scale3, sin, sinDeg, sqrt, sub3 } from "../core/math.js";
import { circleSegments } from "../core/scope.js";
import {
  arcPoint, arcSteps, assertCount, assertFinite, assertPositive, geomError, pathGeometry, rect, circle, sampleProfile,
  validateProfile, type Loop,
} from "./profile.js";

// 同一个 Solid 里各块 UV 之间的间隔（米）。起步值 0：各块边挨边、不重叠；要不要留边等装配排 UV 时定。
export const UV_ISLAND_GAP = 0;

// ===================== 共用的 Solid 构造 =====================

// 「造出它的那个造形操作」：at、copy、mirror 不改它，布尔检查工具是不是简单形体、目标是不是细分结果时用。
// 不进 Solid 的字段（契约里没有），用对象作键的弱表记，不留跨生成的状态。
const shapeOrigins = new WeakMap<object, OpName>();

export function shapeOriginOf(obj: { readonly createdBy: { readonly op: OpName } }): OpName {
  return shapeOrigins.get(obj) ?? obj.createdBy.op;
}

export function setShapeOrigin(obj: object, op: OpName): void {
  shapeOrigins.set(obj, op);
}

// 一个新 Solid：名字由调用方先起好，摆放是单位框，声明为空。
export function newSolid(name: ObjectName, mesh: MeshData, op: OpName, site: SourceSite | null): Solid {
  const solid: Solid = { kind: "solid", ...newObjectBase(name, opRecord(op, site)), mesh, uvKey: name };
  return Object.freeze(solid);
}

// ===================== 网格构造器 =====================

interface BuilderFace {
  readonly verts: readonly number[];
  readonly uvs: readonly Vec2[];
  readonly name: Name;
  readonly cap: boolean;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

// 造形操作共用的构造器：加点、加面，最后按规矩给边起名、查封闭和朝向。
class MeshBuilder {
  readonly positions: Vec3[] = [];
  readonly faces: BuilderFace[] = [];
  // 两面墙之间要起名（并且是硬边）的边。
  private readonly creases = new Set<string>();
  // 两面墙之间只是硬边、不起名的边（扫掠的斜接处）。
  private readonly hards = new Set<string>();

  vertex(p: Vec3): number {
    this.positions.push([p[0] === 0 ? 0 : p[0], p[1] === 0 ? 0 : p[1], p[2] === 0 ? 0 : p[2]]);
    return this.positions.length - 1;
  }

  crease(a: number, b: number): void {
    this.creases.add(edgeKey(a, b));
  }

  hard(a: number, b: number): void {
    this.hards.add(edgeKey(a, b));
  }

  // 加一个面；四个点不共面时拆成两个三角形（名字相同，中间的边是软边）。
  face(verts: readonly number[], uvs: readonly Vec2[], name: Name, cap = false): void {
    if (verts.length === 4 && !this.planar(verts)) {
      this.faces.push({ verts: [verts[0]!, verts[1]!, verts[2]!], uvs: [uvs[0]!, uvs[1]!, uvs[2]!], name, cap });
      this.faces.push({ verts: [verts[0]!, verts[2]!, verts[3]!], uvs: [uvs[0]!, uvs[2]!, uvs[3]!], name, cap });
      return;
    }
    this.faces.push({ verts: [...verts], uvs: [...uvs], name, cap });
  }

  private planar(verts: readonly number[]): boolean {
    const p = verts.map((v) => this.positions[v]!);
    const n = cross3(sub3(p[2]!, p[0]!), sub3(p[3]!, p[1]!));
    const len = length3(n);
    if (!(len > 0)) return true;
    const unit = scale3(n, 1 / len);
    let size = 0;
    for (const q of p) size = Math.max(size, length3(sub3(q, p[0]!)));
    for (const q of p) if (Math.abs(dot3(sub3(q, p[0]!), unit)) > 1e-12 * Math.max(1, size)) return false;
    return true;
  }

  // 收尾：边名（挨着盖子的叫盖子的名字；两面墙之间的尖角叫 wallEdge；别的不起名），每个名字加带物体名的写法；
  // 查每条边正好两个面（否则是内核算错，CORE-001），查体积为正（否则抛 badVolume）。
  finish(objName: ObjectName, wallEdge: Name, badVolume: () => ModelingError): MeshData {
    const byEdge = new Map<string, number[]>();
    this.faces.forEach((f, i) => {
      for (let k = 0; k < f.verts.length; k++) {
        const key = edgeKey(f.verts[k]!, f.verts[(k + 1) % f.verts.length]!);
        const list = byEdge.get(key);
        if (list === undefined) byEdge.set(key, [i]);
        else list.push(i);
      }
    });
    const edges: EdgeInput[] = [];
    for (const [key, list] of byEdge) {
      if (list.length !== 2) {
        throw new ModelingError({ code: "CORE-001", object: objName, problem: `网格数据不合法：造形结果的边 ${key} 挨着 ${list.length} 个面（应为 2）`, fix: "这是内核的 bug：带着报错、物体名和这一步上报；先检查这一步的尺寸是不是退化" });
      }
      const [a, b] = key.split(":").map(Number) as [number, number];
      const f1 = this.faces[list[0]!]!;
      const f2 = this.faces[list[1]!]!;
      const plain: Name[] = [];
      if (f1.cap) plain.push(f1.name);
      if (f2.cap && f2.name !== f1.name) plain.push(f2.name);
      if (plain.length === 0 && this.creases.has(key)) plain.push(wallEdge);
      if (plain.length > 0) {
        edges.push({ a, b, names: [...plain, ...plain.map((n) => qualifyName(objName, n))], hard: true });
      } else if (this.hards.has(key)) {
        edges.push({ a, b, hard: true });
      }
    }
    const mesh = makeMesh({
      positions: this.positions,
      faces: this.faces.map((f) => ({ verts: f.verts, uvs: f.uvs, names: [f.name, qualifyName(objName, f.name)] })),
      edges,
    });
    if (!(signedVolume(mesh) > 0)) throw badVolume();
    return mesh;
  }
}

// 有向体积（面朝外时为正）。
export function signedVolume(mesh: MeshData): number {
  let v = 0;
  for (const f of mesh.faces) {
    const p0 = mesh.positions[f.verts[0]!]!;
    for (let i = 1; i + 1 < f.verts.length; i++) {
      v += dot3(p0, cross3(mesh.positions[f.verts[i]!]!, mesh.positions[f.verts[i + 1]!]!)) / 6;
    }
  }
  return v;
}

function bugVolume(objName: ObjectName): () => ModelingError {
  return () => new ModelingError({ code: "CORE-001", object: objName, problem: "网格数据不合法：造形结果的体积不是正的（面朝里）", fix: "这是内核的 bug：带着报错、物体名和这一步上报" });
}

// 点列的累计周长：s[i] 是第 i 个点到起点的弧长，s[n] 是一整圈。
function perimeter(pts: readonly Vec2[]): number[] {
  const s = [0];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const du = q[0] - p[0];
    const dv = q[1] - p[1];
    s.push(s[i]! + sqrt(du * du + dv * dv));
  }
  return s;
}

function bounds2(pts: readonly Vec2[]): { minU: number; maxU: number; minV: number; maxV: number } {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of pts) {
    minU = Math.min(minU, p[0]);
    maxU = Math.max(maxU, p[0]);
    minV = Math.min(minV, p[1]);
    maxV = Math.max(maxV, p[1]);
  }
  return { minU, maxU, minV, maxV };
}

// 两头的盖子：from 在 loop 原顺序（法线朝「往回」的方向），to 反过来。UV 摆在墙的 UV 上方，并排。
function addCaps(b: MeshBuilder, loop: Loop, first: readonly number[], last: readonly number[], names: readonly [Name, Name], stripTop: number): void {
  const bb = bounds2(loop.pts);
  const w = bb.maxU - bb.minU;
  const y0 = stripTop + UV_ISLAND_GAP;
  const n = loop.pts.length;
  b.face(first, loop.pts.map((p) => [p[0] - bb.minU, y0 + p[1] - bb.minV] as const), names[0], true);
  const rev: number[] = [];
  const revUv: Vec2[] = [];
  for (let i = n - 1; i >= 0; i--) {
    rev.push(last[i]!);
    revUv.push([w + UV_ISLAND_GAP + loop.pts[i]![0] - bb.minU, y0 + bb.maxV - loop.pts[i]![1]]);
  }
  b.face(rev, revUv, names[1], true);
}

// 一圈截面沿「层」连成墙：rings[k][i] 是第 k 层第 i 个点；s 是截面周长参数（米），heights[k] 是第 k 层的 UV 高度。
function addWalls(b: MeshBuilder, rings: readonly (readonly number[])[], s: readonly number[], heights: readonly number[]): void {
  const n = rings[0]!.length;
  const total = s[n]!;
  for (let k = 0; k + 1 < rings.length; k++) {
    const lo = rings[k]!;
    const hi = rings[k + 1]!;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      b.face(
        [lo[i]!, hi[i]!, hi[j]!, lo[j]!],
        [[total - s[i]!, heights[k]!], [total - s[i]!, heights[k + 1]!], [total - s[i + 1]!, heights[k + 1]!], [total - s[i + 1]!, heights[k]!]],
        "side",
      );
    }
  }
}

// ===================== extrude、box、cylinder =====================

function segmentsOf(options: SegmentsOption | undefined): number | undefined {
  return options?.segments;
}

// 物体名起好、在生成范围里；segments 写了就先查合法（GEOM-002），没写取默认的段数。
function begin(op: OpName, name: ObjectName, options: SegmentsOption | undefined): { site: SourceSite | null; step: string; n: number } {
  const site = callerSite();
  const step = `${op}(${typeof name === "string" ? name : String(name)})`;
  const n = circleSegments(segmentsOf(options));
  declareObjectName(name, site, step);
  return { site, step, n };
}

function extrudeMesh(name: ObjectName, loop: Loop, h: number): MeshData {
  const b = new MeshBuilder();
  const bottom = loop.pts.map((p) => b.vertex([p[0], 0, p[1]]));
  const top = loop.pts.map((p) => b.vertex([p[0], h, p[1]]));
  const s = perimeter(loop.pts);
  addWalls(b, [bottom, top], s, [0, h]);
  loop.sharp.forEach((sharp, i) => {
    if (sharp) b.crease(bottom[i]!, top[i]!);
  });
  addCaps(b, loop, bottom, top, ["bottom", "top"], h);
  return b.finish(name, "side", bugVolume(name));
}

export function extrude(name: ObjectName, profile: Profile, h: number, options?: SegmentsOption): Solid {
  return extrudeAs("extrude", name, profile, h, options);
}

function extrudeAs(op: OpName, name: ObjectName, profile: Profile, h: number, options?: SegmentsOption): Solid {
  const { site, step, n } = begin(op, name, options);
  validateProfile(profile, step);
  assertPositive(h, "挤出高度 h", step);
  const loop = sampleProfile(profile, n, step);
  return newSolid(name, extrudeMesh(name, loop, h), op, site);
}

export function box(name: ObjectName, w: number, h: number, d: number): Solid {
  const step = `box(${String(name)})`;
  assertPositive(w, "宽 w", step);
  assertPositive(d, "深 d", step);
  return extrudeAs("box", name, rect(w, d), h);
}

export function cylinder(name: ObjectName, d: number, h: number, options?: SegmentsOption): Solid {
  assertPositive(d, "直径 d", `cylinder(${String(name)})`);
  return extrudeAs("cylinder", name, circle(d), h, options);
}

// ===================== revolve =====================

export function revolve(name: ObjectName, profile: Profile, options?: { readonly angle?: number } & SegmentsOption): Solid {
  const { site, step, n } = begin("revolve", name, options);
  validateProfile(profile, step);
  const angle = options?.angle ?? 360;
  if (typeof angle !== "number" || !Number.isFinite(angle) || !(angle > 0) || angle > 360) {
    throw geomError("GEOM-002", step, "旋转角度不在 0 到 360 度之间", "angle 写大于 0、不超过 360 的度数", { actual: String(angle), allowed: "(0, 360]" });
  }
  const loop = sampleProfile(profile, n, step);
  loop.pts.forEach((p, i) => {
    if (p[0] < 0) {
      throw geomError("GEOM-001", step, `轮廓第 ${i + 1} 个点在轴的另一边（u 是半径，不能为负）`, "旋转的轮廓 u 从 0 起往正的方向画；圆心在原点的 circle、rect 会跨过轴，改用 poly", { actual: p[0] });
    }
  });
  const full = angle === 360;
  const steps = arcSteps(n, angle);
  const ringCount = full ? steps : steps + 1;
  const b = new MeshBuilder();
  const rmax = Math.max(...loop.pts.map((p) => p[0]));
  const thetas: number[] = [];
  for (let k = 0; k <= steps; k++) thetas.push((angle * k) / steps);
  // 每个轮廓点一圈点；在轴上的点只有一个。
  const ids: number[][] = loop.pts.map((p) => {
    if (p[0] === 0) {
      const id = b.vertex([0, p[1], 0]);
      return new Array<number>(ringCount).fill(id);
    }
    const ring: number[] = [];
    for (let k = 0; k < ringCount; k++) ring.push(b.vertex([p[0] * cosDeg(thetas[k]!), p[1], -p[0] * sinDeg(thetas[k]!)]));
    return ring;
  });
  const at = (i: number, k: number): number => ids[i]![full ? k % steps : k]!;
  const s = perimeter(loop.pts);
  const u = thetas.map((t) => (t * PI * rmax) / 180);
  const m = loop.pts.length;
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const ri = loop.pts[i]![0];
    const rj = loop.pts[j]![0];
    if (ri === 0 && rj === 0) continue; // 落在轴上的一段转不出面
    for (let k = 0; k < steps; k++) {
      const mid = (u[k]! + u[k + 1]!) / 2;
      if (ri === 0) {
        b.face([at(i, k), at(j, k + 1), at(j, k)], [[mid, s[i]!], [u[k + 1]!, s[i + 1]!], [u[k]!, s[i + 1]!]], "side");
      } else if (rj === 0) {
        b.face([at(i, k), at(i, k + 1), at(j, k)], [[u[k]!, s[i]!], [u[k + 1]!, s[i]!], [mid, s[i + 1]!]], "side");
      } else {
        b.face([at(i, k), at(i, k + 1), at(j, k + 1), at(j, k)], [[u[k]!, s[i]!], [u[k + 1]!, s[i]!], [u[k + 1]!, s[i + 1]!], [u[k]!, s[i + 1]!]], "side");
      }
    }
  }
  loop.sharp.forEach((sharp, i) => {
    if (!sharp || loop.pts[i]![0] === 0) return;
    for (let k = 0; k < steps; k++) b.crease(at(i, k), at(i, k + 1));
  });
  if (!full) {
    // 起始面在 θ=0（法线 +Z），结束面在 θ=angle；UV 摆在墙的上方。
    const bb = bounds2(loop.pts);
    const y0 = s[m]! + UV_ISLAND_GAP;
    const w = bb.maxU - bb.minU;
    b.face(loop.pts.map((_, i) => at(i, 0)), loop.pts.map((p) => [p[0] - bb.minU, y0 + p[1] - bb.minV] as const), "start", true);
    const rev: number[] = [];
    const revUv: Vec2[] = [];
    for (let i = m - 1; i >= 0; i--) {
      rev.push(at(i, steps));
      revUv.push([w + UV_ISLAND_GAP + bb.maxU - loop.pts[i]![0], y0 + loop.pts[i]![1] - bb.minV]);
    }
    b.face(rev, revUv, "end", true);
  }
  const mesh = b.finish(name, "rim", () => geomError("GEOM-001", step, "轮廓转出来的形体体积不是正的", "检查轮廓"));
  return newSolid(name, mesh, "revolve", site);
}

// ===================== dome =====================

// 圆顶：底面是直径 d 的圆（Y=0），上面是高 h 的球冠，顶点在 (0, h, 0)。球的半径 R = (r² + h²) ÷ 2h，球心在 (0, h − R, 0)；
// 球冠从底圈到顶点占球心角 α（tan α = r ÷ (R − h)，h ≤ r 时 α ≤ 90°）。做法照 revolve：轮廓是一条圆弧（从底圈往上 rings 段），
// 每个轮廓点转一整圈 n 段，顶点只有一个点。rings 不写按圆弧占一整圈的比例取。
// 面：底面 bottom、球冠 side；挨着底面的一圈边叫 bottom（硬边），球冠上的边不起名、是软边。底圈、顶点的坐标照尺寸精确写，中间各圈按角度算。
export function dome(name: ObjectName, d: number, h: number, options?: { readonly segments?: number; readonly rings?: number }): Solid {
  const label = `dome(${typeof name === "string" ? name : String(name)})`;
  assertPositive(d, "直径 d", label);
  assertPositive(h, "高 h", label);
  const r = d / 2;
  if (h > r) {
    throw geomError("GEOM-002", label, "圆顶的高大于底面半径（球冠超过半球，侧面会鼓出底圈）", "高写成不超过直径的一半；更高、更尖的形体用 revolve", { actual: h, allowed: `不超过 ${r}` });
  }
  if (options?.rings !== undefined) assertCount(options.rings, "圈数 rings", label);
  const { site, step, n } = begin("dome", name, options);
  const R = (r * r + h * h) / (2 * h);
  const alpha = atan2(r, R - h);
  const rings = options?.rings ?? arcSteps(n, radToDeg(alpha));
  // 轮廓点从底圈（k = 0）到顶点（k = rings），u 是半径、v 是高。
  const pts: Vec2[] = [];
  for (let k = 0; k <= rings; k++) {
    if (k === 0) pts.push([r, 0]);
    else if (k === rings) pts.push([0, h]);
    else {
      const theta = (alpha * (rings - k)) / rings;
      pts.push([R * sin(theta), h - R + R * cos(theta)]);
    }
  }
  const b = new MeshBuilder();
  const phis: number[] = [];
  for (let j = 0; j < n; j++) phis.push((360 * j) / n);
  const apex = b.vertex([0, h, 0]);
  const ids: number[][] = pts.map((p, k) => (k === rings ? new Array<number>(n).fill(apex) : phis.map((phi) => b.vertex([p[0] * cosDeg(phi), p[1], -p[0] * sinDeg(phi)]))));
  const s = [0];
  for (let k = 0; k < rings; k++) {
    const du = pts[k + 1]![0] - pts[k]![0];
    const dv = pts[k + 1]![1] - pts[k]![1];
    s.push(s[k]! + sqrt(du * du + dv * dv));
  }
  const u = [...phis, 360].map((phi) => (phi * PI * r) / 180);
  for (let k = 0; k < rings; k++) {
    for (let j = 0; j < n; j++) {
      const jn = (j + 1) % n;
      if (k + 1 === rings) {
        const mid = (u[j]! + u[j + 1]!) / 2;
        b.face([ids[k]![j]!, ids[k]![jn]!, apex], [[u[j]!, s[k]!], [u[j + 1]!, s[k]!], [mid, s[k + 1]!]], "side");
      } else {
        b.face([ids[k]![j]!, ids[k]![jn]!, ids[k + 1]![jn]!, ids[k + 1]![j]!], [[u[j]!, s[k]!], [u[j + 1]!, s[k]!], [u[j + 1]!, s[k + 1]!], [u[j]!, s[k + 1]!]], "side");
      }
    }
  }
  // 底面朝 -Y：在 (x, z) 平面里逆时针排（φ 从大到小），UV 照 extrude 的底面，摆在球冠 UV 的上方。
  const rim = ids[0]!;
  const bottom = [rim[0]!, ...rim.slice(1).reverse()];
  const y0 = s[rings]! + UV_ISLAND_GAP;
  b.face(bottom, bottom.map((v) => [b.positions[v]![0] + r, y0 + b.positions[v]![2] + r] as const), "bottom", true);
  const mesh = b.finish(name, "rim", bugVolume(name));
  return newSolid(name, mesh, "dome", site);
}

// ===================== loft =====================

// 把一圈点转到从「中心沿 +u 的射线和轮廓的交点」起；交点不在已有点上就插一个（光滑点）。
function startAtPlusU(loop: Loop, step: string): Loop {
  const bb = bounds2(loop.pts);
  const cu = (bb.minU + bb.maxU) / 2;
  const cv = (bb.minV + bb.maxV) / 2;
  const n = loop.pts.length;
  let best: { u: number; i: number; t: number } | null = null;
  for (let i = 0; i < n; i++) {
    const p = loop.pts[i]!;
    const q = loop.pts[(i + 1) % n]!;
    const dp = p[1] - cv;
    const dq = q[1] - cv;
    if (dp === dq) continue;
    if ((dp > 0 && dq > 0) || (dp < 0 && dq < 0)) continue;
    const t = dp / (dp - dq);
    if (t >= 1) continue; // 交点在下一个点上，由下一段算
    const u = p[0] + (q[0] - p[0]) * t;
    if (u <= cu) continue;
    if (best === null || u > best.u) best = { u, i, t };
  }
  if (best === null) throw geomError("GEOM-001", step, "放样的截面找不到 +u 方向的起点", "截面要围住自己的中心");
  const pts: Vec2[] = [];
  const sharp: boolean[] = [];
  const startIndex = best.t === 0 ? best.i : best.i + 1;
  if (best.t !== 0) {
    pts.push([best.u, cv]);
    sharp.push(false);
  }
  for (let k = 0; k < n; k++) {
    const idx = (startIndex + k) % n;
    pts.push(loop.pts[idx]!);
    sharp.push(loop.sharp[idx]!);
  }
  return { pts, sharp };
}

// 按归一化周长参数 t（0 到 1）在一圈点上取点。
function sampleAt(pts: readonly Vec2[], s: readonly number[], t: number): Vec2 {
  const n = pts.length;
  const target = t * s[n]!;
  for (let i = 0; i < n; i++) {
    if (target <= s[i + 1]! || i === n - 1) {
      const len = s[i + 1]! - s[i]!;
      const f = len > 0 ? (target - s[i]!) / len : 0;
      const p = pts[i]!;
      const q = pts[(i + 1) % n]!;
      return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    }
  }
  return pts[0]!;
}

// 把几圈点对齐成同样的点数：同一种轮廓、点数相同时按下标对上；否则都从 +u 起，按周长参数取并集。
function alignLoops(profiles: readonly Profile[], loops: readonly Loop[], step: string): { rings: Vec2[][]; sharp: boolean[] } {
  const n0 = loops[0]!.pts.length;
  if (loops.every((l, k) => l.pts.length === n0 && profiles[k]!.kind === profiles[0]!.kind)) {
    return { rings: loops.map((l) => [...l.pts]), sharp: loops[0]!.sharp.map((_, i) => loops.some((l) => l.sharp[i]!)) };
  }
  const started = loops.map((l) => startAtPlusU(l, step));
  const params: { t: number; sharp: boolean }[] = [];
  const perims = started.map((l) => perimeter(l.pts));
  started.forEach((l, k) => {
    const s = perims[k]!;
    l.pts.forEach((_, i) => params.push({ t: s[i]! / s[l.pts.length]!, sharp: l.sharp[i]! }));
  });
  params.sort((a, b) => a.t - b.t);
  const merged: { t: number; sharp: boolean }[] = [];
  for (const p of params) {
    const last = merged[merged.length - 1];
    if (last !== undefined && p.t - last.t <= 1e-9) last.sharp = last.sharp || p.sharp;
    else merged.push({ ...p });
  }
  return {
    rings: started.map((l, k) => merged.map((p) => sampleAt(l.pts, perims[k]!, p.t))),
    sharp: merged.map((p) => p.sharp),
  };
}

export function loft(name: ObjectName, stations: readonly Station[], options?: SegmentsOption): Solid {
  const { site, step, n } = begin("loft", name, options);
  if (!Array.isArray(stations) || stations.length < 2) {
    throw geomError("GEOM-003", step, "放样少于两个截面", "至少写两个 station", { actual: Array.isArray(stations) ? stations.length : String(stations) });
  }
  stations.forEach((st, k) => {
    assertFinite(st.y, `第 ${k + 1} 个截面的高度`, step);
    validateProfile(st.profile, step);
    if (k > 0 && !(st.y > stations[k - 1]!.y)) {
      throw geomError("GEOM-003", step, `第 ${k + 1} 个截面的高度没有比上一个高`, "截面按高度从低到高写，高度不能相同", { actual: st.y });
    }
  });
  const profiles = stations.map((st) => st.profile);
  const loops = profiles.map((p) => sampleProfile(p, n, step));
  const { rings, sharp } = alignLoops(profiles, loops, step);
  const b = new MeshBuilder();
  const ids = rings.map((ring, k) => ring.map((p) => b.vertex([p[0], stations[k]!.y, p[1]])));
  const s = perimeter(rings[0]!).map((v) => v);
  const heights = stations.map((st) => st.y - stations[0]!.y);
  addWalls(b, ids, s, heights);
  sharp.forEach((sh, i) => {
    if (!sh) return;
    for (let k = 0; k + 1 < ids.length; k++) b.crease(ids[k]![i]!, ids[k + 1]![i]!);
  });
  const capLoop0: Loop = { pts: rings[0]!, sharp };
  const capLoopN: Loop = { pts: rings[rings.length - 1]!, sharp };
  addEndCaps(b, capLoop0, capLoopN, ids[0]!, ids[ids.length - 1]!, heights[heights.length - 1]!);
  const mesh = b.finish(name, "seam", () => geomError("GEOM-003", step, "放样出来的形体体积不是正的（截面交叉了）", "检查截面"));
  return newSolid(name, mesh, "loft", site);
}

// 放样、扫掠两头的面：开头那圈原顺序，结尾那圈反过来；两圈形状可以不同，UV 各按自己的包围盒。
function addEndCaps(b: MeshBuilder, first: Loop, last: Loop, firstIds: readonly number[], lastIds: readonly number[], stripTop: number): void {
  const b0 = bounds2(first.pts);
  const y0 = stripTop + UV_ISLAND_GAP;
  b.face(firstIds, first.pts.map((p) => [p[0] - b0.minU, y0 + p[1] - b0.minV] as const), "start", true);
  const b1 = bounds2(last.pts);
  const x1 = b0.maxU - b0.minU + UV_ISLAND_GAP;
  const rev: number[] = [];
  const revUv: Vec2[] = [];
  for (let i = last.pts.length - 1; i >= 0; i--) {
    rev.push(lastIds[i]!);
    revUv.push([x1 + last.pts[i]![0] - b1.minU, y0 + b1.maxV - last.pts[i]![1]]);
  }
  b.face(rev, revUv, "end", true);
}

// ===================== sweep =====================

// 把 v 从方向 t1 转到 t2（绕 t1×t2 转最小的角度），扫掠时截面的框跟着路径走、不自己拧（rotation-minimizing）。
function transport(v: Vec3, t1: Vec3, t2: Vec3): Vec3 {
  const axis = cross3(t1, t2);
  const s = length3(axis);
  const c = dot3(t1, t2);
  if (s <= 1e-15) return v;
  const k = scale3(axis, 1 / s);
  return add3(add3(scale3(v, c), scale3(cross3(k, v), s)), scale3(k, dot3(k, v) * (1 - c)));
}

interface SweepStation {
  readonly p: Vec3;
  readonly tIn: Vec3;
  readonly tOut: Vec3;
  readonly miter: boolean;
}

// 路径上放截面的位置：起点、每段的终点、倒圆上的采样点、尖角（斜接）、终点。
function sweepStations(path: Path, n: number, step: string): SweepStation[] {
  const pieces = pathGeometry(path, step);
  const out: SweepStation[] = [];
  const push = (st: SweepStation): void => {
    const last = out[out.length - 1];
    if (last !== undefined && length3(sub3(last.p, st.p)) <= 1e-12 * Math.max(1, length3(st.p))) return;
    out.push(st);
  };
  for (const piece of pieces) {
    if (piece.kind === "seg") {
      push({ p: piece.a, tIn: piece.dir, tOut: piece.dir, miter: false });
      push({ p: piece.b, tIn: piece.dir, tOut: piece.dir, miter: false });
    } else if (piece.kind === "arc") {
      const k = arcSteps(n, piece.thetaDeg);
      for (let j = 0; j <= k; j++) {
        const { p, t } = arcPoint(piece, (piece.thetaDeg * j) / k);
        push({ p, tIn: t, tOut: t, miter: false });
      }
    } else {
      const last = out[out.length - 1]!;
      out[out.length - 1] = { p: last.p, tIn: piece.dIn, tOut: piece.dOut, miter: true };
    }
  }
  return out;
}

export function sweep(name: ObjectName, profile: Profile, path: Path, options?: SegmentsOption): Solid {
  const { site, step, n } = begin("sweep", name, options);
  validateProfile(profile, step);
  const loop = sampleProfile(profile, n, step);
  const stations = sweepStations(path, n, step);
  if (stations.length < 2) throw geomError("GEOM-003", step, "扫掠的路径太短", "加长路径");
  // 起始框：路径沿 +Y 时 u 落 X、v 落 Z，和挤出一样；t = V × U。
  const t0 = stations[0]!.tIn;
  const zc = cross3(t0, [0, 0, 1]);
  let U: Vec3 = length3(zc) > 1e-9 ? normalize3(zc) : [1, 0, 0];
  let V: Vec3 = cross3(U, t0);
  let prevT = t0;
  const b = new MeshBuilder();
  const ids: number[][] = [];
  const along: number[] = [0];
  stations.forEach((st, k) => {
    U = transport(U, prevT, st.tIn);
    V = transport(V, prevT, st.tIn);
    const ring: number[] = [];
    const m = st.miter ? normalize3(add3(st.tIn, st.tOut)) : null;
    for (const p of loop.pts) {
      const o = add3(scale3(U, p[0]), scale3(V, p[1]));
      const shift = m === null ? 0 : -dot3(o, m) / dot3(st.tIn, m);
      ring.push(b.vertex(add3(add3(st.p, o), scale3(st.tIn, shift))));
    }
    ids.push(ring);
    if (k > 0) along.push(along[k - 1]! + length3(sub3(st.p, stations[k - 1]!.p)));
    if (st.miter) {
      for (let i = 0; i < ring.length; i++) b.hard(ring[i]!, ring[(i + 1) % ring.length]!);
      U = transport(U, st.tIn, st.tOut);
      V = transport(V, st.tIn, st.tOut);
    }
    prevT = st.tOut;
  });
  const s = perimeter(loop.pts);
  addWalls(b, ids, s, along);
  loop.sharp.forEach((sh, i) => {
    if (!sh) return;
    for (let k = 0; k + 1 < ids.length; k++) b.crease(ids[k]![i]!, ids[k + 1]![i]!);
  });
  addEndCaps(b, loop, loop, ids[0]!, ids[ids.length - 1]!, along[along.length - 1]!);
  const mesh = b.finish(name, "seam", () => geomError("GEOM-003", step, "扫掠出来的形体体积不是正的（路径自相交或拐得太急）", "改路径：加大倒圆、减小截面"));
  return newSolid(name, mesh, "sweep", site);
}
