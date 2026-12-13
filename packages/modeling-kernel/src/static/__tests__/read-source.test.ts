import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSourceInfo, resolveSourcePath, setParamDefault } from '../read-source.js'

/** The stool from modeling-plugin.md「源的写法」, verbatim. */
const STOOL = `import { defineModel, defineMaterial, box, cylinder, bevel, material, at, local, assembly } from 'bowerbird:modeling'

const oak = defineMaterial('oak', { color: '#8a5a2b', roughness: 0.7 })

export default defineModel({
  name: 'stool',
  params: {
    height: { default: 0.45, min: 0.3, max: 0.6 },
    seat: { default: 0.32, min: 0.2, max: 0.5 },
  },
  build(p) {
    let seat = cylinder('seat', p.seat, 0.03)            // 一行一步：一个叫 seat 的圆柱
    seat = bevel(seat, 'top', 0.004)                      // 按名字选边，倒角
    material(seat, oak)
    const leg = box('leg', 0.03, p.height - 0.03, 0.03)
    material(leg, oak)
    seat = at(seat, local(leg, { y: p.height - 0.03 }))   // 摆在腿的顶面上
    return assembly('stool', [seat, leg])
  },
})
`

/** A model source with the given defineModel object body (between the braces). */
function model(body: string, head = ''): string {
  return `import { defineModel, box } from 'bowerbird:modeling'\n${head}\nexport default defineModel({\n${body}\n  build() { return box('b', 1, 1, 1) },\n})\n`
}

