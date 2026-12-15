/**
 * What the Lore trial (2026-12-10) found on the kernel's side of a version store (versioning.md「提交失败」「状态与同步」,
 * sync-and-integrity.md「合并留下的冲突」): a commit that fails is kept and shown until one succeeds; an asset moved
 * outside Bowerbird is reported at both ends; the versions tab right after a move hands the move over first; a
 * record a merge left both sides in can be kept either way or merged; the store's own leftovers are not assets.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { localizeMessage, VersionStoreInfo } from '@bowerbird/schema'
import type { ChangeSet, CommitMeta, SyncResult, VersionStore } from '@bowerbird/plugin-sdk'
import { cleanupTmp, ctx, fakeVersionStore, makeLib, type TestLib } from './harness.js'

let libs: TestLib[] = []
async function lib(o?: Parameters<typeof makeLib>[0]): Promise<TestLib> { const t = await makeLib(o); libs.push(t); return t }
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

const bytes = (s: string) => new Uint8Array(Buffer.from(s))
const tick = () => new Promise(r => setTimeout(r, 50))
const flush = (t: TestLib) => (t.svc as unknown as { committer: { flush(): Promise<void> } }).committer.flush()
async function up(t: TestLib, p: string, content: string, tags = ['x']) {
  const i = p.lastIndexOf('/')
  return (await t.svc.register({ fields: { folder: i < 0 ? '' : p.slice(0, i), tags }, file: { name: p.slice(i + 1), data: bytes(content) } }, ctx)).asset!.id
}

/** The in-memory store, made to fail on demand: commits, `init`, `sync`. */
function flaky(root: string) {
  const base = fakeVersionStore(root)
  const s = {
    ...base,
    failCommit: null as string | null,
    failInit: null as string | null,
    inits: 0,
    syncs: [] as number[],
    syncAnswer: { pushed: 1, pulled: 0, conflicts: [] } as SyncResult | Error,
    init: async () => { s.inits++; if (s.failInit) throw new Error(s.failInit) },
    commit: async (c: ChangeSet, m: CommitMeta) => { if (s.failCommit) throw new Error(s.failCommit); return base.commit(c, m) },
    sync: async () => { s.syncs.push(base.commits.length); if (s.syncAnswer instanceof Error) throw s.syncAnswer; return s.syncAnswer }
  }
  return s
}

async function withStore(extra: Record<string, unknown> = {}) {
  const holder: { store?: VersionStore } = {}
  const t = await lib({ plugins: { get versionStore() { return holder.store ?? null }, ...extra } as never })
  const store = flaky(t.root)
  holder.store = store
  return { t, store }
}

