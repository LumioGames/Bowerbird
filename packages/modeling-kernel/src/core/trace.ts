// 出自 LGAsset plugin/framework/core/trace.ts（feat/lga-v6 e1e41bd）
// 跟踪：把一次运行里源代码的每一步记下来，给 runModel 的步骤记录、回放、「每块面是哪一步造的」和报错定位用。
// 默认关着：只有 recordTrace(fn) 里面才开；关着时各操作只多一次判断，生成结果一位不变。
// 挂在各操作模块的入口（geom/、model/、assembly/ 的 index.ts 用 traceOps 包一层），不进操作内部。
// 一步 = 源代码里一次造形、编辑、摆放或声明；只取值的操作（轮廓、取框、分布器）不算一步，但它们出错照样记。
// 记下的物体就是操作返回的那个对象（内核里的物体造好后不再改网格），不复制网格。
// 跟踪只读不写：不改物体、不改生成范围；不用平台独有的东西。
// 带 stopAfter 时做完那一步就停：之后再调操作，一开始就抛 StopSignal（源代码接住了再调也照样抛），recordTrace 把它当停下。

import type { MeshData, OpName, Placeable } from "../types.js";
import { quote } from "./error.js";
import { siteFromStack, stackFrames, type StackFrame } from "./life.js";

// 调用处：资产库里的路径、行、列（怎么认见 life.ts 的 withSites）。
export interface TraceSite {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

// 某一步之后还活着（造出来了、没被用掉）的一个物体。
export interface TraceObject {
  readonly name: string;
  readonly object: Placeable;
}

export interface TraceStep {
  // 从 0 起。
  readonly index: number;
  readonly op: OpName;
  // 这一步的写法，如 `bevel(lid, 'side', 0.008, {segments: 3})`。
  readonly label: string;
  readonly site: TraceSite | null;
  // 写在哪个函数里（函数名，如 chestBase）；直接写在 build 里为 "build"；认不出为 null。
  readonly part: string | null;
  // 这一步作用的物体名：造形、编辑、摆放是返回的物体，声明是被声明的物体。
  readonly objects: readonly string[];
  // 这一步新造出来的面：物体名 → 面的下标（在这一步之后那个物体的网格里）。
  readonly newFaces: Readonly<Record<string, readonly number[]>>;
  // 这一步之后活着的物体，按第一次出现的先后。
  readonly live: readonly TraceObject[];
}

export interface TraceError {
  // 出错时已经做完了几步（出错的是第 index 步，从 0 起）。
  readonly index: number;
  // 出错的操作；不在某个操作里（源代码自己抛的、装配时报的）为 null。
  readonly op: OpName | null;
  readonly label: string;
  readonly site: TraceSite | null;
  readonly part: string | null;
  // 原样的错误：ModelingError 或者别的异常。
  readonly error: unknown;
}

export interface BuildTrace {
  readonly steps: readonly TraceStep[];
  // 带 stopAfter 跑、做完那一步后停下了为真（fn 没有跑完，value 为 undefined，error 为 null）。
  readonly stopped: boolean;
  // 让 fn 没有跑完的那个报错；跑完了（源代码自己接住了报错也算）为 null。
  readonly error: TraceError | null;
  // 一份网格里每块面是第几步造的（和 mesh.faces 一一对应）；不是这次跟踪里造出来的网格为 undefined。
  faceSteps(mesh: MeshData): readonly number[] | undefined;
}

export interface TraceRun<T> {
  // fn 的返回值；出错或停下为 undefined（错误在 trace.error 里，原样交给调用方处理）。
  readonly value: T | undefined;
  readonly trace: BuildTrace;
}

// 声明类的操作：不返回物体，作用在传进去的物体上。
const DECL_OPS: ReadonlySet<string> = new Set(["material", "joint"]);

interface Recorder {
  depth: number;
  // 做完第几步（从 0 起）就停；不停为 null。
  readonly stopAfter: number | null;
  stopped: boolean;
  readonly steps: TraceStep[];
  // 最近一个操作抛出的错；fn 往外抛的正是它时，trace.error 用它（带着操作名、写法和调用处）。
  error: TraceError | null;
  readonly live: Map<string, Placeable>;
  readonly faceSteps: Map<MeshData, readonly number[]>;
  // 物体名 → 它当前那份网格里每块面（按内容认）是第几步造的。
  readonly born: Map<string, Map<string, number[]>>;
}

const recorders: Recorder[] = [];

// 做完 stopAfter 那一步之后再调操作时抛它；只在 recordTrace 里接。
class StopSignal {
  readonly stopped = true;
}

// 现在开没开着跟踪。
export function isTracing(): boolean {
  return recorders.length > 0;
}

// 在跟踪里跑 fn（一般是 () => build(...)）。fn 抛的错不往外抛，记在 trace.error 里原样交回。
// stopAfter 给了就做完第 stopAfter 步（从 0 起）后停下。
export function recordTrace<T>(fn: () => T, options: { readonly stopAfter?: number } = {}): TraceRun<T> {
  const rec: Recorder = {
    depth: 0,
    stopAfter: options.stopAfter ?? null,
    stopped: false,
    steps: [],
    error: null,
    live: new Map(),
    faceSteps: new Map(),
    born: new Map(),
  };
  recorders.push(rec);
  let value: T | undefined;
  let error: TraceError | null = null;
  try {
    value = fn();
  } catch (e) {
    if (!(e instanceof StopSignal)) error = rec.error !== null && rec.error.error === e ? rec.error : looseError(rec, e);
  } finally {
    recorders.pop();
  }
  // 停下以后，源代码接住了停止信号又抛了别的错或者照常返回，都不算：要的那几步已经齐了。
  if (rec.stopped) {
    error = null;
    value = undefined;
  }
  const faceSteps = rec.faceSteps;
  return { value, trace: { steps: rec.steps, stopped: rec.stopped, error, faceSteps: (mesh) => faceSteps.get(mesh) } };
}

// 给一个操作套上跟踪；没开跟踪时只多一次判断。
export function traced<F extends (...args: never[]) => unknown>(op: OpName, fn: F): F {
  const wrapper = function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
    const rec = recorders[recorders.length - 1];
    if (rec === undefined || rec.depth > 0) return fn.apply(this, args) as ReturnType<F>;
    if (rec.stopAfter !== null && rec.steps.length > rec.stopAfter) {
      rec.stopped = true;
      throw new StopSignal();
    }
    return runTraced(rec, op, fn, this, args) as ReturnType<F>;
  };
  Object.defineProperty(wrapper, "name", { value: fn.name });
  return wrapper as unknown as F;
}