describe('readSourceInfo', () => {
  it('reads the stool from the design document', () => {
    expect(readSourceInfo(STOOL)).toEqual({
      isModelSource: true,
      hasDefaultModel: true,
      name: 'stool',
      params: {
        height: { default: 0.45, min: 0.3, max: 0.6 },
        seat: { default: 0.32, min: 0.2, max: 0.5 }
      },
      imports: [],
      files: []
    })
  })

  it('lists two imported sources and a texture, as written', () => {
    const shelf = [
      "import { defineModel, defineMaterial, box, material, assembly } from 'bowerbird:modeling'",
      "import { legs } from './legs.model.ts'",
      'import type { Trim } from "../shared/trim.model.ts"',
      '',
      "const pine = defineMaterial('pine', { color: '#c8a165', colorMap: 'tex/pine.png' })",
      '',
      'export default defineModel({',
      "  name: 'shelf',",
      '  build() {',
      "    const body = box('body', 1, 2, 0.4)",
      '    material(body, pine)',
      "    return assembly('shelf', [body, ...legs(4)])",
      '  },',
      '})',
      ''
    ].join('\n')
    const info = readSourceInfo(shelf)
    expect(info.imports).toEqual(['./legs.model.ts', '../shared/trim.model.ts'])
    expect(info.files).toEqual(['tex/pine.png'])
    expect(info.name).toBe('shelf')
    expect(info.params).toEqual({})
    expect(info.isModelSource).toBe(true)
    expect(info.hasDefaultModel).toBe(true)
  })

  it('reads the base models and maps a source names, and skips the ones that are not string literals', () => {
    const src = [
      "import { defineModel, defineMaterial, importGlb, assembly } from 'bowerbird:modeling'",
      "const metal = defineMaterial('metal', { metalness: 1, normalMap: './tex/metal-n.png', 'colorMap': `tex/metal.png` })",
      "const odd = defineMaterial('odd', { colorMap: dir + '/odd.png', normalMap: name })",
      'export default defineModel({',
      '  build() {',
      "    const crate = importGlb('crate', '../base/crate.glb')",
      '    const part = importGlb(`part${1 + 1}`, "./parts/p.glb")',
      "    const skipped = importGlb('x', dir + '/a.glb')",
      "    const alone = importGlb('only-a-name')",
      "    const again = importGlb('crate2', '../base/crate.glb')",
      "    return assembly('m', [crate, part])",
      '  },',
      '})'
    ].join('\n')
    expect(readSourceInfo(src).files).toEqual(['./tex/metal-n.png', 'tex/metal.png', '../base/crate.glb', './parts/p.glb'])
  })

  it('reads the base-mesh sample (fixtures/imported.model.ts): its one data file is the base, as written', () => {
    const text = fs.readFileSync(path.resolve(import.meta.dirname, '../../../fixtures/imported.model.ts'), 'utf8')
    const info = readSourceInfo(text)
    expect(info).toMatchObject({ isModelSource: true, hasDefaultModel: true, name: 'imported', imports: [], files: ['./base.glb'] })
    expect(info.params).toEqual({ height: { default: 0.9, min: 0.3, max: 2 } })
    expect(resolveSourcePath('props/imported.model.ts', info.files[0]!)).toBe('props/base.glb')
  })

  it('does not count import, export or defineModel written in comments and strings', () => {
    const src = [
      "// import { a } from './c1.model.ts'",
      "/* import { b } from './c2.model.ts'",
      "   import { box } from 'bowerbird:modeling'",
      "   export default defineModel({ name: 'in-comment' }) */",
      "const s1 = 'import x from \"./s1.model.ts\"'",
      'const s2 = "import y from \'./s2.model.ts\'"',
      "const s3 = `import z from './s3.model.ts'",
      "export default defineModel({ name: 'in-template' })`",
      "const kernel = 'bowerbird:modeling'",
      "const texture = { note: \"colorMap: 'tex/no.png'\" }"
    ].join('\n')
    expect(readSourceInfo(src)).toEqual({
      isModelSource: false,
      hasDefaultModel: false,
      name: null,
      params: null,
      imports: [],
      files: []
    })
  })

  it('tells division from regular expressions and follows nested template literals', () => {
    const src = [
      "import { box } from 'bowerbird:modeling'",
      "const half = 0.9 / 2 // import { no } from './no1.model.ts'",
      "const w = half / 2 // import { no } from './no2.model.ts'",
      'const r = /a\\/*b/',
      "import { leg } from './leg.model.ts'",
      "const q = /[/'\"]/.source // */ import { no } from './no3.model.ts'",
      "const t = `a ${ `b ${ { k: '}' }.k }` } c` // import { no } from './no4.model.ts'",
      "import { arm } from './arm.model.ts'",
      'const ratio = (half) / 2 // `',
      "import { rung } from './rung.model.ts'",
      'const last = [half][0] / 2 // `',
      "import { foot } from './foot.model.ts'",
      'function f() { return /`/.test(t) }',
      "import { hand } from './hand.model.ts'"
    ].join('\n')
    expect(readSourceInfo(src).imports).toEqual(['./leg.model.ts', './arm.model.ts', './rung.model.ts', './foot.model.ts', './hand.model.ts'])
  })

  it('collects only relative specifiers, from every static import and re-export form', () => {
    const src = [
      "import * as m from 'bowerbird:modeling'",
      "import three from 'three'",
      "import base, { a as b } from './a.model.ts'",
      "import * as ns from '../ns.model.ts'",
      "import './side-effect.model.ts'",
      "import type { T } from './types.model.ts'",
      "import { 'odd name' as odd } from './odd.model.ts'",
      "export * from './all.model.ts'",
      "export * as more from './more.model.ts'",
      "export { x, y as z } from './xyz.model.ts'",
      "export type { U } from './u.model.ts'",
      "import again from './a.model.ts'",
      "import abs from '/abs.model.ts'",
      "const lazy = import('./dynamic.model.ts')",
      'const meta = import.meta',
      "const obj = { import: './key.model.ts' }",
      'export { local }',
      "export const from = './const.model.ts'"
    ].join('\n')
    expect(readSourceInfo(src).imports).toEqual([
      './a.model.ts', '../ns.model.ts', './side-effect.model.ts', './types.model.ts', './odd.model.ts',
      './all.model.ts', './more.model.ts', './xyz.model.ts', './u.model.ts'
    ])
  })

  it('knows a model source by any import from bowerbird:modeling, and only by an import', () => {
    expect(readSourceInfo("import * as m from 'bowerbird:modeling'").isModelSource).toBe(true)
    expect(readSourceInfo('import type { Model } from "bowerbird:modeling"').isModelSource).toBe(true)
    expect(readSourceInfo("import 'bowerbird:modeling'").isModelSource).toBe(true)
    expect(readSourceInfo("import { box } from './box.model.ts'").isModelSource).toBe(false)
    expect(readSourceInfo("export * from 'bowerbird:modeling'").isModelSource).toBe(false)
    expect(readSourceInfo("const m = import('bowerbird:modeling')").isModelSource).toBe(false)
    expect(readSourceInfo('').isModelSource).toBe(false)
  })

  it('reads a source that only exports helpers as a model source without a default model', () => {
    const src = [
      "import { box, cylinder } from 'bowerbird:modeling'",
      '',
      'export function leg(name: string, h: number) {',
      '  return box(name, 0.03, h, 0.03)',
      '}',
      "export const rung = (n: string) => cylinder(n, 0.01, 0.4)",
      'export default leg',
      "const notExported = defineModel({ name: 'hidden' })"
    ].join('\n')
    expect(readSourceInfo(src)).toEqual({
      isModelSource: true,
      hasDefaultModel: false,
      name: null,
      params: null,
      imports: [],
      files: []
    })
  })

  it('reads a model defined through a namespace import', () => {
    const src = "import * as m from 'bowerbird:modeling'\nexport default m.defineModel({ name: 'ns', params: { w: { default: 1, min: 0, max: 2 } } as const, build() { return m.importGlb('b', './b.glb') } })\n"
    const info = readSourceInfo(src)
    expect(info.hasDefaultModel).toBe(true)
    expect(info.name).toBe('ns')
    expect(info.params).toEqual({ w: { default: 1, min: 0, max: 2 } })
    expect(info.files).toEqual(['./b.glb'])
    const at = src.indexOf('default: 1') + 'default: '.length
    expect(setParamDefault(src, 'w', 1.5)).toBe(src.slice(0, at) + '1.5' + src.slice(at + 1))
  })

  it('reads name and params only from the first level of the defineModel object', () => {
    const nested = model("  params: { width: { default: 1, min: 0, max: 2, name: 'inner' } },\n  meta: { name: 'deep', params: {} },")
    expect(readSourceInfo(nested).name).toBeNull()
    expect(readSourceInfo(nested).params).toEqual({ width: { default: 1, min: 0, max: 2 } })
    const later = model("  meta: { name: 'deep' },\n  name: 'outer',")
    expect(readSourceInfo(later).name).toBe('outer')
    expect(readSourceInfo(later).params).toEqual({})
  })

  it('accepts quoted keys', () => {
    const src = model(`  'name': "quoted",\n  "params": { 'w': { "default": 1, 'min': 0, max: 2 }, "two words": { default: 3, min: 3, max: 3 } },`)
    const info = readSourceInfo(src)
    expect(info.name).toBe('quoted')
    expect(info.params).toEqual({ w: { default: 1, min: 0, max: 2 }, 'two words': { default: 3, min: 3, max: 3 } })
  })

  it('reads negative numbers and the other forms of numeric literal', () => {
    const src = model([
      '  params: {',
      '    a: { default: -1, min: - 2.5, max: -.5 },',
      '    b: { default: 1_000, min: 1e-3, max: 5. },',
      '    c: { default: 0x10, min: 0b11, max: 0o7 },',
      '    d: { default: /* why */ 0, min: -0.25e1, max: 1.5E+2 },',
      '  },'
    ].join('\n'))
    expect(readSourceInfo(src).params).toEqual({
      a: { default: -1, min: -2.5, max: -0.5 },
      b: { default: 1000, min: 0.001, max: 5 },
      c: { default: 16, min: 3, max: 7 },
      d: { default: 0, min: -2.5, max: 150 }
    })
  })

  it('ignores keys besides default, min and max in a parameter', () => {
    const src = model("  params: { w: { label: 'Width', default: 1, step: 0.1, min: 0, max: 2 } },")
    expect(readSourceInfo(src).params).toEqual({ w: { default: 1, min: 0, max: 2 } })
  })

  it('gives null params when a default, min or max is not a numeric literal', () => {
    const cases = [
      'h: { default: 0.3 + 0.1, min: 0, max: 1 }',
      'h: { default: p, min: 0, max: 1 }',
      "h: { default: '1', min: 0, max: 1 }",
      'h: { default: 1n, min: 0, max: 1 }',
      'h: { default: +1, min: 0, max: 1 }',
      'h: { default: --1, min: 0, max: 1 }',
      'h: { default: (1), min: 0, max: 1 }',
      'h: { default: 017, min: 0, max: 1 }',
      'h: { default: 1 as number, min: 0, max: 1 }',
      'h: { default: 1, min: 0 }',
      'h: { default: 1, min: 0, max: 1, ...more }',
      'h: { default, min: 0, max: 1 }',
      'h: { get default() { return 1 }, min: 0, max: 1 }',
      'h: base',
      'h',
      '...shared',
      '[key]: { default: 1, min: 0, max: 1 }',
      'ok: { default: 1, min: 0, max: 1 }, h: { default: 0.3 + 0.1, min: 0, max: 1 }'
    ]
    for (const item of cases) {
      expect(readSourceInfo(model(`  params: { ${item} },`)).params, item).toBeNull()
    }
    expect(readSourceInfo(model('  params: shared,')).params).toBeNull()
    expect(readSourceInfo(model('  params,')).params).toBeNull()
  })

  it('gives empty params when there are none, and null when there is no default model to read', () => {
    expect(readSourceInfo(model("  name: 'plain',")).params).toEqual({})
    expect(readSourceInfo(model('  params: {},')).params).toEqual({})
    expect(readSourceInfo("import { defineModel } from 'bowerbird:modeling'\nexport default defineModel(config)\n")).toMatchObject({
      hasDefaultModel: true, name: null, params: null
    })
  })

  it('gives a null name unless it is written as a string literal', () => {
    expect(readSourceInfo(model("  name: 'a' + 'b',")).name).toBeNull()
    expect(readSourceInfo(model('  name: NAME,')).name).toBeNull()
    expect(readSourceInfo(model('  name,')).name).toBeNull()
    expect(readSourceInfo(model("  get name() { return 'x' },")).name).toBeNull()
    expect(readSourceInfo(model('  name: `tpl-${1}`,')).name).toBeNull()
    expect(readSourceInfo(model('  name: `plain-template`,')).name).toBe('plain-template')
    expect(readSourceInfo(model("  name: 'it\\'s \\u0041',")).name).toBe("it's A")
  })

  it('lets a later key or spread decide, as JavaScript does', () => {
    expect(readSourceInfo(model("  name: 'first',\n  name: 'second',")).name).toBe('second')
    expect(readSourceInfo(model("  name: 'first',\n  ...base,"))).toMatchObject({ name: null, params: null })
    expect(readSourceInfo(model("  ...base,\n  name: 'mine',"))).toMatchObject({ name: 'mine', params: null })
    expect(readSourceInfo(model("  ...base,\n  name: 'mine',\n  params: {},"))).toMatchObject({ name: 'mine', params: {} })
    expect(readSourceInfo(model('  params: { w: { default: 1, min: 0, max: 2 }, w: { default: 3, min: 0, max: 4 } },')).params).toEqual({
      w: { default: 3, min: 0, max: 4 }
    })
  })

  it('still recognises a model source that does not parse', () => {
    const broken = STOOL.replace('material(seat, oak)', "material(seat, oak)) { let = = ( 'unterminated").replace('return assembly', '/* never closed')
    const info = readSourceInfo(broken)
    expect(info.isModelSource).toBe(true)
    expect(info.hasDefaultModel).toBe(true)
    expect(info.name).toBe('stool')
    const missingBrace = "import { box, defineModel from 'bowerbird:modeling'\nimport { legs } from './legs.model.ts'\n"
    expect(readSourceInfo(missingBrace)).toMatchObject({ isModelSource: true, imports: ['./legs.model.ts'] })
  })

  it('never throws, and keeps the import line it has seen, wherever the text is cut', () => {
    const firstLine = STOOL.indexOf('\n')
    for (let cut = 0; cut <= STOOL.length; cut++) {
      const info = readSourceInfo(STOOL.slice(0, cut))
      expect(info.isModelSource).toBe(cut >= firstLine)
      expect(setParamDefault(STOOL.slice(0, cut), 'height', 0.5) === null || cut > STOOL.indexOf('0.45')).toBe(true)
    }
  })

  it('never throws on noise', () => {
    const alphabet = ['import', 'export', 'default', 'defineModel', 'from', 'params', 'name', 'default:', "'", '"', '`', '${', '}', '{', '(', ')', '[', ']',
      '/', '*', '\\', '-', '.', ',', ':', '0', '1.5', 'e', 'x', '\n', '\r', ' ', '//', '/*', '*/', 'é', '\u2028', '\ud83d', '#!']
    let seed = 12345
    const next = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed }
    for (let k = 0; k < 2000; k++) {
      let s = k % 2 === 0 ? STOOL.slice(0, next() % STOOL.length) : ''
      const len = next() % 60
      for (let j = 0; j < len; j++) s += alphabet[next() % alphabet.length]
      expect(() => readSourceInfo(s)).not.toThrow()
      expect(() => setParamDefault(s, 'height', -1.25)).not.toThrow()
    }
  })

  it('handles a byte order mark, a hashbang, CRLF line ends and non-ASCII names', () => {
    const src = '\ufeff#!/usr/bin/env node\r\nimport { 盒子 } from \'bowerbird:modeling\'\r\nimport { 腿 } from \'./腿.model.ts\'\r\nexport default defineModel({ name: \'凳子\', params: { 高度: { default: 1, min: 0, max: 2 } } })\r\n'
    expect(readSourceInfo(src)).toMatchObject({ isModelSource: true, hasDefaultModel: true, name: '凳子', imports: ['./腿.model.ts'], params: { 高度: { default: 1, min: 0, max: 2 } } })
  })
})

