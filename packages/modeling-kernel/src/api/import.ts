// 导入底模和整件的操作：importGlb、scaleTo、dropLoose、rename（plan 2026-12-13 卡 M1，modeling-plugin.md「导入底模」）。
//
// importGlb(名, 路径)：从这次运行的 files 里取底模（路径相对调用它的那份源，同 defineMaterial 的贴图），读成一个装配体：
// 每个带网格的节点一个部件，部件名取节点名（不合法的字符换成 _，和已有的物体重名的加 _2、_3……），材质原样带过来（defined 为真，
// 贴图就是底模里的那张）。装配体收着这些部件但不用掉它们：base.parts[i] 可以直接 material、at、rename……
// 整件用和拆开用只能选一种（ADR-130，core/life.ts 的 holdLooseParts）：取出一个部件去 at、rename 之类，装配体就拆开了；
// 装配体被整件用掉，留着的部件跟着用掉。
// 底模带骨骼、带动画的照读网格，各记一句提醒（core/run-context.ts），runModel 交出去。贴图带不过来的（图片在 GLB 外面的文件里，
// 或不是 PNG、JPEG、WebP）也照常导入：那种材质不带这张贴图，每张图记一句提醒（ADR-130）。
// 导入的网格每块面是一个三角形、只叫 mesh，按名字选面选边的操作见到它报 IMPORT-003（core/select.ts）。
//
// scaleTo、dropLoose、rename 是整件操作，导入的部件和内核造的物体都能用；和 at、mirror 一样用掉输入、返回新物体。
// 交回的是装配体时，里面的部件是新的、能单独用的。

import type {
  Assembly, ControlCage, EmbeddedImage, FrameData, ImportOps, MaterialRef, MaterialValues, ObjectDecl, ObjectName, OpRecord, Placeable,
  ScaleTarget, Solid, SourceSite, Vec3,
} from "../types.js";
import { ModelingError, quote } from "../core/error.js";
import {
  assertObjectName, assertUsable, callerSite, consume, copyDecl, declareObjectName, holdLooseParts, newLife, newObjectBase, opRecord,
} from "../core/life.js";
import { runCached, runEntry, runFile, addRunWarning } from "../core/run-context.js";
import { scopeNames } from "../core/scope.js";
import { traceOps } from "../core/trace.js";
import { frameData, pointToLocal, pointToParent } from "../geom/frame.js";
import { freshParts, renameMesh } from "../geom/place.js";
import { setShapeOrigin, shapeOriginOf } from "../geom/solid.js";
import { readGlb, type ImportedMaterial, type ImportedScene } from "../import/glb-read.js";
import { sceneParts } from "../import/to-parts.js";
import { keepFaces, meshPieces, scaleMesh } from "../import/whole.js";
import { resolveSourcePath } from "../static/read-source.js";

type Meshed = Solid | ControlCage;

function argText(v: unknown): string {
  if (typeof v === "string") return quote(v);
  if (typeof v === "number") return String(v);
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    return `{ ${Object.keys(v).map((k) => `${k}: ${argText((v as Record<string, unknown>)[k])}`).join(", ")} }`;
  }
  return String(v);
}

function nameOf(o: unknown): string {
  return typeof o === "object" && o !== null && typeof (o as { name?: unknown }).name === "string" ? (o as { name: string }).name : String(o);
}

// 这一步的写法，如 `scaleTo(crate, { height: 1 })`。
function stepText(op: string, args: readonly unknown[]): string {
  return `${op}(${args.filter((a) => a !== undefined).map((a, i) => (i === 0 && typeof a === "object" ? nameOf(a) : argText(a))).join(", ")})`;
}

// 整件操作只收物体（Solid、控制笼、装配体），别的报 CODE-004。
function requirePlaceable(o: unknown, step: string, site: SourceSite | null): asserts o is Placeable {
  const kind = typeof o === "object" && o !== null ? (o as { kind?: unknown }).kind : undefined;
  if (kind === "solid" || kind === "cage" || kind === "assembly") return;
  throw new ModelingError({
    code: "CODE-004",
    site: site ?? undefined,
    step,
    problem: `第一个参数要是一个物体，收到的是 ${kind === undefined ? typeof o : String(kind)}`,
    fix: "传造形、编辑、importGlb 或 assembly 返回的物体",
  });
}

function badArg(step: string, site: SourceSite | null, object: string, problem: string, allowed: string, fix: string, actual?: string): ModelingError {
  return new ModelingError({ code: "GEOM-002", site: site ?? undefined, object, step, problem, allowed, fix, ...(actual === undefined ? {} : { actual }) });
}

// ===================== importGlb =====================

