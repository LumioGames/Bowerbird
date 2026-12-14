// 出自 LGAsset plugin/framework/assembly/index.ts（feat/lga-v6 e1e41bd）
// 装配和声明的入口：源代码用的 material、assembly、joint，加展开装配树（build.ts）和三角化（triangulate.ts）。
// assemblyOps 用 satisfies 对齐 types.ts 的 AssemblyOps；各操作也有具名导出，给内核的对外入口和测试用。
// 源代码用的三个声明操作套一层跟踪（core/trace.ts，默认关着，关着时结果不变）。
// LGAsset 这里还有 texture、preset、buildAsset、layoutUv 和材质库，都不搬。

import type { AssemblyOps } from "../types.js";
import { traceOps } from "../core/trace.js";
import * as declare from "./declare.js";

export { expandLive, expandTree, rootAssembly, type TreeNode, type TreeNodeKind } from "./build.js";
export { MATERIAL_DEFAULTS, isMaterialRef, materialSpec, namedMaterial, type MaterialSpec } from "./declare.js";
export { cornerNormals, triangulateFace } from "./triangulate.js";

export const assemblyOps = Object.freeze(
  traceOps({ material: declare.material, assembly: declare.assembly, joint: declare.joint }),
) satisfies AssemblyOps;

export const { material, assembly, joint } = assemblyOps;
