import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPluginForTest } from '@bowerbird/plugin-sdk/testing'
import { SnapshotStore } from '../store.js'
import type { LibraryReader, SettingsReader, VersionStore } from '@bowerbird/plugin-sdk'

const plugin = path.resolve(import.meta.dirname, '../..')
const sha = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex')
const meta = { actor: 'user:tester', at: '2026-12-14T00:00:00.000Z', message: '保存' }
let root: string, dir: string, store: VersionStore
let logs: Array<{ msg: string; data?: unknown }>
let routes: Awaited<ReturnType<typeof loadPluginForTest>>['ctx']['registered']['routes']
const file = (p: string) => path.join(root, p)
const blob = (s: string) => path.join(dir, 'objects', sha(s).slice(7, 9), sha(s).slice(7))
const commit = (...paths: string[]) => store.commit({ paths }, meta)
const write = async (p: string, s: string) => { await fs.writeFile(file(p), s); return commit(p) }
const read = async (p: string, id: string) => new Response(await store.read(p, id)).text()
const route = async (name: string) => {
  const r = routes.find(x => x.path === name)!
  return (await r.handler({ method: r.method, path: name, query: {}, params: {}, headers: {}, actor: meta.actor, library: null, isLocal: true, body: {} })).body
}
async function open(keep?: number, known = false) {
  await (store as SnapshotStore | undefined)?.stop()
  const { ctx, manifest } = await loadPluginForTest(plugin, {
    dataDir: file('.data'), library: {
      root, search: async () => ({ items: [], total: 0, cursor: null }),
      ...(known ? { get: async (id: string) => ({ id, flags: [] }), getByPath: async (id: string) => ({ id, flags: [] }) } : {})
    }, settings: { keep, preSave: 'off' }
  })
  expect(manifest.contributes.versionStore).toEqual({ id: 'snapshot', displayName: '版本快照' })
  expect(ctx.registered.versionStores.map(s => s.id)).toEqual(['snapshot'])
  store = ctx.registered.versionStores[0]!
  routes = ctx.registered.routes
  logs = ctx.logs
  await store.init(ctx.library)
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-snap-'))
  dir = file('.bowerbird/versions')
  await open()
})
afterEach(async () => { vi.restoreAllMocks(); await (store as SnapshotStore).stop(); await fs.rm(root, { recursive: true, force: true }) })

