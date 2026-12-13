/**
 * runModel on the stool sample (fixtures/stool.model.ts): two parts, the height follows the parameter, replaying the
 * first step, a misspelt edge name, parameter errors, and two runs giving byte-identical arrays.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import stool from '../../../fixtures/stool.model.ts'
import type { BuiltModel, RunOutcome } from '../../contract.js'
import { partNodes, worldBounds } from '../../contract-util.js'
import { runModel } from '../run-model.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures')
const STOOL_TEXT = fs.readFileSync(path.join(FIXTURES, 'stool.model.ts'), 'utf8')
/** Stack frames in the fixtures folder are the sources; their path is the file name. */
const sites = { prefix: FIXTURES + '/', lineOffset: 0 }
const ENTRY = 'stool.model.ts'

type Ok = Extract<RunOutcome, { ok: true }>
type Failed = Extract<RunOutcome, { ok: false }>

function run(def: unknown, extra: { params?: Record<string, number>; untilStep?: number; entry?: string; prefix?: string } = {}) {
  return runModel(def, {
    entry: extra.entry ?? ENTRY,
    files: {},
    ...(extra.params === undefined ? {} : { params: extra.params }),
    ...(extra.untilStep === undefined ? {} : { untilStep: extra.untilStep }),
    sites: extra.prefix === undefined ? sites : { prefix: extra.prefix, lineOffset: 0 },
  })
}

function ok(outcome: ReturnType<typeof run>): Omit<Ok, 'ms'> {
  if (!outcome.ok) throw new Error(`应当运行成功，实际报错 ${outcome.error.code}：${outcome.error.message}`)
  return outcome
}

function failed(outcome: ReturnType<typeof run>): Omit<Failed, 'ms'> {
  if (outcome.ok) throw new Error('应当报错，实际运行成功')
  return outcome
}

const partPaths = (m: BuiltModel): string[] => partNodes(m).map((i) => m.nodes[i]!.path)
const height = (m: BuiltModel): number => m.bounds.max[1] - m.bounds.min[1]

/** The 1-based line of the first line containing `text`. */
function lineOf(text: string, needle: string): number {
  const i = text.split('\n').findIndex((l) => l.includes(needle))
  if (i < 0) throw new Error(`找不到「${needle}」`)
  return i + 1
}