function importError(code: "IMPORT-001" | "missing-file", site: SourceSite | null, step: string, problem: string, fix: string): ModelingError {
  return new ModelingError({ code, site: site ?? undefined, step, problem, fix });
}

// 底模里一种材质对应的 MaterialRef：名字取底模里的（没有名字的叫 <导入名>_material_<下标>），数值原样，贴图写成「<底模>#<下标>」。
function importedMaterial(m: ImportedMaterial, glb: string, importName: ObjectName, stack: string | null): MaterialRef {
  const values: { -readonly [K in keyof MaterialValues]: MaterialValues[K] } = { color: m.color, roughness: m.roughness, metallic: m.metallic };
  const images: { colorMap?: EmbeddedImage; normalMap?: EmbeddedImage } = {};
  if (m.colorImage !== null) {
    values.colorMap = `${glb}#${m.colorImage.index}`;
    images.colorMap = Object.freeze({ mime: m.colorImage.mime, data: m.colorImage.data });
  }
  if (m.normalImage !== null) {
    values.normalMap = `${glb}#${m.normalImage.index}`;
    images.normalMap = Object.freeze({ mime: m.normalImage.mime, data: m.normalImage.data });
  }
  return Object.freeze({
    kind: "material" as const,
    name: m.name ?? `${importName}_material_${m.index}`,
    defined: true,
    values: Object.freeze(values),
    stack,
    imported: Object.freeze({ glb, images: Object.freeze(images) }),
  });
}

// 部件名查重：这次生成里已经有了就加 _2、_3……
function freeName(base: string): string {
  const names = scopeNames();
  let name = base;
  for (let k = 2; names.has(name); k++) name = `${base}_${k}`;
  return name;
}

function importGlb(name: ObjectName, path: string): Assembly {
  const site = callerSite();
  const step = `importGlb(${argText(name)}, ${argText(path)})`;
  scopeNames(); // 不在 build 里：CODE-002
  assertObjectName(name, "物体名", step);
  if (typeof path !== "string" || path === "") {
    throw importError("IMPORT-001", site, step, "第二个参数要写底模的路径", "写相对这份源的路径，如 importGlb('crate', './crate.glb')");
  }
  const from = site?.file ?? runEntry();
  const glb = resolveSourcePath(from, path);
  const bytes = glb === null ? undefined : runFile(glb);
  if (glb === null || bytes === undefined) {
    throw importError(
      "missing-file",
      site,
      step,
      glb === null
        ? `底模的路径 ${quote(path)} 不在资产库里（不能是绝对路径、带协议，也不能跑出资产库）`
        : `底模 ${glb} 找不到（从 ${from} 按 ${quote(path)} 找的）`,
      "把 GLB 放进资产库，路径写成相对这份源的，如 ./crate.glb",
    );
  }
  let scene: ImportedScene;
  try {
    scene = runCached(`importGlb:${glb}`, () => readGlb(bytes));
  } catch (e) {
    if (!(e instanceof ModelingError)) throw e;
    throw new ModelingError({ code: e.code, site: site ?? undefined, step, problem: e.problem, fix: e.fix });
  }
  if (scene.hadSkin) addRunWarning(`底模 ${glb} 带骨骼，成品里没有`);
  if (scene.hadAnimation) addRunWarning(`底模 ${glb} 带动画，成品里没有`);
  for (const lost of scene.lostImages) {
    addRunWarning(lost.uri !== null ? `底模 ${glb} 的贴图 ${lost.uri} 不在 GLB 里，没有带过来` : `底模 ${glb} 的第 ${lost.index} 张图片不是 PNG、JPEG 或 WebP，没有带过来`);
  }
  const parts = sceneParts(scene);
  if (parts.length === 0) {
    throw importError("IMPORT-001", site, step, `底模 ${glb} 里没有网格（没有一个节点带三角形）`, "导出时带上网格；点、线不算网格");
  }
  declareObjectName(name, site, step);
  const record = opRecord("importGlb", site);
  const stack = new Error().stack ?? null;
  const refs = new Map<number, MaterialRef>();
  const solids = parts.map((p): Solid => {
    const partName = freeName(p.name);
    declareObjectName(partName, site, step);
    const base = newObjectBase(partName, record, frameData(p.placement));
    if (p.material !== null) {
      let ref = refs.get(p.material);
      if (ref === undefined) {
        ref = importedMaterial(scene.materials[p.material]!, glb, name, stack);
        refs.set(p.material, ref);
      }
      base.decl.material = ref;
    }
    const solid: Solid = Object.freeze({ kind: "solid" as const, ...base, mesh: p.mesh, uvKey: partName });
    setShapeOrigin(solid, "importGlb");
    return solid;
  });
  const asm: Assembly = Object.freeze({ kind: "assembly" as const, ...newObjectBase(name, record), parts: Object.freeze(solids), anchors: Object.freeze([]) });
  setShapeOrigin(asm, "importGlb");
  holdLooseParts(asm);
  return asm;
}

