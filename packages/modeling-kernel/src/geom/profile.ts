// 出自 LGAsset plugin/framework/geom/profile.ts（feat/lga-v6 e1e41bd）
// 轮廓和路径：构造值、校验、按分段数采样成点列。
// 轮廓只记构造那一步（types.ts Profile），采样到造形时才做；圆、圆角、倒圆的段数由造形操作给。
// 倒圆的做法搬自旧代码 legacy/src/code/sketch2d.ts 的 filletCorners2D，改成：放不下就报错（不偷偷缩小半径），
// 三角函数换成 core/math.ts 的确定性实现。

import type { ModelingErrorCode, Path, Profile, Station, Vec2, Vec3 } from "../types.js";
import { ModelingError } from "../core/error.js";
import { atan2, cosDeg, cross3, dot3, length3, normalize3, PI, scale3, sinDeg, sqrt, sub3, add3 } from "../core/math.js";

// ===================== 报错 =====================

export function geomError(code: ModelingErrorCode, step: string, problem: string, fix: string, extra: { actual?: string | number; allowed?: string } = {}): ModelingError {
  return new ModelingError({ code, step, problem, fix, ...extra });
}

// 尺寸、个数必须是正的有限数，否则 GEOM-002。
export function assertPositive(v: number, what: string, step: string): void {
  if (typeof v !== "number" || !Number.isFinite(v) || !(v > 0)) {
    throw geomError("GEOM-002", step, `${what}不是正的有限数`, "检查算出这个值的表达式", { actual: String(v), allowed: "大于 0 的有限数" });
  }
}

// 允许为 0 的尺寸（圆角半径、倒圆半径）。
export function assertNonNegative(v: number, what: string, step: string): void {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw geomError("GEOM-002", step, `${what}不是非负的有限数`, "检查算出这个值的表达式；不要圆角就不写", { actual: String(v), allowed: "大于等于 0 的有限数" });
  }
}

export function assertFinite(v: number, what: string, step: string): void {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw geomError("GEOM-002", step, `${what}不是有限数`, "检查算出这个值的表达式", { actual: String(v) });
  }
}

// 正整数个数。
export function assertCount(v: number, what: string, step: string): void {
  if (!Number.isInteger(v) || v < 1) {
    throw geomError("GEOM-002", step, `${what}不是正整数`, "检查算出这个值的表达式", { actual: String(v), allowed: "1、2、3……" });
  }
}

// ===================== 二维小工具 =====================

export function cross2(o: Vec2, a: Vec2, b: Vec2): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

export function signedArea2(pts: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function dist2(a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return sqrt(dx * dx + dy * dy);
}

// p 在线段 ab 上（已知三点共线）。
function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}