describe('resolveSourcePath', () => {
  it('resolves against the folder of the source', () => {
    expect(resolveSourcePath('props/a/x.model.ts', '../lib/legs.model.ts')).toBe('props/lib/legs.model.ts')
    expect(resolveSourcePath('props/stool.model.ts', './legs.model.ts')).toBe('props/legs.model.ts')
    expect(resolveSourcePath('props/stool.model.ts', 'tex/wood.png')).toBe('props/tex/wood.png')
    expect(resolveSourcePath('props/stool.model.ts', './a/./b/../c.png')).toBe('props/a/c.png')
    expect(resolveSourcePath('stool.model.ts', './base.glb')).toBe('base.glb')
    expect(resolveSourcePath('a/b/x.model.ts', '../../top.glb')).toBe('top.glb')
  })

  it('gives null for a path that leaves the library or is not a library path', () => {
    expect(resolveSourcePath('a/x.model.ts', '../../etc')).toBeNull()
    expect(resolveSourcePath('stool.model.ts', '../base.glb')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', '..')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', '/etc/passwd')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', 'tex\\wood.png')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', 'bowerbird:modeling')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', 'https://example.com/a.png')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', 'C:/tex/a.png')).toBeNull()
    expect(resolveSourcePath('a/x.model.ts', '')).toBeNull()
  })
})

