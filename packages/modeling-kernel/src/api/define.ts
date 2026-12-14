// 出自 LGAsset plugin/framework/core/asset.ts 的 defineAsset（feat/lga-v6 e1e41bd），改写
// 模型源的两个定义：defineModel（源的默认导出，由 defineAsset 改来：params 可以不写，没有多级 LOD）和新写的 defineMaterial。
// 两个都在源的顶层调用，那时还没有在运行：这里只把定义和调用栈原样记下，不抛错；到 runModel 和 material 那一步才检查，
// 报错的位置指回调用它们的那一行（调用栈要在 runModel 里按 sites 才认得出哪一帧是源）。

import type { MaterialRef, MaterialValues, Model, ModelDef, ParamsSpec, SourceSite } from '../types.js'
import { checkParams } from '../core/asset.js'
import { ModelingError } from '../core/error.js'
import { assertObjectName, siteFromStack } from '../core/life.js'

/** Marks what defineModel returned; Symbol.for so that a second copy of the kernel still recognises it. */
const MODEL_TAG = Symbol.for('bowerbird:modeling/model')

function stackHere(): string | null {
  return new Error().stack ?? null
}

/** 定义一个模型，模型源的默认导出。结果是冻结的：{ kind: 'model', def, stack }。 */
export function defineModel(def: ModelDef): Model {
  return Object.freeze({ kind: 'model' as const, def, stack: stackHere(), [MODEL_TAG]: true })
}

/** 定义一种材质：名字就是成品里的材质名；数值不写的取默认值。贴图路径相对调用它的那份源。 */
export function defineMaterial(name: string, values?: MaterialValues): MaterialRef {
  return Object.freeze({ kind: 'material' as const, name, defined: true, values: values ?? Object.freeze({}), stack: stackHere() })
}

/** 是不是 defineModel 的结果。 */
export function isModel(v: unknown): v is Model {
  return typeof v === 'object' && v !== null && (v as Record<symbol, unknown>)[MODEL_TAG] === true && (v as { kind?: unknown }).kind === 'model'
}

/** 查好的模型定义。 */
export interface CheckedModel {
  readonly name: string
  readonly params: ParamsSpec
  readonly build: (p: Record<string, number>) => unknown
  /** defineModel 那一行；认不出调用栈时为 null。 */
  readonly site: SourceSite | null
}

/**
 * 查 defineModel 收到的定义（要在 withSites 里调，位置才认得出）：模型名格式不对抛 CODE-012；没有 build 抛 CODE-001；
 * 参数表不合法抛 CODE-006。报错的位置是 defineModel 那一行。
 */
export function checkModel(model: Model): CheckedModel {
  const site = model.stack === null ? null : siteFromStack(model.stack)
  const at = <T>(fn: () => T): T => {
    try {
      return fn()
    } catch (e) {
      if (e instanceof ModelingError && e.site === undefined && site !== null) throw new ModelingError({ ...e, site })
      throw e
    }
  }
  const def = model.def as Partial<ModelDef> | null
  if (typeof def !== 'object' || def === null) {
    throw new ModelingError({
      code: 'CODE-001',
      site: site ?? undefined,
      step: 'defineModel',
      problem: 'defineModel 没收到定义',
      fix: "写成 defineModel({ name: 'stool', params: { … }, build(p) { … } })；没有参数就不写 params",
    })
  }
  at(() => assertObjectName(def.name as string, '模型名', 'defineModel'))
  if (typeof def.build !== 'function') {
    throw new ModelingError({
      code: 'CODE-001',
      site: site ?? undefined,
      object: def.name,
      step: 'defineModel',
      problem: def.build === undefined ? '定义里缺 build' : 'build 不是函数',
      fix: '补上 build(p) { … return assembly(名, [部件…]) }',
    })
  }
  const params = def.params ?? {}
  at(() => checkParams(params))
  return Object.freeze({ name: def.name as string, params, build: def.build.bind(def), site })
}