describe('version snapshots', () => {
  it('stores only asset bytes, shares objects, keeps version points newest first and survives a reopen', async () => {
    expect(store.sync).toBeUndefined()
    expect(await store.status()).toMatchObject({ ready: true, dirty: false })
    for (const p of ['a', 'b', 'a.bmeta', '_folder.bmeta', '.bowerbird/library.json']) await fs.writeFile(file(p), p.length === 1 ? 'one' : 'metadata')
    const first = await commit('a', 'b', 'a.bmeta', '_folder.bmeta', '.bowerbird/library.json', 'missing', '.data')
    expect(first).toMatchObject(meta)
    expect(await commit('a', 'b')).toBeNull()
    expect(await fs.readdir(path.join(dir, 'objects'))).toEqual([sha('one').slice(7, 9)])
    expect(await store.history('a.bmeta')).toEqual([])
    await fs.writeFile(file('a'), 'two') // in-place edits must never mutate a snapshot
    expect(await read('a', first!.id)).toBe('one')
    const second = await commit('a')
    await open()
    const history = await store.history('a')
    expect(history).toEqual([{ ...meta, id: second!.id, hash: sha('two') }, { ...meta, id: first!.id, hash: sha('one') }])
    expect(await store.history('a', { limit: 1 })).toEqual(history.slice(0, 1))
    expect(await store.history('a', { limit: 0 })).toEqual([])
    expect(await store.has('a', sha('one'))).toBe(true)
    expect(await store.has('a', sha('absent'))).toBe(false)
    expect(await read('b', first!.id)).toBe('one')
    expect(await fs.readFile(file('a'), 'utf8')).toBe('two')
    await fs.unlink(blob('one'))
    expect(await store.has('a', sha('one'))).toBe(false)
    await expect(store.read('a', first!.id)).rejects.toThrow()
  })

  it('keeps the first and latest three snapshots until manual cleanup leaves only the current one', async () => {
    await open(3, true)
    for (let i = 1; i <= 6; i++) await write('a', 'v' + i)
    const versions = async () => Promise.all((await store.history('a')).map(p => read('a', p.id)))
    expect(await versions()).toEqual(['v6', 'v5', 'v4', 'v1'])
    await route('cleanup')
    expect(await versions()).toEqual(['v6'])
    for (let i = 7; i <= 10; i++) await write('a', 'v' + i)
    expect(await versions()).toEqual(['v10', 'v9', 'v8', 'v6'])
  })

  it('skips missing content when selecting the earliest surviving snapshot', async () => {
    await open(2)
    for (const v of ['v1', 'v2', 'v3']) await write('a', v)
    await fs.unlink(blob('v1'))
    await write('a', 'v4')
    expect((await store.history('a')).map(p => p.hash)).toEqual(['v4', 'v3', 'v2'].map(sha))
  })

  it('keeps the first plus ten recent points by default, counts repeated versions and never drops a shared or current object', async () => {
    await open(undefined, true)
    for (let n = 1; n <= 11; n++) await write('a', String(n))
    expect(await store.history('a')).toHaveLength(11)
    expect(await store.has('a', sha('1'))).toBe(true)
    await write('b', '11')
    await open(2, true)
    await write('a', '12')
    expect(await fs.stat(blob('2'))).toBeDefined() // physical sweep is deferred
    await write('a', '13')
    expect((await store.history('a')).map(p => p.hash)).toEqual([sha('13'), sha('12'), sha('1')])
    expect(await store.has('b', sha('11'))).toBe(true)
    await write('a', '12')
    expect((await store.history('a')).map(p => p.hash)).toEqual([sha('12'), sha('13'), sha('1')])
    await write('b', 'other')
    expect(await route('usage')).toMatchObject({ objects: 14, old: 12 })
    expect(await route('cleanup')).toMatchObject({ objects: 14, reason: 'gracePeriod' })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001)
    expect(await route('cleanup')).toMatchObject({ objects: 2, old: 0 })
    expect(await store.has('a', sha('12'))).toBe(true)
    expect(await store.has('a', sha('13'))).toBe(false)
    expect(await store.has('b', sha('other'))).toBe(true)
    expect(logs).toContainEqual(expect.objectContaining({ msg: 'snapshot cleanup', data: { actor: meta.actor } }))
  })

  it('leaves unknown path histories and all their shared and unshared objects intact', async () => {
    await write('a', 'first')
    await write('a', 'shared')
    await fs.unlink(file('a'))
    await write('b', 'shared')
    expect(await store.has('b', sha('first'))).toBe(false)
    await fs.utimes(blob('first'), 1, 1)
    await fs.utimes(blob('shared'), 1, 1)
    await fs.unlink(file('b'))
    expect(await route('cleanup')).toMatchObject({ objects: 2, reason: 'unknownAssets' })
    expect(await store.history('a')).toHaveLength(2)
    expect(await store.has('a', sha('first'))).toBe(true)
    expect(await store.has('b', sha('shared'))).toBe(true)
  })

  it('isolates per-file errors and corruption, repairs truncated objects and handles colons', async () => {
    await fs.writeFile(file('bad'), 'fail')
    await fs.writeFile(file('a:b'), 'ok')
    vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('full'))
    await expect(commit('bad', 'a:b')).rejects.toMatchObject({ failedPaths: ['bad'] })
    const first = (await store.history('a:b'))[0]!
    await fs.writeFile(blob('ok'), 'x')
    await expect(read('a:b', first.id)).rejects.toThrow(/指纹/)
    await commit('a:b')
    expect(await read('a:b', first.id)).toBe('ok')
    const id = sha('a:b').slice(7)
    const dest = path.join(dir, 'history', id.slice(0, 2), id + '.json')
    const stamp = (await fs.stat(dest)).mtimeMs
    const rename = vi.spyOn(fs, 'rename')
    await commit('a:b')
    expect(rename).not.toHaveBeenCalled()
    await commit('bad')
    expect((await fs.stat(dest)).mtimeMs).toBe(stamp)
    await fs.writeFile(dest, '{')
    await commit('a:b', 'bad')
    expect(await fs.readdir(path.dirname(dest))).toContainEqual(expect.stringMatching(/corrupt$/))
    expect(logs.some(l => l.msg.includes('corrupt'))).toBe(true)
    expect(await store.has('bad', sha('fail'))).toBe(true)
  })

  it('publishes neither a partial copy nor a partial index, and retries safely', async () => {
    expect(await route('cleanup')).toEqual({ bytes: 0, objects: 0, old: 0 })
    await open(1)
    const first = await write('a', 'old')
    vi.spyOn(fs, 'copyFile').mockImplementationOnce(async (_, to) => {
      await fs.writeFile(to, 'partial')
      throw new Error('interrupted copy')
    })
    await expect(write('a', 'new')).rejects.toThrow('interrupted copy')
    expect(await store.has('a', sha('new'))).toBe(false)
    const rename = fs.rename
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.json')) throw new Error('interrupted index')
      await rename(from, to)
    })
    await expect(commit('a')).rejects.toThrow('interrupted index')
    vi.restoreAllMocks()
    // Simulate process death before the writer could run its finally block.
    await fs.writeFile(path.join(dir, '.fa745cc6-97eb-41d2-b23d-45130f4471a4.tmp'), 'partial')
    await open(1)
    expect(await read('a', first!.id)).toBe('old')
    expect(await store.has('a', sha('new'))).toBe(false)
    expect((await fs.readdir(dir)).sort()).toEqual(['.gitignore', 'history', 'objects'])
    await commit('a')
    expect(await store.has('a', sha('new'))).toBe(true)
    expect(await store.has('a', sha('old'))).toBe(true)
  })

  it('does not follow symlinks, trust paths from the index, or delete unrecognised files', async () => {
    await fs.writeFile(file('secret.bmeta'), 'private')
    await fs.symlink(file('secret.bmeta'), file('link'))
    expect(await commit('link', '../not-an-asset', file('secret.bmeta'))).toBeNull()
    expect(await store.has('link', '../secret.bmeta')).toBe(false)
    await write('a', 'data')
    const extra = path.join(dir, 'objects', 'notes')
    await fs.writeFile(extra, 'keep')
    await route('cleanup')
    expect(await fs.readFile(extra, 'utf8')).toBe('keep')
    await fs.writeFile(path.join(dir, 'index.json'), '{"version":99}')
    await open()
    expect(await fs.readFile(blob('data'), 'utf8')).toBe('data')
  })
})

