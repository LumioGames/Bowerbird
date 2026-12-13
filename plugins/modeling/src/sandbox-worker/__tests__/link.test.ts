import { describe, expect, it } from 'vitest'
import { evaluateEntry, LINE_OFFSET, LinkError, siteOf, SOURCE_URL_PREFIX } from '../link.js'
import { toCommonJs } from '../transform.js'

/** A stand-in for the kernel: what `bowerbird:modeling` gives the sources in these tests. */
const KERNEL = {
  defineModel: (def: { name: string }) => ({ model: def.name }),
  box: (name: string) => ({ part: name })
}
const BUILTINS = { 'bowerbird:modeling': KERNEL }

/** Model sources in TypeScript, made into CommonJS the way the worker does. */
function compiled(sources: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [path, text] of Object.entries(sources)) {
    const r = toCommonJs(path, text)
    if (!r.ok) throw new Error(r.error.message)
    out[path] = r.code
  }
  return out
}

function thrown(go: () => unknown): unknown {
  try { go() } catch (e) { return e }
  throw new Error('nothing was thrown')
}

describe('evaluateEntry: linking the sources of one run', () => {
  it('runs the entry with the kernel and hands back its default export', () => {
    const sources = compiled({
      'stool.model.ts': "import { defineModel } from 'bowerbird:modeling'\nexport default defineModel({ name: 'stool' })\n"
    })
    expect(evaluateEntry(sources, 'stool.model.ts', BUILTINS)).toEqual({ model: 'stool' })
  })

  it('links two sources that use each other one way, and evaluates each only once', () => {
    const sources = compiled({
      'furniture/stool.model.ts': [
        "import { defineModel, box } from 'bowerbird:modeling'",
        "import { leg, count } from './parts/legs.model.ts'",
        "import { leg as again } from './parts/legs.model.ts'",
        "import { top } from '../shared/top.model.ts'",
        "export default defineModel({ name: [leg('a'), again('b'), top, count()].join(' ') })"
      ].join('\n'),
      'furniture/parts/legs.model.ts': [
        "import { box } from 'bowerbird:modeling'",
        "import { top } from '../../shared/top.model.ts'",
        'let evaluated = 0',
        'evaluated++',
        "export const leg = (n: string): string => box(n).part + '/' + top",
        'export const count = (): number => evaluated'
      ].join('\n'),
      'shared/top.model.ts': "export const top = 'top'\n"
    })
    expect(evaluateEntry(sources, 'furniture/stool.model.ts', BUILTINS)).toEqual({ model: 'a/top b/top top 1' })
  })

  it('refuses a source that is not among the sources of the run', () => {
    const sources = compiled({
      'stool.model.ts': "import { defineModel } from 'bowerbird:modeling'\nimport { leg } from './nowhere.model.ts'\nexport default defineModel({ name: leg })\n"
    })
    const e = thrown(() => evaluateEntry(sources, 'stool.model.ts', BUILTINS))
    expect(e).toBeInstanceOf(LinkError)
    expect((e as LinkError).code).toBe('missing-file')
    expect((e as LinkError).message).toContain('nowhere.model.ts')
    expect((e as LinkError).site).toMatchObject({ file: 'stool.model.ts', line: 2 })
  })

  it('refuses an entry that is not there', () => {
    const e = thrown(() => evaluateEntry({}, 'gone.model.ts', BUILTINS))
    expect(e).toBeInstanceOf(LinkError)
    expect((e as LinkError).code).toBe('missing-file')
    expect((e as LinkError).message).toContain('gone.model.ts')
  })

  it('refuses a ring of sources and names every one in it', () => {
    const sources = compiled({
      'a.model.ts': "import { b } from './b.model.ts'\nexport const a = (): string => b()\nexport default a\n",
      'b.model.ts': "import { c } from './sub/c.model.ts'\nexport const b = (): string => c()\n",
      'sub/c.model.ts': "import { a } from '../a.model.ts'\nexport const c = (): string => a()\n"
    })
    const e = thrown(() => evaluateEntry(sources, 'a.model.ts', BUILTINS))
    expect(e).toBeInstanceOf(LinkError)
    expect((e as LinkError).code).toBe('import-cycle')
    expect((e as LinkError).message).toContain('a.model.ts → b.model.ts → sub/c.model.ts → a.model.ts')
    expect((e as LinkError).site).toMatchObject({ file: 'sub/c.model.ts', line: 1 })
  })

  it('refuses a source that imports itself', () => {
    const sources = compiled({ 'a.model.ts': "import { x } from './a.model.ts'\nexport const y = x\n" })
    const e = thrown(() => evaluateEntry(sources, 'a.model.ts', BUILTINS)) as LinkError
    expect(e.code).toBe('import-cycle')
    expect(e.message).toContain('a.model.ts → a.model.ts')
  })

  it.each([
    ['fs', "import fs from 'fs'\nexport default fs.readFileSync('x')\n"],
    ['node:child_process', "import { exec } from 'node:child_process'\nexport default exec('ls')\n"],
    ['https://elsewhere.invalid/x.js', "import x from 'https://elsewhere.invalid/x.js'\nexport default x\n"],
    ['./helpers.ts', "import { h } from './helpers.ts'\nexport default h\n"],
    ['../../outside.model.ts', "import { o } from '../../outside.model.ts'\nexport default o\n"],
    ['/abs.model.ts', "import { o } from '/abs.model.ts'\nexport default o\n"]
  ])('refuses %s: only bowerbird:modeling and the other *.model.ts of the library', (spec, text) => {
    const sources = { ...compiled({ 'dir/a.model.ts': text }), 'dir/helpers.ts': 'exports.h = 1' }
    const e = thrown(() => evaluateEntry(sources, 'dir/a.model.ts', BUILTINS))
    expect(e).toBeInstanceOf(LinkError)
    expect((e as LinkError).code).toBe('import')
    expect((e as LinkError).message).toContain('只能引 bowerbird:modeling 和资产库里别的 *.model.ts')
    expect((e as LinkError).message).toContain(spec)
    expect((e as LinkError).site).toMatchObject({ file: 'dir/a.model.ts', line: 1 })
  })

  it('refuses require() written by hand, too', () => {
    const sources = { 'a.model.ts': "'use strict'\nconst fs = require('fs')\nexports.default = fs\n" }
    const e = thrown(() => evaluateEntry(sources, 'a.model.ts', BUILTINS)) as LinkError
    expect(e.code).toBe('import')
    expect(e.site).toMatchObject({ file: 'a.model.ts', line: 2 })
  })

  it('names the file of a source that only the engine finds wrong', () => {
    const e = thrown(() => evaluateEntry({ 'a.model.ts': 'let x = 1\nlet x = 2\n' }, 'a.model.ts', BUILTINS)) as LinkError
    expect(e).toBeInstanceOf(LinkError)
    expect(e.code).toBe('syntax')
    expect(e.message).toContain('a.model.ts')
  })

  it('an error the source throws on its line 3 shows in the stack as bbsrc:///<path>:5 (two lines more)', () => {
    const sources = compiled({
      'furniture/stool.model.ts': "const a: number = 1\nconst b: number = 2\nthrow new Error('boom ' + (a + b))\n"
    })
    const e = thrown(() => evaluateEntry(sources, 'furniture/stool.model.ts', BUILTINS)) as Error
    expect(e).not.toBeInstanceOf(LinkError)
    expect(e.message).toBe('boom 3')
    expect(e.stack).toContain('bbsrc:///furniture/stool.model.ts:5')
    expect(SOURCE_URL_PREFIX).toBe('bbsrc:///')
    expect(LINE_OFFSET).toBe(2)
    expect(siteOf(e)).toEqual({ file: 'furniture/stool.model.ts', line: 3, column: 7 })
  })

  it('a source whose path has a space and brackets still has its file and line (S1b)', () => {
    const path = '道具/凳子 (1).model.ts'
    const sources = compiled({ [path]: "const a: number = 1\nconst b: number = 2\nthrow new Error('boom ' + (a + b))\n" })
    const e = thrown(() => evaluateEntry(sources, path, BUILTINS)) as Error
    expect(e.message).toBe('boom 3')
    expect(siteOf(e)).toMatchObject({ file: path, line: 3 })
  })

  it('the stack of an error in a source another one imported names the inner source first', () => {
    const sources = compiled({
      'a.model.ts': "import { boom } from './b.model.ts'\n\nexport default boom()\n",
      'b.model.ts': "export function boom(): never {\n  throw new Error('inner')\n}\n"
    })
    const e = thrown(() => evaluateEntry(sources, 'a.model.ts', BUILTINS)) as Error
    expect(siteOf(e)).toEqual({ file: 'b.model.ts', line: 2, column: 9 })
    expect(e.stack).toContain('bbsrc:///a.model.ts:5')
  })

  it('siteOf is null for errors that did not come from a source', () => {
    expect(siteOf(new Error('x'))).toBeNull()
    expect(siteOf('just a string')).toBeNull()
    expect(siteOf({ stack: 42 })).toBeNull()
  })
})
