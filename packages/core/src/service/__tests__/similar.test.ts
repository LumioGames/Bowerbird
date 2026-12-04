/** Tag similarity normalization, reserved-word hints, duplicate-pair detection and service notices (ADR-103). */
import { afterEach, describe, expect, it } from 'vitest'
import { findSimilarTagPairs, similarTags, tagFieldHint } from '../similar.js'
import { cleanupTmp, ctx, makeLib, type TestLib } from './harness.js'

let libs: TestLib[] = []
async function lib(o?: Parameters<typeof makeLib>[0]): Promise<TestLib> { const t = await makeLib(o); libs.push(t); return t }
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

describe('tag governance helpers (ADR-103)', () => {
  it('matches whitespace / separator variants and 1-edit typos in similarTags', () => {
    const existing = new Map([['3D设定图', 12], ['揭晓鱼卡', 8], ['图标·头像', 5], ['角色', 20]])
    const aliases = new Map<string, string>()
    expect(similarTags('3D 设定图', existing, aliases)[0]).toBe('3D设定图')
    expect(similarTags('3d_设定图', existing, aliases)[0]).toBe('3D设定图')
    expect(similarTags('图标 · 头像', existing, aliases)[0]).toBe('图标·头像')
    expect(similarTags('揭晓与鱼卡', existing, aliases)[0]).toBe('揭晓鱼卡')
  })

  it('recognizes exact review-status and stage words without false positives on descriptive tags', () => {
    for (const w of ['待验收', '待审', '定稿', '已定稿', '打回', '免审', 'approved', 'pending']) {
      expect(tagFieldHint(w), w).toBe('review')
    }
    for (const w of ['参考素材', '生产物料', '运行时', '运行时物料', 'runtime', 'reference']) {
      expect(tagFieldHint(w), w).toBe('stage')
    }
    for (const w of ['定稿四视图', '参考图', '3D设定图', '宝箱', '角色']) {
      expect(tagFieldHint(w), w).toBeNull()
    }
  })

  it('finds suspected duplicate tag pairs ordered less-used → more-used without false positives', () => {
    const pairs = findSimilarTagPairs([
      { name: '3D设定图', count: 14 },
      { name: '3D 设定图', count: 2 },
      { name: '揭晓鱼卡', count: 10 },
      { name: '揭晓与鱼卡', count: 1 },
      { name: '动画', count: 5 },
      { name: '动图', count: 4 },
      { name: '原画', count: 6 },
      { name: '原型稿', count: 3 },
      { name: '图标', count: 20 },
      { name: '鱼图标', count: 5 },
      { name: '第1关', count: 6 },
      { name: '第2关', count: 6 },
      { name: '2D图标', count: 5 },
      { name: '3D图标', count: 5 }
    ])
    expect(pairs.map(p => [p.from, p.into])).toEqual([
      ['3D 设定图', '3D设定图'],
      ['揭晓与鱼卡', '揭晓鱼卡']
    ])
  })
})

describe('service tag notices on patch, apply and batch (ADR-103)', () => {
  it('returns similar-tag and field-overlap hints without blocking writes', async () => {
    const t = await lib()
    t.write('a.png', Buffer.from('PNG:a'))
    t.write('b.png', Buffer.from('PNG:b'))
    await t.scan()
    const idA = t.idOf('a.png')
    const idB = t.idOf('b.png')

    await t.svc.patch(idA, { tags: { add: ['3D设定图'] } }, ctx)
    const p = await t.svc.patch(idB, { tags: { add: ['3D 设定图', '待验收'] } }, ctx)
    expect(p.newTags).toEqual([
      { tag: '3D 设定图', similar: ['3D设定图'] },
      { tag: '待验收', similar: [], hint: 'review' }
    ])
    // non-blocking: both tags were still written
    expect(p.asset.tags).toEqual(['3D 设定图', '待验收'])

    // batch also returns newTags with hints
    const b = await t.svc.batch({ ids: [idA, idB], patch: { tags: { add: ['运行时'] } } }, ctx)
    expect(b.newTags).toEqual([{ tag: '运行时', similar: [], hint: 'stage' }])
  })
})
