/**
 * parseAgentParams: what `bb render --param` may ask of a model source (modeling-plugin.md「给 Agent 的」), one right
 * and one wrong value for each; parseBuildParams: `bb build` takes none (ADR-129).
 */
import { describe, expect, it } from 'vitest'
import { parseAgentParams, parseBuildParams } from '../params'

describe('parseAgentParams', () => {
  it('nothing given: the sheet in the preview look, the whole model, no replay, no pick, the source\'s own values', () => {
    expect(parseAgentParams({})).toEqual({ view: 'sheet', shading: 'preview', part: null, step: null, pick: null, overlay: null, params: {} })
  })

  it('view: sheet, front, side, back, top, persp; anything else names the values', () => {
    for (const v of ['sheet', 'front', 'side', 'back', 'top', 'persp']) expect(parseAgentParams({ view: v }).view).toBe(v)
    expect(() => parseAgentParams({ view: 'iso' })).toThrow('参数 view 只能是 sheet、front、side、back、top、persp，实际是 iso')
    expect(() => parseAgentParams({ view: 3 })).toThrow('参数 view 只能是')
  })

  it('shading: preview, solid, wire, id; anything else names the values', () => {
    for (const v of ['preview', 'solid', 'wire', 'id']) expect(parseAgentParams({ shading: v }).shading).toBe(v)
    expect(() => parseAgentParams({ shading: 'flat' })).toThrow('参数 shading 只能是 preview、solid、wire、id，实际是 flat')
  })

  it('part: a full name, with a view; alone it is a perspective close-up; empty or with the sheet is wrong', () => {
    expect(parseAgentParams({ part: 'lid.band', view: 'front' })).toMatchObject({ part: 'lid.band', view: 'front' })
    expect(parseAgentParams({ part: 'seat' })).toMatchObject({ part: 'seat', view: 'persp' })
    expect(() => parseAgentParams({ part: '' })).toThrow('参数 part 要写部件的全名')
    expect(() => parseAgentParams({ part: 'seat', view: 'sheet' })).toThrow('参数 part 不能和 view=sheet 一起给')
  })

  it('step: a whole number from 0, as a number or as text; anything else says steps count from 0', () => {
    expect(parseAgentParams({ step: 3 }).step).toBe(3)
    expect(parseAgentParams({ step: '0' }).step).toBe(0)
    for (const bad of [-1, 1.5, 'two', '', true]) expect(() => parseAgentParams({ step: bad }), String(bad)).toThrow('参数 step 要写不小于 0 的整数')
  })

  it('pick: x,y with a single view (text or a pair of numbers); not two numbers, without a view or on the sheet is wrong', () => {
    expect(parseAgentParams({ pick: '512,300', view: 'front' })).toMatchObject({ pick: { x: 512, y: 300 }, view: 'front' })
    expect(parseAgentParams({ pick: [10.5, 20], view: 'persp' }).pick).toEqual({ x: 10.5, y: 20 })
    expect(() => parseAgentParams({ pick: '512', view: 'front' })).toThrow('参数 pick 要写成 x,y')
    expect(() => parseAgentParams({ pick: '-1,4', view: 'front' })).toThrow('参数 pick 要写成 x,y')
    expect(() => parseAgentParams({ pick: '512,512' })).toThrow('参数 pick 要和 view 一起给')
    expect(() => parseAgentParams({ pick: '512,512', view: 'sheet' })).toThrow('参数 pick 要和 view 一起给')
  })

  it('p.<name>: a number for that parameter, as a number or as text; not a number, or no name, is wrong', () => {
    expect(parseAgentParams({ 'p.height': 0.5, 'p.seat': '0.3' }).params).toEqual({ height: 0.5, seat: 0.3 })
    expect(() => parseAgentParams({ 'p.height': 'tall' })).toThrow('参数 p.height 要写一个数，实际是 tall')
    expect(() => parseAgentParams({ 'p.': 1 })).toThrow('参数 p. 后面要写源里声明的参数名')
  })

  it('overlay: reference, with one orthographic view; anything else names the value; the sheet, the perspective view or no view is wrong', () => {
    for (const v of ['front', 'side', 'back', 'top']) expect(parseAgentParams({ overlay: 'reference', view: v })).toMatchObject({ overlay: 'reference', view: v })
    expect(parseAgentParams({ overlay: 'reference', view: 'front', part: 'lid.band', shading: 'id' })).toMatchObject({ overlay: 'reference', part: 'lid.band', shading: 'id' })
    expect(() => parseAgentParams({ overlay: 'sheet', view: 'front' })).toThrow('参数 overlay 只能是 reference，实际是 sheet')
    const only = '参数 overlay=reference 要和 view=front、side、back、top 之一一起给：设计稿是一格一格的正交视图，拼图和透视图上叠不了'
    expect(() => parseAgentParams({ overlay: 'reference' })).toThrow(only)
    expect(() => parseAgentParams({ overlay: 'reference', view: 'sheet' })).toThrow(only)
    expect(() => parseAgentParams({ overlay: 'reference', view: 'persp' })).toThrow(only)
    expect(() => parseAgentParams({ overlay: 'reference', part: 'seat' })).toThrow(only)
  })

  it('a parameter it does not know names itself and the ones it takes', () => {
    expect(() => parseAgentParams({ zoom: 2 })).toThrow('不认识参数 zoom：能给的有 view、shading、part、step、pick、overlay、p.<参数名>')
    expect(() => parseAgentParams({ frames: 24 })).toThrow('不认识参数 frames')
  })
})

describe('parseBuildParams', () => {
  /** The sentence `bb build` refuses parameters with, naming the ones given (ADR-129). */
  const refused = (names: string) =>
    `bb build 不接受参数（给了 ${names}）：成品按源里写的默认值生成。要换数值，改源里 params 的 default 再生成；只想看一眼效果，用 bb render --param p.<参数名>=<值>`
  const message = (params: Record<string, unknown>): string | null => {
    try { parseBuildParams(params); return null } catch (e) { return (e as Error).message }
  }

  it('nothing given: nothing to refuse', () => {
    expect(() => parseBuildParams({})).not.toThrow()
  })

  it('anything given is refused, p.<name> too, naming what was given in the order given (ADR-129)', () => {
    expect(message({ 'p.height': 0.5 })).toBe(refused('p.height'))
    expect(message({ view: 'front' })).toBe(refused('view'))
    expect(message({ 'p.height': 0.5, view: 'front' })).toBe(refused('p.height、view'))
    expect(message({ view: 'front', 'p.height': 0.5 })).toBe(refused('view、p.height'))
  })
})