// 给一张操作表的每个操作套上跟踪，键就是操作名。
// 约束只写 object：写成函数签名会让泛型操作（inset<T> 之类）按约束实例化，丢掉泛型。
export function traceOps<T extends object>(ops: T): T {
  const out: Record<string, unknown> = {};
  const table = ops as Record<string, (...args: never[]) => unknown>;
  for (const key of Object.keys(table)) out[key] = traced(key as OpName, table[key]!);
  return out as T;
}

// ===================== 一步 =====================

function runTraced(rec: Recorder, op: OpName, fn: (...a: never[]) => unknown, self: unknown, args: readonly unknown[]): unknown {
  const stack = new Error().stack;
  const frames = stack === undefined ? [] : stackFrames(stack);
  const site = frames[0] === undefined ? null : { file: frames[0].file, line: frames[0].line, column: frames[0].column };
  const part = partOf(frames);
  const inputs = placeablesIn(args);
  const wasUsable = inputs.map((o) => o.life.consumedBy === null);
  let result: unknown;
  rec.depth++;
  try {
    result = fn.apply(self, args as never[]);
  } catch (e) {
    rec.error = { index: rec.steps.length, op, label: labelOf(op, args), site, part, error: e };
    throw e;
  } finally {
    rec.depth--;
  }
  const outputs = placeablesIn([result]);
  const isDecl = DECL_OPS.has(op);
  if (outputs.length === 0 && !isDecl) return result;
  const index = rec.steps.length;
  const newFaces: Record<string, number[]> = {};
  for (const o of outputs) {
    rec.live.set(o.name, o);
    noteFaces(rec, o, index, newFaces);
  }
  inputs.forEach((o, i) => {
    if (wasUsable[i] === true && o.life.consumedBy !== null && rec.live.get(o.name) === o) rec.live.delete(o.name);
  });
  const objects = isDecl && outputs.length === 0 ? inputs.map((o) => o.name) : outputs.map((o) => o.name);
  rec.steps.push(
    Object.freeze({
      index,
      op,
      label: labelOf(op, args),
      site,
      part,
      objects: Object.freeze([...new Set(objects)]),
      newFaces: Object.freeze(newFaces),
      live: Object.freeze([...rec.live].map(([name, object]) => Object.freeze({ name, object }))),
    }),
  );
  return result;
}

