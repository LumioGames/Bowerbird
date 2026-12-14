/**
 * Runs a model source's default export and hands back the model, its steps and parameter table, or the one error
 * (contract.ts). 在跟踪里跑 build（core/trace.ts），参数先取参数表的默认值再盖上 opts.params；untilStep 到了就停，
 * 模型是那一步之后还在的物体，各挂在根下面。报错一律转成 ModelError：ModelingError 带着它的错误码和句子，
 * 别的异常是 thrown；位置按 opts.sites 从调用栈里认。同样的输入，结果相同。
 * 这次运行的 entry、files、build 里攒下的提醒（底模带骨骼、带动画、贴图带不过来）和「谁装着谁」的记录（ADR-130）放在
 * core/run-context.ts 里，只活到这次运行结束（出错也一样），两次运行之间不留状态。build 交回的装配体要能整件用：
 * 已经用掉的、拆开了的报 CODE-010（assembly/build.ts 的 rootAssembly）。
 */
import type { ModelError, RunOutcome, SourceSite, StepRecord } from '../contract.js'
import type { Placeable } from '../types.js'
import { checkModel, isModel, type CheckedModel } from '../api/define.js'
import { expandLive, expandTree, rootAssembly, type TreeNode } from '../assembly/index.js'
import { resolveParams } from '../core/asset.js'
import { ModelingError } from '../core/error.js'
import { siteFromStack, withSites } from '../core/life.js'
import { runWarnings, withRunContext } from '../core/run-context.js'
import { makeScope, runInScope } from '../core/scope.js'
import { recordTrace, type TraceStep } from '../core/trace.js'
import { toBuilt } from './to-built.js'

type Ok = Omit<Extract<RunOutcome, { ok: true }>, 'ms'>
type Failed = Omit<Extract<RunOutcome, { ok: false }>, 'ms'>

export function runModel(
  entryDefault: unknown,                                  // 入口源默认导出的东西
  opts: {
    entry: string
    files: Readonly<Record<string, Uint8Array>>
    params?: Readonly<Record<string, number>>
    untilStep?: number
    sites: { prefix: string; lineOffset: number }         // 调用栈里以 prefix 开头的文件名就是源；去掉 prefix、用 pathFromSourceUrl 解回去得路径，行号减 lineOffset
  }
): Ok | Failed {
  return withSites(opts.sites, () => withRunContext({ entry: opts.entry, files: opts.files }, () => run(entryDefault, opts)))
}

function run(entryDefault: unknown, opts: Parameters<typeof runModel>[1]): Ok | Failed {
  if (!isModel(entryDefault)) {
    return failed({
      code: 'no-model',
      message: `${opts.entry} 的默认导出不是 defineModel(...) 的结果。改法：写 export default defineModel({ name, params, build })；只给别的源用的函数的源不能单独运行。`,
      site: null,
      step: null
    }, [])
  }
  let model: CheckedModel
  let params: Readonly<Record<string, number>>
  try {
    model = checkModel(entryDefault)
    params = resolveParams(model.params, opts.params)
  } catch (e) {
    return failed(toModelError(e, null, null), [])
  }
  const until = opts.untilStep
  if (until !== undefined && !(Number.isInteger(until) && until >= 0)) {
    return failed({
      code: 'bad-step',
      message: `只做到第几步要写不小于 0 的整数（实际：${String(until)}）。改法：步骤从 0 起数。`,
      site: null,
      step: null
    }, [])
  }

  const traced = runInScope(makeScope(), () =>
    recordTrace(() => model.build({ ...params }), until === undefined ? {} : { stopAfter: until })
  )
  const { trace } = traced
  if (trace.error !== null) {
    const err = trace.error
    return failed(toModelError(err.error, err.site, err.op === null ? null : err.index), stepRecords(trace.steps, null))
  }

  let nodes: readonly TreeNode[]
  try {
    if (trace.stopped) {
      const last = trace.steps[trace.steps.length - 1]
      nodes = expandLive(model.name, (last?.live ?? []).map((o) => o.object as Placeable))
    } else {
      nodes = expandTree(rootAssembly(traced.value, model.name, model.site))
    }
    const built = toBuilt({ name: model.name, params, nodes, faceSteps: trace.faceSteps, entry: opts.entry, files: opts.files })
    return Object.freeze({
      ok: true as const,
      model: built,
      steps: stepRecords(trace.steps, nodes),
      paramsSpec: model.params,
      warnings: Object.freeze([...runWarnings()])
    })
  } catch (e) {
    return failed(toModelError(e, null, null), stepRecords(trace.steps, null))
  }
}

function failed(error: ModelError, steps: readonly StepRecord[]): Failed {
  return Object.freeze({ ok: false as const, error: Object.freeze(error), steps })
}

/**
 * 一个报错转成 ModelError。ModelingError 带着它的错误码、句子、现有的名字和最接近的一个，位置先取它自己带的；
 * 别的异常是 thrown，句子是它的 message，位置取它的调用栈里最靠内的源。fallback 是跟踪记下的这一步的位置。
 */
function toModelError(e: unknown, fallback: SourceSite | null, step: number | null): ModelError {
  if (e instanceof ModelingError) {
    return {
      code: e.code,
      message: e.message,
      site: e.site ?? fallback,
      step,
      ...(e.validNames === undefined ? {} : { names: Object.freeze([...e.validNames]) }),
      ...(e.closest === undefined ? {} : { closest: e.closest })
    }
  }
  const err = e as { message?: unknown; stack?: unknown } | null
  const message = typeof err === 'object' && err !== null && typeof err.message === 'string' ? err.message : String(e)
  const site = typeof err === 'object' && err !== null && typeof err.stack === 'string' ? siteFromStack(err.stack) : null
  return { code: 'thrown', message, site: site ?? fallback, step }
}

/** 跟踪的步骤转成 StepRecord：物体名换成模型里的全名（模型里没有的，比如被布尔用掉的工具，写它的名字）。 */
function stepRecords(steps: readonly TraceStep[], nodes: readonly TreeNode[] | null): readonly StepRecord[] {
  const pathOf = new Map<string, string>()
  for (const n of nodes ?? []) {
    if (n.object !== null && !pathOf.has(n.object.name)) pathOf.set(n.object.name, n.path)
  }
  return Object.freeze(steps.map((s) => Object.freeze({
    index: s.index,
    op: s.op,
    label: s.label,
    site: s.site === null ? null : Object.freeze({ file: s.site.file, line: s.site.line, column: s.site.column }),
    parts: Object.freeze(s.objects.map((name) => pathOf.get(name) ?? name))
  })))
}
