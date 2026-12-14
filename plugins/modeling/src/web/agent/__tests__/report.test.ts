/**
 * buildReport: the report `bb render` and `bb build` print for a model source (modeling-plugin.md「给 Agent 的」报告),
 * on a hand-built model — every line in Chinese and in English, the shape of `data`, and a replay without checks.
 */
import { describe, expect, it } from 'vitest'
import type { EdgeHit, PickHit } from '../../scene'
import type { PartCompare } from '../../reference/compare'
import { buildReport, compareFailed, runErrorSentence } from '../report'
import { asset, ok, row, SOURCE } from './fixtures'

const HIT: PickHit = { part: 'seat', face: 4, faceNames: ['top'], step: 0, point: [0, 0.47, 0] }
const EDGE: EdgeHit = { part: 'seat', edge: 0, names: ['front|top'] }

describe('buildReport', () => {
  it('Chinese: size, count, one line a part, the pick and the edge beside it; warnings for floating and intersecting parts', () => {
    const r = buildReport({ asset: asset(), outcome: ok(undefined, ['内核的提醒']), pick: { at: { x: 512, y: 300 }, hit: HIT, edge: EDGE }, step: null, compare: null, locale: 'zh-CN' })
    expect(r.lines).toEqual([
      '总尺寸：宽 1.2500 × 高 1.0500 × 深 0.4000 米',
      '4 个部件，共 24 个面',
      'lamp：没有材质，0.1000 × 0.1000 × 0.1000 米，6 个面',
      'leg：没有材质，0.0400 × 0.4300 × 0.0400 米，6 个面',
      'peg：材质 oak，0.0200 × 0.1000 × 0.0200 米，6 个面',
      'seat：材质 oak，0.4000 × 0.0400 × 0.4000 米，6 个面',
      '没有对照：这份源没有指向四视图或 ID 图的来源关系',
      `(512, 300) 是 seat 的 top，${SOURCE}:8`,
      '旁边的边：front|top'
    ])
    expect(r.warnings).toEqual(['lamp 悬空：没有和别的部件接触', 'peg 和 seat 互相穿插', '内核的提醒'])
  })

  it('English: the same lines', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 512, y: 300 }, hit: HIT, edge: EDGE }, step: null, compare: null, locale: 'en' })
    expect(r.lines).toEqual([
      'Overall size: W 1.2500 × H 1.0500 × D 0.4000 m',
      '4 parts, 24 faces in all',
      'lamp: no material, 0.1000 × 0.1000 × 0.1000 m, 6 faces',
      'leg: no material, 0.0400 × 0.4300 × 0.0400 m, 6 faces',
      'peg: material oak, 0.0200 × 0.1000 × 0.0200 m, 6 faces',
      'seat: material oak, 0.4000 × 0.0400 × 0.4000 m, 6 faces',
      'No comparison: this source has no source relation to a turnaround or an ID map',
      `(512, 300) is face top of seat, ${SOURCE}:8`,
      'Edge nearby: front|top'
    ])
    expect(r.warnings).toEqual(['lamp is floating: it touches no other part', 'peg and seat go into each other'])
  })

  it('with the design object\'s target size: the first line says it and the difference, data has it', () => {
    const a = asset({ targetSize: { w: 1.2, h: 1, d: 0.4, from: '01a2705e-0000-7000-8000-000000000001' } })
    const zh = buildReport({ asset: a, outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' })
    expect(zh.lines[0]).toBe('总尺寸：宽 1.2500 × 高 1.0500 × 深 0.4000 米；目标 1.2000 × 1.0000 × 0.4000 米，差 +0.0500 / +0.0500 / 0.0000')
    expect(zh.data.target).toEqual({ w: 1.2, h: 1, d: 0.4, diff: { w: 0.05, h: 0.05, d: 0 } })
    const en = buildReport({ asset: a, outcome: ok(), pick: null, step: null, compare: null, locale: 'en' })
    expect(en.lines[0]).toBe('Overall size: W 1.2500 × H 1.0500 × D 0.4000 m; target 1.2000 × 1.0000 × 0.4000 m, difference +0.0500 / +0.0500 / 0.0000')
    // smaller than the target: a minus sign
    const big = asset({ targetSize: { w: 1.3, h: 1.05, d: 0.5, from: '01a2705e-0000-7000-8000-000000000001' } })
    expect(buildReport({ asset: big, outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' }).lines[0]).toContain('差 -0.0500 / 0.0000 / -0.1000')
  })

  it('the shape of data', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 512, y: 300 }, hit: HIT, edge: EDGE }, step: null, compare: null, locale: 'zh-CN' })
    expect(r.data).toMatchInlineSnapshot(`
      {
        "checks": {
          "floating": [
            "lamp",
          ],
          "intersecting": [
            [
              "peg",
              "seat",
            ],
          ],
        },
        "compare": null,
        "model": "stool",
        "ms": {
          "run": 42,
        },
        "parts": [
          {
            "bounds": {
              "max": [
                1.05,
                1.05,
                0.05,
              ],
              "min": [
                0.95,
                0.95,
                -0.05,
              ],
            },
            "faces": 6,
            "material": null,
            "path": "lamp",
            "triangles": 12,
          },
          {
            "bounds": {
              "max": [
                0.02,
                0.43,
                0.02,
              ],
              "min": [
                -0.02,
                0,
                -0.02,
              ],
            },
            "faces": 6,
            "material": null,
            "path": "leg",
            "triangles": 12,
          },
          {
            "bounds": {
              "max": [
                0.16,
                0.5,
                0.01,
              ],
              "min": [
                0.14,
                0.4,
                -0.01,
              ],
            },
            "faces": 6,
            "material": "oak",
            "path": "peg",
            "triangles": 12,
          },
          {
            "bounds": {
              "max": [
                0.2,
                0.47,
                0.2,
              ],
              "min": [
                -0.2,
                0.43,
                -0.2,
              ],
            },
            "faces": 6,
            "material": "oak",
            "path": "seat",
            "triangles": 12,
          },
        ],
        "pick": {
          "edges": [
            "front|top",
          ],
          "face": [
            "top",
          ],
          "part": "seat",
          "site": {
            "column": 14,
            "file": "furniture/stool.model.ts",
            "line": 8,
          },
          "step": 0,
        },
        "size": {
          "d": 0.4,
          "h": 1.05,
          "w": 1.25,
        },
        "steps": 4,
      }
    `)
  })

  it('no pick: no pick in data, no pick line; no target: no target in data', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' })
    expect('pick' in r.data).toBe(false)
    expect('target' in r.data).toBe(false)
    expect(r.lines).toHaveLength(7)
  })

  it('a pick on a face with no names, a step with no line, an edge with no names; a face of unknown step with two names', () => {
    const hit: PickHit = { part: 'lamp', face: 0, faceNames: [], step: 3, point: [1, 1, 0.05] }
    const r = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 1, y: 2 }, hit, edge: { part: 'lamp', edge: 2, names: [] } }, step: null, compare: null, locale: 'zh-CN' })
    expect(r.lines.slice(-2)).toEqual(['(1, 2) 是 lamp 的 没有名字的面，不知道是源里哪一行', '旁边的边：没有名字'])
    expect(r.data.pick).toEqual({ part: 'lamp', face: [], edges: [], site: null, step: 3 })
    const unknown: PickHit = { part: 'seat', face: -1, faceNames: ['top', 'lid'], step: -1, point: [0, 0.47, 0] }
    const r2 = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 7, y: 8 }, hit: unknown, edge: null }, step: null, compare: null, locale: 'zh-CN' })
    expect(r2.lines.at(-1)).toBe('(7, 8) 是 seat 的 top、lid，不知道是源里哪一行')
    expect(r2.data.pick).toEqual({ part: 'seat', face: ['top', 'lid'], edges: [], site: null, step: null })
  })

  it('a pick on nothing: one line says so (no edge line), data.pick is null; in Chinese and in English', () => {
    const zh = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 3, y: 4 }, hit: null, edge: EDGE }, step: null, compare: null, locale: 'zh-CN' })
    expect(zh.lines).toHaveLength(8)
    expect(zh.lines.at(-1)).toBe('(3, 4) 上没有部件')
    expect(zh.data.pick).toBeNull()
    const en = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 3, y: 4 }, hit: null, edge: null }, step: null, compare: null, locale: 'en' })
    expect(en.lines.at(-1)).toBe('(3, 4) is on no part')
    expect(en.data.pick).toBeNull()
  })

  it('data keys in order: model, size, target?, parts, steps, checks, pick?, compare, ms — picked, picked on nothing, not picked', () => {
    const hitThere = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 512, y: 300 }, hit: HIT, edge: null }, step: null, compare: null, locale: 'zh-CN' })
    expect(Object.keys(hitThere.data)).toEqual(['model', 'size', 'parts', 'steps', 'checks', 'pick', 'compare', 'ms'])
    const target = asset({ targetSize: { w: 1.2, h: 1, d: 0.4, from: '01a2705e-0000-7000-8000-000000000001' } })
    const nothing = buildReport({ asset: target, outcome: ok(), pick: { at: { x: 3, y: 4 }, hit: null, edge: null }, step: 1, compare: null, locale: 'zh-CN' })
    expect(Object.keys(nothing.data)).toEqual(['model', 'size', 'target', 'parts', 'steps', 'checks', 'pick', 'compare', 'ms'])
    const none = buildReport({ asset: target, outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' })
    expect(Object.keys(none.data)).toEqual(['model', 'size', 'target', 'parts', 'steps', 'checks', 'compare', 'ms'])
  })

  it('the pick line comes after the part lines and before the replay line, picked or not', () => {
    const nothing = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 3, y: 4 }, hit: null, edge: null }, step: 1, compare: null, locale: 'zh-CN' })
    expect(nothing.lines.slice(-3)).toEqual(['seat：材质 oak，0.4000 × 0.0400 × 0.4000 米，6 个面', '(3, 4) 上没有部件', '回放到 step=1（界面上的第 2 步），没有做悬空和穿插检查'])
    const hit = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 512, y: 300 }, hit: HIT, edge: EDGE }, step: 1, compare: null, locale: 'zh-CN' })
    expect(hit.lines.slice(-3)).toEqual([`(512, 300) 是 seat 的 top，${SOURCE}:8`, '旁边的边：front|top', '回放到 step=1（界面上的第 2 步），没有做悬空和穿插检查'])
  })

  it('a replay: checks is null, no floating or intersecting warnings, and a last line says so (step= as given, from 0; the editor\'s step from 1)', () => {
    const zh = buildReport({ asset: asset(), outcome: ok(undefined, ['内核的提醒']), pick: null, step: 2, compare: null, locale: 'zh-CN' })
    expect(zh.data.checks).toBeNull()
    expect(zh.lines.at(-1)).toBe('回放到 step=2（界面上的第 3 步），没有做悬空和穿插检查')
    expect(zh.warnings).toEqual(['内核的提醒'])
    const en = buildReport({ asset: asset(), outcome: ok(), pick: null, step: 0, compare: null, locale: 'en' })
    expect(en.lines.at(-1)).toBe('Replayed up to step=0 (step 1 in the editor): no floating or intersection checks were made')
    expect(en.warnings).toEqual([])
  })

  it('more than 30 parts: the first 30 and how many more', () => {
    const r = buildReport({ asset: asset(), outcome: ok(row(32)), pick: null, step: null, compare: null, locale: 'zh-CN' })
    expect(r.lines).toHaveLength(2 + 30 + 1 + 1)
    expect(r.lines[1]).toBe('32 个部件，共 192 个面')
    expect(r.lines[2]).toBe('p00：没有材质，0.1000 × 0.1000 × 0.1000 米，6 个面')
    expect(r.lines[31]).toMatch(/^p29：/)
    expect(r.lines[32]).toBe('还有 2 个部件没列出')
    expect((r.data.parts as unknown[]).length).toBe(32)
    expect(buildReport({ asset: asset(), outcome: ok(row(32)), pick: null, step: null, compare: null, locale: 'en' }).lines[32]).toBe('and 2 more parts not listed')
  })
})

