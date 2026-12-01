/**
 * The plugin's store behind the real library service (the kernel's own test harness): the versions tab's three
 * calls — list, read a version's file, restore — in both ways of working.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanupTmp, ctx, makeLib, type TestLib } from '../../../../packages/core/src/service/__tests__/harness.js'
import type { GitVersionStore } from '../store.js'
import { cleanup, g, hasGitLfs, isolateGitConfig, makeStore, sha } from './repos.js'

let restore: () => void
beforeAll(() => { restore = isolateGitConfig() })
afterAll(() => restore())

let libs: TestLib[] = []
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp(); await cleanup() })

const data = (s: string) => new Uint8Array(Buffer.from(s))
const flush = (t: TestLib) => (t.svc as unknown as { committer: { flush(): Promise<void> } }).committer.flush()

/** A library whose version store is the plugin's (the store needs the library's folder, so it is attached after). */
async function libraryWith(settings: Record<string, unknown>): Promise<{ t: TestLib; store: GitVersionStore; settings: Record<string, unknown> }> {
  const holder: { store?: GitVersionStore } = {}
  const t = await makeLib({ plugins: { get versionStore() { return holder.store ?? null } } as never })
  libs.push(t)
  const made = makeStore(t.root, settings)
  holder.store = made.store
  return { t, store: made.store, settings: made.settings }
}

async function upload(t: TestLib, name: string, content: string): Promise<string> {
  return (await t.svc.register({ fields: { folder: 'ui', tags: ['界面'] }, file: { name, data: data(content) } }, ctx)).asset!.id
}

describe('read-only: the library is a folder of a larger repository', () => {
  it('versions whose content was committed can be read and restored; the plugin commits nothing', async () => {
    const { t } = await libraryWith({})
    const repo = path.dirname(t.root)
    const lib = path.basename(t.root)
    g(repo, 'init', '--quiet')
    const commit = (m: string) => { g(repo, 'add', '-A', lib); g(repo, 'commit', '--quiet', '-m', m) }

    const id = await upload(t, 'boat.md', 'v1')
    commit('the owner commits v1')
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2, never committed') }, undefined, ctx)
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v3') }, undefined, ctx)
    commit('the owner commits v3')
    const head = g(repo, 'rev-parse', 'HEAD')

    const v = await t.svc.versions(id)
    expect(v.store).toEqual({ id: 'test.version', displayName: '测试版本' })
    expect(v.versions.map(x => [x.n, x.hash, x.hasContent])).toEqual([[1, sha('v1'), true], [2, sha('v2, never committed'), false], [3, sha('v3'), true]])
    const old = await t.svc.versionFile(id, sha('v1'))
    expect(Buffer.from(await new Response(old.stream).arrayBuffer()).toString()).toBe('v1')
    await expect(t.svc.versionFile(id, sha('v2, never committed'))).rejects.toMatchObject({ code: 'not_found' })

    const r = await t.svc.restoreVersion(id, sha('v1'), ctx)
    expect(r.version).toBe(4)
    expect(t.read('ui/boat.md')).toBe('v1')
    const after = await t.svc.versions(id)
    expect(after.versions[3]).toMatchObject({ n: 4, current: true, restoredFrom: 1, note: '恢复为 v1', hash: sha('v1'), hasContent: true })
    await flush(t)

    // the restore is a change in the working tree for the owner to commit: no commit, nothing staged
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head)
    expect(g(repo, 'rev-list', '--count', 'HEAD')).toBe('2')
    expect(g(repo, 'diff', '--cached', '--name-only')).toBe('')
    expect(g(repo, 'diff', '--name-only').split('\n').sort()).toEqual([`${lib}/ui/boat.md`, `${lib}/ui/boat.md.bmeta`])
    expect(fs.existsSync(path.join(t.root, '.gitattributes'))).toBe(false)
  })
})

describe.skipIf(!hasGitLfs())('managed: a commit already under way', () => {
  it('is waited for before the file it is reading gets overwritten', async () => {
    const { t, store } = await libraryWith({ mode: 'managed' })
    await store.init({ id: t.id, name: 'lib', root: t.root })
    // a store that takes its time, like one hashing a large file for Git LFS
    const commit = store.commit.bind(store)
    store.commit = async (changes, meta) => { await new Promise(r => setTimeout(r, 400)); return commit(changes, meta) }
    const id = await upload(t, 'boat.md', 'v1')
    const timer = flush(t)   // what the five-second timer does; not awaited
    await t.svc.replaceContent(id, { name: 'boat.md', data: data('v2') }, undefined, ctx)
    await timer
    await flush(t)
    expect((await t.svc.versions(id)).versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true]])
    expect(g(t.root, 'log', '--format=%s', '--', 'ui/boat.md').split('\n')).toHaveLength(2)
  })
})

describe.skipIf(!hasGitLfs())('managed: the library folder is the repository', () => {
  it('the kernel asks the store to set itself up; content is committed before it is overwritten; restore is a new version', async () => {
    const { t, store } = await libraryWith({ mode: 'managed' })
    await upload(t, 'old.md', 'there before the plugin')
    // opening the library again tells the store to set itself up (the call is not awaited by the kernel)
    await t.reopen()
    await expect.poll(() => fs.existsSync(path.join(t.root, '.git', 'HEAD')) && g(t.root, 'rev-list', '--count', '--all') === '1', { timeout: 10_000 }).toBe(true)
    expect(g(t.root, 'log', '--format=%s')).toBe('Bowerbird：开始保存版本')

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
    // three commits by the actor after the first one, the sidecar next to the file each time, nothing left uncommitted
    const log = g(t.root, 'log', '--format=%an', '--name-only', '-3').split('\n').filter(Boolean)
    expect(log.filter(l => l === 'ui/boat.md')).toHaveLength(3)
    expect(log.filter(l => l === 'ui/boat.md.bmeta')).toHaveLength(3)
    expect(new Set(log.filter(l => !l.startsWith('ui/')))).toEqual(new Set([ctx.actor]))
    expect((await store.status()).dirty).toBe(false)
    expect(g(t.root, 'cat-file', '-p', 'HEAD:ui/boat.md')).toBe('v1')
    expect(g(t.root, 'remote')).toBe('')
  })
})
