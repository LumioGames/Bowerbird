/**
 * Timing for the static reader: a 10 000-line model source is read in under 50 ms, without running it. The source mixes
 * what the scanner has to step over (comments, strings, templates with substitutions, regular expressions, division).
 * The first call is timed, so the budget covers a cold start, not only a warmed-up loop.
 */
import { describe, expect, it } from 'vitest'
import { readSourceInfo, setParamDefault } from '../read-source.js'

const LINES = 10_000
const BUDGET_MS = 50
const PARAMS = 300

function bigSource(): string {
  const lines = [
    "import { defineModel, defineMaterial, box, bevel, at, local, assembly, importGlb } from 'bowerbird:modeling'",
    "import { legs } from './legs.model.ts'",
    '',
    "const oak = defineMaterial('oak', { color: '#8a5a2b', roughness: 0.7, colorMap: 'tex/oak.png' })",
    "const base = importGlb('base', '../base/crate.glb')",
    ''
  ]
  let helpers = 0
  while (lines.length < LINES / 2) {
    const h = helpers++
    lines.push(
      `/** Helper ${h}: a rail with a bevelled top. import { no } from './no.model.ts' */`,
      `export function rail${h}(name: string, length: number) {`,
      "  const m = /rail-(\\d+)\\/x/.exec(name)            // 一行一步：一个叫 rail 的方盒",
      "  let part = box(`${name}-${m ? m[1] : 'x'}`, length / 2, 0.03, 0.03)",
      "  part = bevel(part, 'top', 0.004) /* 按名字选边，倒角 */",
      `  return at(part, local(part, { y: length * ${h % 7} / 10 - 0.5e-2 }))`,
      '}',
      ''
    )
  }
  lines.push('export default defineModel({', "  name: 'big',", '  params: {')
  for (let k = 0; k < PARAMS; k++) lines.push(`    p${k}: { default: ${(k % 10) / 10}, min: -${k}, max: ${k + 1}.5 },`)
  lines.push('  },', '  build(p) {', '    const parts = [base, ...legs(4)]')
  while (lines.length < LINES - 3) {
    const k = lines.length
    lines.push(`    parts.push(rail${k % helpers}('r${k}', p.p${k % PARAMS} + 0.1)) // 第 ${k} 行`)
  }
  lines.push("    return assembly('big', parts)", '  },', '})')
  return lines.join('\n')
}

describe('static reader timing', () => {
  it(`reads a ${LINES}-line source in under ${BUDGET_MS} ms`, () => {
    const src = bigSource()
    expect(src.split('\n')).toHaveLength(LINES)

    const t0 = performance.now()
    const info = readSourceInfo(src)
    const cold = performance.now() - t0

    const warm: number[] = []
    for (let k = 0; k < 5; k++) {
      const t = performance.now()
      readSourceInfo(src)
      warm.push(performance.now() - t)
    }
    const t1 = performance.now()
    const written = setParamDefault(src, 'p299', 0.25)
    const write = performance.now() - t1
    console.log(`static reader, ${LINES} lines (${(src.length / 1024).toFixed(0)} KiB): first read ${cold.toFixed(1)} ms, ` +
      `warm best ${Math.min(...warm).toFixed(1)} ms, setParamDefault ${write.toFixed(1)} ms`)

    expect(info.isModelSource).toBe(true)
    expect(info.hasDefaultModel).toBe(true)
    expect(info.name).toBe('big')
    expect(Object.keys(info.params ?? {})).toHaveLength(PARAMS)
    expect(info.params?.p13).toEqual({ default: 0.3, min: -13, max: 14.5 })
    expect(info.imports).toEqual(['./legs.model.ts'])
    expect(info.files).toEqual(['tex/oak.png', '../base/crate.glb'])
    expect(written).not.toBeNull()
    expect(cold).toBeLessThan(BUDGET_MS)
    expect(write).toBeLessThan(BUDGET_MS)
  })

  it('stays linear on deeply nested or unclosed brackets', () => {
    const depth = 20_000
    const cases: Array<[string, string]> = [
      ['nested calls', `${'importGlb('.repeat(depth)}'a.glb'${')'.repeat(depth)}`],
      ['unclosed calls', 'importGlb('.repeat(depth)],
      ['unclosed params', `export default defineModel({ params: ${'{ a: '.repeat(depth)}`],
      ['nested params', `export default defineModel({ params: { a: ${'{ a: '.repeat(depth)}1${' }'.repeat(depth)} } })`]
    ]
    for (const [label, src] of cases) {
      const t = performance.now()
      readSourceInfo(src)
      setParamDefault(src, 'a', 1)
      const ms = performance.now() - t
      console.log(`static reader, ${label} (${depth} deep): ${ms.toFixed(1)} ms`)
      expect(ms, label).toBeLessThan(BUDGET_MS)
    }
  })
})
