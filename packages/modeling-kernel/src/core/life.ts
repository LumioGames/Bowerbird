// 出自 LGAsset plugin/framework/core/life.ts（feat/lga-v6 e1e41bd）
// 物体的名字和生命：起名查重、声明、用掉、检查还能不能用。
// 四个实现模块造物体、收物体时都走这里，不各写一套。

import type { FrameData, ObjectBase, ObjectDecl, ObjectLife, ObjectName, OpName, OpRecord, SourceSite } from "../types.js";
import { ModelingError, formatSite } from "./error.js";
import { IDENTITY_FRAME } from "./math.js";
import { scopeNames } from "./scope.js";
import { pathFromSourceUrl } from "../static/source-url.js";

// 物体名、部件名、模型名：小写英文字母开头，后面是小写英文、数字、下划线。
// 允许数字是因为 at 的副本叫 `<物体名>_<序号>`。
export const OBJECT_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

// 名字格式不对时抛 CODE-012。what 是报错里怎么称呼它（物体名、部件名、模型名）。
export function assertObjectName(name: string, what = "物体名", step?: string): void {
  if (typeof name !== "string" || !OBJECT_NAME_PATTERN.test(name)) {
    throw new ModelingError({
      code: "CODE-012",
      step,
      problem: `${what}「${String(name)}」不是小写英文加下划线`,
      allowed: "小写英文字母开头，后面只用小写英文、数字、下划线，如 lock_plate",
      fix: "改名",
    });
  }
}

// 在当前这次生成里起一个新的物体名：格式不对、或这次生成里已经有了，抛 CODE-012；不在生成范围里抛 CODE-002。
// 造形操作（第一个参数是物体名的那些）、copy 起新名、at 给副本起 `<物体名>_<序号>` 时调用。
// 编辑操作把同一个物体名传下去（`base = bevel(base, ...)`），不再调用它。
export function declareObjectName(name: ObjectName, site: SourceSite | null, step?: string): void {
  assertObjectName(name, "物体名", step);
  const names = scopeNames();
  if (names.has(name)) {
    throw new ModelingError({
      code: "CODE-012",
      site: site ?? undefined,
      step,
      problem: `物体名 ${name} 在这个模型里已经用过了`,
      validNames: [...names].sort(),
      fix: "换一个名字；成对的用 _left、_right 结尾，想要一份副本用 copy(物体, 「新名字」)",
    });
  }
  names.add(name);
}

// 一份空的声明：还没有材质、转轴。
export function newDecl(): ObjectDecl {
  return { material: null, joint: null };
}

// 声明的独立副本：copy、mirror、at、分布器的副本带着原物体的声明，但之后各改各的。
export function copyDecl(decl: ObjectDecl): ObjectDecl {
  return { material: decl.material, joint: decl.joint };
}

// 一份新的生命状态：还没被用掉。
export function newLife(): ObjectLife {
  return { consumedBy: null };
}

// 一次操作的记录。
export function opRecord(op: OpName, site: SourceSite | null): OpRecord {
  return { op, site };
}

// 新物体共有的部分：摆放默认是单位框，声明为空，没被用掉。名字由调用方先用 declareObjectName 起好（或从输入物体传下来）。
export function newObjectBase(name: ObjectName, createdBy: OpRecord, placement: FrameData = IDENTITY_FRAME): ObjectBase {
  return { name, placement, decl: newDecl(), life: newLife(), createdBy };
}

// 不用掉输入的操作：取框、声明、copy，以及不收物体的轮廓、路径、分布器。其余收物体的操作都用掉它收的物体。
const NON_CONSUMING: ReadonlySet<OpName> = new Set<OpName>([
  "face", "bbox", "local", "copy", "material", "joint",
  "rect", "circle", "polygon", "poly", "station", "line", "grid", "ring", "along",
]);

// 这个操作会不会用掉它收的物体。
export function opConsumesInputs(op: OpName): boolean {
  return !NON_CONSUMING.has(op);
}

function siteText(site: SourceSite | null): string {
  return site === null ? "（位置未知）" : formatSite(site);
}

function consumedError(obj: ObjectBase, step: string | undefined, problem: string): ModelingError {
  const by = obj.life.consumedBy!;
  return new ModelingError({
    code: "CODE-010",
    object: obj.name,
    step,
    problem,
    fix: "用那个操作的返回值；想保留原物体，先 copy(原物体, 「新名字」) 再传进去",
  });
}

