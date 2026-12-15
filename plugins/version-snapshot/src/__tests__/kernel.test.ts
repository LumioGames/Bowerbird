/** The real host, scanner, committer and library service, without an HTTP listener. */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatMessage, messageOf } from '../../../../packages/schema/src/messages.js'
import { createHub, type Hub, type LibraryService } from '@bowerbird/core'
import type { SnapshotStore } from '../store.js'
import { writePlugin } from '../../../../packages/core/src/plugins/__tests__/helpers.js'

const snapshot = 'bowerbird.version-snapshot'
const ctx = { actor: 'user:artist', isLocal: true }
const upload = (text: string) => ({ name: 'boat.md', data: new Uint8Array(Buffer.from(text)) })
let base: string, root: string, builtin: string, hub: Hub, svc: LibraryService
const register = async (text: string) => (await svc.register({ fields: { folder: 'ui' }, file: upload(text) }, ctx)).asset!
const content = async (id: string, hash: string) => new Response((await svc.versionFile(id, hash)).stream).text()

async function open(withPlugin = true, processing = false, home = 'home') {
  hub = await createHub({ home: path.join(base, home), builtinPluginDirs: withPlugin ? [builtin] : [], watch: false, processing })
  const lib = await hub.initLibrary(root)
  svc = await hub.library(lib.id)
  await svc.ready?.()
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-snapshot-kernel-'))
  root = path.join(base, 'lib')
  builtin = path.join(base, 'builtin')
  // Import the source in Vitest, as loadPluginForTest does. This also works before the first build.
  const dir = path.resolve(import.meta.dirname, '../..')
  const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
  writePlugin(builtin, 'snapshots', {
    id: snapshot, manifest: { ...pkg.bowerbird, server: './server.js' },
    server: `export { default } from '${pathToFileURL(path.join(dir, 'src/server.ts')).href}'`
  })
})
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await hub?.close(); await fs.rm(base, { recursive: true, force: true }) })

it('register → replace → preview → restore → undo, including moves, trash and a reused path', async () => {
  await open()
  expect(await svc.versionStoreInfo()).toMatchObject({ store: { id: snapshot, displayName: '版本快照' }, unused: [], canSync: false })
  const { id } = await register('v1')
  await svc.replaceContent(id, upload('v2'), undefined, ctx)
  const v = await svc.versions(id)
  expect(v.versions.map(x => x.hasContent)).toEqual([true, true])
  const [a, b] = v.versions
  expect(await content(id, a!.hash)).toBe('v1')
  expect((await svc.restoreVersion(id, a!.hash, ctx)).version).toBe(3)
  expect(await fs.readFile(path.join(root, 'ui/boat.md'), 'utf8')).toBe('v1')
  expect((await svc.restoreVersion(id, b!.hash, ctx)).version).toBe(4)
  expect(await fs.readFile(path.join(root, 'ui/boat.md'), 'utf8')).toBe('v2')
  expect((await svc.versions(id)).versions.map(x => x.restoredFrom)).toEqual([undefined, undefined, 1, 2])
  await svc.move(id, { name: 'ship.md', folder: 'art' }, ctx)
  expect(await content(id, a!.hash)).toBe('v1')
  const { trashId } = await svc.trash(id, { force: false }, ctx)
  const other = await register('v2')
  await svc.move(other.id, { name: 'ship.md', folder: 'art' }, ctx)
  await svc.versions(other.id)
  await svc.restore(trashId, true, ctx)
  expect(await content(id, a!.hash)).toBe('v1')
  await expect(svc.versionFile(other.id, a!.hash)).rejects.toMatchObject({ code: 'not_found' })
  await hub.close()
  await open()
  expect(await content(id, a!.hash)).toBe('v1')
  await svc.setPluginLibrarySettings(snapshot, { keep: 1 }, ctx)
  await svc.replaceContent(id, upload('v5'), undefined, ctx)
  const after = await svc.versions(id)
  expect(after.versions.map(x => x.hasContent)).toEqual([false, false, false, false, true])
  expect(await content(other.id, b!.hash)).toBe('v2')
})