// 两条线段有没有公共点（含端点相碰、共线重叠）。
export function segmentsTouch(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o1 = cross2(a, b, c);
  const o2 = cross2(a, b, d);
  const o3 = cross2(c, d, a);
  const o4 = cross2(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  if (o1 === 0 && onSegment(a, b, c)) return true;
  if (o2 === 0 && onSegment(a, b, d)) return true;
  if (o3 === 0 && onSegment(c, d, a)) return true;
  if (o4 === 0 && onSegment(c, d, b)) return true;
  return false;
}

// ===================== 轮廓的构造和校验 =====================

// 轮廓采样后的点列：逆时针（u 向右、v 向上看），首尾不重复；sharp[i] 为真表示第 i 个点是尖角（挤出后那条竖边叫 side）。
export interface Loop {
  readonly pts: readonly Vec2[];
  readonly sharp: readonly boolean[];
}

// 带拐角倒圆的折线环：corners 已是逆时针、不自相交；radius 为 0 时不倒圆。
// 每个拐角的倒圆按转角占一整圈的比例取段数，至少 1 段。放不下就报 GEOM-001。
function filletLoop(corners: readonly Vec2[], radius: number, segments: number, step: string): Loop {
  const n = corners.length;
  const pts: Vec2[] = [];
  const sharp: boolean[] = [];
  // 每个拐角的切点到拐角的距离。
  const trims: number[] = [];
  const turns: { d1: Vec2; d2: Vec2; cross: number; dot: number }[] = [];
  for (let i = 0; i < n; i++) {
    const prev = corners[(i - 1 + n) % n]!;
    const cur = corners[i]!;
    const next = corners[(i + 1) % n]!;
    const l1 = dist2(prev, cur);
    const l2 = dist2(cur, next);
    const d1: Vec2 = [(cur[0] - prev[0]) / l1, (cur[1] - prev[1]) / l1];
    const d2: Vec2 = [(next[0] - cur[0]) / l2, (next[1] - cur[1]) / l2];
    const cross = d1[0] * d2[1] - d1[1] * d2[0];
    const dot = d1[0] * d2[0] + d1[1] * d2[1];
    turns.push({ d1, d2, cross, dot });
    trims.push(radius > 0 && cross !== 0 ? (radius * Math.abs(cross)) / (1 + dot) : 0);
  }
  for (let i = 0; i < n; i++) {
    const len = dist2(corners[i]!, corners[(i + 1) % n]!);
    const need = trims[i]! + trims[(i + 1) % n]!;
    if (need > len * (1 + 1e-12)) {
      throw geomError("GEOM-001", step, `第 ${i + 1} 条边放不下两头的圆角（边长 ${len}，两头圆角要占 ${need}）`, "减小圆角半径，或加长这条边", { actual: radius });
    }
  }
  for (let i = 0; i < n; i++) {
    const cur = corners[i]!;
    const { d1, d2, cross, dot } = turns[i]!;
    const t = trims[i]!;
    if (t === 0) {
      pts.push(cur);
      sharp.push(cross !== 0);
      continue;
    }
    // 圆心在转向的那一侧；从切点 A 起，α 从 0 到转角 θ：A + nSide·r(1−cos α) + d1·r·sin α。
    const side = cross > 0 ? 1 : -1;
    const nSide: Vec2 = [-d1[1] * side, d1[0] * side];
    const a: Vec2 = [cur[0] - d1[0] * t, cur[1] - d1[1] * t];
    const thetaDeg = atan2(Math.abs(cross), dot) * (180 / PI);
    const k = arcSteps(segments, thetaDeg);
    for (let j = 0; j <= k; j++) {
      const alpha = (thetaDeg * j) / k;
      const c = 1 - cosDeg(alpha);
      const s = sinDeg(alpha);
      pts.push([a[0] + nSide[0] * radius * c + d1[0] * radius * s, a[1] + nSide[1] * radius * c + d1[1] * radius * s]);
      sharp.push(false);
    }
  }
  return dedupeLoop(pts, sharp);
}

// 一段圆弧取几段：按它占一整圈的比例，四舍五入，至少 1 段。
export function arcSteps(fullCircle: number, degrees: number): number {
  return Math.max(1, Math.round((fullCircle * degrees) / 360));
}

// 去掉相邻重合的点（圆角正好占满一条边时，两头的切点重合）。
function dedupeLoop(pts: readonly Vec2[], sharp: readonly boolean[]): Loop {
  let scale = 0;
  for (const p of pts) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]));
  const tol = scale * 1e-12;
  const outP: Vec2[] = [];
  const outS: boolean[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const last = outP[outP.length - 1];
    if (last !== undefined && Math.abs(last[0] - p[0]) <= tol && Math.abs(last[1] - p[1]) <= tol) {
      outS[outS.length - 1] = outS[outS.length - 1]! || sharp[i]!;
      continue;
    }
    outP.push(p);
    outS.push(sharp[i]!);
  }
  const first = outP[0]!;
  const last = outP[outP.length - 1]!;
  if (outP.length > 1 && Math.abs(last[0] - first[0]) <= tol && Math.abs(last[1] - first[1]) <= tol) {
    outP.pop();
    outS[0] = outS[0]! || outS.pop()!;
  }
  return { pts: Object.freeze(outP), sharp: Object.freeze(outS) };
}