// 物体还能不能用：已经被用掉就抛 CODE-010，报错写着它在哪一行被哪个操作用掉（报错的位置留给这一步自己的调用处）。
// 取框、声明这类不用掉物体的操作也要先查这一步。
export function assertUsable(obj: ObjectBase, step?: string): void {
  const by = obj.life.consumedBy;
  if (by !== null) {
    throw consumedError(obj, step, `${obj.name} 已经在 ${siteText(by.site)} 被 ${by.op} 用掉了，不能再用`);
  }
}

// 把这一步收的物体标成用掉。先全部检查再一起标：任何一个已经用掉、或同一个物体在这一步里出现两次，
// 都抛 CODE-010，并且一个都不标，不留半截状态。
export function consume(objs: ObjectBase | readonly ObjectBase[], record: OpRecord, step?: string): void {
  const list: readonly ObjectBase[] = Array.isArray(objs) ? objs : [objs as ObjectBase];
  const seen = new Set<ObjectBase>();
  for (const obj of list) {
    assertUsable(obj, step);
    if (seen.has(obj)) {
      throw new ModelingError({
        code: "CODE-010",
        site: record.site ?? undefined,
        object: obj.name,
        step,
        problem: `${obj.name} 在这一步里传了两次；第一次就把它用掉了`,
        fix: "要两份就先 copy(物体, 「新名字」) 一份再传",
      });
    }
    seen.add(obj);
  }
  for (const obj of list) obj.life.consumedBy = record;
}

// ===================== 调用位置 =====================

// 哪些栈帧是源：文件名以 prefix 开头的那些（去掉 prefix、用 pathFromSourceUrl 解回去得资产库里的路径），行号减 lineOffset 得源里的行号。
// 沙箱里每份源带 `//# sourceURL=bbsrc:///<编过码的路径>`（static/source-url.ts：路径里有空白时 V8 不认），
// prefix 是 "bbsrc:///"，lineOffset 是 new Function 自己加的 2 行。
export interface SiteConfig {
  readonly prefix: string;
  readonly lineOffset: number;
}

let sites: SiteConfig | null = null;

// 在给定的认法下跑 fn；出来后（包括出错后）恢复原来的。runModel 用它包住整次运行。
export function withSites<T>(config: SiteConfig, fn: () => T): T {
  const outer = sites;
  sites = config;
  try {
    return fn();
  } finally {
    sites = outer;
  }
}

// 调用栈里源的一帧：函数名（认不出、匿名为 null；去掉 `Object.`、`async ` 这类前缀）、文件、行、列。
export interface StackFrame {
  readonly fn: string | null;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

// 栈里一帧的位置写在一行的末尾：V8 写 `at f (url:行:列)` 或 `at url:行:列`，SpiderMonkey 和 JavaScriptCore 写 `f@url:行:列`。
const LOCATION = /^(.*):(\d+):(\d+)\)?\s*$/;

function frameName(prefix: string): string | null {
  let s = prefix.trim();
  if (s.startsWith("at ")) s = s.slice(3);
  else if (s === "at") s = "";
  if (s.endsWith("(")) s = s.slice(0, -1).trim();
  if (s.endsWith("@")) s = s.slice(0, -1);
  s = s.replace(/^(?:async|new)\s+/, "");
  const dot = s.lastIndexOf(".");
  if (dot >= 0) s = s.slice(dot + 1);
  return /^[A-Za-z_$][\w$]*$/.test(s) ? s : null;
}

// 把调用栈的文字拆成源的各帧（从里往外）；别的帧（内核自己的、宿主的）跳过。没有给认法时一帧也没有。
// 只用于报错和回放里的「在哪一行」，不进生成结果。
export function stackFrames(stack: string, config: SiteConfig | null = sites): StackFrame[] {
  if (config === null || config.prefix === "") return [];
  const out: StackFrame[] = [];
  for (const line of stack.split("\n")) {
    const at = line.indexOf(config.prefix);
    if (at < 0) continue;
    const m = LOCATION.exec(line.slice(at + config.prefix.length));
    if (m === null || m[1] === "") continue;
    const lineNo = Number(m[2]) - config.lineOffset;
    if (lineNo < 1) continue;
    out.push({ fn: frameName(line.slice(0, at)), file: pathFromSourceUrl(m[1]!), line: lineNo, column: Number(m[3]) });
  }
  return out;
}

// 调用栈里最靠内的源的位置；认不出来时返回 null。
export function siteFromStack(stack: string, config: SiteConfig | null = sites): SourceSite | null {
  const f = stackFrames(stack, config)[0];
  return f === undefined ? null : { file: f.file, line: f.line, column: f.column };
}

// 调用内核的那一行源：顺着调用栈往外找第一帧源。栈的格式认不出来、或不在 withSites 里时返回 null。
export function callerSite(): SourceSite | null {
  const stack = new Error().stack;
  return stack === undefined ? null : siteFromStack(stack);
}
