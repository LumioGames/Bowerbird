// 出自 LGAsset plugin/framework/model/common.ts（feat/lga-v6 e1e41bd）
// 建模操作共用的部分：参数校验、这一步的写法、结果物体、拼网格（边的名字和软硬、去掉没用的点、查封闭）、面的法线和 UV 映射。
// 报错、生命、网格、选择、数学一律用 core/ 的，这里只放 model/ 几个文件都要用的拼装逻辑。

import type { Editable, ModelingErrorCode, MeshData, Name, ObjectName, OpName, SourceSite, Vec2, Vec3 } from "../types.js";
import { ModelingError, quote } from "../core/error.js";
import { copyDecl, newObjectBase, opRecord } from "../core/life.js";
import { PLAIN_NAME_PATTERN, makeMesh, qualifyName } from "../core/mesh.js";
import { assertNamedMesh } from "../core/select.js";
import type { EdgeInput, FaceInput } from "../core/mesh.js";
import { add3, cosDeg, cross3, dot3, length3, normalize3, scale3, sub3 } from "../core/math.js";
import { setShapeOrigin, shapeOriginOf } from "../geom/solid.js";

// 一个控制笼最多几个点。
export const CAGE_MAX_POINTS = 64;

// 宽度、距离贴着上限时（差在浮点误差以内）也算超了：正好等于上限时结果里有长度为 0 的边。
export const BOUND_SLACK = 1 - 1e-9;

// 编辑操作新造的边，两侧面的夹角超过这个度数算硬边（沿用旧代码 selectSharpEdgesByAngle 的 30°）。
const HARD_ANGLE_COS = cosDeg(30);

// 这一步的上下文：哪个物体、这一步的写法、在哪一行；报错和选择都带着它。
export interface StepContext {
  readonly object: ObjectName;
  readonly step: string;
  readonly site: SourceSite | null;
}

function argText(v: unknown): string {
  if (typeof v === "string") return quote(v);
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return `[${v.map(argText).join(", ")}]`;
  if (v !== null && typeof v === "object") {
    const parts = Object.keys(v).map((k) => `${k}: ${argText((v as Record<string, unknown>)[k])}`);
    return `{ ${parts.join(", ")} }`;
  }
  return String(v);
}

// 拼这一步的写法，如 `bevel(base, 'side', 0.01)`。
export function stepContext(op: OpName, obj: { readonly name: ObjectName }, args: readonly unknown[], site: SourceSite | null): StepContext {
  const rest = args.filter((a) => a !== undefined).map(argText);
  return { object: obj.name, step: `${op}(${[obj.name, ...rest].join(", ")})`, site };
}

export function fail(ctx: StepContext, init: { code: ModelingErrorCode; problem: string; actual?: string | number; allowed?: string; fix: string }): ModelingError {
  return new ModelingError({ ...init, object: ctx.object, step: ctx.step, site: ctx.site ?? undefined });
}

// 报错里的数：最多 6 位有效数字。
export function numText(x: number): string {
  return String(Number(x.toPrecision(6)));
}

// 物体的种类不对：pull、crease、subdivide 只收控制笼，cage 只收 Solid（MODEL-004）。
export function requireKind(obj: { readonly kind?: unknown }, kind: "solid" | "cage" | "editable", ctx: StepContext): void {
  const k = obj.kind;
  const ok = kind === "editable" ? k === "solid" || k === "cage" : k === kind;
  if (ok) {
    // 导入的网格没有面名、边名，这些按名字选面选边的操作一律收不了（IMPORT-003）。
    assertNamedMesh((obj as { readonly mesh?: MeshData }).mesh, ctx);
    return;
  }
  const want = kind === "cage" ? "ControlCage" : kind === "solid" ? "Solid" : "Solid 或 ControlCage";
  throw fail(ctx, {
    code: "MODEL-004",
    problem: `这一步只收 ${want}，收到的是 ${k === "cage" ? "ControlCage" : k === "solid" ? "Solid" : String(k)}`,
    fix: kind === "cage" ? "先 cage(...) 变成控制笼" : "控制笼先 subdivide(...) 变成 Solid",
  });
}

// 尺寸必须是正的有限数（GEOM-002）。
export function requirePositive(value: number, what: string, ctx: StepContext): void {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return;
  throw fail(ctx, {
    code: "GEOM-002",
    problem: `${what}不是正的有限数`,
    actual: String(value),
    allowed: "大于 0 的有限数",
    fix: `检查算出${what}的表达式`,
  });
}

