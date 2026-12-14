// 出自 LGAsset plugin/framework/core/asset.ts（feat/lga-v6 e1e41bd）
// 模型的参数表：查参数表本身（defineModel 收到的 params），和按参数表算出这一次运行用的参数值。
// LGAsset 的 defineAsset 在这里；它改名 defineModel、params 可以不写以后放到 api/define.ts，这里只留参数的两样检查。
// 算参数值（resolveParams）原在 LGAsset 的 assembly/build.ts，和参数表的检查放在一起。

import type { ParamsSpec, ParamValues } from "../types.js";
import { ModelingError, closestName } from "./error.js";

function paramError(key: string, problem: string, actual?: string | number): ModelingError {
  return new ModelingError({
    code: "CODE-006",
    object: key,
    problem: `参数 ${key} ${problem}`,
    actual,
    allowed: "{ default, min, max } 都是有限数，min ≤ default ≤ max",
    fix: "写成 { default: 0.45, min: 0.3, max: 0.6 } 这样",
  });
}

// 参数表不合法抛 CODE-006：每一项都要是 { default, min, max }，三个都是有限数，min ≤ default ≤ max。
export function checkParams(params: unknown): asserts params is ParamsSpec {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new ModelingError({
      code: "CODE-006",
      problem: "params 不是「参数名 → { default, min, max }」",
      actual: Array.isArray(params) ? "数组" : String(params),
      fix: "写成 params: { height: { default: 0.45, min: 0.3, max: 0.6 } }，没有参数就不写",
    });
  }
  const table = params as Record<string, unknown>;
  for (const key of Object.keys(table).sort()) {
    const spec = table[key];
    if (typeof spec !== "object" || spec === null) throw paramError(key, "不是 { default, min, max }", String(spec));
    const { default: def, min, max } = spec as Record<string, unknown>;
    for (const [field, v] of [["default", def], ["min", min], ["max", max]] as const) {
      if (typeof v !== "number" || !Number.isFinite(v)) throw paramError(key, `的 ${field} 不是有限数`, String(v));
    }
    const d = def as number;
    const lo = min as number;
    const hi = max as number;
    if (lo > hi) throw paramError(key, "的 min 大于 max", `min ${lo}，max ${hi}`);
    if (d < lo || d > hi) throw paramError(key, "的默认值不在 min 到 max 之间", d);
  }
}

// 这一次运行用的参数值：先取参数表的默认值，再盖上 given。given 里有没声明的参数、或值不在范围里，抛 CODE-006，
// 句子里说出现有的参数和范围。结果按参数表的顺序，冻结。
export function resolveParams(spec: ParamsSpec, given: Readonly<Record<string, unknown>> | undefined): ParamValues {
  const declared = Object.keys(spec);
  for (const key of Object.keys(given ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      const valid = [...declared].sort();
      throw new ModelingError({
        code: "CODE-006",
        object: key,
        problem: declared.length === 0 ? `这个模型没有声明参数，不能传 ${key}` : `参数 ${key} 没有声明`,
        validNames: valid,
        closest: closestName(key, valid),
        fix: "只传 params 表里声明过的参数；要新的参数先在 defineModel 的 params 里声明",
      });
    }
  }
  const out: Record<string, number> = {};
  for (const key of declared) {
    const s = spec[key]!;
    const v = given !== undefined && Object.prototype.hasOwnProperty.call(given, key) ? given[key] : s.default;
    if (typeof v !== "number" || !Number.isFinite(v) || v < s.min || v > s.max) {
      throw new ModelingError({
        code: "CODE-006",
        object: key,
        problem: `参数 ${key} 超出范围`,
        actual: typeof v === "number" ? v : String(v),
        allowed: `${s.min} 到 ${s.max}`,
        fix: `传 ${s.min} 到 ${s.max} 之间的数，或者不传、用默认值 ${s.default}`,
      });
    }
    out[key] = v;
  }
  return Object.freeze(out);
}
