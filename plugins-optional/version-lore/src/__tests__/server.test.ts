/**
 * The managed way on a server (ADR-119): the workspace is created on the server the settings name; commits stay on
 * this computer until someone asks to sync; a teammate clones it and works on the same history. A server that cannot
 * be reached creates nothing and never falls back to an offline workspace. Needs `lore` and `loreserver`.
 */
import { execFileSync } from 'node:child_process'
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

  it('after a merge revision came from the server, a commit fetches its data once and goes on', async () => {
    const root = library('merged')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'merged', root })
    await store.sync()
    const mate = path.join(tmp('mate'), 'merged')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/merged`, mate)
    write(mate, 'props/b.txt', 'bob')
    L(mate, 'stage', 'props/b.txt')
    L(mate, 'commit', 'bob')
    write(root, 'props/a.txt', 'alice')
    await store.commit({ paths: ['props/a.txt'] }, meta('user:alice', 'alice'))
    expect(await store.sync()).toMatchObject({ pushed: 1, pulled: 0 })
    // the teammate merges (Lore commits the merge by itself when nothing conflicts) and pushes it
    L(mate, 'sync')
    L(mate, 'push')
    // the library folder takes it in the way people do by hand: lore sync in the folder
    L(root, 'sync')
    expect(fs.readFileSync(path.join(root, 'props/b.txt'), 'utf8')).toBe('bob')
    write(root, 'props/chest.png', 'chest v2')
    expect(await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:alice', 'after the merge'))).not.toBeNull()
    expect(messages(root)[0]).toBe('after the merge')
    expect((await store.describe()).lastFailure).toBeNull()
    expect(await store.sync()).toMatchObject({ pushed: 1, pulled: 0, conflicts: [] })
  }, 60_000)

  /**
   * Data Lore says is missing (exit 80) that reading one file online does not bring back: a `lore` in front of the
   * real one keeps answering 80 to offline staging and commits until the online step that fixed it in the trial
   * (2026-12-10) has run — an online `lore status --scan` (`scan`), or only an online commit (`online`).
   */
  function missingData(mode: 'scan' | 'online') {
    const real = execFileSync('which', ['lore']).toString().trim()
    const dir = tmp('shim')
    const shim = path.join(dir, 'lore')
    fs.writeFileSync(shim, `#!/bin/bash
STATE=${JSON.stringify(dir)}
off=0; for a in "$@"; do [ "$a" = --offline ] && off=1; done
case " $* " in
  *" commit "*) kind=commit;; *" status --scan "*) kind=scan;; *" stage "*) kind=stage;; *" file info "*) kind=info;; *) kind=other;;
esac
echo "$off $kind" >> "$STATE/log"
missing() { echo '{"tagName":"complete","data":{"status":80,"error":{"message":"Address not found: 00ff-00"}}}'; exit 80; }
if [ ${mode} = scan ]; then
  if [ $off = 1 ] && [ ! -e "$STATE/fetched" ] && { [ $kind = commit ] || [ $kind = stage ]; }; then missing; fi
  if [ $off = 0 ] && [ $kind = scan ]; then ${JSON.stringify(real)} "$@"; c=$?; [ $c = 0 ] && touch "$STATE/fetched"; exit $c; fi
else
  if [ $off = 1 ] && [ ! -e "$STATE/repaired" ] && [ $kind = commit ]; then missing; fi
  if [ $off = 0 ] && [ $kind = commit ]; then ${JSON.stringify(real)} "$@"; c=$?; [ $c = 0 ] && touch "$STATE/repaired"; exit $c; fi
