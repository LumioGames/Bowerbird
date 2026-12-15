import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatMessage, messageOf } from '@bowerbird/schema'
import { INDEX_SCHEMA_VERSION } from '../../index/ddl.js'
import { agent, fakeVersionStore, cleanupTmp, ctx, makeLib, type TestLib } from './harness.js'

let t: TestLib
afterEach(async () => { await t?.close(); cleanupTmp() })

async function fixture(paths: string[], realEngines = false) {
  t = await makeLib({ realEngines, plugins: { relationTypes: [
    { id: 'plug.edge', name: 'test', inverseName: 'inverse', plugin: 'plug', tracksVersion: false }
  ] } })
  for (const p of paths) t.write(p, p)
  await t.scan()
  await t.real?.idle()
  return paths.map(p => t.idOf(p))
}

async function discard(...ids: string[]) {
  const res = await t.svc.apply({ items: ids.map(id => ({ id, discarded: true })) }, agent)
  expect(res.results.every(r => r.changed && !r.error)).toBe(true)
}

describe('discard mark (ADR-132)', () => {
  it('materializes a seen file, stamps real changes only, preserves notes on true and deletes the key on false', async () => {
    const [id] = await fixture(['a.png'])
    const events: unknown[] = []
    t.hub.events.on(t.id, (type, data) => { if (type === 'asset.updated') events.push(data) })
    const apply = async (discarded: boolean | { note: string }, dryRun = false) =>
      (await t.svc.apply({ items: [{ id, discarded }], dryRun }, agent)).results[0]!
    expect((await apply(true, true)).changed).toBe(true)
    expect(t.exists('a.png.bmeta')).toBe(false)
    expect((await apply(true)).changed).toBe(true)
    expect(t.sidecar('a.png').discarded).toEqual({ by: agent.actor, at: expect.any(String) })
    expect((await apply(true)).changed).toBe(false)
    expect((await apply({ note: '备份' })).changed).toBe(true)
    const raw = t.read('a.png.bmeta')
    expect((await apply({ note: '备份' })).changed).toBe(false)
    expect((await apply(true)).changed).toBe(false)
    expect(t.read('a.png.bmeta')).toBe(raw)
    expect((await t.svc.get(id!, ctx)).discarded).toEqual(t.sidecar('a.png').discarded)
    expect(t.sidecar('a.png').modified?.by).toBe(agent.actor)
    expect((await t.svc.summary(id!, ctx)).text).toContain('已废弃')
    expect((await t.svc.summary(id!, { ...ctx, locale: 'en' })).text).toContain('Discarded')
    expect((await t.svc.copy(id!, {}, ctx)).asset.discarded).toBeNull()
    t.cp('a.png', 'other.png')
    t.cp('a.png.bmeta', 'other.png.bmeta')
    await t.scan()
    expect(t.sidecar('other.png')).not.toHaveProperty('discarded')
    expect((await apply(false)).changed).toBe(true)
    expect((await apply(false)).changed).toBe(false)
    expect(t.sidecar('a.png')).not.toHaveProperty('discarded')
    expect(events.filter(e => (e as { fields: string[] }).fields.includes('discarded')))
      .toEqual(Array(3).fill({ id, fields: ['discarded'], by: agent.actor }))
  })

  it('rebuilds once on upgrade and repopulates the mark from disk', async () => {
    const [id] = await fixture(['a.png'])
    await discard(id!)
    expect(INDEX_SCHEMA_VERSION).toBe(3)
    t.svc.store.prep("UPDATE meta SET value='2' WHERE key='schema_version'").run()
    t.svc.store.prep("INSERT INTO meta(key,value) VALUES('sentinel','x')").run()
    await t.reopen()
    expect(t.row(id!)?.discarded).toBe(1)
    expect(t.svc.store.prep("SELECT * FROM meta WHERE key='sentinel'").get()).toBeUndefined()
    t.svc.store.prep("INSERT INTO meta(key,value) VALUES('sentinel','x')").run()
    await t.reopen()
    expect(t.svc.store.prep("SELECT * FROM meta WHERE key='sentinel'").get()).toBeDefined()
  })

  it('filters before paging, facets, pending queue, view and folder counts, but never loses named ids', async () => {
    const [a, b] = await fixture(['f/a.png', 'f/b.png'], true)
    const s = t.svc
    expect((await s.info(ctx)).counts.all).toBe(2)
    await discard(b!)
    const search = (discarded?: 'exclude' | 'only' | 'include') => s.search({ filter: { discarded } }, agent)
    expect((await search()).items.map(x => x.id)).toEqual([a])
    expect((await search('exclude')).items[0]?.discarded).toBe(false)
    expect((await search('include')).total).toBe(2)
    expect((await search('only')).items.map(x => [x.id, x.discarded])).toEqual([[b, true]])
    expect((await s.search({ q: 'is:discarded' }, ctx)).items.map(x => x.id)).toEqual([b])
    expect((await s.search({ filter: { ids: [b!] } }, agent)).total).toBe(1)
    expect((await s.search({ filter: { ids: [b!], discarded: 'exclude' } }, ctx)).total).toBe(0)
    expect((await s.search({ q: '-is:discarded', filter: { ids: [b!] } }, ctx)).total).toBe(0)
    const queue = await s.search({ filter: { review: ['pending'] }, facets: true }, ctx)
    expect(queue.items.map(x => x.id)).toEqual([a])
    expect(queue.facets?.review).toEqual([{ value: 'pending', count: 1 }])
    expect((await s.info(ctx)).counts).toMatchObject({ all: 1, untagged: 1, pending: 1, discarded: 1 })
    expect((await s.views()).find(v => v.name === 'discarded')).toMatchObject({ count: 1, query: { filter: { discarded: 'only' } } })
    expect((await s.folders()).children[0]?.count).toBe(1)
    expect((await s.folderDefaults({ path: 'f' }, ctx)).assets).toBe(1)
    await s.apply({ items: [{ id: b, discarded: false }] }, ctx)
    expect((await s.info(ctx)).counts).toMatchObject({ all: 2, discarded: 0 })
  })

  it('preserves the review, stage, tags and provenance and counts discarded auxiliary assets only in the dedicated view', async () => {
    const [a, b] = await fixture(['a', 'b'], true)
    const s = t.svc
    await s.apply({ items: [a, b].map(id => ({ id, stage: 'runtime', tags: { add: ['tag'] }, provenance: { method: 'test' } })) }, ctx)
    await s.review(b!, { status: 'approved' }, ctx)
    const original = t.sidecar('b')
    await discard(b!)
    expect(t.sidecar('b')).toMatchObject({
      stage: original.stage, tags: original.tags, review: original.review, provenance: original.provenance
    })
    expect((await s.tags()).tags).toMatchObject([{ name: 'tag', count: 1, discardedCount: 1 }])
    await s.apply({ items: [{ id: b, tags: { add: ['draft'] } }, { id: a, tags: { add: ['live'] } }] }, ctx)
    const tags = (await s.tags()).tags
    expect(tags.find(x => x.name === 'draft')).toMatchObject({ count: 0, discardedCount: 1 })
    expect(tags.find(x => x.name === 'live')).not.toHaveProperty('discardedCount')
    await s.apply({ items: [{ id: a, tags: { remove: ['live'] } }] }, ctx)
    expect((await s.vocabulary()).tags).toEqual([{ name: 'tag', count: 1 }])
    expect((await s.search({ facets: true }, ctx)).facets?.tags).toEqual([{ value: 'tag', count: 1 }])
    t.setSidecar('b', { ...t.sidecar('b'), auxiliary: true })
    await t.scan()
    const view = (await s.views()).find(v => v.name === 'discarded')!
    expect(view.count).toBe(1)
    expect((await s.search(view.query, ctx)).items.map(x => x.id)).toEqual([b])
    expect((await s.search({ filter: { ids: [b!] } }, ctx)).items.map(x => x.id)).toEqual([b])
  })

  it('hides discarded bundles without exposing their contents as ordinary folders', async () => {
    await fixture(['shop/ui/index.html'])
    const bundle = await t.svc.makeBundle('shop', undefined, ctx)
    expect((await t.svc.folders()).children).toMatchObject([{ count: 1, isBundle: true }])
    await discard(bundle.id)
    expect(await t.svc.folders()).toMatchObject({ count: 0, modified: null, children: [] })
  })

  it('hides issues only by their owner, after type filtering', async () => {
    const [a, b, c] = await fixture(['a.png', 'b.png', 'c.png'])
    await t.svc.addRelation(b!, { type: 'source', to: a! }, ctx)
    await t.svc.addRelation(c!, { type: 'source', to: b! }, ctx)
    for (const id of [a!, b!]) await t.svc.replaceContent(id, { name: 'x.png', data: Buffer.from(id) }, undefined, ctx)
    await discard(b!)
    const q = { type: ['stale-upstream'] as const }
    const res = await t.svc.issues({ type: [...q.type] })
    expect(res).toMatchObject({ total: 1, hiddenDiscarded: 1, assetCount: 1 })
    expect(res.issues[0]?.assetId).toBe(c)
    expect(await t.svc.issues({ assetId: b })).toMatchObject({ total: 1, hiddenDiscarded: 0 })
    expect(res.assets[b!]?.discarded).toBe(true)
    expect(await t.svc.issues({ includeDiscarded: true, type: [...q.type] })).toMatchObject({ total: 2, hiddenDiscarded: 0 })
    for (const includeDiscarded of [false, true]) {
      const r = await t.svc.resolveIssues({ type: 'stale-upstream', action: 'acknowledge', includeDiscarded }, ctx)
      expect(r.resolved).toHaveLength(1)
    }
    expect((await t.svc.issues({ type: ['missing-file'] })).hiddenDiscarded).toBe(0)
  })
})

