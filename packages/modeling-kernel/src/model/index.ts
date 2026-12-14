// 出自 LGAsset plugin/framework/model/index.ts（feat/lga-v6 e1e41bd）
// 传统建模和控制笼的操作：
// 编辑操作在 edit.ts、bevel.ts，控制笼在 cage.ts，细分在 subdivide.ts；这里对齐契约 ModelOps。
// 对外的操作都套一层跟踪（core/trace.ts，默认关着，关着时结果不变）。

import type { ModelOps } from "../types.js";
import { traceOps } from "../core/trace.js";
import * as bevelOps from "./bevel.js";
import * as cageOps from "./cage.js";
import * as editOps from "./edit.js";
import * as subdivideOps from "./subdivide.js";

export { CAGE_MAX_POINTS } from "./common.js";

export const modelOps = traceOps({
  extrudeFaces: editOps.extrudeFaces, inset: editOps.inset, bevel: bevelOps.bevel, loopCut: editOps.loopCut,
  cage: cageOps.cage, pull: cageOps.pull, crease: cageOps.crease, subdivide: subdivideOps.subdivide,
}) satisfies ModelOps;

export const { bevel, cage, crease, extrudeFaces, inset, loopCut, pull, subdivide } = modelOps;
