/**
 * Linking the sources of one run inside the sandbox's worker (modeling-plugin.md「引用别的文件」, ADR-122). The worker
 * is a plain one, not a module worker (a module worker cannot import one blob: module from another, see the plan's
 * 「已经验证过的」), so the sources are joined here: each, already CommonJS (transform.ts), is made into a function once
 * and called once. A source may require only `bowerbird:modeling` (the kernel, handed in as `builtins`) and the other
 * `*.model.ts` of the run, by a relative path; anything else, a source that is not among the run's, and a ring of
 * sources are refused with a `LinkError` that says which file and line asked for it.
 *
 * Each source's code ends with `//# sourceURL=bbsrc:///<path>`, so a stack trace names it as `bbsrc:///<path>:<line>`,
 * two lines below the line of the source (the two lines `new Function` puts in front of the body). The path is written
 * percent-encoded (`sourceUrlPath`: V8 drops a sourceURL with any whitespace in it) and decoded when a frame is read
 * (`pathFromSourceUrl`), the same pair the kernel's stack reading uses.
 */
import { resolveSourcePath } from '@bowerbird/modeling-kernel/static/read-source'
import { pathFromSourceUrl, sourceUrlPath } from '@bowerbird/modeling-kernel/static/source-url'
import type { SourceSite } from '@bowerbird/modeling-kernel/contract'

/** What a source's file name starts with in a stack trace. */
export const SOURCE_URL_PREFIX = 'bbsrc:///'
/** How many lines a source's line is below in a stack trace: the lines `new Function` adds before the body. */
export const LINE_OFFSET = 2
/** The one module a source gets from outside the library. */
export const KERNEL_SPECIFIER = 'bowerbird:modeling'
const SOURCE_SUFFIX = '.model.ts'

/**
 * A source that cannot be linked. `code`: `import` (a specifier the sandbox does not give), `missing-file` (a source
 * not among the run's), `import-cycle` (sources that import each other in a ring), `syntax` (the engine refused the
 * code). `site`: where the source asked for it, when that is known.
 */
export class LinkError extends Error {
  constructor(readonly code: 'import' | 'missing-file' | 'import-cycle' | 'syntax', message: string, readonly site: SourceSite | null) {
    super(message)
    this.name = 'LinkError'
  }
}

/** The place in a source of a stack frame's text, when the frame is one of the sources (`bbsrc:///<encoded path>:<line>:<col>`). */
function siteInFrame(frame: string): SourceSite | null {
  const at = frame.indexOf(SOURCE_URL_PREFIX)
  if (at < 0) return null
  const m = /^(.+):(\d+):(\d+)\)?\s*$/.exec(frame.slice(at + SOURCE_URL_PREFIX.length))
  if (!m) return null
  return { file: pathFromSourceUrl(m[1]!), line: Number(m[2]) - LINE_OFFSET, column: Number(m[3]) }
}

/** The innermost place in a source on an error's stack; null when no frame is a source's. */
export function siteOf(error: unknown): SourceSite | null {
  const stack = (error as { stack?: unknown } | null)?.stack
  if (typeof stack !== 'string') return null
  for (const frame of stack.split('\n')) {
    const site = siteInFrame(frame)
    if (site) return site
  }
  return null
}

/** Where the source that is calling `require` right now is. */
function callerSite(): SourceSite | null {
  return siteOf(new Error())
}

/** `<file> 第 <line> 行` when the place is known, else the file. */
function where(from: string, site: SourceSite | null): string {
  return site && site.file === from ? `${from} 第 ${site.line} 行` : from
}

interface Loaded { readonly module: { exports: unknown }; done: boolean }

type ModuleFunction = (require: (spec: unknown) => unknown, module: { exports: unknown }, exports: unknown) => void

/**
 * Evaluates the entry and every source it requires, each once, and hands back the entry's default export.
 * `sources`: library path → the source made into CommonJS. `builtins['bowerbird:modeling']` is what that import gives.
 * Throws `LinkError` for what cannot be linked; an error a source throws comes through as it was thrown.
 */
export function evaluateEntry(sources: Record<string, string>, entry: string, builtins: Record<string, unknown>): unknown {
  const loaded = new Map<string, Loaded>()
  const chain: string[] = []                             // the sources being evaluated, outermost first

  function load(path: string, from: string | null, site: SourceSite | null): unknown {
    const hit = loaded.get(path)
    if (hit) {
      if (!hit.done) {
        const ring = [...chain.slice(chain.indexOf(path)), path].join(' → ')
        throw new LinkError('import-cycle', `${where(from ?? path, site)}：源之间的引用成了一个圈（${ring}）。模型源不能互相引用，把共用的部分挪进另一份源，两边都引它。`, site)
      }
      return hit.module.exports
    }
    if (!Object.hasOwn(sources, path)) {
      const message = from === null
        ? `找不到要运行的源 ${path}。`
        : `${where(from, site)}引的 ${path} 找不到：确认它在资产库里、路径写对了。`
      throw new LinkError('missing-file', message, site)
    }
    let fn: ModuleFunction
    try {
      fn = new Function('require', 'module', 'exports', sources[path] + '\n//# sourceURL=' + SOURCE_URL_PREFIX + sourceUrlPath(path)) as ModuleFunction
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      throw new LinkError('syntax', `${path} 有语法错误（${reason}）：改好再运行。`, null)
    }
    const record: Loaded = { module: { exports: {} }, done: false }
    loaded.set(path, record)
    chain.push(path)
    fn.call(record.module.exports, (spec: unknown) => resolve(path, spec), record.module, record.module.exports)
    chain.pop()
    record.done = true
    return record.module.exports
  }

  function resolve(from: string, spec: unknown): unknown {
    const site = callerSite()
    if (spec === KERNEL_SPECIFIER && Object.hasOwn(builtins, KERNEL_SPECIFIER)) return builtins[KERNEL_SPECIFIER]
    if (typeof spec === 'string' && (spec.startsWith('./') || spec.startsWith('../'))) {
      const target = resolveSourcePath(from, spec)
      if (target !== null && target.endsWith(SOURCE_SUFFIX)) return load(target, from, site)
    }
    throw new LinkError('import', `${where(from, site)}引了「${String(spec)}」：只能引 bowerbird:modeling 和资产库里别的 *.model.ts（相对路径，写全后缀）。`, site)
  }

  const exports = load(entry, null, null)
  return exports !== null && typeof exports === 'object' ? (exports as { default?: unknown }).default : undefined
}
