/**
 * What a model source gets from `import { … } from 'bowerbird:modeling'`. Stand-ins until the kernel is moved in
 * (card K1, ADR-125): the names are all here so the sandbox's worker bundles, and every one of them throws.
 */
import type { ParamsSpec } from './contract.js'

/** A stand-in operation: calling it throws until the kernel is moved in. */
function notYet(): (...args: unknown[]) => never {
  return () => { throw new Error('建模内核还没搬进来') }
}

export function defineModel(def: { name: string; params?: ParamsSpec; build(p: Record<string, number>): unknown }): unknown {
  throw new Error('建模内核还没搬进来')
}

export function defineMaterial(name: string, values?: { color?: string; roughness?: number; metallic?: number; colorMap?: string; normalMap?: string }): unknown {
  throw new Error('建模内核还没搬进来')
}

// 截面和路径
export const rect = notYet(), circle = notYet(), polygon = notYet(), poly = notYet(), station = notYet(), line = notYet()
// 实体
export const box = notYet(), cylinder = notYet(), extrude = notYet(), revolve = notYet(), dome = notYet(), loft = notYet(), sweep = notYet()
// 布尔
export const subtract = notYet(), union = notYet(), intersect = notYet()
// 改面改边、控制笼
export const extrudeFaces = notYet(), inset = notYet(), bevel = notYet(), loopCut = notYet(), cage = notYet(), pull = notYet(), crease = notYet(), subdivide = notYet()
// 摆放
export const face = notYet(), bbox = notYet(), local = notYet(), at = notYet(), copy = notYet(), mirror = notYet(), grid = notYet(), ring = notYet(), along = notYet()
// 装配与材质
export const assembly = notYet(), joint = notYet(), material = notYet()
