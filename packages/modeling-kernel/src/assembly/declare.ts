// 出自 LGAsset plugin/framework/assembly/declare.ts（feat/lga-v6 e1e41bd）
// 源代码用的三个装配和声明操作：material、assembly、joint。
// 声明写进物体的 decl，不用掉物体；assembly 用掉它收的部件。
// 转轴的支点存的是子部件父级空间里的框（和子部件的 placement 同一个空间）：at 不移动已经声明的转轴，mirror 把它一起翻过去（geom/place.ts）。
// 和 LGAsset 不同的地方：材质不再查固定的材质表，收 defineMaterial 的结果或只给名字（数值在这里查）；
// 没有 texture、preset；assembly 没有按 LOD 去掉部件的 upToLod、fromLod；joint 没有接触遮蔽的 contact。

import type {
  AnchorDecl, Assembly, Direction, Frame, FrameData, JointKind, JointRange, MaterialRef, MaterialValues, Many, Name, ObjectBase, ObjectName, Solid,
  SourceSite, Vec3,
} from "../types.js";
import { ModelingError, closestName, quote } from "../core/error.js";
import { assertUsable, callerSite, consume, declareObjectName, newObjectBase, opRecord, siteFromStack } from "../core/life.js";
import { isValidName } from "../core/mesh.js";
import { isDirection } from "../core/select.js";
import { frameData } from "../geom/frame.js";

function list<T>(v: Many<T>): readonly T[] {
  return Array.isArray(v) ? (v as readonly T[]) : [v as T];
}

function nameOf(o: unknown): string {
  return typeof o === "object" && o !== null && "name" in o ? String((o as { name: unknown }).name) : String(o);
}

// 声明只收 Solid：控制笼要先细分（MODEL-004），别的东西不是这一步能收的（CODE-004）。
function assertSolid(o: unknown, step: string): asserts o is Solid {
  const kind = typeof o === "object" && o !== null ? (o as { kind?: unknown }).kind : undefined;
  if (kind === "solid") return;
  if (kind === "cage") {
    throw new ModelingError({
      code: "MODEL-004",
      object: nameOf(o),
      step,
      problem: "控制笼不能直接声明材质或放进装配",
      fix: "先 subdivide(笼) 得到 Solid，再声明",
    });
  }
  throw new ModelingError({
    code: "CODE-004",
    object: nameOf(o),
    step,
    problem: `这一步只收 Solid，收到的是 ${kind === undefined ? typeof o : String(kind)}`,
    fix: "material 只声明在 Solid 上；一个部件里有几种材质，就由几个 Solid 组成",
  });
}

function assertPart(o: unknown, step: string): asserts o is Solid | Assembly {
  const kind = typeof o === "object" && o !== null ? (o as { kind?: unknown }).kind : undefined;
  if (kind === "assembly") return;
  assertSolid(o, step);
}

// ===================== 材质 =====================

// 只给了名字的材质用的数值（contract.ts 的 BuiltMaterial.defined 为假时）。
export const MATERIAL_DEFAULTS = Object.freeze({ color: "#8c8c8c", roughness: 0.8, metallic: 0 });

// defineMaterial 第二个参数里能写的键。
const MATERIAL_KEYS: readonly string[] = ["color", "colorMap", "metallic", "normalMap", "roughness"];

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

// 查好的材质数值：颜色是小写的 '#rrggbb'；贴图是源里写的相对路径，没写为 null。
export interface MaterialSpec {
  readonly name: string;
  readonly defined: boolean;
  readonly color: string;
  readonly roughness: number;
  readonly metallic: number;
  readonly colorMap: string | null;
  readonly normalMap: string | null;
  // defineMaterial 那一行；只给名字的、认不出调用栈的为 null。
  readonly site: SourceSite | null;
}

// 只给名字的材质。
export function namedMaterial(name: string): MaterialRef {
  return Object.freeze({ kind: "material" as const, name, defined: false, values: Object.freeze({}), stack: null });
}