it.each(['off', 'auto', 'on'])('pre-save %s with unsupported cloning, interruption and a fresh pass', async mode => {
  const paths = ['first', 'second']
  for (const p of paths) await fs.writeFile(file(p), p)
  const wait = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  const search = vi.fn(async ({ cursor }) => {
    if (cursor) { reached.resolve(); await wait.promise }
    return { items: [{ path: paths[cursor ? 1 : 0], metaPath: 'x.bmeta', flags: [] }], cursor: cursor ? null : 'next' }
  })
  const reader = { root, search, getByPath: async (p: string) => ({ path: p, hash: sha('stale') }) } as unknown as LibraryReader
  const settings = { get: (k: string) => k === 'preSave' ? mode : 1 } as SettingsReader
  const s = new SnapshotStore(reader, settings)
  if (mode === 'auto') vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('unsupported'))
  await s.init()
  if (mode !== 'on') {
    expect(search).not.toHaveBeenCalled()
    await s.stop()
    return
  }
  await reached.promise
  const point = (await s.history('first'))[0]!
  expect(await s.has('first', sha('first'))).toBe(true)
  expect(await new Response(await s.read('first', point.id)).text()).toBe('first')
  await fs.writeFile(file('other'), 'actual')
  await s.beforeOverwrite({ path: 'other', hash: sha('stale'), assetId: 'other' })
  await fs.writeFile(blob('actual'), 'broken')
  await s.beforeOverwrite({ path: 'other', hash: sha('stale'), assetId: 'other' })
  expect(await fs.readFile(blob('actual'), 'utf8')).toBe('actual')
  const stop = s.stop()
  wait.resolve()
  await stop
  expect(await s.history('second')).toEqual([])
  await s.init()
  await vi.waitFor(async () => expect(await s.has('second', sha('second'))).toBe(true))
  expect(await s.history('first')).toEqual([point])
  for (const v of ['next', 'latest']) {
    await fs.writeFile(file('first'), v)
    await s.commit({ paths: ['first'] }, meta)
  }
  expect(await s.history('first')).toEqual([expect.objectContaining({ hash: sha('latest') }), point])
  expect(search.mock.calls.map(([q]) => q.cursor)).toEqual([null, 'next', null, 'next'])
  await s.stop()
})

