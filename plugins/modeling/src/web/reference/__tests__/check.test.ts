/**
 * How the shell shows the check `sheet-consistency` (server/sheet/validator.ts): a name for each rule in the shell's
 * language; the sentence in Chinese is the server's own, in English it is rebuilt from the measured values.
 */
import { describe, expect, it } from 'vitest'
import type { CheckView } from '@bowerbird/schema'
import { SHEET_RULES, sheetCheckView } from '../check'

const check = (rule: string, verdict: CheckView['verdict'], values: Record<string, unknown>): CheckView =>
  ({ validator: 'sheet-consistency', rule, verdict, message: '服务端写的句子', values })

const label = (c: CheckView, locale: 'zh-CN' | 'en' | 'ja') => sheetCheckView.label!(c, locale)
const message = (c: CheckView, locale: 'zh-CN' | 'en' | 'ja') => sheetCheckView.message!(c, locale)

describe('sheet-consistency in the shell', () => {
  it('every rule has a name in Chinese and in English, none of them the rule id; another rule has none', () => {
    expect(SHEET_RULES).toEqual(['sheet-height', 'sheet-width', 'sheet-depth', 'sheet-parts-list', 'sheet-id-colors', 'sheet-id-outline'])
    expect(SHEET_RULES.map(r => label(check(r, 'pass', {}), 'zh-CN'))).toEqual([
      '四视图各格的高', '四视图各格的宽', '四视图各格的深', 'ID 图的部件清单', 'ID 图的颜色', 'ID 图和四视图的轮廓'
    ])
    expect(SHEET_RULES.map(r => label(check(r, 'pass', {}), 'en'))).toEqual([
      'Turnaround heights', 'Turnaround widths', 'Turnaround depths', 'ID map parts list', 'ID map colours', 'ID map against the turnaround'
    ])
    expect(label(check('size-vs-design', 'pass', {}), 'zh-CN')).toBeNull()
    expect(message(check('size-vs-design', 'pass', {}), 'en')).toBeNull()
  })

  it('in Chinese the server\'s sentence stands (it names the turnaround and the colours, which the values do not carry)', () => {
    for (const r of SHEET_RULES) expect(message(check(r, 'warn', { views: {} }), 'zh-CN')).toBeNull()
  })

  it('heights, widths, depths in English, agreeing or not', () => {
    const tol = { tolerance: 4.8, percent: 2 }
    expect(message(check('sheet-height', 'pass', { views: { front: 240, side: 240, back: 241 }, spread: 1, ...tol }), 'en'))
      .toBe('Figure heights in front, side, back agree: front 240 px, side 240 px, back 241 px, 1 px apart, within the tolerance of 4.8 px (2% of the figure height)')
    expect(message(check('sheet-width', 'warn', { views: { front: 288, back: 260, top: 288 }, spread: 28, ...tol }), 'en'))
      .toBe('Figure widths in front, back, top are 28 px apart, over the tolerance of 4.8 px (2% of the figure height): front 288 px, back 260 px, top 288 px')
    expect(message(check('sheet-depth', 'pass', { views: { side: 192, top: 192 }, spread: 0, ...tol }), 'en'))
      .toBe('The side figure\'s width and the top figure\'s height agree: side width 192 px, top height 192 px, 0 px apart, within the tolerance of 4.8 px (2% of the figure height)')
    // ja falls back to English
    expect(message(check('sheet-depth', 'pass', { views: { side: 192, top: 192 }, spread: 0, ...tol }), 'ja')).toMatch(/^The side figure/)
  })

  it('the parts list, the colours and the outline in English', () => {
    expect(message(check('sheet-parts-list', 'pass', { parts: 3, problems: [] }), 'en')).toBe('All 3 entries of the parts list are right')
    expect(message(check('sheet-parts-list', 'warn', { parts: 1, problems: ['部件清单第 2 项……', '部件清单第 3 项……'] }), 'en'))
      .toBe('The parts list has 2 problems: 部件清单第 2 项……; 部件清单第 3 项……')

    const views = {
      front: { unlisted: 0, figurePixels: 1000, share: 0, parts: ['base', 'lid.board'] },
      top: { unlisted: 30, figurePixels: 1000, share: 0.03, parts: ['lid.board', 'lid.handle'] }
    }
    expect(message(check('sheet-id-colors', 'pass', { views: { front: views.front, top: { ...views.top, unlisted: 5, share: 0.005 } }, missing: [], limit: 0.01 }), 'en'))
      .toBe('All 3 colours of the list are on the picture, colours off the list at most 0.5% of the top figure')
    expect(message(check('sheet-id-colors', 'pass', { views: { front: views.front }, missing: [], limit: 0.01 }), 'en'))
      .toBe('All 2 colours of the list are on the picture, no colours off the list')
    expect(message(check('sheet-id-colors', 'warn', { views, missing: ['lock'], limit: 0.01 }), 'en'))
      .toBe('1 colour of the list is in no cell: lock; colours off the list are over 1.0% of the figure: top 3.0% (30 / 1000 px)')

    const outline = (offsets: Record<string, number | null>) => ({
      turnaround: '0190a000-0000-7000-8000-000000000001', tolerance: 4.8, percent: 2,
      views: Object.fromEntries(Object.entries(offsets).map(([k, o]) => [k, { idMap: o === null ? null : { x: 0, y: 0, w: 1, h: 1 }, turnaround: { x: 0, y: 0, w: 1, h: 1 }, offset: o }]))
    })
    expect(message(check('sheet-id-outline', 'pass', outline({ front: 1, side: 0.5 })), 'en'))
      .toBe('Lines up with the turnaround\'s figure in every cell: at most 1 px off, within the tolerance of 4.8 px (2% of the figure height)')
    expect(message(check('sheet-id-outline', 'warn', outline({ front: 12.5, side: 1, top: null })), 'en'))
      .toBe('Does not line up with the turnaround\'s figures: front 12.5 px off, top: only the turnaround has a figure; the tolerance of 4.8 px (2% of the figure height)')
  })

  it('values it does not expect: no sentence (the shell shows the server\'s)', () => {
    expect(message(check('sheet-height', 'pass', { views: 'x' }), 'en')).toBeNull()
    expect(message(check('sheet-parts-list', 'warn', {}), 'en')).toBeNull()
    expect(message({ validator: 'sheet-consistency', rule: 'sheet-id-colors', verdict: 'pass', message: 'm' }, 'en')).toBeNull()
  })
})