it('chooses a different store without a conflict, leaves snapshots alone and persists opt-out across restarts', async () => {
  await open()
  const { id } = await register('first')
  const first = (await svc.versions(id)).versions[0]!
  const index = path.join(root, '.bowerbird/versions/history', id.slice(0, 2), id + '.json')
  const before = await fs.readFile(index, 'utf8')
  const third = writePlugin(base, 'other', {
    id: 'test.other', manifest: { contributes: { versionStore: { id: 'other', displayName: 'Other' } } },
    server: `export default { activate(ctx) { ctx.register.versionStore({
      id: 'other', async init() {}, async status() { return { ready: true, dirty: false } },
      async commit() { return null }, async history() { return [] }, async has() { return false }
    }) } }`
  })
  await hub.plugins.install(third)
  await svc.setPluginEnabled!('test.other', true, ctx)
  expect(await svc.versionStoreInfo()).toMatchObject({ store: { id: 'test.other' }, unused: [] })
  await svc.replaceContent(id, upload('second'), undefined, ctx)
  expect((await svc.versions(id)).versions.map(x => x.hasContent)).toEqual([false, false])
  expect(await fs.readFile(index, 'utf8')).toBe(before)
  const extra = await tracked('other-store')
  const { trashId } = await svc.trash(extra.id, { force: false }, ctx)
  await svc.purge(trashId, ctx)
  expect((await svc.trashList()).items).toHaveLength(0)
  await svc.setPluginEnabled!('test.other', false, ctx)
  expect((await svc.versionStoreInfo()).store?.id).toBe(snapshot)
  expect(await content(id, first.hash)).toBe('first')
  await svc.replaceContent(id, upload('third'), undefined, ctx)
  // Switch before the five-second commit window closes. The outgoing store must still have 'third'.
  await svc.setPluginEnabled!(snapshot, false, ctx)
  const saved = await fs.readFile(index, 'utf8')
  await svc.replaceContent(id, upload('fourth'), undefined, ctx)
  await hub.close()
  await open()
  const disabled = { store: null, defaultStore: { id: snapshot, displayName: '版本快照' } }
  expect(await svc.versions(id)).toMatchObject(disabled)
  expect(await svc.versionStoreInfo()).toMatchObject(disabled)
  expect(await fs.readFile(index, 'utf8')).toBe(saved)
  await svc.setPluginEnabled!(snapshot, true, ctx)
  expect(await content(id, first.hash)).toBe('first')
  await svc.replaceContent(id, upload('fifth'), undefined, ctx)
  expect((await svc.versions(id)).versions.map(x => x.hasContent)).toEqual([true, true, true, true, true])
})

it('upgrades a library with an existing index, saving current bytes without backfilling missing history', async () => {
  await open(false)
  const { id } = await register('before')
  await svc.replaceContent(id, upload('at upgrade'), undefined, ctx)
  await hub.close()
  await open()
  await svc.replaceContent(id, upload('after'), undefined, ctx)
  const v = await svc.versions(id)
  expect(v.versions.map(x => x.hasContent)).toEqual([false, true, true])
  expect(await content(id, v.versions[1]!.hash)).toBe('at upgrade')
})

it('protects unscanned bytes, blocks a failed save and keeps three successive versions', async () => {
  await open()
  await svc.setPluginEnabled(snapshot, false, ctx)
  const a = await register('X1')
  await svc.register({ fields: {}, file: { ...upload('B'), name: 'b.md' } }, ctx)
  await fs.writeFile(path.join(root, 'b.md'), 'stale')
  await svc.setPluginEnabled(snapshot, true, ctx)
  await vi.waitFor(async () => expect((await svc.versionStoreInfo()).status).toMatchObject({ protectsOverwrite: true }))
  await svc.replaceContent(a.id, upload('X2'), undefined, ctx)
  await svc.replaceContent(a.id, upload('X3'), undefined, ctx)
  const versions = (await svc.versions(a.id)).versions
  expect(await Promise.all(versions.map(v => content(a.id, v.hash)))).toEqual(['X1', 'X2', 'X3'])
  const objects = path.join(root, '.bowerbird/versions/objects')
  await fs.rename(objects, objects + '.bak')
  await fs.writeFile(objects, 'blocked')
  await expect(svc.replaceContent(a.id, upload('X4'), undefined, ctx)).rejects.toThrow(/没能保存上一版.*没有替换/)
  expect(await fs.readFile(path.join(root, 'ui/boat.md'), 'utf8')).toBe('X3')
})