// 个数必须是正整数（GEOM-002）。
export function requireCount(value: number, what: string, ctx: StepContext): void {
  if (Number.isInteger(value) && value >= 1) return;
  throw fail(ctx, {
    code: "GEOM-002",
    problem: `${what}不是正整数`,
    actual: String(value),
    allowed: "不小于 1 的整数",
    fix: `${what}写成 1、2、3 这样的整数`,
  });
}

// 这一步的标签：as 写了就用写的，必须是小写英文加下划线的普通名；没写用操作的默认名。
export function stepLabel(as: Name | undefined, fallback: Name, ctx: StepContext): Name {
  if (as === undefined) return fallback;
  if (typeof as === "string" && PLAIN_NAME_PATTERN.test(as)) return as;
  throw fail(ctx, {
    code: "NAME-006",
    problem: `as 给的名字「${String(as)}」不是小写英文加下划线`,
    allowed: "小写英文字母开头，后面只用小写英文、数字、下划线，如 rim",
    fix: "改名；as 只写普通名，不写带物体名的写法",
  });
}

// 标签落到面、边上的名字：普通名加带物体名的写法。
export function labelNames(objName: ObjectName, label: Name): Name[] {
  return [label, qualifyName(objName, label)];
}

export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

// ---------- 面的几何 ----------

// 面的单位法线（Newell 法，顶点逆时针时朝外）。退化的面抛 CORE-003。
export function faceNormal(positions: readonly Vec3[], verts: readonly number[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = positions[verts[i]!]!;
    const q = positions[verts[(i + 1) % verts.length]!]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return normalize3([nx, ny, nz]);
}

// 面的中心：各角的平均。
export function faceCenter(positions: readonly Vec3[], verts: readonly number[]): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const v of verts) c = add3(c, positions[v]!);
  return scale3(c, 1 / verts.length);
}

// 一块面从三维到 UV 的仿射映射：取第 0 个角和离它最远的两个方向，面内的点按这两个方向分解后照着角上的 UV 插值。
// 面上原有的点映射回原来的 UV；面内新造的点（内插、倒角、切线）拿到连续的 UV。
export function faceUvMap(positions: readonly Vec3[], verts: readonly number[], uvs: readonly Vec2[]): (p: Vec3) => Vec2 {
  const p0 = positions[verts[0]!]!;
  const e1 = sub3(positions[verts[1]!]!, p0);
  let best = 2;
  let bestArea = -1;
  for (let k = 2; k < verts.length; k++) {
    const area = length3(cross3(e1, sub3(positions[verts[k]!]!, p0)));
    if (area > bestArea) {
      bestArea = area;
      best = k;
    }
  }
  const e2 = sub3(positions[verts[best]!]!, p0);
  const a11 = dot3(e1, e1);
  const a12 = dot3(e1, e2);
  const a22 = dot3(e2, e2);
  const det = a11 * a22 - a12 * a12;
  const uv0 = uvs[0]!;
  const du1: Vec2 = [uvs[1]![0] - uv0[0], uvs[1]![1] - uv0[1]];
  const du2: Vec2 = [uvs[best]![0] - uv0[0], uvs[best]![1] - uv0[1]];
  return (p: Vec3): Vec2 => {
    const q = sub3(p, p0);
    const b1 = dot3(q, e1);
    const b2 = dot3(q, e2);
    const s = (b1 * a22 - b2 * a12) / det;
    const t = (b2 * a11 - b1 * a12) / det;
    return [uv0[0] + s * du1[0] + t * du2[0], uv0[1] + s * du1[1] + t * du2[1]];
  };
}

// 从一条 UV 边往外展开：UV 里从 ua 到 ub 的右手边（面在左手边，往外就是右手边）的单位方向。
export function uvOutward(ua: Vec2, ub: Vec2): Vec2 {
  const d = normalize3([ub[0] - ua[0], ub[1] - ua[1], 0]);
  return [d[1], -d[0]];
}

// ---------- 拼网格 ----------

// 一条边的属性。hard 不写时按两侧面的夹角定（超过 30° 算硬）。
export interface EdgeAttr {
  readonly names: readonly Name[];
  readonly hard?: boolean;
  readonly crease: number;
}

// 原网格上一条边的属性，原样传下去。
export function inheritEdge(mesh: MeshData, edgeIndexByKey: ReadonlyMap<string, number>, a: number, b: number): EdgeAttr {
  const e = mesh.edges[edgeIndexByKey.get(edgeKey(a, b))!]!;
  return { names: e.names, hard: e.hard, crease: e.crease };
}

// 边的键到它在 mesh.edges 里的下标。
export function edgeIndex(mesh: MeshData): Map<string, number> {
  const out = new Map<string, number>();
  mesh.edges.forEach((e, i) => out.set(`${e.a}:${e.b}`, i));
  return out;
}

