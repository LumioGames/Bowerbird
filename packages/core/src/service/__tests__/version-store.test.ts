/**
 * The kernel's side of a version store (ADR-095), with an in-memory store: `init` is called on open, when plugins are
 * reloaded and after settings are saved; content is not overwritten before the store has it — neither while changes
 * wait in the commit window, nor while a commit is under way, nor while the store is still taking its first copy.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet, CommitMeta, LibraryInfoLite } from '@bowerbird/plugin-sdk'
import { cleanupTmp, ctx, fakeVersionStore, makeLib, type TestLib } from './harness.js'

let libs: TestLib[] = []
async function lib(o?: Parameters<typeof makeLib>[0]): Promise<TestLib> { const t = await makeLib(o); libs.push(t); return t }
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

const bytes = (s: string) => new Uint8Array(Buffer.from(s))
const tick = () => new Promise(r => setTimeout(r, 50))
async function up(t: TestLib, p: string, content: string) {
  const i = p.lastIndexOf('/')
  return (await t.svc.register({ fields: { folder: i < 0 ? '' : p.slice(0, i) }, file: { name: p.slice(i + 1), data: bytes(content) } }, ctx)).asset!.id
}

/** Every file under the library root except `.bowerbird/`, as library-relative paths. */
function allFiles(root: string, dir = ''): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name
    if (rel === '.bowerbird') continue
    if (e.isDirectory()) out.push(...allFiles(root, rel)); else out.push(rel)
  }
  return out
}

/**
 * A version store that takes a copy of the whole library in `init`, like a managed Git repository on first use.
 * `hold()` makes the next copies wait until `release()`; `commit` can be held the same way.
 */
function copyingStore(root: string) {
  const base = fakeVersionStore(root)
  const inits: LibraryInfoLite[] = []
  let initGate: Promise<void> = Promise.resolve()
  let commitGate: Promise<void> = Promise.resolve()
  let openInit: () => void = () => {}
  let openCommit: () => void = () => {}
  const store = {
    ...base,
    inits,
    init: async (library: LibraryInfoLite) => {
      inits.push(library)
      await initGate
      await base.commit({ paths: allFiles(root) }, { actor: 'system:test', message: 'first copy', at: new Date().toISOString() })
    },
    commit: async (changes: ChangeSet, meta: CommitMeta) => { await commitGate; return base.commit(changes, meta) },
    holdInit() { initGate = new Promise(r => { openInit = r }) },
    releaseInit() { openInit() },
    holdCommit() { commitGate = new Promise(r => { openCommit = r }) },
    releaseCommit() { openCommit() }
  }
  return store
}

/** A library whose version plugin is switched on later (`holder.store = …` and a reload). */
async function libWithLateStore() {
  const holder: { store?: ReturnType<typeof copyingStore> } = {}
  const t = await lib({ plugins: { get versionStore() { return holder.store ?? null } } as never })
  return { t, holder }
}

describe('version store init (ADR-095)', () => {
  it('is called on open, when a plugin is enabled, after plugin settings are saved, with the library it is for', async () => {
    const { t, holder } = await libWithLateStore()
    const store = holder.store = copyingStore(t.root)
    await t.reopen()
    await tick()
    expect(store.inits).toHaveLength(1)
    expect(store.inits[0]).toMatchObject({ id: t.id, root: t.root })
    await t.svc.setPluginEnabled('community.spine', true, ctx)
    await tick()
    expect(store.inits).toHaveLength(2)
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'night' }, ctx)
    await tick()
    expect(store.inits).toHaveLength(3)
  })

  it('content is not overwritten while the store is still taking its first copy', async () => {
    const { t, holder } = await libWithLateStore()
    // registered before there was any version plugin: nothing of it waits in the commit window
    const id = await up(t, 'notes/a.md', 'v1')
    const store = holder.store = copyingStore(t.root)
    store.holdInit()
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'studio' }, ctx)
    const replaced = t.svc.replaceContent(id, { name: 'a.md', data: bytes('v2') }, undefined, ctx)
    await tick()
    expect(t.read('notes/a.md')).toBe('v1')
    // other writes are not held up while the copy is taken: the wait is before the library lock
    await t.svc.patchLibrary({ name: 'still writable' }, ctx)
    store.releaseInit()
    await replaced
    expect(t.read('notes/a.md')).toBe('v2')
    // v1 came in with the first copy; v2 waits in the commit window until the versions are asked for
    const [v1, v2] = t.sidecar('notes/a.md').versions!
    expect([await store.has('notes/a.md', v1!.hash), await store.has('notes/a.md', v2!.hash)]).toEqual([true, false])
    const v = await t.svc.versions(id)
    expect(v.versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true]])
  })

  it('restoring waits for the first copy too, so the content it replaces is kept', async () => {
    const { t, holder } = await libWithLateStore()
    const store = holder.store = copyingStore(t.root)
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'studio' }, ctx)
    const id = await up(t, 'notes/a.md', 'v1')
    await t.svc.replaceContent(id, { name: 'a.md', data: bytes('v2') }, undefined, ctx)
    store.holdInit()
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'night' }, ctx)
    // the versions tab does not hang behind the first copy: it waits a moment for v2, then answers without it
    const started = Date.now()
    const listed = (await t.svc.versions(id)).versions
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(listed.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, false]])
    const v1 = listed[0]!
    const restored = t.svc.restoreVersion(id, v1.hash, ctx)
    await tick()
    expect(t.read('notes/a.md')).toBe('v2')
    store.releaseInit()
    await restored
    expect(t.read('notes/a.md')).toBe('v1')
    expect((await t.svc.versions(id)).versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, true], [3, true]])
  })
})