export function isMaterialRef(v: unknown): v is MaterialRef {
  return typeof v === "object" && v !== null && (v as { kind?: unknown }).kind === "material";
}

// 查一种材质：名字是不空的字符串；数值的键只能是 color、roughness、metallic、colorMap、normalMap，
// color 是 '#rrggbb'，roughness、metallic 在 0 到 1，贴图路径是不空的字符串。不对抛 MAT-001，位置指回 defineMaterial 那一行。
export function materialSpec(ref: MaterialRef): MaterialSpec {
  const site = ref.stack === null ? null : siteFromStack(ref.stack);
  const step = `defineMaterial(${typeof ref.name === "string" ? quote(ref.name) : String(ref.name)}, …)`;
  const bad = (problem: string, fix: string, extra: { actual?: string; allowed?: string; validNames?: readonly string[]; closest?: string } = {}): never => {
    throw new ModelingError({ code: "MAT-001", site: site ?? undefined, step, problem, fix, ...extra });
  };
  if (typeof ref.name !== "string" || ref.name.trim() === "") {
    bad("材质名不是不空的字符串", "写一个名字，如 defineMaterial('oak', { color: '#8a5a2b' })；它就是成品里的材质名", { actual: String(ref.name) });
  }
  const values = ref.values as unknown;
  if (values === undefined || values === null) return spec(ref, site, {});
  if (typeof values !== "object" || Array.isArray(values)) {
    bad("第二个参数不是 { color, roughness, metallic, colorMap, normalMap }", "不写数值就只写名字；要写就写成对象", { actual: Array.isArray(values) ? "数组" : typeof values });
  }
  const v = values as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (!MATERIAL_KEYS.includes(key)) {
      const closest = closestName(key, MATERIAL_KEYS);
      bad(`不认识 ${key} 这个键`, "只写 color、roughness、metallic、colorMap、normalMap 这几个", { validNames: MATERIAL_KEYS, ...(closest === undefined ? {} : { closest }) });
    }
  }
  if (v["color"] !== undefined && (typeof v["color"] !== "string" || !COLOR_PATTERN.test(v["color"]))) {
    bad("color 不是 '#rrggbb' 的写法", "写成 '#8a5a2b' 这样，# 后面六位十六进制", { actual: String(v["color"]) });
  }
  for (const key of ["roughness", "metallic"] as const) {
    const x = v[key];
    if (x !== undefined && (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 1)) {
      bad(`${key} 不在 0 到 1 之间`, `${key} 写 0 到 1 之间的数，或者不写`, { actual: String(x), allowed: "0 到 1" });
    }
  }
  for (const key of ["colorMap", "normalMap"] as const) {
    const x = v[key];
    if (x !== undefined && (typeof x !== "string" || x === "")) {
      bad(`${key} 不是不空的路径字符串`, `${key} 写相对这份源的路径，如 './oak.png'`, { actual: String(x) });
    }
  }
  return spec(ref, site, v as MaterialValues);
}

function spec(ref: MaterialRef, site: SourceSite | null, v: MaterialValues): MaterialSpec {
  return Object.freeze({
    name: ref.name,
    defined: ref.defined,
    color: (v.color ?? MATERIAL_DEFAULTS.color).toLowerCase(),
    roughness: v.roughness ?? MATERIAL_DEFAULTS.roughness,
    metallic: v.metallic ?? MATERIAL_DEFAULTS.metallic,
    colorMap: v.colorMap ?? null,
    normalMap: v.normalMap ?? null,
    site,
  });
}

