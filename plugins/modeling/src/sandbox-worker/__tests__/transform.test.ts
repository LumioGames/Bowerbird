import { describe, expect, it } from 'vitest'
import { toCommonJs } from '../transform.js'

/** The 1-based line of the first line of `code` that contains `marker`; 0 when none does. */
function lineOf(code: string, marker: string): number {
  return code.split('\n').findIndex(l => l.includes(marker)) + 1
}

describe('toCommonJs: a model source made into CommonJS for the sandbox (sucrase)', () => {
  const SOURCE = [
    "import { defineModel, box } from 'bowerbird:modeling'",          // 1
    "import type { ParamsSpec } from 'bowerbird:modeling'",           // 2
    "import legs from './legs.model.ts'",                              // 3
    'interface Size {',                                                // 4
    '  w: number',                                                     // 5
    '}',                                                               // 6
    'type Pair = [number, number]',                                    // 7
    'const line8: Size = { w: 0.3 } as Size',                          // 8
    'const line9 = (n: number): number => n * 2',                      // 9
    'enum Line10 { A, B }',                                            // 10
    'export default defineModel({',                                    // 11
    "  name: 'line12',",                                               // 12
    '  build(p: Record<string, number>) {',                            // 13
    '    const line14 = box(\'seat\', line8.w, line9(p.h!), legs)',    // 14
    '    return line14 satisfies unknown',                             // 15
    '  },',                                                            // 16
    '})',                                                              // 17
    'export const line18 = Line10.B',                                  // 18
    ''
  ].join('\n')

  it('keeps every line where it was once the types are gone', () => {
    const r = toCommonJs('furniture/stool.model.ts', SOURCE)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.code.split('\n')).toHaveLength(SOURCE.split('\n').length)
    for (const [marker, line] of [['line8', 8], ['line9', 9], ['Line10', 10], ['line12', 12], ['line14', 14], ['line18', 18]] as const) {
      expect(lineOf(r.code, marker), marker).toBe(line)
    }
    expect(lineOf(r.code, "require('bowerbird:modeling')")).toBe(1)
    expect(lineOf(r.code, "require('./legs.model.ts')")).toBe(3)
    // the types are gone, the imports became require calls, the default export is `exports.default`
    expect(r.code).not.toMatch(/interface|ParamsSpec|: number|as Size|satisfies/)
    expect(r.code).toMatch(/exports\.\s*default\s*=/)
  })

  it('leaves modern syntax as it is, so columns stay where the author wrote them', () => {
    const r = toCommonJs('a.model.ts', 'const a: { b?: { c: number } } | null = null\nconst d = a?.b?.c ?? 1\n')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.code.split('\n')[1]).toBe('const d = a?.b?.c ?? 1')
  })

  it('turns a syntax error into a ModelError with its line and column (1-based)', () => {
    const r = toCommonJs('furniture/stool.model.ts', 'const a = 1\nconst b: = 2\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error.code).toBe('syntax')
    expect(r.error.site).toEqual({ file: 'furniture/stool.model.ts', line: 2, column: 10 })
    expect(r.error.step).toBeNull()
    expect(r.error.message).toContain('furniture/stool.model.ts')
    expect(r.error.message).toContain('第 2 行第 10 列')
    expect(r.error.message).not.toMatch(/\(\d+:\d+\)/)
  })

  it('finds the line of an error further down', () => {
    const r = toCommonJs('b.model.ts', 'const a = 1\n\n\nconst b = (\nconst c = 3\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error.site).toEqual({ file: 'b.model.ts', line: 5, column: 1 })
  })
})
