/**
 * A model source's TypeScript made into CommonJS for the sandbox's worker (modeling-plugin.md「运行」, ADR-122): sucrase
 * drops the types and turns `import` / `export` into `require` / `exports`, every line where it was, so a line in a
 * stack trace is the line the author wrote (link.ts adds the two lines `new Function` puts in front). Modern syntax
 * (`?.`, `??`, class fields) is left as it is: the browsers the sandbox runs in have it, and the columns stay put.
 */
import { transform } from 'sucrase'
import type { ModelError } from '@bowerbird/modeling-kernel/contract'

export type Converted = { ok: true; code: string } | { ok: false; error: ModelError }

/** Where sucrase says a syntax error is: its `loc` (1-based line and column), else the `(line:column)` it writes. */
function placeOf(e: unknown): { line: number; column: number } | null {
  const loc = (e as { loc?: { line?: unknown; column?: unknown } } | null)?.loc
  if (loc && typeof loc.line === 'number' && typeof loc.column === 'number') return { line: loc.line, column: loc.column }
  const m = /\((\d+):(\d+)\)\s*$/.exec(e instanceof Error ? e.message : '')
  return m ? { line: Number(m[1]), column: Number(m[2]) } : null
}

/** What sucrase says is wrong, without the place it appends. */
function reasonOf(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return text.replace(/\s*\(\d+:\d+\)\s*$/, '').trim() || 'SyntaxError'
}

export function toCommonJs(path: string, text: string): Converted {
  try {
    const out = transform(text, { transforms: ['typescript', 'imports'], disableESTransforms: true })
    return { ok: true, code: out.code }
  } catch (e) {
    const place = placeOf(e)
    const reason = reasonOf(e)
    const message = place
      ? `${path} 第 ${place.line} 行第 ${place.column} 列有语法错误（${reason}）：改好这一处再运行。`
      : `${path} 有语法错误（${reason}）：改好再运行。`
    return { ok: false, error: { code: 'syntax', message, site: place ? { file: path, ...place } : null, step: null } }
  }
}