fi
exec ${JSON.stringify(real)} "$@"
`, { mode: 0o755 })
    const before = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${before}`
    return {
      /** What ran, as "offline kind": offline 1 or 0. */
      log: () => fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') : [],
      clear: () => fs.rmSync(path.join(dir, 'log'), { force: true }),
      restore: () => { process.env.PATH = before }
    }
  }

  it('data a merge left on the server that one online read does not bring back: an online scan fetches it, the commit stays on this computer', async () => {
    const root = library('missing-scan')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'missing-scan', root })
    const shim = missingData('scan')
    try {
      write(root, 'props/new/chest.png', 'moved into a new folder')
      expect(await store.commit({ paths: ['props/new/chest.png'] }, meta('user:alice', 'into a new folder'))).not.toBeNull()
      const log = shim.log()
      expect(log).toContain('0 scan')
      expect(log.filter(l => l.endsWith(' commit'))).toEqual(['1 commit'])
      expect(messages(root)[0]).toBe('into a new folder')
      expect((await store.describe()).lastFailure).toBeNull()
    } finally { shim.restore() }
  }, 60_000)

  it('still missing after the scan: committed once with the network allowed — on opening, too — and on this computer again after that', async () => {
    const root = library('missing-online')
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'missing-online', root })
    const shim = missingData('online')
    try {
      // the copy that could not save after it was opened with the new version: what waits is collected on opening
      write(root, 'props/left.png', 'changed while it could not save')
      const again = makeStore(root, { mode: 'managed', server: server!.url }).store
      await again.init({ id: 'lib', name: 'missing-online', root })
      expect(messages(root)[0]).toBe('Bowerbird：收进资产库里还没提交的改动')
      expect(shim.log().filter(l => l.endsWith(' commit'))).toEqual(['1 commit', '1 commit', '0 commit'])
      expect(shim.log()).toContain('0 scan')
      expect((await again.describe()).lastFailure).toBeNull()
      // after that, commits are on this computer only again
      shim.clear()
      write(root, 'props/chest.png', 'chest v2')
      expect(await again.commit({ paths: ['props/chest.png'] }, meta('user:alice', 'back offline'))).not.toBeNull()
      expect(shim.log().filter(l => l.endsWith(' commit'))).toEqual(['1 commit'])
    } finally { shim.restore() }
  }, 60_000)

  it('both changed one record and one image: the record is settled in Lore once the library wrote it again, the image is left to a person', async () => {
    const record = (tags: string[]) => JSON.stringify({ bb: 1, id: 'boot', tags }, null, 2) + '\n'
    const image = (fill: number) => new Uint8Array(4096).map((_, i) => (i * 31 + fill) % 256)
    const root = library('both-changed')
    write(root, 'props/boot.png', image(0))
    write(root, 'props/boot.png.bmeta', record(['old']))
    const { store } = makeStore(root, { mode: 'managed', server: server!.url })
    await store.init({ id: 'lib', name: 'both-changed', root })
    await store.sync()
    const mate = path.join(tmp('mate'), 'both-changed')
    L(path.dirname(mate), 'clone', '--identity', 'user:bob', `${server!.url}/both-changed`, mate)
    write(mate, 'props/boot.png', image(1))
    write(mate, 'props/boot.png.bmeta', record(['old', 'bob']))
    L(mate, 'stage', 'props/boot.png', 'props/boot.png.bmeta')
    L(mate, 'commit', 'bob')
    L(mate, 'push')
    write(root, 'props/boot.png', image(2))
    write(root, 'props/boot.png.bmeta', record(['old', 'alice']))
    await store.commit({ paths: ['props/boot.png', 'props/boot.png.bmeta'] }, meta('user:alice', 'alice'))
    // merged by hand in the folder, as the sync answer says: both files are left in conflict
    L(root, 'sync')
    const recordPath = path.join(root, 'props/boot.png.bmeta')
    expect(fs.readFileSync(recordPath, 'utf8')).toMatch(/^<{7} /m)
    expect(fs.existsSync(recordPath + '~mine')).toBe(true)
    expect(Buffer.from(fs.readFileSync(path.join(root, 'props/boot.png'))).equals(Buffer.from(image(2)))).toBe(true)
    expect(fs.existsSync(path.join(root, 'props/boot.png~theirs'))).toBe(true)

    // nothing else can be committed meanwhile, and the answer and the status say why
    write(root, 'props/chest.png', 'chest v2')
    await expect(store.commit({ paths: ['props/chest.png'] }, meta('user:alice', 'chest'))).rejects.toThrow(/还在冲突里/)
    expect((await store.describe()).lastFailure).toMatchObject({ error: expect.stringContaining('props/boot.png.bmeta') })
    expect((await store.status()).message).toMatch(/还在冲突里/)

    // the record written again without conflict markers (the choice made in「完整性」) is settled; the image is not
    write(root, 'props/boot.png.bmeta', record(['old', 'alice', 'bob']))
    const err = await store.commit({ paths: ['props/boot.png', 'props/boot.png.bmeta'] }, meta('user:alice', 'record')).catch(e => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/^合并还没完成：props\/boot\.png 还在冲突里/)
    for (const side of ['~base', '~mine', '~theirs']) expect(fs.existsSync(recordPath + side)).toBe(false)
    expect(fs.existsSync(path.join(root, 'props/boot.png~theirs'))).toBe(true)

    // a person keeps this computer's image; the next commit makes the merge, with everything that waited
    L(root, 'branch', 'merge', 'resolve', 'mine', 'props/boot.png')
    expect(await store.commit({ paths: ['props/boot.png'] }, meta('user:alice', 'image kept'))).not.toBeNull()
    expect((await store.describe()).lastFailure).toBeNull()
    expect(fs.readFileSync(recordPath, 'utf8')).toBe(record(['old', 'alice', 'bob']))
    expect((await store.history('props/chest.png')).map(v => v.hash)[0]).toBe(sha('chest v2'))
    expect(await store.sync()).toMatchObject({ pulled: 0, conflicts: [] })
  }, 60_000)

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
