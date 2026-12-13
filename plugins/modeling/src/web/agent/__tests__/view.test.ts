/**
 * The rest of the model source's format view (R1 item 6): the inspector's tech rows, the compare table's labels, the
 * grid badge the server wrote in the page language, and the intro sentence; and that agentView has every function.
 */
import { describe, expect, it } from 'vitest'
import { agentView, formatBadge, techLabels, techRows } from '../view'
import { asset } from './fixtures'

describe('techRows', () => {
  it('after a thumbnail: size, parts, triangles, parameters, imports', () => {
    const a = asset({ tech: { hasModel: true, params: 2, imports: 1, sizeX: 0.32, sizeY: 0.45, sizeZ: 0.32, parts: 2, triangles: 1520 } })
    expect(techRows(a, 'zh-CN')).toEqual([
      ['尺寸', '0.3200 × 0.4500 × 0.3200 米'],
      ['部件', '2'],
      ['三角形', '1,520'],
      ['参数', '2'],
      ['引用', '1']
    ])
    expect(techRows(a, 'en')).toEqual([
      ['Size', '0.3200 × 0.4500 × 0.3200 m'],
      ['Parts', '2'],
      ['Triangles', '1,520'],
      ['Parameters', '2'],
      ['Imports', '1']
    ])
  })

  it('before any thumbnail: what the server read; a source with no model says so', () => {
    expect(techRows(asset({ tech: { hasModel: true, params: 0, imports: 0 } }), 'zh-CN')).toEqual([['参数', '0'], ['引用', '0']])
    expect(techRows(asset({ tech: { hasModel: false, params: 0, imports: 2 } }), 'zh-CN')).toEqual([['模型', '没有，只供别的源引用'], ['参数', '0'], ['引用', '2']])
    expect(techRows(asset({ tech: {} }), 'zh-CN')).toBeNull()
  })
})

describe('techLabels', () => {
  it('a label for every key the server and the thumbnail write', () => {
    expect(Object.keys(techLabels())).toEqual(['sizeX', 'sizeY', 'sizeZ', 'parts', 'triangles', 'params', 'imports', 'hasModel'])
    expect(techLabels().sizeY).toBe('高')
  })
})

describe('formatBadge', () => {
  it('the server\'s two badges in the page language; anything else as it is', () => {
    expect(formatBadge('只供引用', 'zh-CN')).toBe('只供引用')
    expect(formatBadge('只供引用', 'en')).toBe('For imports only')
    expect(formatBadge('3 个参数', 'en')).toBe('3 parameters')
    expect(formatBadge('3 个参数', 'zh-CN')).toBe('3 个参数')
    expect(formatBadge('2,480 面', 'en')).toBe('2,480 面')
  })
})

describe('agentView', () => {
  it('has every function of the agent half, and the intro sentence', () => {
    for (const k of ['renderStream', 'render', 'renderThumbnail', 'renderSummary', 'build', 'techRows', 'formatBadge', 'intro'] as const) {
      expect(typeof agentView[k], k).toBe('function')
    }
    expect(agentView.techLabels).toEqual(techLabels())
    expect(agentView.intro!('zh-CN')).toBe('能逐步回放建模步骤、拖参数，保存后生成 GLB。')
    expect(agentView.intro!('en')).toBe('Replays the modeling steps one by one and drags parameters; saving makes the GLB.')
  })
})