it('syncs both temporary files before publishing, then makes no metadata-only writes', async () => {
  const operations: string[] = []
  const openFile = fs.open, rename = fs.rename
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await openFile(...args)
    const sync = handle.sync.bind(handle)
    vi.spyOn(handle, 'sync').mockImplementation(async () => {
      await sync()
      operations.push('sync ' + args[0])
    })
    return handle
  })
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    operations.push('rename ' + from)
    await rename(from, to)
  })
  const asset = { id: 'ab123', modified: 'first', hash: sha('data') }
  const reader = { root, getByPath: async () => asset } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: () => 'off' } as unknown as SettingsReader)
  await s.init()
  await fs.writeFile(file('asset'), 'data')
  await s.commit({ paths: ['asset'] }, meta)
  expect(operations).toHaveLength(4)
  for (const i of [0, 2]) {
    expect(operations[i]).toMatch(/^sync /)
    expect(operations[i + 1]).toBe(operations[i]!.replace('sync ', 'rename '))
  }
  asset.modified = 'changed'
  const write = vi.spyOn(fs, 'writeFile'), copy = vi.spyOn(fs, 'copyFile')
  expect(await s.commit({ paths: ['asset', 'asset.bmeta'] }, meta)).toBeNull()
  expect(write).not.toHaveBeenCalled()
  expect(copy).not.toHaveBeenCalled()
  expect(operations).toHaveLength(4)
  await s.stop()
})

it('auto starts on a successful clone probe and skips an unreadable asset', async () => {
  const warn = vi.fn()
  await fs.writeFile(file('good'), 'disk')
  const reader = { root, getByPath: async () => ({ id: 'ab123', hash: sha('stale'), flags: [] }),
    search: async () => ({ items: ['bad', 'good'].map(path => ({ path, metaPath: path + '.bmeta', flags: [] })), cursor: null }) } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: () => undefined } as SettingsReader, warn)
  vi.spyOn(fs, 'copyFile').mockResolvedValueOnce(undefined)
  await s.init()
  await vi.waitFor(async () => expect(await s.has('good', sha('disk'))).toBe(true))
  expect(warn).toHaveBeenCalledWith('snapshot skipped', expect.objectContaining({ path: 'bad' }))
  await s.stop()
})

it('protects an unreferenced object reused after history enumeration starts', async () => {
  await open(1)
  await write('a', 'original')
  await write('a', 'candidate')
  await write('a', 'current')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001)
  const paused = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const original = fs.lstat
  let first = true
  vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
    if (first && args[0] === blob('candidate')) { first = false; paused.resolve(); await resume.promise }
    return original(...args)
  })
  const sweep = (store as SnapshotStore).sweep()
  await paused.promise
  const point = await write('b', 'candidate')
  resume.resolve()
  await sweep
  expect(await read('b', point!.id)).toBe('candidate')
})

it('keeps every referenced object through 100 interleaved sweeps, commits and overwrites', async () => {
  const reader = { root, get: async () => ({}), getByPath: async (id: string) => ({ id }) } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: () => 'off' } as unknown as SettingsReader, vi.fn(), file('.data'), 0)
  await s.init()
  try {
    for (let i = 0; i < 100; i++) {
      await Promise.all([fs.writeFile(file('a'), String(i)), fs.writeFile(file('b'), String(i % 17))])
      await Promise.all([s.sweep(), s.commit({ paths: ['a'] }, meta), s.beforeOverwrite({ path: 'b', assetId: 'b', hash: '' })])
      for (const p of ['a', 'b']) {
        const points = await s.history(p)
        expect(points.length).toBe(Math.min(i + 1, 11))
        expect(points.at(-1)?.hash).toBe(sha('0'))
        await Promise.all(points.map(point => fs.access(path.join(dir, 'objects', point.hash.slice(7, 9), point.hash.slice(7)))))
      }
    }
  } finally { await s.stop() }
})