describe('setParamDefault', () => {
  /** Asserts that `after` is `before` with the characters at [start, end) replaced by `insert`, and nothing else. */
  function expectSplice(before: string, after: string, start: number, end: number, insert: string): void {
    expect(after.slice(0, start)).toBe(before.slice(0, start))
    expect(after.slice(start, start + insert.length)).toBe(insert)
    expect(after.slice(start + insert.length)).toBe(before.slice(end))
  }

  it('changes only the characters of that default', () => {
    const at = STOOL.indexOf('0.45')
    const out = setParamDefault(STOOL, 'height', 0.5)
    expect(out).not.toBeNull()
    expectSplice(STOOL, out!, at, at + 4, '0.5')
    expect(readSourceInfo(out!).params).toEqual({ height: { default: 0.5, min: 0.3, max: 0.6 }, seat: { default: 0.32, min: 0.2, max: 0.5 } })
    const seatAt = STOOL.indexOf('0.32')
    expectSplice(STOOL, setParamDefault(STOOL, 'seat', 0.25)!, seatAt, seatAt + 4, '0.25')
  })

  it('writes the shortest decimal that reads back as the value', () => {
    const at = STOOL.indexOf('0.45')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', 0.45000000000000001)!, at, at + 4, '0.45')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', 0.1 + 0.2)!, at, at + 4, '0.30000000000000004')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', 2)!, at, at + 4, '2')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', 1e21)!, at, at + 4, '1e+21')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', 5e-7)!, at, at + 4, '5e-7')
    expectSplice(STOOL, setParamDefault(STOOL, 'height', -0)!, at, at + 4, '0')
  })

  it('keeps the minus sign and the space after it, and adds or drops the sign only when it changes', () => {
    const src = model('  params: { a: { default: - 1, min: -5, max: 5 }, b: { default: 1, min: -5, max: 5 }, c: { default: -/* c */1, min: -5, max: 5 } },')
    const a = src.indexOf('- 1')
    expectSplice(src, setParamDefault(src, 'a', -2.5)!, a + 2, a + 3, '2.5')
    expectSplice(src, setParamDefault(src, 'a', 3)!, a, a + 3, '3')
    const b = src.indexOf('default: 1') + 'default: '.length
    expectSplice(src, setParamDefault(src, 'b', -0.5)!, b, b + 1, '-0.5')
    const c = src.indexOf('-/* c */1')
    expectSplice(src, setParamDefault(src, 'c', 4)!, c, c + 9, '/* c */4')
  })

  it('replaces other numeric literal forms with a decimal', () => {
    const src = model('  params: { a: { default: 0x10, min: 0, max: 100 } },')
    const a = src.indexOf('0x10')
    expectSplice(src, setParamDefault(src, 'a', 17)!, a, a + 4, '17')
  })

  it('leaves the same text in comments and strings alone', () => {
    const src = model("  params: { height: { default: 0.45, min: 0, max: 1 } },", "// params: { height: { default: 0.45 } }\nconst s = 'height: { default: 0.45 }'")
    const at = src.lastIndexOf('0.45')
    expectSplice(src, setParamDefault(src, 'height', 0.6)!, at, at + 4, '0.6')
  })

  it('writes the default that JavaScript would use when a key is given twice', () => {
    const src = model('  params: { w: { default: 1, min: 0, max: 9 }, w: { default: 2, default: 3, min: 0, max: 9 } },')
    const at = src.indexOf('default: 3') + 'default: '.length
    expectSplice(src, setParamDefault(src, 'w', 7)!, at, at + 1, '7')
  })

  it('gives null when the default is not a numeric literal or cannot be found', () => {
    const sum = model('  params: { h: { default: 0.3 + 0.1, min: 0, max: 1 } },')
    expect(readSourceInfo(sum).params).toBeNull()
    expect(setParamDefault(sum, 'h', 0.5)).toBeNull()
    expect(setParamDefault(model('  params: { h: { default: p, min: 0, max: 1 } },'), 'h', 0.5)).toBeNull()
    expect(setParamDefault(model('  params: { h: { default: 1, min: 0, max: 1 }, ...more },'), 'h', 0.5)).toBeNull()
    expect(setParamDefault(model('  params: { h: { min: 0, max: 1 } },'), 'h', 0.5)).toBeNull()
    expect(setParamDefault(STOOL, 'width', 0.5)).toBeNull()
    expect(setParamDefault(STOOL, 'y', 0.5)).toBeNull()
    expect(setParamDefault(STOOL, 'height', Number.NaN)).toBeNull()
    expect(setParamDefault(STOOL, 'height', Number.POSITIVE_INFINITY)).toBeNull()
    expect(setParamDefault(STOOL.replace('export default ', ''), 'height', 0.5)).toBeNull()
    expect(setParamDefault('', 'height', 0.5)).toBeNull()
  })

  it('still writes a literal default when another parameter is unreadable', () => {
    const src = model('  params: { ok: { default: 1, min: 0, max: 2 }, h: { default: 0.3 + 0.1, min: 0, max: 1 } },')
    const at = src.indexOf('default: 1') + 'default: '.length
    expectSplice(src, setParamDefault(src, 'ok', 2)!, at, at + 1, '2')
  })
})
