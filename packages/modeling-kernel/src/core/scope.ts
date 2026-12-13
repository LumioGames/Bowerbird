// 出自 LGAsset plugin/framework/core/scope.ts（feat/lga-v6 e1e41bd）
// 生成范围：这一次运行用哪一档，以及由档位决定的旋钮（一整圈的分段数、控制笼的细分级数、倒角段数）。
// 源代码的操作不带 ctx，造形、细分、倒角只能从这里取分段数和级数。
// LGAsset 里档位就是多级 LOD；这里只留作内部实现，runModel 固定用最细的一档（第 0 档）。
// 范围是一个栈：runModel 用 runInScope 包住 build；嵌套时里层优先，出来后（包括出错后）一定恢复外层。
// 每一层范围还带一张「这次运行里已经起过的物体名」，物体名查重用它；范围结束这张表就丢掉，两次运行之间不留状态。

import type { BuildScope, LodKnobs, ScopeOps } from "../types.js";
import { ModelingError } from "./error.js";

// 一共几档。
export const LOD_COUNT = 3;

// 各档的旋钮，下标就是档位：一整圈的分段数、控制笼的细分级数、倒角段数（null 是照代码写的）。
export const LOD_KNOBS: readonly LodKnobs[] = Object.freeze([
  Object.freeze({ circleSegments: 24, subdivisionLevels: 2, bevelSegments: null }),
  Object.freeze({ circleSegments: 12, subdivisionLevels: 1, bevelSegments: 1 }),
  Object.freeze({ circleSegments: 8, subdivisionLevels: 0, bevelSegments: 0 }),
]);

// 显式写分段数时允许的最小值：少于 3 段围不成面。
export const MIN_CIRCLE_SEGMENTS = 3;

// 取某一档的旋钮。lod 不是 0 到 LOD_COUNT-1 的整数时抛 ASM-008（内核自己用错了才会有）。
export function knobsForLod(lod: number): LodKnobs {
  if (!Number.isInteger(lod) || lod < 0 || lod >= LOD_COUNT) {
    throw new ModelingError({
      code: "ASM-008",
      problem: "档位超出范围",
      actual: lod,
      allowed: `0 到 ${LOD_COUNT - 1} 的整数`,
      fix: "档位 0 是最细的一档",
    });
  }
  return LOD_KNOBS[lod]!;
}

// 拼一个生成范围；不给档位就是最细的一档。
export function makeScope(lod = 0): BuildScope {
  return Object.freeze({ lod, knobs: knobsForLod(lod) });
}

// 栈里的一层：范围本身，加这次生成里起过的物体名。
interface ScopeFrame {
  readonly scope: BuildScope;
  readonly names: Set<string>;
}

const stack: ScopeFrame[] = [];

function topFrame(): ScopeFrame {
  const top = stack[stack.length - 1];
  if (top === undefined) {
    throw new ModelingError({
      code: "CODE-002",
      problem: "在 build 外面造了几何（造形、细分、起物体名都只能在 build 和它调用的函数里做）",
      fix: "把这一步挪进 build，或挪进由 build 调用的函数；不要在文件顶层造几何",
    });
  }
  return top;
}

// 当前这次生成的范围；不在任何 runInScope 里时抛 CODE-002。
export function currentScope(): BuildScope {
  return topFrame().scope;
}

// 在给定范围里跑 fn，返回它的结果。fn 抛错时先恢复外层再把错误原样往上抛（不吞、不包）。
export function runInScope<T>(scope: BuildScope, fn: () => T): T {
  stack.push({ scope, names: new Set<string>() });
  try {
    return fn();
  } finally {
    stack.pop();
  }
}

// 当前这次生成里已经起过的物体名（只给 life.ts 查重用）。不在范围里抛 CODE-002。
export function scopeNames(): Set<string> {
  return topFrame().names;
}

// 一整圈取几段：源代码显式写了就用写的，没写按当前档位取。
// 写的不是不小于 3 的整数时抛 GEOM-002；没写又不在范围里抛 CODE-002。
export function circleSegments(explicit?: number): number {
  if (explicit !== undefined) {
    if (!Number.isInteger(explicit) || explicit < MIN_CIRCLE_SEGMENTS) {
      throw new ModelingError({
        code: "GEOM-002",
        problem: "分段数不合法",
        actual: explicit,
        allowed: `不小于 ${MIN_CIRCLE_SEGMENTS} 的整数`,
        fix: "segments 写一整圈的段数，或者不写、取默认的段数",
      });
    }
    return explicit;
  }
  return currentScope().knobs.circleSegments;
}

// 倒角实际取几段：第 0 档照代码写的，往后各档不超过旋钮给的段数。0 表示这一档不倒角。
// written 由调用方先校验（bevel 的 segments 默认 1）。不在范围里抛 CODE-002。
export function bevelSegments(written: number): number {
  const knob = currentScope().knobs.bevelSegments;
  return knob === null ? written : Math.min(written, knob);
}

// 类型上对齐契约。
({ currentScope, runInScope }) satisfies ScopeOps;