it('does not recreate a forgotten history while manual cleanup is re-reading it', async () => {
  await open(10, true)
  await write('a', 'old')
  await write('a', 'new')
  const paused = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const original = fs.readFile
  let reads = 0
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
    if (String(args[0]).endsWith('/a.json') && ++reads === 2) { paused.resolve(); await resume.promise }
    return original(...args)
  })
  const s = store as SnapshotStore
  const cleanup = s.cleanup()
  await paused.promise
  try { await s.forget(['a']) } finally { resume.resolve() }
  await cleanup
  expect(await s.history('a')).toEqual([])
})

it('flushes one release batch before any unlink and keeps every history if the flush fails', async () => {
  await open(10, true)
  await write('a', 'one')
  await write('b', 'two')
  const log = file('.data/data/released.log')
  const append = vi.spyOn(fs, 'appendFile')
  const sync = vi.fn().mockRejectedValueOnce(new Error('flush failed'))
  const openFile = fs.open, unlink = fs.unlink
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await openFile(...args)
    if (args[0] === log) {
      const flush = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementation(async () => { await sync(); await flush() })
    }
    return handle
  })
  const remove = vi.spyOn(fs, 'unlink').mockImplementation(async dest => {
    expect(sync).toHaveBeenCalledTimes(2)
    const text = await fs.readFile(log, 'utf8')
    for (const data of ['one', 'two']) expect(text).toContain(sha(data))
    await unlink(dest)
  })
  const s = store as SnapshotStore
  await expect(s.forget(['a', 'b'])).rejects.toThrow('flush failed')
  expect(remove).not.toHaveBeenCalled()
  expect(await s.has('a', sha('one'))).toBe(true)
  expect(await s.has('b', sha('two'))).toBe(true)
  await s.forget(['a', 'b'])
  expect(append).toHaveBeenCalledTimes(2)
  expect(sync).toHaveBeenCalledTimes(2)
  expect(remove).toHaveBeenCalledTimes(2)
})

it('yields between forget chunks without unlinking a newer save or losing releases to a sweep', async () => {
  await open(10, true)
  const ids = Array.from({ length: 100 }, (_, i) => 'asset' + i)
  const last = ids.at(-1)!
  const s = store as SnapshotStore
  for (const id of ids) await write(id, id)
  await fs.writeFile(file(last), 'newer')
  const unlink = fs.unlink
  let save: Promise<unknown> | undefined, sweep: Promise<unknown> | undefined
  vi.spyOn(fs, 'unlink').mockImplementation(async dest => {
    if (!save) { save = commit(last); sweep = s.sweep() }
    await unlink(dest)
  })
  await s.forget(ids)
  await Promise.all([save, sweep])
  expect(await s.has(last, sha('newer'))).toBe(true)
  expect(await s.has(last, sha(last))).toBe(true)
  const log = await fs.readFile(file('.data/data/released.log'), 'utf8')
  for (const id of ids.slice(0, -1)) expect(log).toContain(sha(id))
})

it('stops before deleting objects if a history cannot be read', async () => {
  await write('a', 'old')
  await fs.utimes(blob('old'), 1, 1)
  const original = fs.readFile
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
    if (String(args[0]).includes('/history/')) throw new Error('offline')
    return original(...args)
  })
  expect(await route('cleanup')).toMatchObject({ reason: 'historyUnavailable' })
  await fs.access(blob('old'))
})

it('leaves manual cleanup unchanged on lookup failure and reports the cause', async () => {
  await write('gone', 'old')
  await write('gone', 'last')
  const reader = { root, getByPath: async () => { throw new Error('query failed') } } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: () => 'off' } as unknown as SettingsReader, vi.fn())
  await s.init()
  try {
    expect(await s.cleanup()).toMatchObject({ reason: 'lookupFailed' })
    expect(await store.history('gone')).toHaveLength(2)
  } finally { await s.stop() }
})