// 不在某个操作里的报错（源代码自己抛的、装配时报的）：位置取报错自己带的，没有就取它的调用栈里最靠内的源。
function looseError(rec: Recorder, e: unknown): TraceError {
  const err = e as { site?: { file?: unknown; line?: unknown; column?: unknown }; step?: unknown; stack?: unknown };
  const isObj = err !== null && typeof err === "object";
  const s = isObj ? err.site : undefined;
  let site: TraceSite | null =
    s !== undefined && s !== null && typeof s.file === "string" && typeof s.line === "number"
      ? { file: s.file, line: s.line, column: typeof s.column === "number" ? s.column : 0 }
      : null;
  if (site === null && isObj && typeof err.stack === "string") site = siteFromStack(err.stack);
  const label = isObj && typeof err.step === "string" ? err.step : "build";
  return { index: rec.steps.length, op: null, label, site, part: null, error: e };
}

// 部件函数：调用处所在的那个函数。
// 写在 build 里的是 "build"；匿名函数、认不出时为 null。
function partOf(frames: readonly StackFrame[]): string | null {
  return frames[0]?.fn ?? null;
}

// ===================== 面是哪一步造的 =====================

// 一块面按内容认：名字加各个点的坐标（不看点的下标和起点），挪了位置、换了名字、改了形状的都算新面。
function faceKey(mesh: MeshData, f: MeshData["faces"][number]): string {
  const pts = f.verts.map((v) => mesh.positions[v]!.join(",")).sort();
  return `${f.names.join(" ")}|${pts.join(";")}`;
}

function noteFaces(rec: Recorder, obj: Placeable, index: number, newFaces: Record<string, number[]>): void {
  if (obj.kind === "assembly") {
    for (const p of obj.parts) noteFaces(rec, p, index, newFaces);
    return;
  }
  if (rec.faceSteps.has(obj.mesh)) return;
  const before = rec.born.get(obj.name) ?? new Map<string, number[]>();
  const now = new Map<string, number[]>();
  const steps: number[] = [];
  obj.mesh.faces.forEach((f, i) => {
    const key = faceKey(obj.mesh, f);
    const prev = before.get(key);
    const step = prev !== undefined && prev.length > 0 ? prev.shift()! : index;
    if (step === index) (newFaces[obj.name] ??= []).push(i);
    steps.push(step);
    const list = now.get(key);
    if (list === undefined) now.set(key, [step]);
    else list.push(step);
  });
  rec.born.set(obj.name, now);
  rec.faceSteps.set(obj.mesh, Object.freeze(steps));
}

// ===================== 参数里的物体、这一步的写法 =====================

function isPlaceable(v: unknown): v is Placeable {
  if (v === null || typeof v !== "object") return false;
  const k = (v as { kind?: unknown }).kind;
  return (k === "solid" || k === "cage" || k === "assembly") && typeof (v as { name?: unknown }).name === "string";
}

// 参数（或返回值）里的物体：本身、或一组里的（一组可以再套一组）。
function placeablesIn(values: readonly unknown[]): Placeable[] {
  const out: Placeable[] = [];
  const visit = (v: unknown): void => {
    if (isPlaceable(v)) out.push(v);
    else if (Array.isArray(v)) for (const x of v) visit(x);
  };
  for (const v of values) visit(v);
  return out;
}

function num(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return String(Number(n.toFixed(4)));
}

function argText(v: unknown, depth: number): string {
  if (typeof v === "string") return quote(v);
  if (typeof v === "number") return num(v);
  if (typeof v === "boolean" || v === null || v === undefined) return String(v);
  if (typeof v === "function") return v.name !== "" ? v.name : "函数";
  if (isPlaceable(v)) return v.name;
  if (Array.isArray(v)) {
    if (depth > 1) return "[…]";
    const items = v.slice(0, 6).map((x) => argText(x, depth + 1));
    return `[${items.join(", ")}${v.length > 6 ? ", …" : ""}]`;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("origin" in o && "x" in o && "y" in o && "z" in o) return "框";
    const kind = o["kind"];
    // defineMaterial 的结果写它的名字（源里一般是同名的变量）。
    if (kind === "material" && typeof o["name"] === "string") return o["name"];
    if (typeof kind === "string") return `${kind}(…)`;
    if (depth > 1) return "{…}";
    const keys = Object.keys(o);
    const items = keys.slice(0, 6).map((k) => `${k}: ${argText(o[k], depth + 1)}`);
    return `{${items.join(", ")}${keys.length > 6 ? ", …" : ""}}`;
  }
  return String(v);
}

function labelOf(op: OpName, args: readonly unknown[]): string {
  let n = args.length;
  while (n > 0 && args[n - 1] === undefined) n--;
  return `${op}(${args.slice(0, n).map((a) => argText(a, 0)).join(", ")})`;
}
