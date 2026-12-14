// 出自 LGAsset plugin/framework/core/error.ts（feat/lga-v6 e1e41bd）
// 带错误码的报错。
// 内核的所有模块一律抛这里的 ModelingError，不另写报错类，不抛不带错误码的错误。

import type {
  ModelingErrorCode,
  ModelingErrorConstructor,
  ModelingErrorInit,
  ModelingErrorShape,
  ObjectName,
  SourceSite,
} from "../types.js";

// 把代码位置写成报错里的样子：「路径:行号」。
export function formatSite(site: SourceSite): string {
  return `${site.file}:${site.line}`;
}

// 字符串照源里常见的写法用单引号写进句子和步骤的写法里。
export function quote(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

// 去掉句尾的句号，免得拼 message 时出现两个。
function trimStop(s: string): string {
  return s.endsWith("。") ? s.slice(0, -1) : s;
}

// 拼 message：这一步（没有就写物体名）、问题（实际值和范围）、现有的名字、最接近的一个、改法。
// 错误码和位置不进句子：它们在字段里，显示的一方自己拼在前面（「<文件>:<行>:<列> <句子>」）。
function composeMessage(init: ModelingErrorInit): string {
  const who = init.step ?? init.object;
  let text = (who !== undefined ? `${who}：` : "") + trimStop(init.problem);
  if (init.actual !== undefined || init.allowed !== undefined) {
    const parts: string[] = [];
    if (init.actual !== undefined) parts.push(`实际：${String(init.actual)}`);
    if (init.allowed !== undefined) parts.push(`允许：${init.allowed}`);
    text += `（${parts.join("；")}）`;
  }
  text += "。";
  if (init.validNames !== undefined) text += `现有的名字：${init.validNames.length > 0 ? init.validNames.join("、") : "（没有）"}。`;
  if (init.closest !== undefined) text += `是不是想写 ${init.closest}？`;
  text += `改法：${trimStop(init.fix)}`;
  return text + "。";
}

// 带错误码的报错。字段就是构造参数，message 按上面的样子拼好。
export class ModelingError extends Error implements ModelingErrorShape {
  override readonly name = "ModelingError" as const;
  readonly code: ModelingErrorCode;
  readonly site?: SourceSite;
  readonly object?: ObjectName;
  readonly step?: string;
  readonly problem: string;
  readonly actual?: string | number;
  readonly allowed?: string;
  readonly validNames?: readonly string[];
  readonly closest?: string;
  readonly fix: string;

  constructor(init: ModelingErrorInit) {
    super(composeMessage(init));
    this.code = init.code;
    this.site = init.site;
    this.object = init.object;
    this.step = init.step;
    this.problem = init.problem;
    this.actual = init.actual;
    this.allowed = init.allowed;
    this.validNames = init.validNames;
    this.closest = init.closest;
    this.fix = init.fix;
  }
}

// 类型上对齐契约里的构造签名。
ModelingError satisfies ModelingErrorConstructor;

// 两个字符串的编辑距离（插入、删除、替换各算 1）。
function editDistance(a: string, b: string): number {
  let prev = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1);
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

// 在合法名字里找和 name 最接近的一个，给报错的「是不是想写 X？」用。
// 按编辑距离取最小；平手取字典序靠前的，保证同样的输入总给同样的提示。没有候选返回 undefined。
export function closestName(name: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const c of [...candidates].sort()) {
    const d = editDistance(name, c);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}