// 声明材质：defineMaterial 的结果，或只给名字（数值取默认，成品里照样有这个名字）。数值不对报 MAT-001（位置是 defineMaterial 那一行）。
export function material(obj: Many<Solid>, mat: MaterialRef | string): void {
  const objs = list(obj);
  const step = `material(${objs.map(nameOf).join(", ")}, ${isMaterialRef(mat) ? mat.name : typeof mat === "string" ? quote(mat) : String(mat)})`;
  for (const s of objs) {
    assertSolid(s, step);
    assertUsable(s, step);
  }
  let ref: MaterialRef;
  if (typeof mat === "string") {
    if (mat.trim() === "") {
      throw new ModelingError({
        code: "MAT-001",
        site: callerSite() ?? undefined,
        step,
        problem: "材质名是空的",
        fix: "写 defineMaterial(...) 的结果，或者一个材质名",
      });
    }
    ref = namedMaterial(mat);
  } else if (isMaterialRef(mat)) ref = mat;
  else {
    throw new ModelingError({
      code: "MAT-001",
      site: callerSite() ?? undefined,
      step,
      problem: "第二个参数不是材质",
      actual: mat === null ? "null" : typeof mat,
      fix: "写 defineMaterial(...) 的结果，或者一个材质名，如 material(seat, oak) 或 material(seat, 'oak')",
    });
  }
  materialSpec(ref);
  for (const s of objs) s.decl.material = ref;
}

// ===================== 装配 =====================

function anchorError(site: SourceSite | null, step: string, problem: string, valid: readonly string[], fix: string): ModelingError {
  return new ModelingError({ code: "ASM-001", site: site ?? undefined, step, problem, validNames: valid, fix });
}

// 一个装配体里（含套在里面的）全部挂点名。
function anchorNames(a: Assembly, out: string[]): void {
  for (const x of a.anchors) out.push(x.name);
  for (const p of a.parts) if (p.kind === "assembly") anchorNames(p, out);
}

function isFrame(f: unknown): f is FrameData {
  if (typeof f !== "object" || f === null) return false;
  const d = f as Record<string, unknown>;
  return ["origin", "x", "y", "z"].every((k) => Array.isArray(d[k]) && (d[k] as unknown[]).length === 3 && (d[k] as unknown[]).every((v) => typeof v === "number" && Number.isFinite(v)));
}

// 把部件收成一个 Assembly。部件被用掉；挂点名不合法或和套在里面的重复报 ASM-001。
export function assembly(
  name: ObjectName,
  parts: readonly Many<Solid | Assembly>[],
  options?: { readonly anchors?: Readonly<Record<Name, Frame>> },
): Assembly {
  const site = callerSite();
  const record = opRecord("assembly", site);
  const step = `assembly(${typeof name === "string" ? quote(name) : String(name)}, …)`;
  const flat: (Solid | Assembly)[] = [];
  for (const p of parts ?? []) for (const q of list(p)) flat.push(q);
  if (flat.length === 0) {
    throw new ModelingError({
      code: "GEOM-002",
      site: site ?? undefined,
      step,
      problem: "装配里一个部件都没有",
      fix: "把造好的物体放进 assembly(名, [部件...])",
    });
  }
  for (const p of flat) {
    assertPart(p, step);
    assertUsable(p, step);
  }
  const taken: string[] = [];
  for (const p of flat) if (p.kind === "assembly") anchorNames(p, taken);
  const dup = taken.find((n, i) => taken.indexOf(n) !== i);
  if (dup !== undefined) {
    throw anchorError(site, step, `收进来的部件里有两个挂点都叫 ${dup}`, [...new Set(taken)].sort(), "镜像或复制出来的装配体带着同名挂点：只在其中一个上声明挂点，或者在外面一层用框另起名字");
  }
  const anchors: AnchorDecl[] = [];
  for (const [key, frame] of Object.entries(options?.anchors ?? {})) {
    if (!isValidName(key)) {
      throw anchorError(site, step, `挂点名「${key}」不是小写英文加下划线`, taken, "改名，如 loot、flame、grip");
    }
    if (taken.includes(key)) {
      throw anchorError(site, step, `挂点名 ${key} 在这个模型里已经有了`, [...taken].sort(), "换一个名字；镜像或复制出来的装配体带着同名挂点，只在其中一个上声明");
    }
    if (!isFrame(frame)) {
      throw anchorError(site, step, `挂点 ${key} 给的不是坐标框`, [], "用 face、bbox、local 取一个框");
    }
    taken.push(key);
    anchors.push(Object.freeze({ name: key, frame: frameData(frame) }));
  }
  declareObjectName(name, site, step);
  consume(flat, record, step);
  const base: ObjectBase = newObjectBase(name, record);
  return Object.freeze({
    kind: "assembly" as const,
    ...base,
    parts: Object.freeze(flat),
    anchors: Object.freeze(anchors),
  });
}