// 每个面的边是不是都正好有一条方向相反的边配对（封闭的流形）。
export function isClosedManifold(faces: readonly { readonly verts: readonly number[] }[]): boolean {
  const half = new Set<string>();
  for (const f of faces) {
    for (let i = 0; i < f.verts.length; i++) {
      const key = `${f.verts[i]}>${f.verts[(i + 1) % f.verts.length]}`;
      if (half.has(key)) return false;
      half.add(key);
    }
  }
  for (const key of half) {
    const [a, b] = key.split(">");
    if (!half.has(`${b}>${a}`)) return false;
  }
  return true;
}

// 拼出结果网格：去掉没被面用到的点（剩下的保持原来的先后），边属性按键合进去，没写软硬的按夹角定。
// 输入是封闭的、结果却不封闭，说明这一步算错了，抛 CORE-001（内核的 bug，不悄悄交出破网格）。
export function finishMesh(
  positions: readonly Vec3[],
  faces: readonly FaceInput[],
  attrs: ReadonlyMap<string, EdgeAttr>,
  mustBeClosed: boolean,
  ctx: StepContext,
): MeshData {
  if (mustBeClosed && !isClosedManifold(faces)) {
    throw fail(ctx, {
      code: "CORE-001",
      problem: "这一步算出的网格不封闭（有的边不是正好两个面共用）",
      fix: "这是内核的 bug，不是源代码写错：带着报错、物体名和这一步上报；源代码这边先检查这一步的尺寸是不是退化（为 0 或太小）",
    });
  }
  const used = new Set<number>();
  for (const f of faces) for (const v of f.verts) used.add(v);
  const remap = new Map<number, number>();
  const outPositions: Vec3[] = [];
  for (let i = 0; i < positions.length; i++) {
    if (!used.has(i)) continue;
    remap.set(i, outPositions.length);
    outPositions.push(positions[i]!);
  }
  const normals = faces.map((f) => faceNormal(positions, f.verts));
  const adjacent = new Map<string, number[]>();
  faces.forEach((f, fi) => {
    for (let i = 0; i < f.verts.length; i++) {
      const key = edgeKey(f.verts[i]!, f.verts[(i + 1) % f.verts.length]!);
      const list = adjacent.get(key);
      if (list === undefined) adjacent.set(key, [fi]);
      else list.push(fi);
    }
  });
  const edges: EdgeInput[] = [];
  for (const [key, list] of adjacent) {
    const [a, b] = key.split(":").map(Number) as [number, number];
    const attr = attrs.get(key);
    let hard = attr?.hard;
    if (hard === undefined) hard = list.length === 2 && dot3(normals[list[0]!]!, normals[list[1]!]!) < HARD_ANGLE_COS;
    edges.push({ a: remap.get(a)!, b: remap.get(b)!, names: attr?.names ?? [], hard, crease: attr?.crease ?? 0 });
  }
  const outFaces: FaceInput[] = faces.map((f) => ({ verts: f.verts.map((v) => remap.get(v)!), uvs: f.uvs, names: f.names }));
  return makeMesh({ positions: outPositions, faces: outFaces, edges });
}

// ---------- 结果物体 ----------

// 控制笼的点数不超过上限。
export function checkCagePoints(mesh: MeshData, ctx: StepContext): void {
  if (mesh.positions.length <= CAGE_MAX_POINTS) return;
  throw fail(ctx, {
    code: "MODEL-003",
    problem: "控制笼的点数超过上限",
    actual: `${mesh.positions.length} 个点`,
    allowed: `不超过 ${CAGE_MAX_POINTS} 个`,
    fix: "少加线、少挤出；细的形状靠细分",
  });
}

// 编辑操作的结果：同一个物体名、同一种（Solid 还是 Solid，ControlCage 还是 ControlCage），带着原来的摆放、声明、UV 块；
// 造出它的是这一步。控制笼查点数上限。细分的结果编辑以后仍带「来自细分」的标记（geom/solid.ts 的 shapeOriginOf），
// 布尔照旧报 GEOM-007；别的造形来历不传。
export function editResult<T extends Editable>(obj: T, mesh: MeshData, op: OpName, ctx: StepContext): T {
  if (obj.kind === "cage") checkCagePoints(mesh, ctx);
  const base = newObjectBase(obj.name, opRecord(op, ctx.site), obj.placement);
  const decl = copyDecl(obj.decl);
  if (obj.kind === "solid") {
    const out = { ...base, decl, kind: "solid", mesh, uvKey: obj.uvKey } as T;
    if (shapeOriginOf(obj) === "subdivide") setShapeOrigin(out, "subdivide");
    return out;
  }
  return { ...base, decl, kind: "cage", mesh, uvKey: obj.uvKey } as T;
}
