// 出自 LGAsset plugin/framework/core/select.ts（feat/lga-v6 e1e41bd）
// 选面、选边。
// geom/ 的 face 和 model/ 的全部编辑操作都用这里的选择函数，不各写一套。
// 返回面或边在 MeshData 里的下标，去重、升序；选不到一律报错，不返回空数组。

import type { Direction, EdgeSelector, FaceSelector, MeshData, Name, ObjectName, SourceSite, Vec3 } from "../types.js";
import { ModelingError, closestName } from "./error.js";
import { acos, radToDeg, sqrt } from "./math.js";
import { edgeNames, faceNames } from "./mesh.js";

// 报错里用的上下文：哪个物体、这一步的写法、在哪一行。都可以不给。
export interface SelectContext {
  readonly object?: ObjectName;
  readonly step?: string;
  readonly site?: SourceSite | null;
}

const DIRECTION_PATTERN = /^[+-][XYZ]$/;

// 是不是六个方向写法之一（"+X"、"-Y"……）。
export function isDirection(s: string): s is Direction {
  return DIRECTION_PATTERN.test(s);
}

// 方向对应的单位向量，在物体自己的轴上。
export function directionVector(d: Direction): Vec3 {
  const sign = d[0] === "+" ? 1 : -1;
  switch (d[1]) {
    case "X": return [sign, 0, 0];
    case "Y": return [0, sign, 0];
    default: return [0, 0, sign];
  }
}

function base(ctx: SelectContext): { object?: ObjectName; step?: string; site?: SourceSite } {
  return { object: ctx.object, step: ctx.step, site: ctx.site ?? undefined };
}

// 导入的网格（importGlb）每块面只叫 mesh、边没有名字：按名字、方向选面选边的操作（face、extrudeFaces、inset、loopCut、
// bevel、cage、pull、crease、布尔）见到它就报 IMPORT-003，第一期只能整件操作。
export const WHOLE_OBJECT_ONLY = "导入的网格没有面的名字，第一期只能整件操作";

export function assertNamedMesh(mesh: MeshData | undefined, ctx: SelectContext = {}): void {
  if (mesh?.imported === undefined) return;
  throw new ModelingError({
    code: "IMPORT-003",
    ...base(ctx),
    problem: WHOLE_OBJECT_ONLY,
    fix: "对导入的部件只用 at、copy、mirror、scaleTo、dropLoose、rename、material；要它身上的位置用 bbox、local；要改形状就在建模软件里改好再导出",
  });
}

function list<T>(selector: T | readonly T[]): readonly T[] {
  return Array.isArray(selector) ? (selector as readonly T[]) : [selector as T];
}

function emptySelector(ctx: SelectContext, what: string): ModelingError {
  return new ModelingError({
    code: "NAME-003",
    ...base(ctx),
    problem: `这一步给的${what}是空的一组，一个都没选到`,
    fix: `至少写一个${what}`,
  });
}

function sortedUnique(indices: Iterable<number>): number[] {
  return [...new Set(indices)].sort((a, b) => a - b);
}

