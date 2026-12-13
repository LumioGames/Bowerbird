/**
 * What a model source gets from `import { … } from 'bowerbird:modeling'` (ADR-125): the two definitions and the
 * modelling operations moved in from LGAsset's kernel. Only names a source can use live here; running a source is
 * `run/run-model.ts`.
 */
import type { ParamsSpec } from './contract.js'
import * as define from './api/define.js'
import { importOps } from './api/import.js'
import { assemblyOps } from './assembly/index.js'
import { geomOps } from './geom/index.js'
import { modelOps } from './model/index.js'

/** 定义一个模型，模型源的默认导出；params 可以不写。 */
export function defineModel(def: { name: string; params?: ParamsSpec; build(p: Record<string, number>): unknown }): unknown {
  return define.defineModel(def)
}

/** 定义一种材质：名字就是成品里的材质名；colorMap、normalMap 是相对这份源的路径。 */
export function defineMaterial(name: string, values?: { color?: string; roughness?: number; metallic?: number; colorMap?: string; normalMap?: string }): unknown {
  return define.defineMaterial(name, values)
}

// 截面和路径
export const { rect, circle, polygon, poly, station, line } = geomOps
// 实体
export const { box, cylinder, extrude, revolve, dome, loft, sweep } = geomOps
// 布尔
export const { subtract, union, intersect } = geomOps
// 改面改边、控制笼
export const { extrudeFaces, inset, bevel, loopCut, cage, pull, crease, subdivide } = modelOps
// 摆放
export const { face, bbox, local, at, copy, mirror, grid, ring, along } = geomOps
// 装配与材质
export const { assembly, joint, material } = assemblyOps
// 导入底模和整件操作
export const { importGlb, scaleTo, dropLoose, rename } = importOps