// ===================== 转轴 =====================

const KINDS: readonly JointKind[] = ["hinge", "slide"];

function sameDir(a: Vec3, b: Vec3): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-9 && Math.abs(a[1] - b[1]) <= 1e-9 && Math.abs(a[2] - b[2]) <= 1e-9;
}

// 声明转轴。子部件要先用同一个框 at 好：摆放可以带偏移（at 的 offset 沿框自己的轴挪），三根轴必须和支点的一样。
export function joint(
  name: Name,
  child: Solid | Assembly,
  pivot: Frame,
  options: { readonly kind: JointKind; readonly axis: Direction; readonly range: JointRange },
): void {
  const site = callerSite();
  const step = `joint(${typeof name === "string" ? quote(name) : String(name)}, ${nameOf(child)}, …)`;
  type Code = "ASM-002" | "ASM-003" | "ASM-004" | "ASM-005" | "NAME-004";
  const fail = (code: Code, problem: string, fix: string, extra: { actual?: string; allowed?: string } = {}): never => {
    throw new ModelingError({ code, site: site ?? undefined, object: nameOf(child), step, problem, fix, ...extra });
  };
  if (typeof name !== "string" || !isValidName(name)) {
    fail("ASM-002", `转轴名「${String(name)}」不是小写英文加下划线`, "改名，如 lid_hinge、drawer_slide");
  }
  assertPart(child, step);
  assertUsable(child, step);
  const kind = options?.kind;
  if (!KINDS.includes(kind)) fail("ASM-003", "转轴种类不认识", "只有 hinge（绕轴转）、slide（沿轴滑）", { actual: String(kind), allowed: KINDS.join("、") });
  const axis = options.axis;
  if (typeof axis !== "string" || !isDirection(axis)) fail("NAME-004", "转轴的轴不是方向写法", "axis 写 +X、-X、+Y、-Y、+Z、-Z 之一（父级空间里的方向）", { actual: String(axis) });
  const range = options.range as unknown;
  const ok = Array.isArray(range) && range.length === 2 && range.every((v) => typeof v === "number" && Number.isFinite(v));
  const lo = ok ? (range as number[])[0]! : NaN, hi = ok ? (range as number[])[1]! : NaN;
  if (!ok || !(lo <= 0 && 0 <= hi) || !(hi > lo)) {
    fail("ASM-004", "转轴范围不对：要包含 0（关着的状态），上限大于下限", "改范围；hinge 写度数、slide 写米", {
      actual: JSON.stringify(range),
      allowed: "[下限, 上限]，下限 ≤ 0 ≤ 上限，上限 > 下限",
    });
  }
  if (!isFrame(pivot)) fail("ASM-005", "支点给的不是坐标框", "用 face、bbox、local 取一个框");
  const p = child.placement;
  if (!sameDir(p.x, pivot.x) || !sameDir(p.y, pivot.y) || !sameDir(p.z, pivot.z)) {
    fail("ASM-005", "子部件没有用转轴的同一个框摆放（三根轴和支点的不同）", "先 at(子部件, 支点框) 摆好（可以带偏移），再用同一个框声明转轴");
  }
  if (child.decl.joint !== null) {
    fail("ASM-002", `${child.name} 已经有转轴 ${child.decl.joint.name}，一个部件最多一个转轴`, "把部件拆开，或者把转轴套在外面一层的装配体上");
  }
  child.decl.joint = Object.freeze({ name, child: child.name, pivot: frameData(pivot), kind, axis, range: Object.freeze([lo, hi]) as JointRange });
}