describe('a commit that fails (versioning.md「提交失败」)', () => {
  it('keeps a localized commit failure in the issue and uses it on retry', async () => {
    const { t, store } = await withStore()
    const errorI18n = { source: '提交失败', translations: { en: 'Commit failed' } }
    store.commit = async (_changes, meta) => {
      expect(meta).toMatchObject({ messageI18n: { translations: { en: expect.stringContaining('by user:tester') } } })
      throw Object.assign(new Error(errorI18n.source), { errorI18n })
    }
    await up(t, 'a.png', 'a1')
    await flush(t)
    expect(JSON.parse(t.issues('version-commit-failed')[0]!.details_json)).toMatchObject({ error: errorI18n.source, errorI18n })
    const info = VersionStoreInfo.parse(await t.svc.versionStoreInfo())
    expect(localizeMessage(info.failed!.errorI18n!, 'en')).toBe('Commit failed')
    const result = await t.svc.resolveIssue('version-commit-failed', { action: 'retry' }, { ...ctx, locale: 'en' })
    expect(result.failed[0]?.message).toBe('Still could not save a version: Commit failed')
  })

  it('is kept and shown in「完整性」; the next commit carries it again, and the issue goes once one succeeds', async () => {
    const { t, store } = await withStore()
    store.failCommit = 'lore commit 失败（80）：Address not found: abc'
    await up(t, 'ui/a.png', 'a1')
    await flush(t)
    const issues = t.issues('version-commit-failed')
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ id: 'version-commit-failed', asset_id: null })
    expect(JSON.parse(issues[0]!.details_json)).toMatchObject({ plugin: 'test.version', store: '测试版本', error: 'lore commit 失败（80）：Address not found: abc', paths: 2 })
    expect((await t.svc.versionStoreInfo()).failed).toMatchObject({ error: 'lore commit 失败（80）：Address not found: abc', paths: 2 })

    store.failCommit = null
    await up(t, 'ui/b.png', 'b1')
    await flush(t)
    expect(store.commits.at(-1)).toEqual(expect.arrayContaining(['ui/a.png', 'ui/a.png.bmeta', 'ui/b.png', 'ui/b.png.bmeta']))
    expect(t.issues('version-commit-failed')).toEqual([])
    expect((await t.svc.versionStoreInfo()).failed).toBeNull()
  })

  it('「再试一次」hands it over now; still failing, it answers why and the issue stays', async () => {
    const { t, store } = await withStore()
    store.failCommit = 'Unable to commit when a.png is still in conflict'
    await up(t, 'ui/a.png', 'a1')
    await flush(t)
    expect(await t.svc.resolveIssue('version-commit-failed', { action: 'retry' }, ctx)).toEqual({
      resolved: [], failed: [{ id: 'version-commit-failed', message: '还是没能存成版本：Unable to commit when a.png is still in conflict' }]
    })
    expect(t.issues('version-commit-failed')).toHaveLength(1)
    store.failCommit = null
    expect(await t.svc.resolveIssue('version-commit-failed', { action: 'retry' }, ctx)).toEqual({ resolved: ['version-commit-failed'], failed: [] })
    expect(store.commits.at(-1)).toEqual(expect.arrayContaining(['ui/a.png', 'ui/a.png.bmeta']))
    expect(t.issues('version-commit-failed')).toEqual([])
  })

  it('a set-up that fails is shown the same way, and「再试一次」sets the store up again', async () => {
    const { t, store } = await withStore()
    store.failInit = 'lore status 失败（80）：Address not found'
    await t.reopen()
    await tick()
    expect(JSON.parse(t.issues('version-commit-failed')[0]!.details_json)).toMatchObject({ error: 'lore status 失败（80）：Address not found', paths: 0 })
    await up(t, 'unrelated.png', 'ok')
    await flush(t)
    expect((await t.svc.versionStoreInfo()).failed?.error).toBe(store.failInit)
    expect(t.issues('version-commit-failed')).toHaveLength(1)
    store.failInit = null
    const before = store.inits
    await t.svc.resolveIssue('version-commit-failed', { action: 'retry' }, ctx)
    expect(store.inits).toBe(before + 1)
    expect(t.issues('version-commit-failed')).toEqual([])
  })
})

