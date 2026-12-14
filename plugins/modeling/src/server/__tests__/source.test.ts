/**
 * The model-source format on the server (U1): which files it claims, what the probe reads from the text, the agent
 * summary and what a browser-drawn thumbnail depends on. The server only reads the text; nothing here runs a source.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileRef, LibraryReader, SettingsReader } from '@bowerbird/plugin-sdk'
import { assetFileFor, fileRefFor, loadPluginForTest, sampleDir } from '@bowerbird/plugin-sdk/testing'
import {
  FORMAT_MODEL_SOURCE, MAX_SOURCE_BYTES, matchModelSource, modelSourceHandler, sourceProbeResult, sourceSummaryText,
  type ModelSourceContext
} from '../source.js'

const ROOT = path.resolve(import.meta.dirname, '../../../../..')
const FIXTURES = path.join(ROOT, 'packages/modeling-kernel/fixtures')
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), 'utf8')
const STOOL = fixture('stool.model.ts')
const RUNAWAY = fixture('runaway.model.ts')
const ESCAPE = fixture('escape.model.ts')

const IMPORT_LINE = "import { defineModel, box } from 'bowerbird:modeling'\n"

const files = sampleDir('bb-modeling-source-')
afterAll(() => files.cleanup())

/** A FileRef for `text` written as `name`, seen at library path `libPath`. */
function refOf(name: string, data: string | Uint8Array, libPath = name): FileRef {
  return fileRefFor(files.write(name, data), libPath)
}

function settings(values: Record<string, unknown> = {}): SettingsReader {
  return { get: <T>(k: string) => values[k] as T | undefined, all: () => ({ ...values }) }
}

/** A library over files written under the sample dir: `paths` maps library paths to file contents. */
function library(paths: Record<string, string> = {}): ModelSourceContext['library'] {
  const abs: Record<string, string> = {}
  for (const [p, text] of Object.entries(paths)) abs[p] = files.write(path.join('lib', p), text)
  const reader = {
    getByPath: async (p: string) => (abs[p] ? ({ id: p } as unknown as AssetDetail) : null),
    filePath: async (id: string) => abs[id] ?? null
  } satisfies Pick<LibraryReader, 'getByPath' | 'filePath'>
  return reader as unknown as ModelSourceContext['library']
}

function handler(over: Partial<ModelSourceContext> = {}) {
  return modelSourceHandler({ library: library(), settings: settings(), modelSettings: settings(), ...over })
}

/** An AssetFile for `text` written as `name` at library path `libPath`. */
function assetOf(name: string, text: string | Uint8Array, libPath = name) {
  return assetFileFor(files.write(name, text), { path: libPath })
}

/* ───────────── match ───────────── */

describe('match: only model sources', () => {
  it('claims a text file named *.model.ts that imports from bowerbird:modeling', async () => {
    expect(await matchModelSource(refOf('stool.model.ts', STOOL))).toEqual({ format: FORMAT_MODEL_SOURCE, confidence: 1 })
    expect(FORMAT_MODEL_SOURCE).toBe('model-source')
  })

  it('claims one that only exports helpers (no default model)', async () => {
    const helpers = IMPORT_LINE + 'export const leg = (h: number) => box(\'leg\', 0.03, h, 0.03)\n'
    expect(await matchModelSource(refOf('legs.model.ts', helpers))).toEqual({ format: 'model-source', confidence: 1 })
  })

  it('does not claim x.model.ts without that import', async () => {
    expect(await matchModelSource(refOf('plain.model.ts', 'export const a = 1\n'))).toBeNull()
    // the words in a comment or a string are not an import
    const commented = "// import { box } from 'bowerbird:modeling'\nexport const s = \"import { box } from 'bowerbird:modeling'\"\n"
    expect(await matchModelSource(refOf('commented.model.ts', commented))).toBeNull()
  })

  it('does not claim a binary .ts (an MPEG transport stream), even when the bytes spell the import', async () => {
    const ts = new Uint8Array([0x47, 0x40, 0x00, 0x10, 0x00, 0x00, 0xb0, 0x0d, ...new TextEncoder().encode(IMPORT_LINE)])
    expect(await matchModelSource(refOf('clip.model.ts', ts))).toBeNull()
    expect(await matchModelSource(refOf('clip.ts', ts))).toBeNull()
  })

  it('does not claim a bundle named x.model.ts', async () => {
    const dir = path.join(files.dir, 'folder.model.ts')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'index.ts'), STOOL)
    const ref = fileRefFor(dir)
    expect(ref.bundle).toBe(true)
    expect(await matchModelSource(ref)).toBeNull()
    expect(await matchModelSource({ ...refOf('stool.model.ts', STOOL), bundle: true })).toBeNull()
  })

  it('does not claim a plain x.ts, a name that only contains .model.ts, or .MODEL.TS', async () => {
    expect(await matchModelSource(refOf('stool.ts', STOOL))).toBeNull()
    expect(await matchModelSource(refOf('stool.model.ts.bak.ts', STOOL))).toBeNull()
    expect(await matchModelSource(refOf('model.ts', STOOL))).toBeNull()
    expect(await matchModelSource(refOf('.model.ts', STOOL))).toBeNull()
    expect(await matchModelSource(refOf('STOOL.MODEL.TS', STOOL))).toBeNull()
  })

  it('reads the import from the head only', async () => {
    const late = 'const pad = 1\n'.repeat(6000) + IMPORT_LINE                // the import starts past 64 KiB
    const ref = refOf('late.model.ts', late)
    expect(ref.head.byteLength).toBe(64 * 1024)
    expect(await matchModelSource(ref)).toBeNull()
  })
})

