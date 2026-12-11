/**
 * The plugin's store behind the real library service (the kernel's own test harness): the versions tab's three
 * calls — list, read a version's file, restore — in both ways of working.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanupTmp, ctx, makeLib, type TestLib } from '../../../../packages/core/src/service/__tests__/harness.js'
import type { LoreVersionStore } from '../store.js'
import { cleanup, creators, hasLore, hasLoreServer, isolateLoreHome, L, makeStore, messages, ownerCommit, sha, startServer, tmp, type TestServer } from './workspaces.js'

const LORE = hasLore()
let restore: () => void = () => {}
beforeAll(() => { if (LORE) restore = isolateLoreHome() })
afterAll(() => restore())

let libs: TestLib[] = []
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp(); await cleanup() })

const data = (s: string) => new Uint8Array(Buffer.from(s))
const flush = (t: TestLib) => (t.svc as unknown as { committer: { flush(): Promise<void> } }).committer.flush()

/** A library whose version store is the plugin's (the store needs the library's folder, so it is attached after). */
async function libraryWith(settings: Record<string, unknown>): Promise<{ t: TestLib; store: LoreVersionStore }> {
  const holder: { store?: LoreVersionStore } = {}
  const t = await makeLib({ plugins: { get versionStore() { return holder.store ?? null } } as never })
  libs.push(t)
  holder.store = makeStore(t.root, settings).store
  return { t, store: holder.store }
}

async function upload(t: TestLib, name: string, content: string): Promise<string> {
  return (await t.svc.register({ fields: { folder: 'ui', tags: ['界面'] }, file: { name, data: data(content) } }, ctx)).asset!.id
}

describe.skipIf(!LORE)('read-only: the library is a folder of a larger workspace', () => {
  it('versions whose content was committed can be read and restored; the plugin commits nothing', async () => {
    const { t } = await libraryWith({})
    const top = path.dirname(t.root)
    const lib = path.basename(t.root)
    const id = await upload(t, 'boat.md', 'v1')
    L(top, '--offline', 'repository', 'create', '--identity', 'user:owner', 'owner-ws')
    ownerCommit(top, 'the owner commits v1')
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2, never committed') }, undefined, ctx)
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v3') }, undefined, ctx)
    ownerCommit(top, 'the owner commits v3')
    const before = messages(top)

    const v = await t.svc.versions(id)
    expect(v.versions.map(x => [x.n, x.hash, x.hasContent])).toEqual([[1, sha('v1'), true], [2, sha('v2, never committed'), false], [3, sha('v3'), true]])
    const old = await t.svc.versionFile(id, sha('v1'))
    expect(Buffer.from(await new Response(old.stream).arrayBuffer()).toString()).toBe('v1')
    await expect(t.svc.versionFile(id, sha('v2, never committed'))).rejects.toMatchObject({ code: 'not_found' })

    const r = await t.svc.restoreVersion(id, sha('v1'), ctx)
    expect(r.version).toBe(4)
    expect(t.read('ui/boat.md')).toBe('v1')
    expect((await t.svc.versions(id)).versions[3]).toMatchObject({ n: 4, current: true, restoredFrom: 1, note: '恢复为 v1', hash: sha('v1'), hasContent: true })
    await flush(t)
    // the restore is a change in the workspace for the owner to commit
    expect(messages(top)).toEqual(before)
    expect(fs.existsSync(path.join(top, '.loreignore'))).toBe(false)
    expect(L(top, '-P', 'status', '--scan', `${lib}/ui`)).toMatch(/boat\.md/)
  })
})