// 查一组点能不能围成轮廓：至少 3 个、都是有限数、相邻不重合、不自相交、面积不为 0。
function checkPolyPoints(points: readonly Vec2[], step: string): void {
  if (!Array.isArray(points) || points.length < 3) {
    throw geomError("GEOM-001", step, "轮廓的点太少", "至少写 3 个点", { actual: Array.isArray(points) ? points.length : String(points), allowed: "3 个以上" });
  }
  points.forEach((p, i) => {
    if (!Array.isArray(p) || p.length !== 2) throw geomError("GEOM-001", step, `第 ${i + 1} 个点不是 [u, v]`, "每个点写成元组 [u, v]");
    assertFinite(p[0], `第 ${i + 1} 个点的 u`, step);
    assertFinite(p[1], `第 ${i + 1} 个点的 v`, step);
  });
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    if (a[0] === b[0] && a[1] === b[1]) throw geomError("GEOM-001", step, `第 ${i + 1} 个点和下一个点重合`, "删掉重复的点");
  }
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    for (let j = i + 1; j < n; j++) {
      const c = points[j]!;
      const d = points[(j + 1) % n]!;
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        // 相邻两条边只在共用的点上相碰；共线折回算自相交。
        const shared = j === i + 1 ? b : a;
        const other1 = j === i + 1 ? a : b;
        const other2 = j === i + 1 ? d : c;
        if (cross2(shared, other1, other2) === 0 && (other1[0] - shared[0]) * (other2[0] - shared[0]) + (other1[1] - shared[1]) * (other2[1] - shared[1]) > 0) {
          throw geomError("GEOM-001", step, `轮廓在第 ${j === i + 1 ? j + 1 : 1} 个点处原路折回（自相交）`, "按报错里的位置改轮廓");
        }
        continue;
      }
      if (segmentsTouch(a, b, c, d)) {
        throw geomError("GEOM-001", step, `轮廓自相交：第 ${i + 1} 条边和第 ${j + 1} 条边相碰`, "按报错里的位置改轮廓，点按顺序绕一圈");
      }
    }
  }
  if (signedArea2(points) === 0) throw geomError("GEOM-001", step, "轮廓面积为 0", "点不能都在一条直线上");
}

// 校验一个轮廓值；构造函数和造形操作都调它（轮廓是值，可能不是由构造函数造的）。
export function validateProfile(p: Profile, step: string): void {
  switch (p?.kind) {
    case "rect":
      assertPositive(p.w, "矩形的宽 w", step);
      assertPositive(p.d, "矩形的深 d", step);
      assertNonNegative(p.r, "圆角半径 r", step);
      if (p.r * 2 > Math.min(p.w, p.d) * (1 + 1e-12)) {
        throw geomError("GEOM-001", step, "圆角放不下：圆角半径超过短边的一半", "减小 r", { actual: p.r, allowed: `不超过 ${Math.min(p.w, p.d) / 2}` });
      }
      return;
    case "circle":
      assertPositive(p.d, "圆的直径 d", step);
      return;
    case "polygon":
      if (!Number.isInteger(p.n)) throw geomError("GEOM-002", step, "正多边形的边数不是整数", "边数写整数", { actual: String(p.n) });
      if (p.n < 3) throw geomError("GEOM-001", step, "正多边形的点太少", "边数至少 3", { actual: p.n, allowed: "3 以上的整数" });
      assertPositive(p.d, "正多边形的外接圆直径 d", step);
      return;
    case "poly":
      checkPolyPoints(p.points, step);
      assertNonNegative(p.fillet, "倒圆半径 fillet", step);
      if (p.fillet > 0) filletLoop(ccwPoints(p.points), p.fillet, 3, step);
      return;
    default:
      throw geomError("GEOM-001", step, "不是轮廓", "用 rect、circle、polygon、poly 构造轮廓");
  }
}