/* ───────────── probe ───────────── */

describe('probe: read from the text, never run', () => {
  it('reads the stool: two parameters, no imports, a default model', async () => {
    const p = await handler().probe!(assetOf('stool.model.ts', STOOL, 'modeling/stool.model.ts'))
    expect(p.tech).toEqual({ params: 2, imports: 0, hasModel: true })
    expect(p.badge).toBe('2 个参数')
    expect(p.relations).toEqual([])
    expect(p.text).toBe(STOOL)
  })

  it('reads runaway and escape like any other source', async () => {
    const h = handler()
    for (const [name, text] of [['runaway.model.ts', RUNAWAY], ['escape.model.ts', ESCAPE]] as const) {
      const p = await h.probe!(assetOf(name, text, `modeling/${name}`))
      expect(p.tech, name).toEqual({ params: 0, imports: 0, hasModel: true })
      expect(p.badge, name).toBeUndefined()
      expect(p.relations, name).toEqual([])
      expect(p.text, name).toBe(text)
    }
  })

  it('gives a source relation for every import and data file, as library paths', () => {
    const text = [
      "import { defineModel, defineMaterial, importGlb, assembly } from 'bowerbird:modeling'",
      "import { legs } from './parts/legs.model.ts'",
      "import { trim } from '../shared/trim.model.ts'",
      "import { nope } from '../../../../outside.model.ts'",
      "const oak = defineMaterial('oak', { colorMap: 'textures/oak.png', normalMap: '../textures/oak_n.png' })",
      'export default defineModel({',
      "  name: 'chair',",
      '  params: { height: { default: 0.9, min: 0.5, max: 1.2 } },',
      '  build(p) {',
      "    const base = importGlb('base', '/abs/base.glb')",
      "    const back = importGlb('back', './bases/back.glb')",
      "    return assembly('chair', [legs(p.height), trim(), base, back])",
      '  },',
      '})',
      ''
    ].join('\n')
    const p = sourceProbeResult('props/chair/chair.model.ts', text)
    expect(p.tech).toEqual({ params: 1, imports: 3, hasModel: true })
    expect(p.badge).toBe('1 个参数')
    expect(p.relations).toEqual([
      { type: 'source', path: 'props/chair/parts/legs.model.ts', role: '引用的源' },
      { type: 'source', path: 'props/shared/trim.model.ts', role: '引用的源' },
      { type: 'source', path: 'props/chair/textures/oak.png', role: '数据文件' },
      { type: 'source', path: 'props/textures/oak_n.png', role: '数据文件' },
      { type: 'source', path: 'props/chair/bases/back.glb', role: '数据文件' }
    ])
  })

  it('names the same library path once', () => {
    const text = IMPORT_LINE + "import { a } from './a.model.ts'\nimport { b } from './sub/../a.model.ts'\nexport default defineModel({ name: 'x', build() { return box('b', 1, 1, 1) } })\n"
    expect(sourceProbeResult('x.model.ts', text).relations).toEqual([{ type: 'source', path: 'a.model.ts', role: '引用的源' }])
  })

  it('marks a source without a default model as only for referencing', () => {
    const helpers = IMPORT_LINE + "import { trim } from './trim.model.ts'\nexport const leg = (h: number) => box('leg', 0.03, h, 0.03)\n"
    const p = sourceProbeResult('lib/legs.model.ts', helpers)
    expect(p.tech).toEqual({ params: 0, imports: 1, hasModel: false })
    expect(p.badge).toBe('只供引用')
    expect(p.relations).toEqual([{ type: 'source', path: 'lib/trim.model.ts', role: '引用的源' }])
  })

  it('gives no badge for a model without parameters, or whose parameters are not literals', () => {
    const none = IMPORT_LINE + "export default defineModel({ name: 'cube', build() { return box('cube', 1, 1, 1) } })\n"
    expect(sourceProbeResult('cube.model.ts', none)).toMatchObject({ tech: { params: 0, hasModel: true } })
    expect(sourceProbeResult('cube.model.ts', none).badge).toBeUndefined()
    const computed = IMPORT_LINE + "const H = 0.4\nexport default defineModel({ name: 'cube', params: { h: { default: H, min: 0, max: 1 } }, build(p) { return box('cube', 1, p.h, 1) } })\n"
    expect(sourceProbeResult('cube.model.ts', computed)).toMatchObject({ tech: { params: 0, hasModel: true } })
    expect(sourceProbeResult('cube.model.ts', computed).badge).toBeUndefined()
  })

  it(`refuses a source over ${MAX_SOURCE_BYTES} bytes with a sentence naming the file`, async () => {
    expect(MAX_SOURCE_BYTES).toBe(1024 * 1024)
    const big = IMPORT_LINE + '// padding\n'.repeat(Math.ceil(MAX_SOURCE_BYTES / 11))
    const h = handler()
    const asset = assetOf('big.model.ts', big)
    await expect(h.probe!(asset)).rejects.toThrow(/^big\.model\.ts 超过大小上限/)
    await expect(h.summarize!(asset)).rejects.toThrow(/^big\.model\.ts 超过大小上限/)
    // read through asset.read() when the file is not on disk (an older version): the same limit
    const gone = { ...asset, absPath: path.join(files.dir, 'no-such-file.model.ts') }
    await expect(h.probe!(gone)).rejects.toThrow(/^big\.model\.ts 超过大小上限/)
    // exactly at the limit is fine
    const edge = IMPORT_LINE + 'x'.repeat(MAX_SOURCE_BYTES - IMPORT_LINE.length)
    await expect(h.probe!(assetOf('edge.model.ts', edge))).resolves.toMatchObject({ tech: { hasModel: false } })
  })

  it('reads 200 000 open parentheses after the import quickly', async () => {
    const parens = IMPORT_LINE + '('.repeat(200_000)
    const h = handler()
    const t0 = performance.now()
    expect(await h.match(refOf('parens.model.ts', parens))).toEqual({ format: 'model-source', confidence: 1 })
    const p = await h.probe!(assetOf('parens.model.ts', parens))
    expect(p.tech).toEqual({ params: 0, imports: 0, hasModel: false })
    await h.summarize!(assetOf('parens.model.ts', parens))
    expect(performance.now() - t0).toBeLessThan(2000)
  }, 5000)
})