describe('the version store\'s status and sync (versioning.md「状态与同步」)', () => {
  it('without a version plugin there is nothing to say and nothing to sync', async () => {
    const t = await lib()
    expect(await t.svc.versionStoreInfo()).toEqual({ store: null, unused: [], status: null, failed: null, canSync: false })
    await expect(t.svc.syncVersionStore(ctx)).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('names the store, the other version plugins that are not used, and its status', async () => {
    const { t } = await withStore({ versionConflicts: ['Git LFS'] })
    expect(await t.svc.versionStoreInfo()).toEqual({
      store: { id: 'test.version', displayName: '测试版本' }, unused: ['Git LFS'],
      status: { ready: true, dirty: false }, failed: null, canSync: true
    })
  })

  it('preserves translated status messages and errors for English readers', async () => {
    const { t, store } = await withStore()
    const messageI18n = { source: '同步完成', translations: { en: 'Sync complete' } }
    store.status = async () => ({ ready: true, dirty: false, message: messageI18n.source, messageI18n })
    const info = VersionStoreInfo.parse(await t.svc.versionStoreInfo())
    expect(info.status?.message).toBe(messageI18n.source)
    expect(localizeMessage(info.status!.messageI18n!, 'en')).toBe('Sync complete')
    const errorI18n = { source: '无法读取状态', translations: { en: 'Could not read status' } }
    store.status = async () => { throw Object.assign(new Error(errorI18n.source), { errorI18n }) }
    const failure = VersionStoreInfo.parse(await t.svc.versionStoreInfo())
    expect(failure.statusError).toBe(errorI18n.source)
    expect(localizeMessage(failure.statusErrorI18n!, 'en')).toBe('Could not read status')
  })

  it('a sync hands over the commit window first; a refusal is a conflict with the store\'s reason', async () => {
    const { t, store } = await withStore()
    await up(t, 'ui/a.png', 'a1')
    expect(await t.svc.syncVersionStore(ctx)).toEqual({ pushed: 1, pulled: 0, conflicts: [] })
    expect(store.syncs).toEqual([1])
    expect(store.commits[0]).toEqual(expect.arrayContaining(['ui/a.png']))
    store.syncAnswer = new Error('连不上 Lore 服务器 lore://10.0.0.1:41337。')
    await expect(t.svc.syncVersionStore(ctx)).rejects.toMatchObject({ code: 'conflict', message: '连不上 Lore 服务器 lore://10.0.0.1:41337。' })
  })

  it('a store without sync says so', async () => {
    const holder: { store?: VersionStore } = {}
    const t = await lib({ plugins: { get versionStore() { return holder.store ?? null } } as never })
    holder.store = fakeVersionStore(t.root)
    expect((await t.svc.versionStoreInfo()).canSync).toBe(false)
    await expect(t.svc.syncVersionStore(ctx)).rejects.toMatchObject({ code: 'unsupported' })
  })
})

describe('moves', () => {
  it('an asset moved outside Bowerbird is reported at both ends, so the store can record a move', async () => {
    const { t, store } = await withStore()
    await up(t, 'props/boat.png', 'boat')
    await flush(t)
    t.mv('props/boat.png', 'props/boats/boat.png')
    t.mv('props/boat.png.bmeta', 'props/boats/boat.png.bmeta')
    await t.scan()
    await flush(t)
    expect(store.commits.at(-1)).toEqual(expect.arrayContaining(['props/boat.png', 'props/boat.png.bmeta', 'props/boats/boat.png', 'props/boats/boat.png.bmeta']))
  })

  it('the versions tab right after a move hands the move over first, so the content reads as saved', async () => {
    const { t } = await withStore()
    const id = await up(t, 'props/boat.png', 'boat')
    await flush(t)
    await t.svc.move(id, { folder: 'props/boats' }, ctx)
    expect((await t.svc.versions(id)).versions.map(v => v.hasContent)).toEqual([true])
  })
})

describe('a record a merge left both sides in (sync-and-integrity.md「合并留下的冲突」)', () => {
  /** The record as a merge leaves it: the whole text in conflict, with the ancestor. */
  function merged(t: TestLib, rel: string, ours: string[], theirs: string[]): void {
    const m = t.sidecar(rel)
    const text = (tags: string[]) => JSON.stringify({ ...m, tags }, null, 2) + '\n'
    t.write(rel + '.bmeta', `<<<<<<< ours\n${text(ours)}||||||| original\n${text(m.tags ?? [])}=======\n${text(theirs)}>>>>>>> theirs\n`)
  }

  it('is shown with both sides\' tags, and「合并两份」keeps both; the text with both sides is written over, not put in the shared recycle bin', async () => {
    const t = await lib()
    const id = await up(t, 'props/boot.png', 'boot', ['定稿'])
    merged(t, 'props/boot.png', ['定稿', '第二个人改过'], ['定稿', 'B又改'])
    await t.scan()
    const issue = t.issues('metadata-conflict')[0]!
    expect(issue.asset_id).toBe(id)
    expect(JSON.parse(issue.details_json)).toMatchObject({
      kind: 'merge', conflictPath: 'props/boot.png.bmeta', localTags: ['定稿', '第二个人改过'], conflictTags: ['定稿', 'B又改'], fields: ['tags'], hasBase: true
    })
    await t.svc.resolveIssue(issue.id, { action: 'merge' }, ctx)
    expect(t.sidecar('props/boot.png')).toMatchObject({ id, tags: ['定稿', '第二个人改过', 'B又改'], modified: { by: ctx.actor } })
    expect(t.issues('metadata-conflict')).toEqual([])
    expect((await t.svc.trashList()).items).toEqual([])
    expect(t.read('props/boot.png.bmeta')).not.toMatch(/^<{7}/m)
  })

  it('or keeps either side', async () => {
    const t = await lib()
    await up(t, 'props/a.png', 'a', ['x'])
    await up(t, 'props/b.png', 'b', ['x'])
    merged(t, 'props/a.png', ['x', 'mine'], ['x', 'theirs'])
    merged(t, 'props/b.png', ['x', 'mine'], ['x', 'theirs'])
    await t.scan()
    const of = (p: string) => t.issues('metadata-conflict').find(i => JSON.parse(i.details_json).conflictPath === p + '.bmeta')!.id
    await t.svc.resolveIssue(of('props/a.png'), { action: 'keep-local' }, ctx)
    await t.svc.resolveIssue(of('props/b.png'), { action: 'keep-conflict' }, ctx)
    expect(t.sidecar('props/a.png').tags).toEqual(['x', 'mine'])
    expect(t.sidecar('props/b.png').tags).toEqual(['x', 'theirs'])
  })

  it('a record that is only unreadable cannot be merged', async () => {
    const t = await lib()
    await up(t, 'props/a.png', 'a')
    t.write('props/a.png.bmeta', '{ not json')
    await t.scan()
    const issue = t.issues('metadata-conflict')[0]!
    expect(JSON.parse(issue.details_json)).toMatchObject({ kind: 'broken' })
    expect((await t.svc.resolveIssue(issue.id, { action: 'merge' }, ctx)).failed).toEqual([{ id: issue.id, message: '这种冲突没有两份可以合并' }])
  })

  it('a cloud conflict copy can be merged too', async () => {
    const t = await lib()
    const id = await up(t, 'props/a.png', 'a', ['x'])
    t.write('props/a (conflicted copy).png.bmeta', JSON.stringify({ ...t.sidecar('props/a.png'), tags: ['x', 'cloud'] }, null, 2) + '\n')
    t.setSidecar('props/a.png', { ...t.sidecar('props/a.png'), tags: ['x', 'here'] })
    await t.scan()
    const issue = t.issues('metadata-conflict').find(i => i.asset_id === id)!
    expect(JSON.parse(issue.details_json)).toMatchObject({ kind: 'copy' })
    await t.svc.resolveIssue(issue.id, { action: 'merge' }, ctx)
    expect(t.sidecar('props/a.png').tags).toEqual(['x', 'here', 'cloud'])
    expect(t.exists('props/a (conflicted copy).png.bmeta')).toBe(false)
  })

  it('the files a version store leaves next to a merge it could not finish are not assets', async () => {
    const t = await lib({ plugins: { versionStore: { id: 'n', init: async () => {}, status: async () => ({ ready: true, dirty: false }), commit: async () => null, history: async () => [], read: async () => { throw new Error('none') }, has: async () => false }, versionIgnore: ['*~base', '*~mine', '*~theirs'] } })
    await up(t, 'props/boot.png', 'boot')
    t.write('props/boot.png~base', 'base')
    t.write('props/boot.png~theirs', 'theirs')
    t.write('props/boot.png.bmeta~mine', '{}')
    await t.scan()
    expect(['props/boot.png~base', 'props/boot.png~theirs', 'props/boot.png.bmeta~mine'].map(p => t.rowByPath(p))).toEqual([undefined, undefined, undefined])
    expect(t.issues('orphan-sidecar')).toEqual([])
  })
})

it('retries only the paths the store reported', async () => {
  const { t, store } = await withStore()
  const commit = store.commit
  store.commit = async () => { throw Object.assign(new Error('full'), { failedPaths: ['b.md'] }) }
  await up(t, 'a.md', 'A')
  await up(t, 'b.md', 'B')
  await flush(t)
  expect((await t.svc.versionStoreInfo()).failed?.paths).toBe(1)
  store.commit = commit
  await flush(t)
  expect(store.commits.at(-1)).toEqual(['b.md'])
  expect((await t.svc.versionStoreInfo()).failed).toBeNull()
})