describe('buildReport: the part-by-part comparison', () => {
  const near = { dx: 0, dy: 0, dw: 0, dh: 0, dwPercent: 0, dhPercent: 0, iou: 1 }
  const COMPARE: PartCompare = {
    parts: {
      seat: {
        front: { dx: 0, dy: 0.002, dw: 0, dh: 0.004, dwPercent: 0, dhPercent: 10, iou: 0.909 },
        side: near,
        top: { dx: -0.01, dy: 0, dw: -0.02, dh: 0, dwPercent: -5, dhPercent: 0, iou: 0.95 }
      },
      // the same overlap in two views: the larger size difference is the one shown
      leg: { side: { ...near, dw: 0.002, dwPercent: 5, iou: 0.9 }, back: { ...near, dh: -0.0215, dhPercent: -5.5, iou: 0.9 } },
      peg: {}
    },
    missingInSource: ['back', 'arm'],
    missingInSheet: ['lamp']
  }

  it('Chinese: a heading, one line a part with its worst view, after the part lines and before the pick; what is missing on either side as warnings', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: { at: { x: 3, y: 4 }, hit: null, edge: null }, step: null, compare: COMPARE, locale: 'zh-CN' })
    expect(r.lines.slice(6)).toEqual([
      '逐件对照 ID 图（长度是米）：3 个部件',
      'seat：正面差得最多，偏移 0.0000 / +0.0020，宽高差 0.0000 / +0.0040（0.0% / +10.0%），重合度 0.909',
      'leg：背面差得最多，偏移 0.0000 / 0.0000，宽高差 0.0000 / -0.0215（0.0% / -5.5%），重合度 0.900',
      'peg：没有一个视图两边都看得到它，没有比',
      '(3, 4) 上没有部件'
    ])
    expect(r.warnings).toEqual([
      'lamp 悬空：没有和别的部件接触', 'peg 和 seat 互相穿插',
      '部件清单里有、源里没有的部件：back、arm',
      '源里有、部件清单里没有的部件：lamp'
    ])
    expect(r.data.compare).toEqual(COMPARE)
    expect(Object.keys(r.data)).toEqual(['model', 'size', 'parts', 'steps', 'checks', 'pick', 'compare', 'ms'])
  })

  it('English: the same lines', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: COMPARE, locale: 'en' })
    expect(r.lines.slice(6)).toEqual([
      'Part by part against the ID map (metres): 3 parts',
      'seat: most off in the front view, offset 0.0000 / +0.0020, size off by 0.0000 / +0.0040 (0.0% / +10.0%), overlap 0.909',
      'leg: most off in the back view, offset 0.0000 / 0.0000, size off by 0.0000 / -0.0215 (0.0% / -5.5%), overlap 0.900',
      'peg: not seen on both sides in any view, not compared'
    ])
    expect(r.warnings.slice(-2)).toEqual(['Parts in the parts list but not in the source: back, arm', 'Parts in the source but not in the parts list: lamp'])
  })

  it('no reference: one line says so, data.compare is null; nothing compared: one line says what it needs', () => {
    const none = buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' })
    expect(none.lines.at(-1)).toBe('没有对照：这份源没有指向四视图或 ID 图的来源关系')
    expect(none.data.compare).toBeNull()
    const en = buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: null, locale: 'en' })
    expect(en.lines.at(-1)).toBe('No comparison: this source has no source relation to a turnaround or an ID map')
    const empty = { parts: {}, missingInSource: [], missingInSheet: [] }
    const nothing = buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: empty, locale: 'zh-CN' })
    expect(nothing.lines.at(-1)).toBe('没有逐件对照：要有一张带部件清单的 ID 图（来源关系的角色是 id-map），清单里的名字和源里的部件对得上')
    expect(nothing.data.compare).toEqual(empty)
    expect(buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: empty, locale: 'en' }).lines.at(-1))
      .toBe('No part-by-part comparison: it needs an ID map with a parts list (a source relation with the role id-map) whose names match the source\'s parts')
  })

  it('a replay: no comparison line at all, data.compare null', () => {
    const r = buildReport({ asset: asset(), outcome: ok(), pick: null, step: 1, compare: null, locale: 'zh-CN' })
    expect(r.lines.some(l => l.includes('对照'))).toBe(false)
    expect(r.data.compare).toBeNull()
  })

  it('a comparison that could not be made: the no-reference line is taken out, the reason is a warning', () => {
    const r = compareFailed(buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: null, locale: 'zh-CN' }), 'zh-CN', '读不出 ID 图')
    expect(r.lines.some(l => l.includes('对照'))).toBe(false)
    expect(r.warnings.at(-1)).toBe('没有做逐件对照：读不出 ID 图')
    expect(r.data.compare).toBeNull()
    const en = compareFailed(buildReport({ asset: asset(), outcome: ok(), pick: null, step: null, compare: null, locale: 'en' }), 'en', 'boom')
    expect(en.warnings.at(-1)).toBe('No part-by-part comparison was made: boom')
  })
})

describe('runErrorSentence', () => {
  it('<file>:<line>:<column> <sentence>, or the sentence alone', () => {
    expect(runErrorSentence({ code: 'NAME-005', message: '没有叫 tip 的面', site: { file: SOURCE, line: 12, column: 7 }, step: 3 })).toBe(`${SOURCE}:12:7 没有叫 tip 的面`)
    expect(runErrorSentence({ code: 'timeout', message: '运行超时', site: null, step: null })).toBe('运行超时')
  })
})