/* ───────────── summary ───────────── */

describe('summarize: name, each parameter, what it refers to — one line each', () => {
  it('summarizes the stool', async () => {
    const s = await handler().summarize!(assetOf('stool.model.ts', STOOL, 'modeling/stool.model.ts'))
    expect(s.text).toBe([
      '名字：stool',
      '参数 height：默认 0.45，范围 0.3 到 0.6',
      '参数 seat：默认 0.32，范围 0.2 到 0.5',
      '引用：没有'
    ].join('\n'))
  })

  it('lists the sources and data files it refers to as library paths, and says which cannot be found', () => {
    const text = [
      "import { defineModel, defineMaterial, importGlb } from 'bowerbird:modeling'",
      "import { legs } from './legs.model.ts'",
      "import { far } from '../../../far.model.ts'",
      "const m = defineMaterial('m', { colorMap: './tex/a.png' })",
      "export default defineModel({ name: 'bench', params: { w: { default: -1, min: -2, max: 0 } }, build(p) { return importGlb('b', '../base.glb') } })",
      ''
    ].join('\n')
    expect(sourceSummaryText('props/bench/bench.model.ts', text)).toBe([
      '名字：bench',
      '参数 w：默认 -1，范围 -2 到 0',
      '引用的源：props/bench/legs.model.ts',
      '引用的源：../../../far.model.ts（在资产库外或写法不对，找不到）',
      '数据文件：props/bench/tex/a.png',
      '数据文件：props/base.glb'
    ].join('\n'))
  })

  it('says when there is no default model, when the name or the parameters cannot be read without running', () => {
    const helpers = IMPORT_LINE + "export const leg = () => box('leg', 1, 1, 1)\n"
    expect(sourceSummaryText('legs.model.ts', helpers)).toBe([
      '名字：没有默认导出的模型，只供别的源引用',
      '引用：没有'
    ].join('\n'))
    const computed = IMPORT_LINE + "const N = 'cube'\nexport default defineModel({ name: N, params: { h: { default: 0.2 + 0.1, min: 0, max: 1 } }, build() { return box('c', 1, 1, 1) } })\n"
    expect(sourceSummaryText('cube.model.ts', computed)).toBe([
      '名字：不是直接写的字符串，运行后才知道',
      '参数：有的默认值或范围不是直接写的数字，运行后才知道',
      '引用：没有'
    ].join('\n'))
    const none = IMPORT_LINE + "export default defineModel({ name: 'cube', build() { return box('c', 1, 1, 1) } })\n"
    expect(sourceSummaryText('cube.model.ts', none)).toBe(['名字：cube', '参数：没有', '引用：没有'].join('\n'))
  })
})

