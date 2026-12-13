// defineModel、defineMaterial（api/define.ts）和包入口（index.ts）。
// defineModel 的用例改自 LGAsset tests/core.test.ts 的 defineAsset 两条（feat/lga-v6 e1e41bd）：
// 定义在源的顶层调用时不报错，到 runModel 时才查，报错的位置是 defineModel 那一行。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as entry from '../../index.js'
import { checkModel, defineMaterial, defineModel, isModel } from '../define.js'
import { withSites } from '../../core/life.js'
import { ModelingError } from '../../core/error.js'

const FILE_PATH = fileURLToPath(import.meta.url)
const SITES = { prefix: path.dirname(FILE_PATH) + '/', lineOffset: 0 }

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(ModelingError)
    return (e as ModelingError).code
  }
  throw new Error('没有报错')
}

describe('defineModel', () => {
  const build = (): never => { throw new Error('不调用') }

  it('记下定义，冻结；不调用 build，也不在顶层报错', () => {
    const model = defineModel({ name: 'chest', params: { w: { default: 0.8, min: 0.5, max: 1.2 } }, build })
    expect(model.kind).toBe('model')
    expect(Object.isFrozen(model)).toBe(true)
    expect(isModel(model)).toBe(true)
    expect(isModel({ kind: 'model', def: {} })).toBe(false)
    expect(() => defineModel({ name: 'Bad Name', build })).not.toThrow()
  })

  it('查定义：params 可以不写；build 用原来的那个', () => {
    const checked = checkModel(defineModel({ name: 'chest', build }))
    expect(checked.name).toBe('chest')
    expect(checked.params).toEqual({})
    expect(() => checked.build({})).toThrow('不调用')
  })

  it('名字、参数表、build 不合法分别报 CODE-012、CODE-006、CODE-001', () => {
    expect(codeOf(() => checkModel(defineModel({ name: 'Chest', build })))).toBe('CODE-012')
    expect(codeOf(() => checkModel(defineModel({ name: 'chest', build: undefined as never })))).toBe('CODE-001')
    expect(codeOf(() => checkModel(defineModel(undefined as never)))).toBe('CODE-001')
    const badParams = [
      { w: { default: 2, min: 0.5, max: 1.2 } },
      { w: { default: 0.8, min: 1.2, max: 0.5 } },
      { w: { default: Number.NaN, min: 0, max: 1 } },
      { w: { default: '1' as unknown as number, min: 0, max: 1 } },
      { w: { min: 0, max: 1 } as unknown as { default: number; min: number; max: number } },
      [] as never
    ]
    for (const params of badParams) expect(codeOf(() => checkModel(defineModel({ name: 'chest', params, build })))).toBe('CODE-006')
  })

  it('报错的位置是 defineModel 那一行', () => {
    const model = withSites(SITES, () => defineModel({ name: 'Chest', build })) // 名字不合法的那一行
    const line = readFileSync(FILE_PATH, 'utf8').split('\n').findIndex((l) => l.includes('// 名字不合法的那一行')) + 1
    const e = withSites(SITES, () => {
      try {
        checkModel(model)
      } catch (err) {
        return err as ModelingError
      }
      throw new Error('没有报错')
    })
    expect(e.site).toEqual({ file: path.basename(FILE_PATH), line, column: expect.any(Number) })
  })
})

describe('defineMaterial', () => {
  it('记下名字、数值和调用栈，冻结；defined 为真；不写数值是空的', () => {
    const oak = defineMaterial('oak', { color: '#8a5a2b' })
    expect(oak).toMatchObject({ kind: 'material', name: 'oak', defined: true, values: { color: '#8a5a2b' } })
    expect(typeof oak.stack).toBe('string')
    expect(Object.isFrozen(oak)).toBe(true)
    expect(defineMaterial('bare').values).toEqual({})
  })
})

describe('包入口', () => {
  it('只导出模型源能用的名字，一个不多一个不少', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'along', 'assembly', 'at', 'bbox', 'bevel', 'box', 'cage', 'circle', 'copy', 'crease', 'cylinder',
      'defineMaterial', 'defineModel', 'dome', 'dropLoose', 'extrude', 'extrudeFaces', 'face', 'grid', 'importGlb', 'inset', 'intersect',
      'joint', 'line', 'local', 'loft', 'loopCut', 'material', 'mirror', 'poly', 'polygon', 'pull', 'rect', 'rename', 'revolve',
      'ring', 'scaleTo', 'station', 'subdivide', 'subtract', 'sweep', 'union'
    ])
    for (const [name, value] of Object.entries(entry)) expect(typeof value, name).toBe('function')
  })
})