it('blocks restore, registration conflict, action writeback and picking a replacement when saving fails', async () => {
  writePlugin(builtin, 'writer', {
    id: 'test.writer', manifest: { contributes: { actions: [{ id: 'edit' }], creators: [{ id: 'make' }] } },
    server: `import fs from 'node:fs/promises'
      export default { activate(ctx) {
        ctx.register.action({ id: 'edit', title: 'Edit', appliesTo: () => true,
          async run([a]) { return { replace: [{ id: a.id, data: 'action' }] } } })
        ctx.register.creator({ id: 'make', displayName: 'Make', params: {}, inputs: [], async run(req, job) {
          await fs.mkdir(ctx.tmpDir, { recursive: true })
          const tempPath = ctx.tmpDir + '/new.md'
          await fs.writeFile(tempPath, 'picked')
          await job.stageCandidates([{ cid: 'c', label: 'C', tempPath, kind: 'image', mime: 'text/plain' }])
        } })
      } }`
  })
  await open(true, true)
  const a = await register('original')
  await svc.replaceContent(a.id, upload('current'), undefined, ctx)
  const [first] = (await svc.versions(a.id)).versions
  // The old snapshot stays readable. Only capturing the actual, unscanned bytes fails.
  const current = path.join(root, 'ui/boat.md')
  await fs.writeFile(current, 'external')
  const copy = fs.copyFile
  vi.spyOn(fs, 'copyFile').mockImplementation(async (src, dest, flags) => {
    if (src === current) throw new Error('full')
    return copy(src, dest, flags)
  })
  try {
    await expect(svc.restoreVersion(a.id, first!.hash, ctx)).rejects.toThrow(/没能保存上一版/)
    await expect(svc.register({ fields: { folder: 'ui', onConflict: 'replace' }, file: upload('conflict') }, ctx)).rejects.toThrow(/没能保存上一版/)
    const action = await svc.runAction!('test.writer:edit', { ids: [a.id] }, ctx)
    await vi.waitFor(async () => expect(JSON.stringify(await svc.job(action.id))).toContain('没能保存上一版'))
    const job = await svc.startCreate('test.writer:make', { inputs: [], params: {}, delivery: 'pick' }, ctx)
    await vi.waitFor(async () => expect((await svc.job(job.id)).status).toBe('waiting-pick'))
    await expect(svc.pickJobCandidates!(job.id, { cids: ['c'], replaceAssetId: a.id }, ctx)).rejects.toThrow(/没能保存上一版/)
    expect(await fs.readFile(current, 'utf8')).toBe('external')
  } finally { vi.restoreAllMocks() }
})

it('with pre-save off a rescan records only the new external content', async () => {
  await open()
  await svc.setPluginLibrarySettings(snapshot, { preSave: 'off' }, ctx)
  await svc.setPluginEnabled(snapshot, false, ctx)
  const { id } = (await svc.register({ fields: { folder: 'ui', tags: ['tracked'] }, file: upload('never saved') }, ctx)).asset!
  await svc.setPluginEnabled(snapshot, true, ctx)
  const source = path.join(root, 'ui/boat.md')
  await fs.writeFile(source, 'external')
  const old = new Date(Date.now() - 60_000)
  await fs.utimes(source, old, old)
  await svc.rescan(undefined, ctx)
  const versions = (await svc.versions(id)).versions
  expect(versions.map(v => v.hasContent)).toEqual([false, true])
  expect(await content(id, versions[1]!.hash)).toBe('external')
})

it('restores and replaces missing files after a rescan, but refuses a directory', async () => {
  await open()
  const { id } = await register('first')
  await svc.replaceContent(id, upload('second'), undefined, ctx)
  const first = (await svc.versions(id)).versions[0]!
  const dest = path.join(root, 'ui/boat.md')
  await fs.unlink(dest)
  await svc.rescan(undefined, ctx)
  expect((await svc.get(id, ctx)).flags).toContain('missing')
  await svc.restoreVersion(id, first.hash, ctx)
  expect(await fs.readFile(dest, 'utf8')).toBe('first')
  await fs.unlink(dest)
  await svc.rescan(undefined, ctx)
  await svc.replaceContent(id, upload('third'), undefined, ctx)
  expect(await fs.readFile(dest, 'utf8')).toBe('third')
  await svc.versions(id)
  await fs.rename(path.dirname(dest), path.join(base, 'removed-parent'))
  await svc.restoreVersion(id, first.hash, ctx)
  expect(await fs.readFile(dest, 'utf8')).toBe('first')
  await svc.versions(id)
  await fs.unlink(dest)
  await fs.mkdir(dest)
  const failed = svc.replaceContent(id, upload('fourth'), undefined, ctx)
  await expect(failed).rejects.toThrow(/没能保存上一版.*无法读取文件/)
  await expect(failed.catch(e => formatMessage(messageOf(e), 'en'))).resolves.toMatch(/Could not save.*Cannot read file: ui\/boat.md/)
  expect((await fs.stat(dest)).isDirectory()).toBe(true)
})

const snapshots = () => svc.plugins().versionStore()!.store as SnapshotStore
const historyFile = (id: string) => path.join(root, '.bowerbird/versions/history', id.slice(0, 2), id + '.json')
const objectFile = (hash: string) => path.join(root, '.bowerbird/versions/objects', hash.slice(7, 9), hash.slice(7))
async function tracked(name: string, folder = 'ui') {
  return (await svc.register({ fields: { folder, tags: ['tracked'] }, file: { ...upload(name), name: name + '.md' } }, ctx)).asset!
}
async function twoVersions(name: string, folder?: string) {
  const { id } = await tracked(name, folder)
  await svc.replaceContent(id, upload('shared current'), undefined, ctx)
  const [first, current] = (await svc.versions(id)).versions
  const history = await fs.readFile(historyFile(id), 'utf8')
  return { id, history, name, old: first!.hash, current: current!.hash }
}