describe('commits before content is overwritten (ADR-095)', () => {
  it('what waits in the commit window is handed over first', async () => {
    const { t, holder } = await libWithLateStore()
    const store = holder.store = copyingStore(t.root)
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'studio' }, ctx)
    const id = await up(t, 'notes/a.md', 'v1')
    // within the five-second window: v1 has not been handed to the store yet
    await t.svc.replaceContent(id, { name: 'a.md', data: bytes('v2') }, undefined, ctx)
    const [v1, v2] = t.sidecar('notes/a.md').versions!
    expect([await store.has('notes/a.md', v1!.hash), await store.has('notes/a.md', v2!.hash)]).toEqual([true, false])
    // and reading the versions hands v2 over too
    expect((await t.svc.versions(id)).versions.map(x => x.hasContent)).toEqual([true, true])
  })

  it('a commit already under way is waited for', async () => {
    const { t, holder } = await libWithLateStore()
    const store = holder.store = copyingStore(t.root)
    await t.svc.setPluginLibrarySettings('test.model', { environment: 'studio' }, ctx)
    const id = await up(t, 'notes/a.md', 'v1')
    store.holdCommit()
    const committer = (t.svc as unknown as { committer: { flush(): Promise<void> } }).committer
    const timerCommit = committer.flush() // as if the window had ended: the commit starts and is held
    const replaced = t.svc.replaceContent(id, { name: 'a.md', data: bytes('v2') }, undefined, ctx)
    await tick()
    expect(t.read('notes/a.md')).toBe('v1')
    store.releaseCommit()
    await Promise.all([timerCommit, replaced])
    const [v1, v2] = t.sidecar('notes/a.md').versions!
    expect([await store.has('notes/a.md', v1!.hash), await store.has('notes/a.md', v2!.hash)]).toEqual([true, false])
  })
})

describe('permanent deletion notifications', () => {
  it('reports only purged assets, skips loose sidecars and isolates a store failure', async () => {
    const forget = vi.fn(async (_ids: string[]) => { throw new Error('unavailable') })
    const t = await lib({ plugins: { versionStore: { ...fakeVersionStore(''), forget, commit: async () => null } } })
    const a = await up(t, 'a.md', 'one'), b = await up(t, 'b.md', 'two'), c = await up(t, 'c.md', 'three')
    await t.svc.patch(c, { tags: { add: ['tracked'] } }, ctx)
    const loose = (await t.svc.untrack(c, ctx)).trashId!
    await t.svc.purge(loose, ctx)
    await t.svc.trash(a, { force: false }, ctx)
    await t.svc.trash(b, { force: false }, ctx)
    expect(forget).not.toHaveBeenCalled()
    await t.svc.emptyTrash(ctx)
    expect(forget).toHaveBeenCalledTimes(1)
    expect(forget.mock.calls[0]![0].sort()).toEqual([a, b].sort())
    expect((await t.svc.trashList()).items).toEqual([])
    expect(t.logs).toContainEqual(expect.objectContaining({ level: 'warn', msg: 'version store forget failed' }))
  })

  it('does not notify for a stale index entry whose trash folder has already disappeared', async () => {
    const forget = vi.fn(async (_ids: string[]) => {})
    const t = await lib({ plugins: { versionStore: { ...fakeVersionStore(''), forget, commit: async () => null } } })
    const { trashId } = await t.svc.trash(await up(t, 'away.md', 'away'), { force: false }, ctx)
    t.mv('.bowerbird/trash/' + trashId, '.away')
    await t.svc.purge(trashId, ctx)
    expect(forget).not.toHaveBeenCalled()
  })

  it('keeps history while a matching sidecar remains and never notifies on sidecar purge', async () => {
    const forget = vi.fn(async (_ids: string[]) => {})
    const t = await lib({ plugins: { versionStore: { ...fakeVersionStore(''), forget, commit: async () => null } } })
    const id = await up(t, 'a.md', 'one')
    await t.svc.patch(id, { tags: { add: ['tracked'] } }, ctx)
    const { trashId } = await t.svc.trash(id, { force: false }, ctx)
    for (const name of ['a.md', 'a.md.bmeta']) t.cp(`.bowerbird/trash/${trashId}/${name}`, name)
    await t.scan()
    const loose = await t.svc.untrack(id, ctx)
    await t.svc.purge(trashId, ctx)
    expect(t.svc.store.trashRow(loose.trashId!)?.asset_id).toBe(id)
    expect(forget).not.toHaveBeenCalled()
    await t.svc.purge(loose.trashId!, ctx)
    expect(forget).not.toHaveBeenCalled()
  })

  it('notifies the completed part of a batch even when the next purge fails', async () => {
    const forget = vi.fn(async (_ids: string[]) => {})
    const t = await lib({ plugins: { versionStore: { ...fakeVersionStore(''), forget, commit: async () => null } } })
    for (const name of ['a', 'b']) await t.svc.trash(await up(t, name + '.md', name), { force: false }, ctx)
    const [first, second] = t.svc.store.trashRows()
    const purge = t.svc.fs.purgeTrashEntry.bind(t.svc.fs)
    vi.spyOn(t.svc.fs, 'purgeTrashEntry').mockImplementation(async id => {
      if (id === second!.id) throw new Error('cannot delete')
      await purge(id)
    })
    await expect(t.svc.emptyTrash(ctx)).rejects.toThrow('cannot delete')
    expect(forget).toHaveBeenCalledExactlyOnceWith([first!.asset_id])
    expect(t.svc.store.trashRow(second!.id)).toBeDefined()
  })
})