describe.skipIf(!LORE)('managed: the library folder is the workspace', () => {
  it('the kernel asks the store to set itself up; content is committed before it is overwritten; restore is a new version', async () => {
    const { t, store } = await libraryWith({ mode: 'managed' })
    await upload(t, 'old.md', 'there before the plugin')
    // opening the library again tells the store to set itself up (the call is not awaited by the kernel)
    await t.reopen()
    await expect.poll(() => fs.existsSync(path.join(t.root, '.lore')) && messages(t.root).length === 1, { timeout: 10_000 }).toBe(true)
    expect(messages(t.root)).toEqual(['Bowerbird：开始保存版本'])

    // register and replace at once, inside the five-second commit window: v1 is still committed before it is gone
    const id = await upload(t, 'boat.md', 'v1')
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2') }, '改了船头', ctx)
    await flush(t)
    const v = await t.svc.versions(id)
    expect(v.versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true]])
    const old = await t.svc.versionFile(id, sha('v1'))
    expect(Buffer.from(await new Response(old.stream).arrayBuffer()).toString()).toBe('v1')

    const r = await t.svc.restoreVersion(id, sha('v1'), ctx)
    expect(r.version).toBe(3)
    expect(t.read('ui/boat.md')).toBe('v1')
    await flush(t)
    expect((await t.svc.versions(id)).versions.map(x => [x.n, x.hasContent, x.restoredFrom])).toEqual([[1, true, undefined], [2, true, undefined], [3, true, 1]])
    // three commits by the actor, the sidecar next to the file each time, nothing left uncommitted
    expect(creators(t.root, 'ui/boat.md')).toEqual([ctx.actor, ctx.actor, ctx.actor])
    expect(creators(t.root, 'ui/boat.md.bmeta').length).toBeGreaterThanOrEqual(3)
    expect((await store.status()).dirty).toBe(false)
  })

  it('into the recycle bin and back through the kernel: the versions are all still there', async () => {
    const { t, store } = await libraryWith({ mode: 'managed' })
    await store.init({ id: t.id, name: 'lib', root: t.root })
    const id = await upload(t, 'boat.md', 'v1')
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2') }, undefined, ctx)
    await flush(t)
    const { trashId } = await t.svc.trash(id, { force: true }, ctx)
    await flush(t)
    expect(fs.existsSync(path.join(t.root, 'ui/boat.md'))).toBe(false)
    await t.svc.restore(trashId, undefined, ctx)
    await flush(t)
    expect(t.read('ui/boat.md')).toBe('v2')
    const v = await t.svc.versions(id)
    expect(v.versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true]])
    const old = await t.svc.versionFile(id, sha('v1'))
    expect(Buffer.from(await new Response(old.stream).arrayBuffer()).toString()).toBe('v1')
    expect(L(t.root, '-P', 'file', 'history', 'ui/boat.md', '20')).toMatch(/\.bowerbird\/trash\/.+ -> ui\/boat\.md/)
    expect((await store.status()).dirty).toBe(false)
  })

  it('a move through the kernel keeps the versions readable at the new path', async () => {
    const { t, store } = await libraryWith({ mode: 'managed' })
    await store.init({ id: t.id, name: 'lib', root: t.root })
    const id = await upload(t, 'boat.md', 'v1')
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2') }, undefined, ctx)
    await flush(t)
    await t.svc.move(id, { folder: 'props' }, ctx)
    await flush(t)
    const v = await t.svc.versions(id)
    expect(v.versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true]])
    const old = await t.svc.versionFile(id, sha('v1'))
    expect(Buffer.from(await new Response(old.stream).arrayBuffer()).toString()).toBe('v1')
  })
})

/**
 * The Lore trial (2026-12-10), end to end through the kernel: two people tag the same asset, one merges in the folder,
 * the record left with both sides is merged in「完整性」, the plugin tells Lore it is resolved, and the commit that
 * waited goes through.
 */