/* ───────────── render inputs ───────────── */

describe('renderInputs: the files a thumbnail depends on, and the time limit', () => {
  it('lists each source it imports (and theirs, in turn) and each data file, then the time limit', async () => {
    const lib = library({
      'props/chair/parts/legs.model.ts': IMPORT_LINE + "import { foot } from '../../shared/foot.model.ts'\nexport const legs = () => importGlb('l', './leg_base.glb')\n",
      'props/shared/foot.model.ts': IMPORT_LINE + "import { legs } from '../chair/parts/legs.model.ts'\nexport const foot = () => defineMaterial('f', { colorMap: 'foot.png' })\n"
    })
    const chair = [
      IMPORT_LINE.trimEnd(),
      "import { legs } from './parts/legs.model.ts'",
      "import { missing } from './missing.model.ts'",
      "const oak = defineMaterial('oak', { colorMap: 'textures/oak.png' })",
      "export default defineModel({ name: 'chair', build() { return legs() } })",
      ''
    ].join('\n')
    const h = handler({ library: lib, settings: settings({ runTimeoutSeconds: 45 }) })
    const inputs = await h.renderInputs!(assetOf('chair.model.ts', chair, 'props/chair/chair.model.ts'))
    expect(inputs).toEqual([
      { path: 'props/chair/parts/legs.model.ts' },
      { path: 'props/chair/missing.model.ts' },
      { path: 'props/shared/foot.model.ts' },
      { path: 'props/chair/textures/oak.png' },
      { path: 'props/chair/parts/leg_base.glb' },
      { path: 'props/shared/foot.png' },
      { value: 'runTimeoutSeconds:45' }
    ])
  })

  it('uses the default time limit of 20 seconds when the setting is not there', async () => {
    const inputs = await handler().renderInputs!(assetOf('stool.model.ts', STOOL, 'modeling/stool.model.ts'))
    expect(inputs).toEqual([{ value: 'runTimeoutSeconds:20' }])
  })

  it('still gives the time limit for a source too big to read', async () => {
    const big = IMPORT_LINE + 'x'.repeat(MAX_SOURCE_BYTES)
    const inputs = await handler({ settings: settings({ runTimeoutSeconds: 5 }) }).renderInputs!(assetOf('huge.model.ts', big))
    expect(inputs).toEqual([{ value: 'runTimeoutSeconds:5' }])
  })

  it('does not follow an imported source over the size limit, but still lists it', async () => {
    const lib = library({ 'a/big.model.ts': IMPORT_LINE + "import { x } from './x.model.ts'\n" + 'y'.repeat(MAX_SOURCE_BYTES) })
    const text = IMPORT_LINE + "import { big } from './big.model.ts'\nexport default defineModel({ name: 'a', build() { return big() } })\n"
    const inputs = await handler({ library: lib }).renderInputs!(assetOf('a.model.ts', text, 'a/a.model.ts'))
    expect(inputs).toEqual([{ path: 'a/big.model.ts' }, { value: 'runTimeoutSeconds:20' }])
  })
})

