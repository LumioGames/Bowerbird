import { describe, expect, it } from 'vitest'
import type { BuiltModel, RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { execute, sealClocks, transferables, type ExecuteDeps } from '../execute.js'

const MODEL: BuiltModel = {
  name: 'stool',
  params: {},
  nodes: [{ name: 'stool', path: 'stool', parent: null, kind: 'group', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], mesh: null, material: null, joint: null }],
  materials: [],
  images: [],
  bounds: { min: [0, 0, 0], max: [1, 1, 1] }
}

/** A stand-in kernel: defineModel hands back its definition, runModel builds it and says what it was given. */
function deps(over: Partial<ExecuteDeps> = {}): ExecuteDeps & { calls: unknown[] } {
  const calls: unknown[] = []
  let t = 100
  return {
    calls,
    builtins: { 'bowerbird:modeling': { defineModel: (def: unknown) => def } },
    runModel: (entryDefault, opts) => {
      calls.push({ entryDefault, opts })
      const def = entryDefault as { build(p: Record<string, number>): unknown }
      def.build({ h: 1 })
      return { ok: true, model: MODEL, steps: [], paramsSpec: {}, warnings: [] }
    },
    now: () => (t += 5),
    checkNetwork: () => ({ ok: true }),
    ...over
  }
}

const ENTRY = 'furniture/stool.model.ts'
const STOOL = "import { defineModel } from 'bowerbird:modeling'\nexport default defineModel({ name: 'stool', build(p: Record<string, number>) { return p.h } })\n"

function input(over: Partial<RunInput> = {}): RunInput {
  return { entry: ENTRY, sources: { [ENTRY]: STOOL }, files: {}, ...over }
}

describe('execute: one run inside the worker', () => {
  it('makes the sources CommonJS, links them, runs the default export and adds the time it took', () => {
    const d = deps()
    const files = { 'furniture/oak.png': new Uint8Array([1, 2, 3]) }
    const out = execute(input({ files, params: { h: 0.5 }, untilStep: 3 }), d)
    expect(out).toMatchObject({ ok: true, model: MODEL, ms: 5 })
    expect(d.calls).toHaveLength(1)
    const call = d.calls[0] as { entryDefault: { name: string }; opts: unknown }
    expect(call.entryDefault.name).toBe('stool')
    expect(call.opts).toEqual({ entry: ENTRY, files, params: { h: 0.5 }, untilStep: 3, sites: { prefix: 'bbsrc:///', lineOffset: 2 } })
  })

  it('a syntax error in any source is the outcome, with its place', () => {
    const out = execute(input({ sources: { [ENTRY]: STOOL, 'furniture/legs.model.ts': 'export const a = (\n' } }), deps())
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error.code).toBe('syntax')
    expect(out.error.site?.file).toBe('furniture/legs.model.ts')
    expect(out.steps).toEqual([])
    expect(typeof out.ms).toBe('number')
  })

  it('an import the sandbox does not give is the outcome', () => {
    const out = execute(input({ sources: { [ENTRY]: "import fs from 'fs'\nexport default fs\n" } }), deps())
    expect(out).toMatchObject({ ok: false, error: { code: 'import', site: { file: ENTRY, line: 1 } }, steps: [] })
  })

  it('an error the source throws while it is linked names its file and line', () => {
    const out = execute(input({ sources: { [ENTRY]: "const a = 1\n\nthrow new Error('no ' + a)\n" } }), deps())
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error.code).toBe('thrown')
    expect(out.error.site).toEqual({ file: ENTRY, line: 3, column: 7 })
    expect(out.error.message).toContain('no 1')
    expect(out.error.message).toContain(ENTRY)
  })

  it('when the network block does not hold, no source is touched: sandbox-unsafe with the reason (ADR-127)', () => {
    const d = deps({ checkNetwork: () => ({ ok: false, reason: 'XMLHttpRequest 没被拦住' }) })
    const out = execute(input({ sources: { [ENTRY]: "throw new Error('不该运行')\n" + STOOL } }), d)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error).toEqual({
      code: 'sandbox-unsafe',
      message: '沙箱的断网没有生效（XMLHttpRequest 没被拦住），为了安全没有运行模型源。这张页面的内容安全策略没起作用：可能是浏览器扩展或代理改了响应头，也可能是控制浏览器的程序关掉了策略。',
      site: null,
      step: null
    })
    expect(out.steps).toEqual([])
    expect(JSON.stringify(out)).not.toContain('不该运行')
    expect(d.calls).toHaveLength(0)
  })

  it('the network check comes first, before any source is made CommonJS', () => {
    const order: string[] = []
    const d = deps({ checkNetwork: () => { order.push('check'); return { ok: false, reason: 'x' } } })
    const out = execute(input({ sources: { [ENTRY]: 'export const a = (\n' } }), d)
    expect(order).toEqual(['check'])
    expect(out.ok === false && out.error.code).toBe('sandbox-unsafe')
  })

  it('what runModel answers goes back as it is, ms added', () => {
    const fail = { ok: false as const, error: { code: 'NAME-005', message: 'x', site: null, step: 2 }, steps: [] }
    expect(execute(input(), deps({ runModel: () => fail }))).toEqual({ ...fail, ms: 5 })
  })

  it('runModel throwing (the kernel not moved in yet) is a thrown outcome, not a dead worker', () => {
    const out = execute(input(), deps({ runModel: () => { throw new Error('建模内核还没搬进来') } }))
    expect(out).toMatchObject({ ok: false, error: { code: 'thrown' }, steps: [] })
    if (!out.ok) expect(out.error.message).toContain('建模内核还没搬进来')
  })

  it('something thrown that is not an Error is said as text', () => {
    const out = execute(input({ sources: { [ENTRY]: "throw 'plain'\n" } }), deps())
    expect(out).toMatchObject({ ok: false, error: { code: 'thrown' } })
    if (!out.ok) expect(out.error.message).toContain('plain')
  })
})