// ===================== scaleTo =====================

const AXES: readonly (readonly [keyof ScaleTarget, number, string])[] = [["width", 0, "宽（X）"], ["height", 1, "高（Y）"], ["depth", 2, "深（Z）"]];

// 物体自己空间里的全部点；装配体取各部件按摆放换过来的点。
function ownPoints(obj: Placeable, out: Vec3[] = []): Vec3[] {
  if (obj.kind !== "assembly") {
    for (const p of obj.mesh.positions) out.push(p);
    return out;
  }
  for (const part of obj.parts) for (const p of ownPoints(part)) out.push(pointToParent(part.placement, p));
  return out;
}

function scaleFrameOrigin(f: FrameData, s: number): FrameData {
  return frameData({ ...f, origin: [f.origin[0] * s, f.origin[1] * s, f.origin[2] * s] });
}

// 转轴跟着缩放：支点的位置换成 pivotAt 给的，slide 的范围（米）乘 s，hinge 的范围（度）不变。
function scaledDecl(decl: ObjectDecl, s: number, pivotAt: (f: FrameData) => FrameData): ObjectDecl {
  const out = copyDecl(decl);
  const j = decl.joint;
  if (j !== null) {
    const range = j.kind === "slide" ? Object.freeze([j.range[0] * s, j.range[1] * s] as const) : j.range;
    out.joint = Object.freeze({ ...j, pivot: pivotAt(j.pivot), range });
  }
  return out;
}

// 整个物体在它自己的空间里乘 s：网格的点、部件的位置、挂点、转轴的支点。top 是 scaleTo 收的那个物体：它的摆放不动，
// 它身上的转轴支点在父级空间里，按它自己的原点缩放；套在里面的部件在装配体的空间里，位置直接乘 s。
function scaleObject<T extends Placeable>(obj: T, s: number, top: boolean): T {
  const pivotAt = top
    ? (f: FrameData): FrameData => {
        const q = pointToLocal(obj.placement, f.origin);
        return frameData({ ...f, origin: pointToParent(obj.placement, [q[0] * s, q[1] * s, q[2] * s]) });
      }
    : (f: FrameData): FrameData => scaleFrameOrigin(f, s);
  const base = {
    ...obj,
    placement: top ? obj.placement : scaleFrameOrigin(obj.placement, s),
    decl: scaledDecl(obj.decl, s, pivotAt),
    life: newLife(),
  };
  let out: T;
  if (obj.kind === "assembly") {
    out = {
      ...base,
      parts: Object.freeze(obj.parts.map((p) => scaleObject(p, s, false))),
      anchors: Object.freeze(obj.anchors.map((a) => Object.freeze({ name: a.name, frame: scaleFrameOrigin(a.frame, s) }))),
    } as unknown as T;
  } else {
    out = { ...base, mesh: scaleMesh((obj as Meshed).mesh, s) } as T;
  }
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(obj));
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  return out;
}

function scaleTo<T extends Placeable>(obj: T, target: ScaleTarget): T {
  const site = callerSite();
  const step = stepText("scaleTo", [obj, target]);
  requirePlaceable(obj, step, site);
  assertUsable(obj, step);
  const allowed = "{ height }、{ width }、{ depth } 里正好写一项，大于 0 的有限数（米）";
  const fix = "只写一项，如 scaleTo(物体, { height: 1.8 })；要按别的方向量，换成那一项";
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw badArg(step, site, obj.name, "第二个参数不是 { height } 这样的对象", allowed, fix, String(target));
  }
  const given = Object.keys(target).filter((k) => (target as Record<string, unknown>)[k] !== undefined);
  const unknown = given.filter((k) => !AXES.some(([key]) => key === k));
  if (unknown.length > 0) throw badArg(step, site, obj.name, `不认识 ${unknown.join("、")} 这一项`, allowed, fix);
  if (given.length !== 1) {
    throw badArg(step, site, obj.name, given.length === 0 ? "一项都没写" : `写了 ${given.join("、")} 好几项，等比缩放只能按一项定`, allowed, fix);
  }
  const [key, axis, what] = AXES.find(([k]) => k === given[0])!;
  const want = (target as Record<string, unknown>)[key];
  if (typeof want !== "number" || !Number.isFinite(want) || !(want > 0)) {
    throw badArg(step, site, obj.name, `${key} 不是大于 0 的有限数`, allowed, "检查算出这个值的表达式", String(want));
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of ownPoints(obj)) {
    lo = Math.min(lo, p[axis]!);
    hi = Math.max(hi, p[axis]!);
  }
  const now = hi - lo;
  if (!(now > 0) || !Number.isFinite(now)) {
    throw badArg(step, site, obj.name, `${obj.name} 在${what}方向上没有尺寸，按它缩放不出来`, allowed, "换一个有尺寸的方向");
  }
  const out = scaleObject(obj, want / now, true);
  consume(obj, opRecord("scaleTo", site), step);
  return out;
}