describe('凳子', () => {
  it('跑出两个部件 seat、leg，包围盒的高等于参数 height', () => {
    const out = ok(run(stool))
    expect(partPaths(out.model).sort()).toEqual(['leg', 'seat'])
    expect(out.model.name).toBe('stool')
    expect(out.model.params).toEqual({ height: 0.45, seat: 0.32 })
    expect(out.paramsSpec).toEqual({ height: { default: 0.45, min: 0.3, max: 0.6 }, seat: { default: 0.32, min: 0.2, max: 0.5 } })
    expect(height(out.model)).toBeCloseTo(0.45, 9)
    expect(out.model.bounds.min[1]).toBeCloseTo(0, 9)
    // 每个部件在模型空间里的高：腿从地面到座下，座在腿的顶面上
    const byPath = new Map(partNodes(out.model).map((i) => [out.model.nodes[i]!.path, worldBounds(out.model, i)]))
    expect(byPath.get('leg')!.max[1]).toBeCloseTo(0.42, 6)
    expect(byPath.get('seat')!.min[1]).toBeCloseTo(0.42, 6)
    expect(byPath.get('seat')!.max[1]).toBeCloseTo(0.45, 6)
  })

  it('材质 oak 只一份，两个部件都指向它', () => {
    const { model } = ok(run(stool))
    expect(model.materials).toEqual([{ name: 'oak', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true }])
    for (const i of partNodes(model)) expect(model.nodes[i]!.material).toBe(0)
    expect(model.images).toEqual([])
  })

  it('每一步的操作名、写法、行号和部件', () => {
    const { steps } = ok(run(stool))
    expect(steps.map((s) => s.op)).toEqual(['cylinder', 'bevel', 'material', 'box', 'material', 'at', 'assembly'])
    expect(steps.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(steps[1]!.label).toBe("bevel(seat, 'top', 0.004)")
    expect(steps[1]!.site).toEqual({ file: ENTRY, line: lineOf(STOOL_TEXT, "bevel(seat, 'top'"), column: expect.any(Number) })
    expect(steps[3]!.site?.line).toBe(lineOf(STOOL_TEXT, "box('leg'"))
    expect(steps[0]!.parts).toEqual(['seat'])
    expect(steps[3]!.parts).toEqual(['leg'])
    expect(steps[6]!.parts).toEqual(['stool'])
  })

  it('每块面记着是哪一步造的：倒角新做的面是第 1 步，腿的面是第 3 步', () => {
    const { model } = ok(run(stool))
    const seat = model.nodes.find((n) => n.path === 'seat')!.mesh!
    const leg = model.nodes.find((n) => n.path === 'leg')!.mesh!
    expect(new Set(leg.faces.map((f) => f.step))).toEqual(new Set([3]))
    expect(seat.faces.some((f) => f.step === 0)).toBe(true)
    expect(seat.faces.filter((f) => f.names.includes('bevel')).every((f) => f.step === 1)).toBe(true)
    expect(seat.faces.some((f) => f.names.includes('bevel'))).toBe(true)
  })

  it('untilStep: 0 只有 seat', () => {
    const out = ok(run(stool, { untilStep: 0 }))
    expect(partPaths(out.model)).toEqual(['seat'])
    expect(out.steps.length).toBe(1)
    expect(out.model.nodes[0]!.kind).toBe('group')
    expect(out.model.nodes[1]!.parent).toBe(0)
    // 还没声明材质
    expect(out.model.nodes[1]!.material).toBe(null)
  })

  it('untilStep 停在最后一步：和整个跑完一样', () => {
    const full = ok(run(stool))
    const last = ok(run(stool, { untilStep: full.steps.length - 1 }))
    expect(partPaths(last.model)).toEqual(partPaths(full.model))
    expect(last.steps.length).toBe(full.steps.length)
  })

  it("把 'top' 改成 'topp'：报错带 closest: 'top'，site.line 是那一行", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-k1-'))
    const text = STOOL_TEXT.replace("bevel(seat, 'top', 0.004)", "bevel(seat, 'topp', 0.004)")
    expect(text).not.toBe(STOOL_TEXT)
    const file = path.join(dir, 'stool-topp.model.ts')
    fs.writeFileSync(file, text)
    const mod = (await import(pathToFileURL(file).href)) as { default: unknown }
    const out = failed(run(mod.default, { prefix: dir + '/', entry: 'stool-topp.model.ts' }))
    expect(out.error.code).toBe('NAME-002')
    expect(out.error.closest).toBe('top')
    expect(out.error.names).toContain('top')
    expect(out.error.site?.file).toBe('stool-topp.model.ts')
    expect(out.error.site?.line).toBe(lineOf(text, "bevel(seat, 'topp'"))
    expect(out.error.step).toBe(1)
    expect(out.error.message).toContain('topp')
    expect(out.error.message).not.toMatch(/LGA-|AC-\d/)
    expect(out.steps.length).toBe(1)
  })

  it('params: { height: 0.5 } 后高是 0.5', () => {
    const out = ok(run(stool, { params: { height: 0.5 } }))
    expect(height(out.model)).toBeCloseTo(0.5, 9)
    expect(out.model.params).toEqual({ height: 0.5, seat: 0.32 })
  })

  it('params: { height: 9 } 报越界，说出范围', () => {
    const out = failed(run(stool, { params: { height: 9 } }))
    expect(out.error.code).toBe('CODE-006')
    expect(out.error.message).toContain('height')
    expect(out.error.message).toContain('0.3 到 0.6')
    expect(out.steps).toEqual([])
  })

  it('params: { nope: 1 } 报没有这个参数，列出有的参数', () => {
    const out = failed(run(stool, { params: { nope: 1 } }))
    expect(out.error.code).toBe('CODE-006')
    expect(out.error.message).toContain('nope')
    expect(out.error.names).toEqual(['height', 'seat'])
  })

  it('同一份源跑两次，BuiltModel 的各个数组逐字节相同', () => {
    const a = ok(run(stool)).model
    const b = ok(run(stool)).model
    expect(a.nodes.length).toBe(b.nodes.length)
    const bytes = (x: ArrayBufferView): Uint8Array => new Uint8Array(x.buffer, x.byteOffset, x.byteLength)
    a.nodes.forEach((n, i) => {
      const m = b.nodes[i]!
      expect(m.matrix).toEqual(n.matrix)
      if (n.mesh === null) return expect(m.mesh).toBe(null)
      for (const key of ['positions', 'normals', 'uvs', 'indices', 'triFace', 'edges'] as const) {
        expect(Buffer.compare(bytes(n.mesh[key]), bytes(m.mesh![key])), `${n.path}.${key}`).toBe(0)
      }
      expect(m.mesh!.faces).toEqual(n.mesh.faces)
      expect(m.mesh!.edgeNames).toEqual(n.mesh.edgeNames)
    })
    expect(b).toStrictEqual(a)
  })
})

describe('别的结果', () => {
  it('成功时带着参数表，warnings 是空的', () => {
    const r = ok(run(stool))
    expect(r.warnings).toEqual([])
    expect(Object.keys(r.paramsSpec)).toEqual(['height', 'seat'])
  })

  it('入口的默认导出不是 defineModel 的结果：no-model，句子里有入口的路径', () => {
    for (const value of [undefined, null, 3, { kind: 'model', def: {} }, () => stool]) {
      const r = failed(run(value, { entry: 'props/helpers.model.ts' }))
      expect(r.error.code).toBe('no-model')
      expect(r.error.message).toContain('props/helpers.model.ts')
      expect(r.error.site).toBe(null)
      expect(r.steps).toEqual([])
    }
  })

  it('untilStep 不是不小于 0 的整数：bad-step', () => {
    for (const untilStep of [-1, 0.5, Number.NaN]) expect(failed(run(stool, { untilStep })).error.code).toBe('bad-step')
  })

  it('不是 ModelingError 的异常：thrown，句子是它的 message，位置取它的调用栈；之前做完的步骤还在', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-run-'))
    try {
      const text = STOOL_TEXT.replace("    material(seat, oak)\n", "    material(seat, oak)\n    throw new RangeError('凳面太薄')\n")
      expect(text).not.toBe(STOOL_TEXT)
      fs.writeFileSync(path.join(dir, 'stool-throws.model.ts'), text)
      const mod = await import(pathToFileURL(path.join(dir, 'stool-throws.model.ts')).href) as { default: unknown }
      const r = failed(run(mod.default, { entry: 'stool-throws.model.ts', prefix: dir + '/' }))
      expect(r.error.code).toBe('thrown')
      expect(r.error.message).toBe('凳面太薄')
      expect(r.error.site?.file).toBe('stool-throws.model.ts')
      expect(r.error.site?.line).toBe(text.split('\n').findIndex((l) => l.includes('凳面太薄')) + 1)
      expect(r.error.step).toBe(null)
      expect(r.steps.map((s) => s.op)).toEqual(['cylinder', 'bevel', 'material'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