it('only stats unreferenced objects and respects the one-day boundary on automatic and manual runs', async () => {
  await write('a', 'kept')
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  for (const [text, age] of [['old', 86_400_001], ['boundary', 86_400_000], ['fresh', 0]] as const) {
    await fs.mkdir(path.dirname(blob(text)), { recursive: true })
    await fs.writeFile(blob(text), text)
    await fs.appendFile(file('.data/data/released.log'), (now - age) + ' ' + sha(text) + '\n')
  }
  await fs.appendFile(file('.data/data/released.log'), 'bad\n1 ' + sha('fresh') + '\n1 ' + sha('missing') + '\n')
  const stats = vi.spyOn(fs, 'lstat')
  await (store as SnapshotStore).sweep()
  expect(await fs.readFile(file('.data/data/released.log'), 'utf8')).not.toContain(sha('missing'))
  expect(stats.mock.calls.map(c => c[0])).not.toContain(blob('kept'))
  await expect(fs.access(blob('old'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await route('cleanup')).toMatchObject({ objects: 3, reason: 'gracePeriod' })
  await Promise.all(['fresh', 'boundary', 'kept'].map(x => fs.access(blob(x))))
  vi.mocked(Date.now).mockReturnValue(now + 86_400_001)
  expect(await route('cleanup')).toMatchObject({ objects: 1, old: 0 })
})

it('keeps recoverable archive hashes and reports unreadable archives', async () => {
  await write('a', 'history')
  const id = sha('a').slice(7)
  const dest = path.join(dir, 'history', id.slice(0, 2), id + '.json')
  await fs.appendFile(dest, '{')
  await write('a', 'replacement')
  await fs.unlink(file('a'))
  await fs.utimes(blob('history'), 1, 1)
  await route('cleanup')
  expect(await store.history('a')).toHaveLength(1)
  expect(await fs.readFile(blob('history'), 'utf8')).toBe('history')
  await fs.mkdir(path.dirname(blob('orphan')), { recursive: true })
  await fs.writeFile(blob('orphan'), 'orphan')
  await fs.utimes(blob('orphan'), 1, 1)
  const original = fs.readFile
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
    if (String(args[0]).endsWith('.corrupt')) throw new Error('offline')
    return original(...args)
  })
  expect(await route('cleanup')).toMatchObject({ reason: 'historyUnavailable' })
  expect(await fs.readFile(blob('orphan'), 'utf8')).toBe('orphan')
})

it('continues a running pre-save across init and scans again only after reactivation', async () => {
  const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const search = vi.fn(async ({ cursor }) => {
    if (cursor) { reached.resolve(); await resume.promise }
    return { items: [], cursor: cursor ? null : 'next' }
  })
  const s = new SnapshotStore({ root, search } as unknown as LibraryReader, { get: () => 'on' } as unknown as SettingsReader)
  await s.init()
  await reached.promise
  try { await s.init() } finally { resume.resolve() }
  await s['background']
  await s.init()
  await s['background']
  const cursors = () => search.mock.calls.map(([query]) => query.cursor)
  expect(cursors()).toEqual([null, 'next'])
  await s.stop()
  await s.init()
  await s['background']
  expect(cursors()).toEqual([null, 'next', null, 'next'])
  await s.stop()
})