// 面的法线方向（Newell 法，没单位化），顶点逆时针时朝外。
function faceNormal(mesh: MeshData, verts: readonly number[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = mesh.positions[verts[i]!]!;
    const q = mesh.positions[verts[(i + 1) % verts.length]!]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return [nx, ny, nz];
}

// 退路的夹角上限：法线和方向的夹角不超过 45 度，即 cos ≥ √2/2。
const SLOPE_MIN_COS = sqrt(0.5);
// 判「夹角相同」「法线相同」的固定容差（比 cos 值、比单位法线的分量）。
const SAME_TOL = 1e-9;

function fmt(v: Vec3): string {
  return `[${v.map((c) => Number(c.toFixed(4)) + 0).join(", ")}]`;
}

// 退路：没有面贴着最远的平面时（收分的斜面，最远处只是一条边），取法线和方向夹角最小的那一组共面的面。
// 夹角超过 45 度、或者夹角最小的有不止一组（正对着棱），都报错，不猜。
function slopedFacesTowards(mesh: MeshData, d: Direction, axis: number, sign: number, ctx: SelectContext, extent: number): number[] {
  interface Group { readonly normal: Vec3; readonly offset: number; readonly faces: number[] }
  const groups: Group[] = [];
  const planeTol = 1e-9 * Math.max(1, extent);
  mesh.faces.forEach((f, i) => {
    const raw = faceNormal(mesh, f.verts);
    const len = sqrt(raw[0] * raw[0] + raw[1] * raw[1] + raw[2] * raw[2]);
    if (!(len > 0)) return; // 面积为 0 的面没有朝向，不参与
    const n: Vec3 = [raw[0] / len, raw[1] / len, raw[2] / len];
    if (sign * n[axis]! < SLOPE_MIN_COS - SAME_TOL) return;
    const p = mesh.positions[f.verts[0]!]!;
    const offset = n[0] * p[0] + n[1] * p[1] + n[2] * p[2];
    const g = groups.find(
      (e) => Math.abs(e.normal[0] - n[0]) <= SAME_TOL && Math.abs(e.normal[1] - n[1]) <= SAME_TOL && Math.abs(e.normal[2] - n[2]) <= SAME_TOL && Math.abs(e.offset - offset) <= planeTol,
    );
    if (g === undefined) groups.push({ normal: n, offset, faces: [i] });
    else g.faces.push(i);
  });
  if (groups.length === 0) {
    throw new ModelingError({
      code: "NAME-003",
      ...base(ctx),
      problem: `沿 ${d} 最远的地方没有一整块朝着 ${d} 的面，也没有和 ${d} 夹角不超过 45 度的面`,
      validNames: faceNames(mesh),
      fix: "改用面的名字选",
    });
  }
  let best = Number.NEGATIVE_INFINITY;
  for (const g of groups) best = Math.max(best, sign * g.normal[axis]!);
  const top = groups.filter((g) => sign * g.normal[axis]! >= best - SAME_TOL);
  if (top.length > 1) {
    const deg = radToDeg(acos(Math.min(1, best)));
    throw new ModelingError({
      code: "NAME-005",
      ...base(ctx),
      problem: `沿 ${d} 有歧义：有 ${top.length} 组面和 ${d} 的夹角一样小（约 ${Number(deg.toFixed(2))} 度），法线分别是 ${top.map((g) => fmt(g.normal)).join("、")}`,
      validNames: faceNames(mesh),
      fix: "改用面的名字选，或者换一个只正对一块面的方向",
    });
  }
  return top[0]!.faces;
}

// 按方向选：沿这个方向最远的那个平面上、外法线朝着这个方向的面（共面的几块一起选上）。
// 找不到时走斜面的退路（slopedFacesTowards）；退路也选不到抛 NAME-003，有歧义抛 NAME-005。
function facesTowards(mesh: MeshData, d: Direction, ctx: SelectContext): number[] {
  const axis = d[1] === "X" ? 0 : d[1] === "Y" ? 1 : 2;
  const sign = d[0] === "+" ? 1 : -1;
  let max = Number.NEGATIVE_INFINITY;
  let min = Number.POSITIVE_INFINITY;
  for (const f of mesh.faces) {
    for (const v of f.verts) {
      const t = sign * mesh.positions[v]![axis];
      if (t > max) max = t;
      if (t < min) min = t;
    }
  }
  // 容差随物体在这个方向上的大小变，只吸收浮点误差。
  const eps = 1e-9 * Math.max(1, max - min);
  const out: number[] = [];
  mesh.faces.forEach((f, i) => {
    if (sign * faceNormal(mesh, f.verts)[axis] <= 0) return;
    if (f.verts.every((v) => sign * mesh.positions[v]![axis] >= max - eps)) out.push(i);
  });
  if (out.length === 0) return slopedFacesTowards(mesh, d, axis, sign, ctx, max - min);
  return out;
}

// 选面：每一项是面名（普通名或带物体名的写法）或方向；一组取并集。
// 名字不存在抛 NAME-001（带现有的面名和最接近的一个）；方向写法不对（以 + 或 - 开头但不是六个方向之一）抛 NAME-004；
// 方向上没有正对它的面、或给了空的一组抛 NAME-003。
export function selectFaces(mesh: MeshData, selector: FaceSelector, ctx: SelectContext = {}): number[] {
  assertNamedMesh(mesh, ctx);
  const items = list<Name | Direction>(selector);
  if (items.length === 0) throw emptySelector(ctx, "面");
  const out: number[] = [];
  for (const item of items) {
    if (item.startsWith("+") || item.startsWith("-")) {
      if (!isDirection(item)) {
        throw new ModelingError({
          code: "NAME-004",
          ...base(ctx),
          problem: `方向写法不对：${item}`,
          allowed: "+X、-X、+Y、-Y、+Z、-Z",
          fix: "选面时一项只写一个方向，大写字母",
        });
      }
      out.push(...facesTowards(mesh, item, ctx));
      continue;
    }
    const hit: number[] = [];
    mesh.faces.forEach((f, i) => {
      if (f.names.includes(item)) hit.push(i);
    });
    if (hit.length === 0) {
      const valid = faceNames(mesh);
      throw new ModelingError({
        code: "NAME-001",
        ...base(ctx),
        problem: `${ctx.object ?? "物体"}没有叫 ${item} 的面`,
        validNames: valid,
        closest: closestName(item, valid),
        fix: "用现有的面名，或写方向",
      });
    }
    out.push(...hit);
  }
  return sortedUnique(out);
}

// 选边：只按名字，一组取并集。名字不存在、或写了方向，抛 NAME-002（带现有的边名和最接近的一个）；空的一组抛 NAME-003。
export function selectEdges(mesh: MeshData, selector: EdgeSelector, ctx: SelectContext = {}): number[] {
  assertNamedMesh(mesh, ctx);
  const items = list<Name>(selector);
  if (items.length === 0) throw emptySelector(ctx, "边");
  const out: number[] = [];
  for (const item of items) {
    const hit: number[] = [];
    mesh.edges.forEach((e, i) => {
      if (e.names.includes(item)) hit.push(i);
    });
    if (hit.length === 0) {
      const valid = edgeNames(mesh);
      const byDirection = item.startsWith("+") || item.startsWith("-");
      throw new ModelingError({
        code: "NAME-002",
        ...base(ctx),
        problem: byDirection ? `边不能按方向选（写了 ${item}）` : `${ctx.object ?? "物体"}没有叫 ${item} 的边`,
        validNames: valid,
        closest: byDirection ? undefined : closestName(item, valid),
        fix: "边只能按造它的操作起的名字选",
      });
    }
    out.push(...hit);
  }
  return sortedUnique(out);
}