it.each(['purge', 'emptyTrash', 'purgeExpired'])('%s removes only successfully purged histories and preserves restored and shared versions', async op => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await open()
  const a = await twoVersions('first'), b = await twoVersions('second')
  const restored = await twoVersions('restored'), live = await twoVersions('live')
  const trash = async (id: string) => (await svc.trash(id, { force: false }, ctx)).trashId
  const first = await trash(a.id)
  const restore = await trash(restored.id)
  await snapshots().sweep()
  await svc.restore(restore, true, ctx)
  expect(await content(restored.id, restored.old)).toBe('restored')
  await trash(b.id)
  const purged = op === 'purge' ? [a] : [a, b]
  const kept = op === 'purge' ? [restored, live, b] : [restored, live]
  if (op === 'purge') await svc.purge(first, ctx)
  if (op === 'emptyTrash') await svc.emptyTrash(ctx)
  if (op === 'purgeExpired') {
    vi.setSystemTime(Date.now() + 8 * 86_400_000)
    expect((await svc.trashList()).items).toEqual([])
  }
  for (const asset of purged) {
    await expect(fs.access(historyFile(asset.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.access(objectFile(asset.old)) // forget leaves objects for a later sweep
  }
  vi.setSystemTime(Date.now() + 2 * 86_400_000)
  await snapshots().sweep()
  for (const asset of purged) await expect(fs.access(objectFile(asset.old))).rejects.toMatchObject({ code: 'ENOENT' })
  for (const asset of kept) {
    expect(await fs.readFile(historyFile(asset.id), 'utf8')).toBe(asset.history)
    await fs.access(objectFile(asset.old))
  }
  expect(await content(live.id, live.current)).toBe('shared current')
  expect(await content(restored.id, restored.old)).toBe('restored')
})

it('keeps histories while only versions have synced to a fresh machine, then reads the old bytes after rescan', async () => {
  await open()
  await svc.setPluginLibrarySettings(snapshot, { preSave: 'off' }, ctx)
  const absent = []
  for (let i = 0; i < 25; i++) absent.push(await twoVersions('offline-' + i, 'offline'))
  const local = await twoVersions('local')
  for (let i = 1; i < 35; i++) await tracked('local-' + i)
  await hub.close()
  const dir = path.join(root, 'offline'), away = path.join(base, 'away')
  await fs.rename(dir, away)
  for (const a of absent) await fs.utimes(objectFile(a.old), 1, 1)
  await open(true, false, 'machine-b')
  await expect(svc.get(absent[0]!.id, ctx)).rejects.toMatchObject({ code: 'not_found' })
  const s = snapshots()
  const check = async () => {
    const histories = await fs.readdir(path.join(root, '.bowerbird/versions/history'), { recursive: true })
    expect(histories.filter(x => x.endsWith('.json'))).toHaveLength(60)
    for (const a of absent) {
      expect(await fs.readFile(historyFile(a.id), 'utf8')).toBe(a.history)
      await fs.access(objectFile(a.old))
    }
  }
  for (let i = 0; i < 3; i++) { await s.sweep(); await check() }
  await s.cleanup()
  await check()
  expect((await svc.versions(local.id)).versions.map(v => v.hasContent)).toEqual([false, true])
  await fs.rename(away, dir)
  await svc.rescan(undefined, ctx)
  for (const a of absent) expect(await content(a.id, a.old)).toBe(a.name)
  await fs.rename(dir, away)
  await svc.rescan(undefined, ctx)
  expect((await svc.get(absent[0]!.id, ctx)).flags).toContain('missing')
  await s.cleanup()
  await check()
})

it('pre-saves new and changed tracked assets on reactivation without a new commit', async () => {
  await open()
  const a = await tracked('changed')
  await svc.setPluginLibrarySettings(snapshot, { preSave: 'on' }, ctx)
  await vi.waitFor(async () => expect(await snapshots().has(a.path, a.hash)).toBe(true))
  await svc.setPluginEnabled(snapshot, false, ctx)
  const added = await tracked('added')
  const changed = await svc.replaceContent(a.id, upload('while disabled'), undefined, ctx)
  await svc.setPluginEnabled(snapshot, true, ctx)
  await vi.waitFor(async () => {
    expect(await snapshots().has(a.path, changed.hash)).toBe(true)
    expect(await snapshots().has(added.path, added.hash)).toBe(true)
  })
})
