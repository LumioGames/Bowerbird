/**
 * One run inside the sandbox's worker, apart from the worker's globals so it can be tested: first the network check
 * (self-check.ts; when it does not pass the run ends as `sandbox-unsafe` and no source is touched), then every source
 * made into CommonJS (transform.ts), the entry linked and evaluated (link.ts), its default export handed to the
 * kernel's `runModel`, and the time it took added. Whatever goes wrong comes back as the outcome's one error; nothing
 * here throws. entry.ts wires it to the worker's messages.
 */
import type { ModelError, RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import type { runModel } from '@bowerbird/modeling-kernel/run/run-model'
import { evaluateEntry, LINE_OFFSET, LinkError, siteOf, SOURCE_URL_PREFIX } from './link.js'
import type { NetworkCheck } from './self-check.js'
import { toCommonJs } from './transform.js'

export interface ExecuteDeps {
  /** `{ 'bowerbird:modeling': <the kernel's exports> }`. */
  readonly builtins: Record<string, unknown>
  readonly runModel: typeof runModel
  /** The real clock, in milliseconds (sealClocks hands it back). */
  readonly now: () => number
  /** The network check (self-check.ts, ADR-127), made before any source is touched. */
  readonly checkNetwork: () => NetworkCheck
}

/** What a source reads from `Date.now()` and `performance.now()`. */
export const FIXED_TIME = 0

type Failed = Omit<Extract<RunOutcome, { ok: false }>, 'ms'>

function failed(error: ModelError): Failed {
  return { ok: false, error, steps: [] }
}

function textOf(e: unknown): string {
  if (e instanceof Error) return e.message || e.name
  try { return String(e) } catch { return typeof e }
}

/** The network check did not pass: nothing was run. */
function unsafe(reason: string): ModelError {
  return {
    code: 'sandbox-unsafe',
    message: `沙箱的断网没有生效（${reason}），为了安全没有运行模型源。这张页面的内容安全策略没起作用：可能是浏览器扩展或代理改了响应头，也可能是控制浏览器的程序关掉了策略。`,
    site: null,
    step: null
  }
}

/** An error a source threw (or the kernel threw on its behalf), with the innermost place in a source. */
function thrownError(e: unknown, entry: string): ModelError {
  if (e instanceof LinkError) return { code: e.code, message: e.message, site: e.site, step: null }
  const site = siteOf(e)
  const where = site ? `${site.file} 第 ${site.line} 行` : entry
  return { code: 'thrown', message: `${where}抛出了错误：${textOf(e)}`, site, step: null }
}

export function execute(input: RunInput, deps: ExecuteDeps): RunOutcome {
  const began = deps.now()
  const done = (o: Omit<RunOutcome, 'ms'>): RunOutcome => ({ ...o, ms: Math.round(deps.now() - began) }) as RunOutcome
  try {
    // before any source is touched: a sandbox whose network block is not in force runs nothing (ADR-127)
    const network = deps.checkNetwork()
    if (!network.ok) return done(failed(unsafe(network.reason)))
    const entry = input.entry
    // the entry first, so its own mistake is the one reported
    const order = [entry, ...Object.keys(input.sources).filter(p => p !== entry)]
    const code: Record<string, string> = {}
    for (const path of order) {
      if (!Object.hasOwn(input.sources, path)) continue
      const r = toCommonJs(path, input.sources[path]!)
      if (!r.ok) return done(failed(r.error))
      code[path] = r.code
    }
    let entryDefault: unknown
    try {
      entryDefault = evaluateEntry(code, entry, deps.builtins)
    } catch (e) {
      return done(failed(thrownError(e, entry)))
    }
    const out = deps.runModel(entryDefault, {
      entry,
      files: input.files,
      params: input.params,
      untilStep: input.untilStep,
      sites: { prefix: SOURCE_URL_PREFIX, lineOffset: LINE_OFFSET }
    })
    return done(out)
  } catch (e) {
    return done(failed(thrownError(e, input?.entry ?? '')))
  }
}

type Writable = Record<string, unknown>

/** Puts a value on an object so that a source cannot set it back. */
function pin(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: false, configurable: false, enumerable: false })
}

/**
 * Makes the scope deterministic before a source runs (modeling-plugin.md「同一份源永远得出同一个模型」):
 * `Date.now()` and `performance.now()` give FIXED_TIME, `Math.random()` throws. Hands back the real clock, read before.
 */
export function sealClocks(scope: { Date: { now(): number }; performance: { now(): number }; Math: { random(): number } }): () => number {
  const perf = scope.performance
  const realNow = perf.now
  const clock = (): number => realNow.call(perf)
  pin(scope.Date as unknown as Writable, 'now', () => FIXED_TIME)
  pin(perf as unknown as Writable, 'now', () => FIXED_TIME)
  pin(scope.Math as unknown as Writable, 'random', () => { throw new Error('源里不能用不带种子的随机数') })
  return clock
}

/** Every ArrayBuffer under `value` (typed arrays' buffers included), each once: the transfer list of a message. */
export function transferables(value: unknown): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>()
  const seen = new Set<object>()
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object' || seen.has(v)) continue
    seen.add(v)
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) found.add(v.buffer)
      continue
    }
    if (v instanceof ArrayBuffer) { found.add(v); continue }
    for (const key of Object.keys(v)) stack.push((v as Writable)[key])
  }
  return [...found]
}
