/**
 * The read-only way (ADR-119): the library is a folder of a Lore workspace someone else looks after, e.g. an Unreal
 * project. The plugin finds old content in the history that is already there and never writes to the workspace.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, hasLore, isolateLoreHome, L, makeStore, messages, ownerCommit, ownerWorkspace, sha, text, tmp, write } from './workspaces.js'

const LORE = hasLore()
let restore: () => void = () => {}
beforeAll(() => { if (LORE) restore = isolateLoreHome() })
afterAll(() => restore())
afterEach(() => cleanup())

const meta = { actor: 'user:alice', message: 'metadata（执行者：user:alice）', at: '2026-12-10T08:00:00.000Z' }

/** An Unreal-like project whose `Content/Library/` folder is the library; committed once by its owner. */
function project(): { top: string; lib: string } {
  const top = tmp('proj')
  write(top, 'Content/Game.uasset', 'uasset')
  write(top, 'Content/Library/角色/hero.png', 'hero v1')
  write(top, 'Content/Library/角色/hero.png.bmeta', '{"bb":1}\n')
  ownerWorkspace(top)
  return { top, lib: path.join(top, 'Content', 'Library') }
}

describe.skipIf(!LORE)('read-only: the library is a folder of a larger workspace', () => {
  it('finds every committed version of a path, with who made it, and reads it back', async () => {
    const { top, lib } = project()
    write(top, 'Content/Library/角色/hero.png', 'hero v2, never committed')
    write(top, 'Content/Library/角色/hero.png', 'hero v3')
    L(top, '--identity', 'user:bob', 'stage', 'Content/Library/角色/hero.png')
    L(top, '--identity', 'user:bob', 'commit', 'bob draws v3')
    const { store } = makeStore(lib)
    await store.init({ id: 'lib', name: 'lib', root: lib })
    expect((await store.state()).code).toBe('readonly')

    const h = await store.history('角色/hero.png')
    expect(h.map(v => [v.hash, v.actor, v.message])).toEqual([[sha('hero v3'), 'user:bob', 'bob draws v3'], [sha('hero v1'), 'user:owner', 'the owner commits everything']])
    expect(await store.has('角色/hero.png', sha('hero v1'))).toBe(true)
    expect(await store.has('角色/hero.png', sha('hero v2, never committed'))).toBe(false)
    expect(await text(await store.read('角色/hero.png', h[1]!.id))).toBe('hero v1')
    expect(await store.history('角色/never-seen.png')).toEqual([])
    expect(await store.history('角色')).toEqual([])
  })

  it('never commits, stages or writes .loreignore, whatever the kernel reports or the setting says', async () => {
    const { top, lib } = project()
    const before = messages(top)
    for (const mode of ['readonly', 'managed']) {
      const { store } = makeStore(lib, { mode })
      await store.init({ id: 'lib', name: 'lib', root: lib })
      const s = await store.state()
      expect(s.mode).toBe('readonly')
      expect(s.code).toBe(mode === 'managed' ? 'inside-larger-workspace' : 'readonly')
      write(top, 'Content/Library/角色/hero.png', `changed in ${mode}`)
      expect(await store.commit({ paths: ['角色/hero.png', '角色/hero.png.bmeta'] }, meta)).toBeNull()
      expect((await store.status()).dirty).toBe(false)
    }
    expect(messages(top)).toEqual(before)
    expect(fs.existsSync(path.join(top, '.loreignore'))).toBe(false)
    expect(fs.existsSync(path.join(lib, '.loreignore'))).toBe(false)
    expect(L(top, '-P', 'status')).not.toMatch(/staged/i)
  })

  it('reads the old content of a file that was moved with lore stage move', async () => {
    const { top, lib } = project()
    fs.mkdirSync(path.join(lib, 'heroes'))
    fs.renameSync(path.join(lib, '角色/hero.png'), path.join(lib, 'heroes/hero.png'))
    L(top, 'stage', 'move', 'Content/Library/角色/hero.png', 'Content/Library/heroes/hero.png')
    write(top, 'Content/Library/heroes/hero.png', 'hero v2')
    ownerCommit(top, 'move and redraw')
    const { store } = makeStore(lib)
    expect((await store.history('heroes/hero.png')).map(v => v.hash)).toEqual([sha('hero v2'), sha('hero v1')])
  })

  it('a library in no workspace has no history and says why', async () => {
    const lib = tmp('lone')
    write(lib, 'a.md', 'x')
    const { store } = makeStore(lib)
    const s = await store.state()
    expect(s).toMatchObject({ code: 'no-workspace', ready: false })
    expect(await store.history('a.md')).toEqual([])
    expect(await store.has('a.md', sha('x'))).toBe(false)
    await expect(store.sync()).rejects.toThrow(/托管/)
    expect(fs.existsSync(path.join(lib, '.lore'))).toBe(false)
  })

  it('works out each fingerprint once and keeps it', async () => {
    const { lib } = project()
    const first = makeStore(lib)
    await first.store.history('角色/hero.png')
    await first.store.close()
    const cache = JSON.parse(fs.readFileSync(path.join(first.dataDir, 'fingerprints.json'), 'utf8')) as { v: number; addresses: Record<string, string> }
    expect(cache.v).toBe(1)
    expect(Object.values(cache.addresses)).toContain(sha('hero v1'))
    // nothing read out of Lore is left behind
    expect(fs.readdirSync(path.join(first.dataDir, 'tmp'))).toEqual([])
  })
})