describe("renderInputs: the model plugin's preview look and thumbnail mode (S2a, ADR-114)", () => {
  const stool = () => assetOf('stool.model.ts', STOOL, 'modeling/stool.model.ts')

  it('thumbnails studio, or not set: the same inputs as before', async () => {
    expect(await handler({ modelSettings: settings({ thumbnails: 'studio', lookdev: 'builtin:night' }) }).renderInputs!(stool())).toEqual([{ value: 'runTimeoutSeconds:20' }])
    expect(await handler({ modelSettings: settings({ lookdev: 'builtin:night' }) }).renderInputs!(stool())).toEqual([{ value: 'runTimeoutSeconds:20' }])
  })

  it('thumbnails preview with the library look builtin:night: the mode and the look, after the time limit', async () => {
    const h = handler({ modelSettings: settings({ thumbnails: 'preview', lookdev: 'builtin:night' }) })
    expect(await h.renderInputs!(stool())).toEqual([
      { value: 'runTimeoutSeconds:20' },
      { value: 'thumbnails:preview' },
      { value: 'look:builtin:night' }
    ])
  })

  it("a library look for the source's folder adds its document", async () => {
    const h = handler({
      modelSettings: settings({
        thumbnails: 'preview',
        lookdev: 'builtin:night',
        lookdevByFolder: [{ folder: 'modeling', lookdev: 'lib:looks/a.lookdev.json' }]
      })
    })
    expect(await h.renderInputs!(stool())).toEqual([
      { value: 'runTimeoutSeconds:20' },
      { value: 'thumbnails:preview' },
      { value: 'look:lib:looks/a.lookdev.json' },
      { path: 'looks/a.lookdev.json' }
    ])
  })

  it('reads the look from the model settings, not from this plugin\'s own', async () => {
    const h = handler({ settings: settings({ thumbnails: 'preview', lookdev: 'builtin:night' }), modelSettings: settings() })
    expect(await h.renderInputs!(stool())).toEqual([{ value: 'runTimeoutSeconds:20' }])
  })
})

/* ───────────── the samples that must not run ───────────── */

describe('runaway and escape are recognised like any other source, without running them', () => {
  it('match, probe, summarize and renderInputs all return at once', async () => {
    const h = handler()
    for (const [name, text, model] of [['runaway.model.ts', RUNAWAY, 'runaway'], ['escape.model.ts', ESCAPE, 'escape']] as const) {
      expect(await h.match(refOf(name, text, `modeling/${name}`))).toEqual({ format: 'model-source', confidence: 1 })
      const asset = assetOf(name, text, `modeling/${name}`)
      expect((await h.probe!(asset)).tech).toEqual({ params: 0, imports: 0, hasModel: true })
      expect((await h.summarize!(asset)).text).toBe([`名字：${model}`, '参数：没有', '引用：没有'].join('\n'))
      expect(await h.renderInputs!(asset)).toEqual([{ value: 'runTimeoutSeconds:20' }])
    }
  }, 2000)
})

/* ───────────── the plugin ───────────── */

describe('the server part', () => {
  it('registers the model-source format next to the sandbox page', async () => {
    const l = await loadPluginForTest(path.join(ROOT, 'plugins/modeling'))
    expect(l.ctx.registered.formats.map(f => f.id)).toEqual(['model-source'])
    expect(l.ctx.registered.routes.map(r => `${r.method} ${r.path}`)).toEqual(['GET sandbox'])
    const h = l.ctx.registered.formats[0]!
    expect(h.thumbnail).toBeUndefined()                                           // thumbnails are drawn in the browser
    expect(await h.match(refOf('stool.model.ts', STOOL))).toEqual({ format: 'model-source', confidence: 1 })
  })

  it('never loads, evaluates or compiles library text (ADR-122)', () => {
    // the words are put together here so this file does not contain them either
    const banned = [['new', 'Function'].join(' '), ['ev', 'al('].join(''), ['imp', 'ort('].join(''), ['node', 'vm'].join(':')]
    const dir = path.join(ROOT, 'plugins/modeling/src')
    const seen: string[] = []
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) seen.push(p)
      }
    }
    walk(path.join(dir, 'server'))
    seen.push(path.join(dir, 'server.ts'))
    expect(seen.some(p => p.endsWith(path.join('server', 'source.ts')))).toBe(true)
    for (const p of seen) {
      const text = fs.readFileSync(p, 'utf8')
      for (const word of banned) expect(text.includes(word), `${path.relative(ROOT, p)} contains ${word}`).toBe(false)
    }
  })
})