describe('sealClocks: the same source always gives the same model', () => {
  it('fixes Date.now and performance.now, makes Math.random throw, and hands back the real clock', () => {
    let real = 1000
    const scope = {
      Date: { now: () => 123456 },
      performance: { now: () => (real += 10) },
      Math: { random: () => 0.5 }
    }
    const clock = sealClocks(scope)
    expect(scope.Date.now()).toBe(scope.Date.now())
    expect(scope.performance.now()).toBe(scope.performance.now())
    expect(scope.Date.now()).toBe(0)
    expect(scope.performance.now()).toBe(0)
    expect(() => scope.Math.random()).toThrow('源里不能用不带种子的随机数')
    expect(clock()).toBe(1010)
    expect(clock()).toBe(1020)
    // a source cannot put them back
    expect(() => { 'use strict'; (scope.Math as { random: () => number }).random = () => 0.5 }).toThrow()
  })
})

describe('transferables: the buffers of the typed arrays in an outcome, each once', () => {
  it('finds them anywhere in the outcome, without repeats', () => {
    const shared = new Float32Array(6)
    const a = new Float32Array(shared.buffer, 0, 3)
    const b = new Uint32Array(3)
    const img = new Uint8Array(4)
    const outcome: RunOutcome = {
      ok: true,
      model: {
        ...MODEL,
        nodes: [{
          ...MODEL.nodes[0]!, kind: 'part',
          mesh: { positions: a, normals: shared, uvs: new Float32Array(0), indices: b, triFace: b, faces: [], edges: new Float32Array(0), edgeNames: [] }
        }],
        images: [{ path: 'a.png', mime: 'image/png', data: img }]
      },
      steps: [], paramsSpec: {}, warnings: [], ms: 1
    }
    const list = transferables(outcome)
    expect(list).toContain(shared.buffer)
    expect(list).toContain(b.buffer)
    expect(list).toContain(img.buffer)
    expect(new Set(list).size).toBe(list.length)
    expect(list).toHaveLength(5)
  })

  it('is empty for an outcome without arrays', () => {
    expect(transferables({ ok: false, error: { code: 'x', message: 'y', site: null, step: null }, steps: [], ms: 0 })).toEqual([])
  })

  it('leaves a SharedArrayBuffer alone (it cannot be transferred)', () => {
    if (typeof SharedArrayBuffer === 'undefined') return
    expect(transferables({ a: new Uint8Array(new SharedArrayBuffer(4)) })).toEqual([])
  })
})