// ===================== dropLoose =====================

// 只留主体：keep 为 'largest' 时留面数最多的一块（一样多的留第一块），为数字时留面数不少于它的。一块都不剩为 null。
function keepPieces(pieces: readonly number[][], keep: "largest" | number): number[] | null {
  let kept: number[][];
  if (keep === "largest") {
    let best = pieces[0]!;
    for (const p of pieces) if (p.length > best.length) best = p;
    kept = [best];
  } else kept = pieces.filter((p) => p.length >= keep);
  if (kept.length === 0) return null;
  return kept.flat().sort((a, b) => a - b);
}

function dropObject<T extends Placeable>(obj: T, keep: "largest" | number, fail: (part: string) => ModelingError): T {
  let out: T;
  if (obj.kind === "assembly") {
    out = { ...obj, decl: copyDecl(obj.decl), life: newLife(), parts: Object.freeze(obj.parts.map((p) => dropObject(p, keep, fail))) } as unknown as T;
  } else {
    const mesh = (obj as Meshed).mesh;
    const faces = keepPieces(meshPieces(mesh), keep);
    if (faces === null) throw fail(obj.name);
    out = { ...obj, decl: copyDecl(obj.decl), life: newLife(), mesh: faces.length === mesh.faces.length ? mesh : keepFaces(mesh, faces) } as T;
  }
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(obj));
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  return out;
}

function dropLoose<T extends Placeable>(obj: T, opts?: { readonly keep?: "largest" | number }): T {
  const site = callerSite();
  const step = stepText("dropLoose", [obj, opts]);
  requirePlaceable(obj, step, site);
  assertUsable(obj, step);
  const allowed = "不写（只留面数最多的一块），{ keep: 'largest' }，或 { keep: 不小于 1 的整数 }（留面数不少于它的块）";
  const fix = "写成 dropLoose(物体) 或 dropLoose(物体, { keep: 20 })";
  if (opts !== undefined && (opts === null || typeof opts !== "object" || Array.isArray(opts))) {
    throw badArg(step, site, obj.name, "第二个参数不是 { keep } 这样的对象", allowed, fix, String(opts));
  }
  const extra = opts === undefined ? [] : Object.keys(opts).filter((k) => k !== "keep" && (opts as Record<string, unknown>)[k] !== undefined);
  if (extra.length > 0) throw badArg(step, site, obj.name, `不认识 ${extra.join("、")} 这一项`, allowed, fix);
  const keep = opts?.keep ?? "largest";
  if (keep !== "largest" && !(typeof keep === "number" && Number.isInteger(keep) && keep >= 1)) {
    throw badArg(step, site, obj.name, "keep 不是 'largest'，也不是不小于 1 的整数", allowed, fix, argText(keep));
  }
  const out = dropObject(obj, keep, (part) =>
    badArg(step, site, part, `${part} 里没有一块的面数不少于 ${String(keep)}，一块都不剩`, allowed, "把 keep 改小，或只对要清理的部件做 dropLoose"),
  );
  consume(obj, opRecord("dropLoose", site), step);
  return out;
}

// ===================== rename =====================

function rename<T extends Placeable>(obj: T, name: ObjectName): T {
  const site = callerSite();
  const step = stepText("rename", [obj, name]);
  requirePlaceable(obj, step, site);
  assertUsable(obj, step);
  declareObjectName(name, site, step);
  const record: OpRecord = opRecord("rename", site);
  const decl = copyDecl(obj.decl);
  if (decl.joint !== null) decl.joint = Object.freeze({ ...decl.joint, child: name });
  const base = { ...obj, name, decl, life: newLife(), createdBy: record };
  // 装配体：还能单独用的部件换成新的一份，是新装配体自己的（geom/place.ts 的 freshParts）。
  const out = (obj.kind === "assembly" ? { ...base, parts: freshParts(obj as Assembly) } : { ...base, mesh: renameMesh((obj as Meshed).mesh, obj.name, name) }) as T;
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(obj));
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  consume(obj, record, step);
  return out;
}

export const importOps = Object.freeze(traceOps({ importGlb, scaleTo, dropLoose, rename })) satisfies ImportOps;