it('checks every registered asset again regardless of its date, skipping stored bytes and repairing missing objects', async () => {
  let mode = 'on'
  const assets = [{ id: 'registered', path: 'registered', metaPath: 'registered.bmeta', flags: [], hash: sha('ok'), size: 2 }]
  const search = vi.fn(async ({ filter }: { filter: { modified?: unknown } }) => ({
    items: [...(filter.modified ? [] : assets), { path: 'seen', flags: [] }], cursor: null
  }))
  const reader = { root, search, getByPath: async (p: string) => assets.find(a => a.path === p) } as unknown as LibraryReader
  const create = () => new SnapshotStore(reader, { get: () => mode } as unknown as SettingsReader, vi.fn(), file('.local'))
  await fs.writeFile(file('registered'), 'ok')
  await fs.writeFile(file('seen'), 'seen')
  const s = create()
  await fs.mkdir(file('.local'), { recursive: true })
  await fs.writeFile(file('.local/pre-save.json'), '{}')
  await s.init()
  await s['background']
  await expect(fs.access(file('.local/pre-save.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await s.stop()
  expect(await s.history('seen')).toEqual([])
  // The new arrival shares an existing object, but needs a history of its own.
  assets.push({ ...assets[0]!, id: 'synced', path: 'synced', metaPath: 'synced.bmeta' })
  await fs.writeFile(file('synced'), 'ok')
  const next = create()
  await next.init()
  await next['background']
  expect(search.mock.calls[1]![0].filter).toEqual({ includeAuxiliary: true, discarded: 'include' })
  expect(await next.has('synced', sha('ok'))).toBe(true)
  await next.init()
  await next['background']
  expect(search).toHaveBeenCalledTimes(2)
  await fs.unlink(blob('ok'))
  mode = 'off'
  await next.init()
  await next['background']
  await next.stop()
  mode = 'on'
  await next.init()
  await next['background']
  expect(await next.has('registered', sha('ok'))).toBe(true)
  await next.stop()
  await fs.rm(dir, { recursive: true })
  await next.init()
  await next['background']
  expect(search).toHaveBeenCalledTimes(4)
  expect(await next.has('synced', sha('ok'))).toBe(true)
  await next.stop()
})

it('stops a running traversal before the next history and never sweeps a partial reference set', async () => {
  await open(1)
  await write('a', 'first')
  await write('a', 'middle')
  await write('a', 'latest')
  await write('b', 'second')
  const paused = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const original = fs.readFile
  let reads = 0
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
    if (String(args[0]).endsWith('.json')) { reads++; paused.resolve(); await resume.promise }
    return original(...args)
  })
  const s = store as SnapshotStore
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001)
  const sweep = s.sweep()
  await paused.promise
  const stopped = s.stop()
  resume.resolve()
  await stopped
  expect(await sweep).toBe('notReady')
  expect(reads).toBe(1)
  await Promise.all([fs.access(blob('first')), fs.access(blob('second'))])
  await fs.access(blob('middle'))
  expect(s['nextSweepAt']).toBe(0)
  await s.init()
  expect(s['nextSweepAt']).toBe(0)
  await s.sweep()
  expect((await s.history('a')).map(p => p.hash)).toEqual([sha('latest'), sha('first')])
  await expect(fs.access(blob('middle'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('waits for the initial scan without polling, and stops even if the signal never arrives', async () => {
  const search = vi.fn(async () => ({ items: [], cursor: null }))
  const reader = { root, search } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: () => 'on' } as unknown as SettingsReader)
  const scan = Promise.withResolvers<void>()
  try {
    await s.init(reader, scan.promise)
    await new Promise(resolve => setImmediate(resolve))
    expect(search).not.toHaveBeenCalled()
    expect(await s.cleanup()).toMatchObject({ reason: 'indexUnavailable' })
    scan.resolve()
    await vi.waitFor(() => expect(search).toHaveBeenCalledOnce())
    await s.init(reader, new Promise(() => {}))
  } finally { await s.stop() }
})

it('runs after five minutes, skips idle hours and resumes on trims, expiry of the grace period or forget', async () => {
  vi.useFakeTimers()
  const reader = { root, getByPath: async (id: string) => ({ id }) } as unknown as LibraryReader
  const s = new SnapshotStore(reader, { get: (key: string) => key === 'keep' ? 1 : 'off' } as unknown as SettingsReader, undefined, file('.data'))
  const sweep = vi.spyOn(s, 'sweep')
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await sweep.mock.results.at(-1)?.value
  }
  try {
    await s.init()
    await advance(299_999)
    expect(sweep).not.toHaveBeenCalled()
    await advance(1)
    expect(sweep).toHaveBeenCalledTimes(1)
    const save = async (text: string) => {
      await fs.writeFile(file('asset'), text)
      await s.commit({ paths: ['asset'] }, meta)
    }
    await save('original')
    await save('v1')
    await advance(3_600_000)
    expect(sweep).toHaveBeenCalledTimes(1)
    await save('v2')
    await advance(3_600_000)
    expect(sweep).toHaveBeenCalledTimes(1)
    await fs.access(blob('v1'))
    await advance(3_600_000)
    expect(sweep).toHaveBeenCalledTimes(1)
    await advance(23 * 3_600_000)
    await expect(fs.access(blob('v1'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(sweep).toHaveBeenCalledTimes(2)
    await fs.access(blob('original'))
    await s.forget(['asset'])
    await advance(3_600_000)
    expect(sweep).toHaveBeenCalledTimes(2)
    await fs.access(blob('v2'))
    await advance(24 * 3_600_000)
    expect(sweep).toHaveBeenCalledTimes(3)
    await expect(fs.access(blob('v2'))).rejects.toMatchObject({ code: 'ENOENT' })
    await s.stop()
    await fs.writeFile(blob('v2'), 'v2')
    await fs.writeFile(file('.data/released.log'), '1 ' + sha('v2') + '\n')
    await s.init()
    await advance(300_000)
    expect(sweep).toHaveBeenCalledTimes(4)
    await expect(fs.access(blob('v2'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await s.stop(); vi.useRealTimers() }
})