function ccwPoints(points: readonly Vec2[]): Vec2[] {
  const pts = points.map((p) => [p[0], p[1]] as const);
  return signedArea2(pts) < 0 ? pts.reverse() : pts;
}

// 按一整圈 segments 段采样成逆时针点列。圆从 +u 起；正多边形第一个角在 +u；矩形从 (w/2, −d/2) 起。
export function sampleProfile(p: Profile, segments: number, step: string): Loop {
  validateProfile(p, step);
  switch (p.kind) {
    case "circle": {
      const r = p.d / 2;
      const pts: Vec2[] = [];
      for (let k = 0; k < segments; k++) pts.push([r * cosDeg((360 * k) / segments), r * sinDeg((360 * k) / segments)]);
      return { pts, sharp: pts.map(() => false) };
    }
    case "polygon": {
      const r = p.d / 2;
      const pts: Vec2[] = [];
      for (let k = 0; k < p.n; k++) pts.push([r * cosDeg((360 * k) / p.n), r * sinDeg((360 * k) / p.n)]);
      return { pts, sharp: pts.map(() => true) };
    }
    case "rect": {
      const hw = p.w / 2;
      const hd = p.d / 2;
      return filletLoop([[hw, -hd], [hw, hd], [-hw, hd], [-hw, -hd]], p.r, segments, step);
    }
    case "poly":
      return filletLoop(ccwPoints(p.points), p.fillet, segments, step);
  }
}

// ===================== 构造函数（GeomOps 里的轮廓和路径） =====================

export function rect(w: number, d: number, options?: { readonly r?: number }): Profile {
  const p: Profile = { kind: "rect", w, d, r: options?.r ?? 0 };
  validateProfile(p, "rect");
  return Object.freeze(p);
}

export function circle(d: number): Profile {
  const p: Profile = { kind: "circle", d };
  validateProfile(p, "circle");
  return Object.freeze(p);
}

export function polygon(n: number, d: number): Profile {
  const p: Profile = { kind: "polygon", n, d };
  validateProfile(p, "polygon");
  return Object.freeze(p);
}

export function poly(points: readonly Vec2[], options?: { readonly fillet?: number }): Profile {
  const p: Profile = { kind: "poly", points: Object.freeze((points ?? []).map((q) => Object.freeze([q[0], q[1]] as const))), fillet: options?.fillet ?? 0 };
  validateProfile(p, "poly");
  return Object.freeze(p);
}

export function station(y: number, profile: Profile): Station {
  assertFinite(y, "截面的高度 y", "station");
  validateProfile(profile, "station");
  return Object.freeze({ kind: "station", y, profile });
}

export function line(points: readonly Vec3[], options?: { readonly fillet?: number }): Path {
  const p: Path = { kind: "line", points: Object.freeze((points ?? []).map((q) => Object.freeze([q[0], q[1], q[2]] as const))), fillet: options?.fillet ?? 0 };
  pathGeometry(p, "line");
  return Object.freeze(p);
}

// ===================== 路径的几何 =====================

// 路径的一段：直线段，或拐角的倒圆（圆弧）。
export type PathPiece =
  | { readonly kind: "seg"; readonly a: Vec3; readonly b: Vec3; readonly dir: Vec3; readonly len: number }
  | {
      readonly kind: "arc";
      readonly start: Vec3; // 起点切点
      readonly d1: Vec3; // 进来的方向
      readonly nSide: Vec3; // 从起点指向圆心的单位向量
      readonly r: number;
      readonly thetaDeg: number; // 转角（度）
      readonly len: number;
    }
  // 不倒圆的拐角：sweep 在这里斜接。
  | { readonly kind: "corner"; readonly p: Vec3; readonly dIn: Vec3; readonly dOut: Vec3; readonly len: 0 };

