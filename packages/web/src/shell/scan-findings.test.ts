import { afterEach, describe, expect, it, vi } from 'vitest'
import { createScanFindings, createScanSummary, noteOwnScan, scanSummaryText } from './scan-findings'

describe('「扫描完成 · 新增 {n} 个 · 发现 {m} 条问题」(ADR-040, ADR-084)', () => {
  const run = (s: ReturnType<typeof createScanSummary>, events: Array<[string, unknown]>) => {
    s.handle('scan.progress', { running: true })
    for (const [t, d] of events) s.handle(t as never, d)
    s.handle('scan.progress', { running: false })
  }
  const none = { added: 0, indexed: 0, changed: [] as string[], versioned: 0, issues: 0, own: false }
  const scanner = 'system:scanner'

  it('counts what arrived during the scan and reports at its end', () => {
    const show = vi.fn()
    const s = createScanSummary({ show })
    s.handle('asset.created', { id: 'before' })
    run(s, [['asset.created', { id: 'a' }], ['asset.created', { id: 'b' }], ['issue.created', { id: 'i', type: 'missing-file' }], ['asset.updated', {}]])
    expect(show).toHaveBeenCalledWith({ ...none, added: 2, issues: 1 })
  })

  it('existing assets the index takes in are counted apart from files that appeared: a rebuilt index reports nothing as new', () => {
    const show = vi.fn()
    const s = createScanSummary({ show })
    run(s, [...Array.from({ length: 1186 }, (_, i): [string, unknown] => ['asset.created', { id: `a${i}`, existing: true }])])
    expect(show).toHaveBeenLastCalledWith({ ...none, indexed: 1186 })
    run(s, [['asset.created', { id: 'old', existing: true }], ['asset.created', { id: 'new' }]])
    expect(show).toHaveBeenLastCalledWith({ ...none, indexed: 1, added: 1 })
  })

  it('files whose content changed outside Bowerbird (R4) are listed; only the scanner’s content changes count', () => {
    const show = vi.fn()
    const s = createScanSummary({ show })
    run(s, [
      ['asset.updated', { id: 'kept', fields: ['content'], by: scanner, version: 3 }],
      ['asset.updated', { id: 'seen', fields: ['content'], by: scanner, version: 1 }],
      ['asset.updated', { id: 'kept', fields: ['content'], by: scanner, version: 3 }],
      // someone replacing a file's content in the app, a move, a tag change: not what the scan found
      ['asset.updated', { id: 'mine', fields: ['content'], by: 'user:lin', version: 2 }],
      ['asset.updated', { id: 'moved', fields: ['path'], by: scanner }],
      ['asset.updated', { id: 'tagged', fields: ['tags'], by: scanner }]
    ])
    expect(show).toHaveBeenCalledWith({ ...none, changed: ['kept', 'seen'], versioned: 1 })
    // the next scan starts from nothing
    run(s, [['asset.created', { id: 'x' }]])
    expect(show).toHaveBeenLastCalledWith({ ...none, added: 1 })
  })

  it('a background scan that changed nothing says nothing; one this browser asked for always answers', () => {
    const show = vi.fn()
    let t = 1000
    const s = createScanSummary({ show, now: () => t })
    run(s, [])
    expect(show).not.toHaveBeenCalled()
    noteOwnScan(t)
    t += 200
    run(s, [])
    expect(show).toHaveBeenCalledWith({ ...none, own: true })
  })

  it('registering a first-opened folder stays quiet (it has its own panel)', () => {
    const show = vi.fn()
    const s = createScanSummary({ show, quiet: () => true })
    run(s, [['asset.created', { id: 'a' }]])
    expect(show).not.toHaveBeenCalled()
  })

  it('says it in two lines: the summary, and the content changes with their own「查看」', () => {
    const tr = (k: string, p?: Record<string, string | number>) => `${k}${p ? JSON.stringify(p) : ''}`
    expect(scanSummaryText({ ...none, added: 44, indexed: 1142, issues: 2 }, tr)).toEqual({ summary: 'scan.done · scan.added{"n":44} · scan.indexed{"n":1142} · scan.issues{"n":2}', changed: null })
    expect(scanSummaryText({ ...none, indexed: 1186 }, tr)).toEqual({ summary: 'scan.done · scan.indexed{"n":1186}', changed: null })
    // every changed file got a version / none did (files the library only sees) / some
    expect(scanSummaryText({ ...none, changed: ['a', 'b'], versioned: 2 }, tr)).toEqual({ summary: null, changed: 'scan.changedVersioned{"n":2}' })
    expect(scanSummaryText({ ...none, changed: ['a'], versioned: 0 }, tr)).toEqual({ summary: null, changed: 'scan.changed{"n":1}' })
    expect(scanSummaryText({ ...none, changed: ['a', 'b', 'c'], versioned: 1, added: 1 }, tr)).toEqual({ summary: 'scan.done · scan.added{"n":1}', changed: 'scan.changedSome{"n":3,"m":1}' })
    // asked for, nothing found; asked for, only content changes: that line is the whole answer
    expect(scanSummaryText({ ...none, own: true }, tr)).toEqual({ summary: 'scan.unchanged', changed: null })
    expect(scanSummaryText({ ...none, own: true, changed: ['a'], versioned: 1 }, tr)).toEqual({ summary: null, changed: 'scan.changedVersioned{"n":1}' })
    expect(scanSummaryText(none, tr)).toEqual({ summary: null, changed: null })
  })

  it('the sentences exist in every language', async () => {
    const { DICTS } = await import('../lib/i18n')
    for (const dict of Object.values(DICTS)) for (const k of ['scan.indexed', 'scan.changed', 'scan.changedVersioned', 'scan.changedSome', 'scan.changes.title', 'scan.changes.text']) expect(dict[k]).toBeTruthy()
    expect(DICTS['zh-CN']['scan.changedVersioned']).toBe('{n} 个文件内容变了，已记为新版本')
  })
})