describe.skipIf(!hasLoreServer())('two people, one server', () => {
  let server: TestServer | null = null
  beforeAll(async () => { server = await startServer() }, 30_000)
  afterAll(async () => { await server?.stop() })

  it('a record both changed: shown with both sides, merged, settled in Lore, and what waited is committed', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as { bowerbird: { contributes: { versionStore: { ignore: string[] } } } }
    const holder: { store?: LoreVersionStore } = {}
    const t = await makeLib({ plugins: { get versionStore() { return holder.store ?? null }, versionIgnore: manifest.bowerbird.contributes.versionStore.ignore } as never })
    libs.push(t)
    holder.store = makeStore(t.root, { mode: 'managed', server: `${server!.url}/team` }).store
    const id = await t.svc.register({ fields: { folder: 'props', tags: ['定稿'] }, file: { name: 'boot.png', data: data('boot') } }, ctx).then(r => r.asset!.id)
    await t.reopen()
    await expect.poll(() => fs.existsSync(path.join(t.root, '.lore')) && messages(t.root).length >= 1, { timeout: 15_000 }).toBe(true)
    await flush(t)
    expect(await t.svc.syncVersionStore(ctx)).toMatchObject({ pulled: 0, conflicts: [] })

    // the other person tags it too and pushes
    const mate = path.join(tmp('mate'), 'team')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/team`, mate)
    const bobs = JSON.parse(fs.readFileSync(path.join(mate, 'props/boot.png.bmeta'), 'utf8')) as { tags: string[] }
    fs.writeFileSync(path.join(mate, 'props/boot.png.bmeta'), JSON.stringify({ ...bobs, tags: [...bobs.tags, 'B又改'] }, null, 2) + '\n')
    L(mate, 'stage', 'props/boot.png.bmeta')
    L(mate, 'commit', 'bob tags it')
    L(mate, 'push')

    // here: a tag of our own; both sides now have a version the other has not
    await t.svc.patch(id, { tags: { add: ['第二个人改过'] } }, ctx)
    await flush(t)
    expect((await t.svc.syncVersionStore(ctx)).conflicts[0]).toMatch(/lore sync/)
    L(t.root, 'sync')
    await t.scan()
    const conflict = t.issues('metadata-conflict')[0]!
    expect(JSON.parse(conflict.details_json)).toMatchObject({ kind: 'merge', localTags: ['定稿', '第二个人改过'], conflictTags: ['定稿', 'B又改'] })
    // Lore's leftovers next to the record are neither assets nor orphans
    expect(fs.existsSync(path.join(t.root, 'props/boot.png.bmeta~theirs'))).toBe(true)
    expect(t.rowByPath('props/boot.png.bmeta~theirs')).toBeUndefined()
    expect(t.issues('orphan-sidecar')).toEqual([])

    // meanwhile nothing can be committed, and「完整性」says so
    await upload(t, 'note.md', 'while in conflict')
    await flush(t)
    expect(JSON.parse(t.issues('version-commit-failed')[0]!.details_json).error).toMatch(/还在冲突里/)

    // merging the two records settles it: Lore is told, the commit that waited goes through, both tags stay
    expect(await t.svc.resolveIssue(conflict.id, { action: 'merge' }, ctx)).toMatchObject({ failed: [] })
    await flush(t)
    expect(t.issues('version-commit-failed')).toEqual([])
    expect(t.sidecar('props/boot.png').tags).toEqual(['定稿', '第二个人改过', 'B又改'])
    expect(fs.existsSync(path.join(t.root, 'props/boot.png.bmeta~theirs'))).toBe(false)
    expect((await holder.store!.status()).dirty).toBe(false)
    expect(await t.svc.syncVersionStore(ctx)).toMatchObject({ pulled: 0, conflicts: [] })
    L(mate, 'sync')
    expect((JSON.parse(fs.readFileSync(path.join(mate, 'props/boot.png.bmeta'), 'utf8')) as { tags: string[] }).tags).toEqual(['定稿', '第二个人改过', 'B又改'])
    // the other person's recycle bin has nothing they did not remove themselves
    expect(fs.existsSync(path.join(mate, '.bowerbird/trash')) ? fs.readdirSync(path.join(mate, '.bowerbird/trash')) : []).toEqual([])
    expect(fs.readFileSync(path.join(mate, 'ui/note.md'), 'utf8')).toBe('while in conflict')
  }, 90_000)
})