// 圆弧上转过 alpha 度的点和切线。
export function arcPoint(arc: Extract<PathPiece, { kind: "arc" }>, alphaDeg: number): { p: Vec3; t: Vec3 } {
  const c = 1 - cosDeg(alphaDeg);
  const s = sinDeg(alphaDeg);
  const p = add3(add3(arc.start, scale3(arc.nSide, arc.r * c)), scale3(arc.d1, arc.r * s));
  const t = add3(scale3(arc.d1, cosDeg(alphaDeg)), scale3(arc.nSide, s));
  return { p, t };
}

// 把路径拆成直线段、倒圆和尖角，并校验：点至少 2 个、相邻不重合、不原路折回、倒圆放得下（都报 GEOM-003）。
export function pathGeometry(path: Path, step: string): PathPiece[] {
  const pts = path?.points;
  if (!Array.isArray(pts) || pts.length < 2) {
    throw geomError("GEOM-003", step, "路径的点太少", "至少写 2 个点", { actual: Array.isArray(pts) ? pts.length : String(pts) });
  }
  pts.forEach((p, i) => {
    for (let k = 0; k < 3; k++) assertFinite(p[k]!, `路径第 ${i + 1} 个点的坐标`, step);
  });
  assertNonNegative(path.fillet, "倒圆半径 fillet", step);
  const n = pts.length;
  const dirs: Vec3[] = [];
  const lens: number[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const d = sub3(pts[i + 1]!, pts[i]!);
    const len = length3(d);
    if (!(len > 0)) throw geomError("GEOM-003", step, `路径第 ${i + 1} 段长度为 0`, "删掉重复的点");
    lens.push(len);
    dirs.push(normalize3(d));
  }
  // 每个中间拐角的切点距离。
  const trims: number[] = new Array<number>(n).fill(0);
  const corners: ({ cross: Vec3; sinT: number; cosT: number } | null)[] = new Array(n).fill(null);
  for (let i = 1; i + 1 < n; i++) {
    const d1 = dirs[i - 1]!;
    const d2 = dirs[i]!;
    const cr = cross3(d1, d2);
    const sinT = length3(cr);
    const cosT = dot3(d1, d2);
    if (sinT <= 1e-12 && cosT < 0) throw geomError("GEOM-003", step, `路径在第 ${i + 1} 个点处原路折回`, "改路径，不要走回头路");
    corners[i] = { cross: cr, sinT, cosT };
    if (path.fillet > 0 && sinT > 1e-12) trims[i] = (path.fillet * sinT) / (1 + cosT);
  }
  for (let i = 0; i + 1 < n; i++) {
    if (trims[i]! + trims[i + 1]! > lens[i]! * (1 + 1e-12)) {
      throw geomError("GEOM-003", step, `路径第 ${i + 1} 段太短，放不下两头的倒圆`, "减小 fillet，或加长这一段", { actual: lens[i]!, allowed: `至少 ${trims[i]! + trims[i + 1]!}` });
    }
  }
  const pieces: PathPiece[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = add3(pts[i]!, scale3(dirs[i]!, trims[i]!));
    const b = sub3(pts[i + 1]!, scale3(dirs[i]!, trims[i + 1]!));
    const len = lens[i]! - trims[i]! - trims[i + 1]!;
    if (len > lens[i]! * 1e-12) pieces.push({ kind: "seg", a, b, dir: dirs[i]!, len });
    const c = corners[i + 1];
    if (c === undefined || c === null) continue;
    const d1 = dirs[i]!;
    const d2 = dirs[i + 1]!;
    if (trims[i + 1]! > 0) {
      const nSide = normalize3(sub3(d2, scale3(d1, c.cosT)));
      const thetaDeg = atan2(c.sinT, c.cosT) * (180 / PI);
      const r = path.fillet;
      pieces.push({ kind: "arc", start: b, d1, nSide, r, thetaDeg, len: (r * thetaDeg * PI) / 180 });
    } else {
      pieces.push({ kind: "corner", p: pts[i + 1]!, dIn: d1, dOut: d2, len: 0 });
    }
  }
  return pieces;
}
