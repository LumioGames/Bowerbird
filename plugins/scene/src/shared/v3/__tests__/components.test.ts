import { describe, expect, it } from 'vitest'
import { BUILTIN_COMPONENTS, TRANSFORM_PROPS, validateFields, type FieldSchema } from '../components.js'

describe('BUILTIN_COMPONENTS', () => {
  it('declares model, animator, camera, light, volume for bowerbird.scene', () => {
    expect(BUILTIN_COMPONENTS.map(c => c.type)).toEqual(['model', 'animator', 'camera', 'light', 'volume'])
    expect(BUILTIN_COMPONENTS.every(c => c.plugin === 'bowerbird.scene' && c.displayName && c.icon)).toBe(true)
    const by = Object.fromEntries(BUILTIN_COMPONENTS.map(c => [c.type, c]))
    expect(by.animator?.requires).toEqual(['model'])
    expect(by.model?.animatable).toEqual({})
    expect(by.camera?.animatable).toEqual({ target: 'vec3', fov: 'number', height: 'number' })
    expect(by.light?.animatable).toMatchObject({ color: 'color', strength: 'number', direction: 'vec3' })
    expect(by.volume?.animatable).toBe('lookdev-path')
  })

  it('transform properties and their kinds', () => {
    expect(TRANSFORM_PROPS).toEqual({ position: ['vec3'], rotation: ['vec3'], scale: ['number', 'vec3'], visible: ['boolean'] })
  })
})

describe('validateFields', () => {
  const schema: FieldSchema = {
    type: 'object', required: ['kind'], additionalProperties: false,
    properties: {
      kind: { enum: ['a', 'b'] },
      size: { type: 'integer', minimum: 1, maximum: 5 },
      pos: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      col: { type: 'string', pattern: '^#[0-9a-f]{6}$' },
      gain: { type: 'number', exclusiveMinimum: 0 },
      on: { type: 'boolean' },
      either: { oneOf: [{ type: 'number' }, { type: 'string' }] },
      nest: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] },
      extra: { type: 'object', additionalProperties: { type: 'number' } }
    }
  }
  const run = (v: unknown): string[] => validateFields(schema, v, '文件 的 o 上的 c')

  it('accepts a good value', () => {
    expect(run({ kind: 'a', size: 3, pos: [1, 2, 3], col: '#a0b0c0', gain: 0.5, on: true, either: 'x', nest: { x: 1 }, extra: { q: 1 } })).toEqual([])
  })

  it('names the field and the reason for each kind of mistake', () => {
    expect(run(3)).toEqual(['文件 的 o 上的 c：应是对象'])
    expect(run({})).toEqual(['文件 的 o 上的 c.kind：缺少必填字段'])
    expect(run({ kind: 'z' })).toEqual(['文件 的 o 上的 c.kind：只能是 "a"、"b" 之一'])
    expect(run({ kind: 'a', size: 9 })).toEqual(['文件 的 o 上的 c.size：不能大于 5'])
    expect(run({ kind: 'a', size: 0 })).toEqual(['文件 的 o 上的 c.size：不能小于 1'])
    expect(run({ kind: 'a', size: 1.5 })).toEqual(['文件 的 o 上的 c.size：应是整数'])
    expect(run({ kind: 'a', pos: [1, 2] })).toEqual(['文件 的 o 上的 c.pos：至少要有 3 项，现在 2 项'])
    expect(run({ kind: 'a', pos: [1, 2, 3, 4] })).toEqual(['文件 的 o 上的 c.pos：最多 3 项，现在 4 项'])
    expect(run({ kind: 'a', pos: [1, 'x', 3] })).toEqual(['文件 的 o 上的 c.pos[1]：应是数'])
    expect(run({ kind: 'a', col: 'red' })[0]).toContain('c.col：格式不对')
    expect(run({ kind: 'a', gain: 0 })).toEqual(['文件 的 o 上的 c.gain：要大于 0'])
    expect(run({ kind: 'a', on: 1 })).toEqual(['文件 的 o 上的 c.on：应是布尔值'])
    expect(run({ kind: 'a', either: true })[0]).toContain('c.either：写法不对')
    expect(run({ kind: 'a', nest: {} })).toEqual(['文件 的 o 上的 c.nest.x：缺少必填字段'])
    expect(run({ kind: 'a', other: 1 })[0]).toContain('c.other：没有这个字段（可用：kind、size')
    expect(run({ kind: 'a', extra: { 'a.b': 'x' } })).toEqual(['文件 的 o 上的 c.extra["a.b"]：应是数'])
  })

  it('reports every problem, not only the first', () => {
    expect(run({ size: 9, on: 1 })).toHaveLength(3)
  })

  it('missing additionalProperties means anything else is allowed', () => {
    expect(validateFields({ type: 'object', properties: { a: { type: 'number' } } }, { a: 1, b: 2 }, 'x')).toEqual([])
  })
})
