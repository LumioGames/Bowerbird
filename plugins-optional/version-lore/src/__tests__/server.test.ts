/**
 * The managed way on a server (ADR-119): the workspace is created on the server the settings name; commits stay on
 * this computer until someone asks to sync; a teammate clones it and works on the same history. A server that cannot
 * be reached creates nothing and never falls back to an offline workspace. Needs `lore` and `loreserver`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, deadUrl, hasLoreServer, isolateLoreHome, L, LJ, makeStore, messages, sha, startServer, text, tmp, write, type TestServer } from './workspaces.js'

const SERVER = hasLoreServer()
let restore: () => void = () => {}
let server: TestServer | null = null
beforeAll(async () => { if (SERVER) { restore = isolateLoreHome(); server = await startServer() } }, 30_000)
afterAll(async () => { await server?.stop(); restore() })
afterEach(() => cleanup())

const meta = (actor: string, message: string) => ({ actor, message, at: '2026-12-10T08:00:00.000Z' })

function library(name: string): string {
  const root = path.join(tmp('lib'), name)
  write(root, '.bowerbird/library.json', '{"bb":1}\n')
  write(root, 'props/chest.png', 'chest v1')
  write(root, 'props/chest.png.bmeta', '{"bb":1}\n')
  return root
}

describe.skipIf(!SERVER)('managed on a server', () => {
  it('creates the workspace on the server, pushes only when asked, and takes a teammate\'s versions', async () => {
    const root = library('team-art')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'team-art', root })
    expect(await store.state()).toMatchObject({ code: 'managed', ready: true })
    expect(await store.describe()).toMatchObject({ server: server!.url, repository: 'team-art', remote: { reachable: true, localAhead: true, remoteAhead: false } })

    write(root, 'props/chest.png', 'chest v2')
    await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:alice', 'content（执行者：user:alice）'))
    // nothing goes to the server by itself
    expect(await store.describe()).toMatchObject({ remote: { localAhead: true } })
    expect(await store.sync()).toEqual({ pushed: 2, pulled: 0, conflicts: [] })
    expect(await store.describe()).toMatchObject({ remote: { localAhead: false, remoteAhead: false } })
    expect(await store.sync()).toEqual({ pushed: 0, pulled: 0, conflicts: [] })

    // a teammate clones the library from the server, as the usage docs say, and commits on it
    const mate = path.join(tmp('mate'), 'team-art')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/team-art`, mate)
    expect(fs.readFileSync(path.join(mate, 'props/chest.png'), 'utf8')).toBe('chest v2')
    write(mate, 'props/chest.png', 'chest v3 by bob')
    L(mate, 'stage', 'props/chest.png')
    L(mate, 'commit', 'bob redraws')
    L(mate, 'push')

    expect(await store.describe()).toMatchObject({ remote: { localAhead: false, remoteAhead: true } })
    expect(await store.sync()).toEqual({ pushed: 0, pulled: 1, conflicts: [] })
    expect(fs.readFileSync(path.join(root, 'props/chest.png'), 'utf8')).toBe('chest v3 by bob')
    const h = await store.history('props/chest.png')
    expect(h.map(v => [v.hash, v.actor])).toEqual([[sha('chest v3 by bob'), 'user:bob'], [sha('chest v2'), 'user:alice'], [sha('chest v1'), 'bowerbird']])
    expect(await text(await store.read('props/chest.png', h[2]!.id))).toBe('chest v1')
  })

  it('when both sides have new versions, sync does nothing and says so', async () => {
    const root = library('both-sides')
    const { store } = makeStore(root, { mode: 'managed', server: `${server!.url}/both` })
    await store.init({ id: 'lib', name: 'both-sides', root })
    await store.sync()
    const mate = path.join(tmp('mate'), 'both')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/both`, mate)
    write(mate, 'props/chest.png', 'bob')
    L(mate, 'stage', 'props/chest.png')
    L(mate, 'commit', 'bob')
    L(mate, 'push')
    write(root, 'props/chest.png', 'alice')
    await store.commit({ paths: ['props/chest.png'] }, meta('user:alice', 'alice'))
    const before = messages(root)
    const r = await store.sync()
    expect(r.pushed + r.pulled).toBe(0)
    expect(r.conflicts).toHaveLength(1)
    expect(messages(root)).toEqual(before)
    expect(fs.readFileSync(path.join(root, 'props/chest.png'), 'utf8')).toBe('alice')
  })

  it('a server that cannot be reached creates nothing, never an offline workspace, and is tried again on the next init', async () => {
    const root = library('unreachable')
    const settings: Record<string, unknown> = { mode: 'managed', server: await deadUrl() }
    const { store } = makeStore(root, settings)
    await store.init({ id: 'lib', name: 'unreachable', root })
    expect(fs.existsSync(path.join(root, '.lore'))).toBe(false)
    const s = await store.state()
    expect(s).toMatchObject({ code: 'not-created', ready: false })
    expect(s.message).toMatch(/没有退回离线/)
    expect(await store.commit({ paths: ['props/chest.png'] }, meta('user:a', 'x'))).toBeNull()
    expect(fs.existsSync(path.join(root, '.lore'))).toBe(false)
    // the user fixes the address and saves the settings
    settings.server = server!.url
    await store.init({ id: 'lib', name: 'unreachable', root })
    expect(await store.state()).toMatchObject({ code: 'managed', ready: true })
    expect(LJ(root, '--offline', 'repository', 'info').find(e => e.tagName === 'repositoryData')!.data.remoteUrl).toBe(server!.url)
  })

  it('a repository of the same name already on the server: nothing is created, the message says how to go on', async () => {
    const first = library('same-name')
    await makeStore(first, { mode: 'managed', server: server!.url }).store.init({ id: 'a', name: 'same-name', root: first })
    const root = library('same-name')
    const settings: Record<string, unknown> = { mode: 'managed', server: server!.url }
    const { store } = makeStore(root, settings)
    await store.init({ id: 'b', name: 'same-name', root })
    expect(fs.existsSync(path.join(root, '.lore'))).toBe(false)
    const s = await store.state()
    expect(s).toMatchObject({ code: 'not-created', ready: false })
    expect(s.message).toMatch(/另一个仓库名/)
    expect(s.message).toMatch(/lore clone/)
    // the user names another repository in the address
    settings.server = `${server!.url}/same-name-2`
    await store.init({ id: 'b', name: 'same-name', root })
    expect(await store.describe()).toMatchObject({ state: 'managed', server: server!.url, repository: 'same-name-2' })
  })

  it('a server address that would read as an option is refused before Lore sees it', async () => {
    const root = library('odd-address')
    const { store } = makeStore(root, { mode: 'managed', server: '--offline' })
    await store.init({ id: 'lib', name: 'odd-address', root })
    expect(fs.existsSync(path.join(root, '.lore'))).toBe(false)
    expect((await store.state()).message).toMatch(/服务器地址「--offline」不对/)
  })

  it('what is changed and not committed is committed before a sync, so the server\'s versions never overwrite it', async () => {
    const root = library('pending')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'pending', root })
    await store.sync()
    const mate = path.join(tmp('mate'), 'pending')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/pending`, mate)
    write(mate, 'props/chest.png', 'bob')
    L(mate, 'stage', 'props/chest.png')
    L(mate, 'commit', 'bob')
    L(mate, 'push')
    // changed here outside Bowerbird, never reported
    write(root, 'props/chest.png', 'alice, not committed')
    const r = await store.sync()
    expect(r.pushed + r.pulled).toBe(0)
    expect(r.conflicts).toHaveLength(1)
    expect(fs.readFileSync(path.join(root, 'props/chest.png'), 'utf8')).toBe('alice, not committed')
    expect(messages(root)[0]).toBe('Bowerbird：同步前收进还没提交的改动')
    expect((await store.status()).dirty).toBe(false)
  })

  it('commits never wait on the server: one that does not answer holds up nothing but the sync', async () => {
    const root = library('far-away')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'far-away', root })
    // the server moved somewhere that never answers (packets go nowhere)
    const config = path.join(root, '.lore', 'config.toml')
    const before = fs.readFileSync(config, 'utf8')
    expect(before).toMatch(/^remote_url = "/m)
    fs.writeFileSync(config, before.replace(/^remote_url = ".*"$/m, 'remote_url = "lore://10.255.255.1:41337/far-away"'))
    write(root, 'props/chest.png', 'chest v2')
    const started = Date.now()
    expect(await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:a', 'content'))).not.toBeNull()
    expect(await store.history('props/chest.png')).toHaveLength(2)
    expect(Date.now() - started).toBeLessThan(10_000)
  }, 30_000)

  it('changing the server after the workspace exists does not move it', async () => {
    const root = library('stays')
    const settings: Record<string, unknown> = { mode: 'managed', server: '' }
    const { store } = makeStore(root, settings)
    await store.init({ id: 'lib', name: 'stays', root })
    settings.server = server!.url
    await store.init({ id: 'lib', name: 'stays', root })
    expect(await store.describe()).toMatchObject({ server: null, serverSetting: server!.url, state: 'managed' })
    await expect(store.sync()).rejects.toThrow(/离线/)
  })
})