describe('discarded cleanup', () => {
  it('A → B → C and A → D: traces all, previews without writes, rewires C once and restores B without undoing C', async () => {
    const [a, b, c, d] = await fixture(['A.png', 'B.png', 'C.png', 'D.png'], true)
    const s = t.svc
    for (const [from, to] of [[b, a], [c, b], [d, a]]) await s.addRelation(from!, { type: 'source', to: to!, role: 'mask' }, ctx)
    await s.apply({ items: [{ id: c, provenance: { method: 'test', prompt: 'keep' } }] }, agent)
    const before = t.sidecar('B.png')
    await discard(b!, d!)
    const marked = t.sidecar('B.png')
    expect(marked).toMatchObject({ stage: before.stage, relations: before.relations })
    const trace = await s.lineage(a!, { direction: 'down' })
    expect(trace.nodes).toHaveLength(4)
    expect(trace.nodes.filter(n => n.discarded).map(n => n.id).sort()).toEqual([b, d].sort())
    const raw = t.read('C.png.bmeta')
    const events: Array<[string, unknown]> = []
    t.hub.events.on(t.id, (type, data) => { events.push([type, data]) })
    expect(await s.cleanDiscarded({ dryRun: true }, ctx)).toEqual({ dryRun: true, trashed: 2, rewired: 1, skipped: 0, reasons: [], batch: null })
    expect(events).toEqual([])
    expect(t.read('C.png.bmeta')).toBe(raw)
    expect(t.exists('B.png')).toBe(true)
    expect((await s.trashList()).items).toEqual([])
    const done = await s.cleanDiscarded({}, { ...ctx, locale: 'en' })
    expect(done).toMatchObject({ trashed: 2, rewired: 1, batch: expect.any(String) })
    expect(events.filter(([k]) => k === 'asset.updated')).toEqual([['asset.updated', { id: c, fields: ['relations'], by: ctx.actor }]])
    expect(events.filter(([k]) => k === 'trash.updated')).toHaveLength(1)
    expect(events.filter(([k]) => k === 'asset.removed')).toHaveLength(2)
    expect(events.filter(([k]) => k === 'relation.updated')).toEqual([
      ['relation.updated', { from: c, type: 'source', to: b, op: 'removed' }],
      ['relation.updated', { from: c, type: 'source', to: a, op: 'added' }]
    ])
    const line = { type: 'source', to: a, toHash: t.row(a!)!.hash, role: 'mask', note: '经由已清理的 B.png',
      noteI18n: { source: '经由已清理的 B.png', translations: { en: 'Via discarded asset B.png (moved to trash)' } } }
    const [source] = (await s.get(c!, { ...ctx, locale: 'zh-CN' })).relations.outgoing
    expect(source).toMatchObject(line)
    expect(formatMessage(source!.noteI18n ?? source!.note!, 'zh-CN')).toBe('经由已清理的 B.png')
    expect((await s.get(a!, ctx)).relations.incoming).toContainEqual(expect.objectContaining({ from: c, noteI18n: line.noteI18n }))
    expect(t.sidecar('C.png')).toMatchObject({ relations: [line], modified: { by: ctx.actor }, provenance: { prompt: 'keep' } })
    expect(t.issues('broken-reference')).toEqual([])
    const trash = (await s.trashList()).items
    expect(trash.map(x => x.batch)).toEqual([done.batch, done.batch])
    expect((await s.search({ filter: { inTrash: true } }, ctx)).total).toBe(2)
    expect((await s.search({ filter: { inTrash: true, discarded: 'exclude' } }, ctx)).total).toBe(0)
    expect((await s.search({ filter: { inTrash: true, discarded: 'only' } }, ctx)).total).toBe(2)
    const restored = await s.restore(trash.find(x => x.assetId === b)!.id, false, ctx)
    expect(restored.asset.discarded).toBe(true)
    expect(t.sidecar('B.png')).toMatchObject({ discarded: marked.discarded, relations: marked.relations })
    expect(t.sidecar('C.png').relations).toEqual([line])
  })
  it('skips the whole selected chain, uses current fingerprints, deduplicates sources, drops references and orphan sources', async () => {
    const [a, b, x, y, d, leaf] = await fixture(['A', 'B', 'X', 'Y', 'D', 'leaf'])
    const s = t.svc
    for (const [from, to] of [[x, a], [x, b], [y, x], [d, y], [d, a], [d, leaf]]) {
      await s.addRelation(from!, { type: 'source', to: to!, role: from === d ? 'mask' : 'input' }, ctx)
    }
    await s.addRelation(d!, { type: 'reference', to: x! }, ctx)
    await s.replaceContent(b!, { name: 'B', data: Buffer.from('new') }, undefined, ctx)
    await discard(x!, y!, leaf!, a!)
    const before = t.sidecar('D').relations!.find(r => r.to === a)
    const ids = [x!, y!, leaf!, d!, x!]
    expect(await s.cleanDiscarded({ ids: [] }, ctx)).toMatchObject({ trashed: 0, batch: null })
    expect(await s.cleanDiscarded({ ids }, ctx)).toMatchObject({ trashed: 3, rewired: 1 })
    expect(t.sidecar('D').relations).toEqual([before, { type: 'source', to: b, role: 'mask', toHash: t.row(b!)!.hash, note: '经由已清理的 Y', noteI18n: expect.any(Object) }])
    expect(t.issues('broken-reference')).toEqual([])
    await expect(s.addRelation(b!, { type: 'source', to: d! }, ctx)).rejects.toMatchObject({ code: 'cycle' })
  })

  it.each(['missing', 'lfs'])('keeps the indexed fingerprint of a %s upstream', async kind => {
    const [u, x, d] = await fixture(['u', 'x', 'd'])
    await t.svc.apply({ items: [{ id: u, tags: { add: ['keep'] } }] }, ctx)
    await t.svc.addRelation(x!, { type: 'source', to: u! }, ctx)
    await t.svc.addRelation(d!, { type: 'source', to: x! }, ctx)
    await discard(x!)
    if (kind === 'missing') t.rm('u')
    else t.write('u', 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 42\n')
    await t.scan()
    expect(t.row(u!)?.missing).toBe(1)
    const toHash = t.row(u!)!.hash
    for (const dryRun of [true, false]) expect(await t.svc.cleanDiscarded({ dryRun }, ctx)).toMatchObject({ trashed: 1, rewired: 1 })
    expect(t.sidecar('d').relations).toMatchObject([{ type: 'source', to: u, toHash }])
  })

  it('reports rewritten downstream paths to the version store', async () => {
    let store: ReturnType<typeof fakeVersionStore> | null = null
    t = await makeLib({ plugins: { get versionStore() { return store } } })
    store = fakeVersionStore(t.root)
    for (const p of ['x', 'd', 'e']) t.write(p, p)
    await t.scan()
    for (const p of ['d', 'e']) await t.svc.addRelation(t.idOf(p), { type: 'source', to: t.idOf('x') }, ctx)
    await discard(t.idOf('x'))
    const flush = () => (t.svc as unknown as { committer: { flush(): Promise<void> } }).committer.flush()
    await flush()
    store.commits.length = 0
    const changed = vi.spyOn(t.svc.core.hooks, 'changed')
    await t.svc.cleanDiscarded({}, ctx)
    await flush()
    for (const p of ['d', 'e']) expect(changed).toHaveBeenCalledWith([p], ctx.actor, 'relation')
    expect(store.commits.flat()).toEqual(expect.arrayContaining(['d.bmeta', 'e.bmeta']))
  })

  it('rewires external sources and removes references in one mixed folder batch', async () => {
    const [u, x, d, plain] = await fixture(['u', 'f/x', 'd', 'f/plain'])
    await t.svc.addRelation(x!, { type: 'source', to: u! }, ctx)
    await t.svc.addRelation(d!, { type: 'source', to: x! }, ctx)
    await t.svc.addRelation(d!, { type: 'reference', to: x! }, ctx)
    await t.svc.addRelation(plain!, { type: 'uses', to: x! }, ctx)
    await discard(x!)
    const result = await t.svc.trashFolder('f', ctx)
    expect(result.trashed).toBe(2)
    expect((await t.svc.trashList()).items.map(i => i.batch)).toEqual([result.batch, result.batch])
    expect(t.sidecar('d').relations).toMatchObject([{ type: 'source', to: u }])
  })

  it.each([true, false])('handles an upstream inside the deleted folder (discarded: %s)', async marked => {
    const [u, a, x, d] = await fixture(['u', 'f/a', 'f/x', 'd'])
    for (const [from, to] of [[a, u], [x, a], [d, x]]) await t.svc.addRelation(from!, { type: 'source', to: to! }, ctx)
    await discard(x!)
    if (marked) await discard(a!)
    else {
      await expect(t.svc.trashFolder('f', ctx)).rejects.toMatchObject({ code: 'referenced', details: { referrers: [d] } })
      expect(t.sidecar('d').relations).toMatchObject([{ to: x }])
    }
    expect((await t.svc.trashFolder('f', ctx, { force: !marked })).trashed).toBe(2)
    expect(t.sidecar('d').relations).toMatchObject([{ type: 'source', to: marked ? u : a }])
    expect(t.issues('broken-reference').map(i => i.rel_to)).toEqual(marked ? [] : [a])
  })

  it.each(['uses', 'belongs'])('preflights the entire folder for external %s before rewriting', async type => {
    const [x, d, user] = await fixture(['f/x', 'd', 'user', 'f/plain'])
    await t.svc.addRelation(d!, { type: 'source', to: x! }, ctx)
    await t.svc.addRelation(user!, { type, to: x! }, ctx)
    await discard(x!)
    const error = await t.svc.trashFolder('f', ctx).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'referenced', message: '文件夹里的资产被外面 1 个资产引用', details: { referrers: [user] }
    })
    expect(formatMessage(messageOf(error), 'en')).toBe('Assets in this folder are referenced by assets outside it (total: 1).')
    expect(t.sidecar('d').relations).toMatchObject([{ to: x }])
    expect(t.exists('f/plain')).toBe(true)
    expect((await t.svc.trashFolder('f', ctx, { force: true })).trashed).toBe(2)
    expect(t.sidecar('d').relations).toBeUndefined()
    expect(t.issues('broken-reference').map(i => i.asset_id)).toEqual([user])
  })

  it('skips only a parked downstream’s target', async () => {
    const [d, x, y] = await fixture(['d', 'x', 'y'])
    await t.svc.addRelation(d!, { type: 'reference', to: x! }, ctx)
    await discard(x!, y!)
    t.svc.store.park(d!, 'd')
    for (const dryRun of [true, false]) expect(await t.svc.cleanDiscarded({ dryRun }, ctx)).toMatchObject({
      trashed: 1, skipped: 1, reasons: [{ id: x, reason: 'parked', usedBy: [{ id: d, path: 'd' }] }]
    })
  })

  it('skips only the target that would create a cycle', async () => {
    const [d, x, y] = await fixture(['d', 'x', 'y'])
    await discard(y!)
    await t.svc.addRelation(d!, { type: 'source', to: x! }, ctx)
    await discard(x!)
    t.write('x.bmeta', JSON.stringify({ ...t.sidecar('x'), relations: [{ type: 'source', to: d }] }))
    await t.scan()
    const raw = t.read('d.bmeta')
    for (const dryRun of [true, false]) {
      expect(await t.svc.cleanDiscarded({ dryRun }, ctx)).toMatchObject({
        trashed: 1, skipped: 1, reasons: [{ id: x, reason: 'cycle', usedBy: [{ id: d, path: 'd' }] }]
      })
      expect(t.read('d.bmeta')).toBe(raw)
      expect(t.exists('x')).toBe(true)
    }
  })

  describe.each(['cycle', 'parked'] as const)('unsafe downstream rewrite (%s)', reason => {
    async function setup() {
      const [x, d] = await fixture(['f/draft.png', 'output.png'])
      await t.svc.addRelation(d!, { type: reason === 'cycle' ? 'source' : 'reference', to: x! }, ctx)
      await discard(x!)
      if (reason === 'cycle') {
        t.setSidecar('f/draft.png', { ...t.sidecar('f/draft.png'), relations: [{ type: 'source', to: d }] })
        await t.scan()
      } else t.svc.store.park(d!, 'output.png')
      return { x: x!, d: d! }
    }

    it('rejects the whole folder without force and names both assets in both languages', async () => {
      const { x, d } = await setup()
      const error = await t.svc.trashFolder('f', ctx).catch((e: unknown) => e)
      expect(error).toMatchObject({
        code: reason === 'cycle' ? 'cycle' : 'conflict',
        details: { reasons: [{ id: x, reason, usedBy: [{ id: d }] }] }
      })
      for (const locale of ['zh-CN', 'en'] as const) {
        const message = formatMessage(messageOf(error), locale)
        expect(message).toContain('f/draft.png')
        expect(message).toContain('output.png')
        expect(message).not.toContain('.bowerbird/missing')
      }
      expect(t.exists('f/draft.png')).toBe(true)
      expect((await t.svc.trashList()).items).toEqual([])
    })

    it.each(['trash', 'batch', 'cleanDiscarded', 'trashFolder'])('forces %s without writing the downstream and records the broken link', async op => {
      const { x, d } = await setup()
      const raw = t.read('output.png.bmeta')
      const events: Array<[string, unknown]> = []
      t.hub.events.on(t.id, (type, data) => { if (type === 'relation.updated' || type === 'asset.updated') events.push([type, data]) })
      const s = t.svc
      if (op === 'trash') expect(await s.trash(x, { force: true }, ctx)).toMatchObject({ referrers: [d] })
      else if (op === 'batch') expect(await s.batch({ ids: [x], patch: { trash: true, force: true } }, ctx)).toMatchObject({ updated: [x], failed: [] })
      else if (op === 'cleanDiscarded') {
        for (const dryRun of [true, false]) {
          expect(await s.cleanDiscarded({ force: true, dryRun }, ctx)).toMatchObject({ trashed: 1, skipped: 0, rewired: 0, reasons: [] })
          expect(t.exists('f/draft.png')).toBe(dryRun)
        }
      } else expect((await s.trashFolder('f', ctx, { force: true })).trashed).toBe(1)
      expect((await s.trashList()).items.map(i => i.assetId)).toEqual([x])
      expect(t.read('output.png.bmeta')).toBe(raw)
      expect(t.exists('.bowerbird/missing')).toBe(false)
      expect(events).toEqual([['asset.updated', { id: d, fields: ['issues'] }]])
      expect(t.issues('broken-reference')).toMatchObject([{ asset_id: d, rel_to: x }])
    })
  })

  it('forces only the unsafe edge to stay broken while rewiring another source on the same downstream', async () => {
    const [d, x, y, u] = await fixture(['d', 'x', 'y', 'u'])
    for (const [from, to] of [[d, x], [d, y], [y, u]]) await t.svc.addRelation(from!, { type: 'source', to: to! }, ctx)
    await discard(x!, y!)
    t.setSidecar('x', { ...t.sidecar('x'), relations: [{ type: 'source', to: d }] })
    await t.scan()
    const original = t.sidecar('d').relations!.find(r => r.to === x)
    expect(await t.svc.cleanDiscarded({ force: true }, ctx)).toMatchObject({ trashed: 2, skipped: 0, rewired: 1 })
    expect(t.sidecar('d').relations).toEqual([original, expect.objectContaining({ type: 'source', to: u })])
    expect(t.issues('broken-reference')).toMatchObject([{ asset_id: d, rel_to: x }])
  })

  it.each(['uses', 'belongs', 'plug.edge'])('reports %s users, protects the asset and only forces explicit cleanup', async type => {
    const [x, d] = await fixture(['x', 'd'])
    const s = t.svc
    await s.addRelation(d!, { type, to: x! }, ctx)
    await discard(x!)
    const expected = { trashed: 0, rewired: 0, skipped: 1, batch: null,
      reasons: [{ id: x, path: 'x', reason: 'in_use', usedBy: [{ id: d, path: 'd', type }] }] }
    expect(await s.cleanDiscarded({ dryRun: true }, ctx)).toMatchObject(expected)
    expect(await s.cleanDiscarded({}, ctx)).toMatchObject(expected)
    await expect(s.trash(x!, { force: false }, ctx)).rejects.toMatchObject({ code: 'referenced', details: { referrers: [d] } })
    expect(t.exists('x')).toBe(true)
    expect(await s.cleanDiscarded({ force: true }, ctx)).toMatchObject({ trashed: 1, skipped: 0 })
    expect(t.issues('broken-reference').map(i => i.asset_id)).toEqual([d])
  })

  it('propagates blockers from a retained candidate and rewires that candidate as a survivor', async () => {
    const [a, b, x, y, d] = await fixture(['a', 'b', 'x', 'y', 'd'])
    const s = t.svc
    await s.addRelation(d!, { type: 'uses', to: y! }, ctx)
    await s.addRelation(y!, { type: 'belongs', to: x! }, ctx)
    await s.addRelation(y!, { type: 'source', to: b! }, ctx)
    await s.addRelation(b!, { type: 'source', to: a! }, ctx)
    await discard(b!, x!, y!)
    expect(await s.cleanDiscarded({}, ctx)).toMatchObject({ trashed: 1, skipped: 2, rewired: 1 })
    expect(t.sidecar('y').relations).toMatchObject([{ type: 'belongs', to: x }, { type: 'source', to: a }])
    expect(t.issues('broken-reference')).toEqual([])
  })

  it('moves internal users together and reports a concurrently unmarked batch item as a conflict', async () => {
    const [a, b, c] = await fixture(['a', 'b', 'c'])
    await t.svc.addRelation(a!, { type: 'uses', to: b! }, ctx)
    await discard(a!, b!, c!)
    const { discarded: _old, ...rest } = t.sidecar('c')
    t.setSidecar('c', rest)
    const result = await t.svc.batch({ ids: [a!, b!, c!], patch: { trash: true } }, ctx)
    expect(result.updated.sort()).toEqual([a, b].sort())
    expect(result.failed).toMatchObject([{ id: c, code: 'conflict' }])
    expect(t.exists('c')).toBe(true)
    expect(new Set((await t.svc.trashList()).items.map(item => item.batch)).size).toBe(1)
  })

  it('ordinary delete and batch delete share cleanup, ordinary unmarked sources still block deletion', async () => {
    const [a, b, c, d] = await fixture(['a', 'b', 'c', 'd'])
    const s = t.svc
    for (const [from, to] of [[b, a], [c, b], [d, c]]) await s.addRelation(from!, { type: 'source', to: to! }, ctx)
    await expect(s.trash(b!, { force: false }, ctx)).rejects.toMatchObject({ code: 'referenced' })
    await discard(b!, c!)
    await s.trash(b!, { force: false }, ctx)
    expect(t.sidecar('c').relations?.[0]?.to).toBe(a)
    expect(await s.batch({ ids: [c!], patch: { trash: true } }, ctx)).toMatchObject({ updated: [c], failed: [] })
    expect(t.sidecar('d').relations?.[0]?.to).toBe(a)
  })
})