afterEach(() => { vi.useRealTimers() })

const missing = (assetId: string) => ({ id: `missing-file:${assetId}`, type: 'missing-file', assetId })

describe('「扫描发现 {名称} 不见了」(copy.md 完整性)', () => {
  it('a missing-file issue from a scan shows one toast with the asset name', async () => {
    vi.useFakeTimers()
    const show = vi.fn()
    const f = createScanFindings({ nameOf: id => (id === 'a' ? 'chest_normal.png' : null), show, delayMs: 100 })
    f.handle('issue.created', missing('a'))
    expect(show).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(show).toHaveBeenCalledWith(['chest_normal.png'])
  })

  it('findings of one scan share a toast; other issue types and repeats do not count', async () => {
    vi.useFakeTimers()
    const show = vi.fn()
    const f = createScanFindings({ nameOf: async id => `${id}.png`, show, delayMs: 100 })
    f.handle('issue.created', missing('a'))
    f.handle('issue.created', { id: 'broken-reference:x', type: 'broken-reference', assetId: 'x' })
    f.handle('asset.updated', { id: 'b', fields: ['missing'] })
    f.handle('issue.created', missing('b'))
    f.handle('issue.created', missing('a'))
    await vi.advanceTimersByTimeAsync(100)
    expect(show).toHaveBeenCalledOnce()
    expect(show).toHaveBeenCalledWith(['a.png', 'b.png'])
  })

  it('the same file going missing again after it was resolved is reported again; an unknown name is skipped', async () => {
    vi.useFakeTimers()
    const show = vi.fn()
    const f = createScanFindings({ nameOf: id => (id === 'gone' ? Promise.reject(new Error('404')) : 'a.png'), show, delayMs: 10 })
    f.handle('issue.created', missing('a'))
    await vi.advanceTimersByTimeAsync(10)
    f.handle('issue.resolved', missing('a'))
    f.handle('issue.created', missing('a'))
    f.handle('issue.created', missing('gone'))
    await vi.advanceTimersByTimeAsync(10)
    expect(show.mock.calls).toEqual([[['a.png']], [['a.png']]])
    f.dispose()
  })
})
