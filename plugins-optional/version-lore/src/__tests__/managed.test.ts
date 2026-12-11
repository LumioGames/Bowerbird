/**
 * The managed way, offline (ADR-119): the library folder is the workspace root and the user chose「托管工作区」with no
 * server. The plugin creates the workspace on this computer, keeps out what the library does not take, commits what
 * the kernel reports under the actor's name, and follows moves.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { IGNORE_BEGIN } from '../workspace.js'
import { cleanup, creators, hasLore, isolateLoreHome, L, LJ, makeStore, messages, sha, text, tmp, tracked, write } from './workspaces.js'

const LORE = hasLore()
let restore: () => void = () => {}
beforeAll(() => { if (LORE) restore = isolateLoreHome() })
afterAll(() => restore())
afterEach(() => cleanup())

const meta = (actor: string, message: string) => ({ actor, message, at: '2026-12-10T08:00:00.000Z' })

/** A library folder with a picture, its sidecar, library data and some files the library does not take. */
function library(name = 'art-lib'): string {
  const root = path.join(tmp('lib'), name)
  write(root, '.bowerbird/library.json', '{"bb":1}\n')
  write(root, '.bowerbird/cache/thumb.webp', 'thumb')
  write(root, '.bowerbird/.DS_Store', 'finder')
  write(root, '.DS_Store', 'finder')
  write(root, 'props/chest.png', 'chest v1')
  write(root, 'props/chest.png.bmeta', '{"bb":1}\n')
  write(root, 'props/chest.png.part', 'half a download')
  write(root, 'scratch/old.blend1', 'backup')
  write(root, '.bbignore', '*.blend1\n')
  return root
}

async function managed(root: string, settings: Record<string, unknown> = {}) {
  const t = makeStore(root, { mode: 'managed', ...settings })
  await t.store.init({ id: 'lib', name: path.basename(root), root })
  return t
}

describe.skipIf(!LORE)('managed, offline: the library folder is the workspace', () => {
  it('creates the workspace on this computer and commits what the library holds, and nothing it does not take', async () => {
    const root = library('角色 素材')
    const { store } = await managed(root)
    expect(await store.state()).toMatchObject({ code: 'managed', mode: 'managed', ready: true })
    expect(fs.existsSync(path.join(root, '.lore'))).toBe(true)
    // created offline: no server to push to, and Lore refuses to say more about it than that
    expect(fs.readFileSync(path.join(root, '.lore', 'config.toml'), 'utf8')).toMatch(/^remote_url = ""$/m)
    expect(messages(root)).toEqual(['Bowerbird：开始保存版本'])
    expect(creators(root, 'props/chest.png')).toEqual(['bowerbird'])
    for (const kept of ['props/chest.png', 'props/chest.png.bmeta', '.bowerbird/library.json', '.bowerbird/cache/thumb.webp', '.bbignore', '.loreignore']) expect(tracked(root, kept), kept).toBe(true)
    for (const left of ['.DS_Store', '.bowerbird/.DS_Store', 'props/chest.png.part', 'scratch/old.blend1']) expect(tracked(root, left), left).toBe(false)
    expect(fs.readFileSync(path.join(root, '.loreignore'), 'utf8')).toContain(IGNORE_BEGIN)
    expect((await store.status()).dirty).toBe(false)
    // init again (the library opened again, settings saved): nothing new
    await store.init({ id: 'lib', name: 'x', root })
    expect(messages(root)).toEqual(['Bowerbird：开始保存版本'])
  })

  it('commits each batch under the actor\'s name; old content stays readable; nothing changed is no version point', async () => {
    const root = library()
    const { store } = await managed(root)
    write(root, 'props/chest.png', 'chest v2')
    write(root, 'props/chest.png.bmeta', '{"bb":2}\n')
    const point = await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('agent:王小明', 'content（执行者：agent:王小明）'))
    expect(point).toMatchObject({ actor: 'agent:王小明', message: 'content（执行者：agent:王小明）' })
    expect(point!.id).toMatch(/^[0-9a-f]{64}$/)
    expect(creators(root, 'props/chest.png')).toEqual(['agent:王小明', 'bowerbird'])
    const h = await store.history('props/chest.png')
    expect(h.map(v => [v.hash, v.actor])).toEqual([[sha('chest v2'), 'agent:王小明'], [sha('chest v1'), 'bowerbird']])
    expect(await text(await store.read('props/chest.png', h[1]!.id))).toBe('chest v1')
    expect(await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:a', 'metadata'))).toBeNull()
  })

  it('a move in one batch keeps the history; a path that came and went never reached Lore and is no trouble', async () => {
    const root = library()
    const { store } = await managed(root)
    fs.mkdirSync(path.join(root, 'chests'))
    fs.renameSync(path.join(root, 'props/chest.png'), path.join(root, 'chests/chest.png'))
    fs.renameSync(path.join(root, 'props/chest.png.bmeta'), path.join(root, 'chests/chest.png.bmeta'))
    const paths = ['props/chest.png', 'chests/chest.png', 'props/chest.png.bmeta', 'chests/chest.png.bmeta', 'props/gone.png', 'props/gone.png.bmeta']
    expect(await store.commit({ paths }, meta('user:alice', 'move（执行者：user:alice）'))).not.toBeNull()
    expect(tracked(root, 'props/chest.png')).toBe(false)
    expect((await store.history('chests/chest.png')).map(v => v.hash)).toEqual([sha('chest v1')])
    expect(L(root, '-P', 'file', 'history', 'chests/chest.png', '10')).toMatch(/props\/chest\.png -> chests\/chest\.png/)
    // a deletion is a version of nothing: staged as gone, and the earlier content is still readable by its old path
    fs.rmSync(path.join(root, 'chests/chest.png'))
    expect(await store.commit({ paths: ['chests/chest.png'] }, meta('user:alice', 'delete'))).not.toBeNull()
    expect(tracked(root, 'chests/chest.png')).toBe(false)
    const gone = await store.history('chests/chest.png')
    expect(gone.map(v => v.hash)).toEqual([sha('chest v1')])
    expect(await text(await store.read('chests/chest.png', gone[0]!.id))).toBe('chest v1')
  })

  it('into the recycle bin and back out keeps the history: the kernel reports only the asset\'s own path', async () => {
    const root = library()
    const { store } = await managed(root)
    write(root, 'props/chest.png', 'chest v2')
    await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:a', 'content'))
    // what the kernel's trash does: the file and its sidecar into .bowerbird/trash/<id>/, with an info.json
    const bin = path.join(root, '.bowerbird/trash/T1')
    fs.mkdirSync(bin, { recursive: true })
    fs.renameSync(path.join(root, 'props/chest.png'), path.join(bin, 'chest.png'))
    fs.renameSync(path.join(root, 'props/chest.png.bmeta'), path.join(bin, 'chest.png.bmeta'))
    write(root, '.bowerbird/trash/T1/info.json', '{"bb":1}\n')
    expect(await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:a', 'trash'))).not.toBeNull()
    expect(L(root, '-P', 'file', 'history', '.bowerbird/trash/T1/chest.png', '10')).toMatch(/props\/chest\.png -> \.bowerbird\/trash\/T1\/chest\.png/)
    // what restore does: both back where they were, the trash entry gone
    fs.renameSync(path.join(bin, 'chest.png'), path.join(root, 'props/chest.png'))
    fs.renameSync(path.join(bin, 'chest.png.bmeta'), path.join(root, 'props/chest.png.bmeta'))
    fs.rmSync(bin, { recursive: true })
    expect(await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('user:a', 'restore'))).not.toBeNull()
    expect((await store.history('props/chest.png')).map(v => v.hash)).toEqual([sha('chest v2'), sha('chest v1')])
    expect((await store.status()).dirty).toBe(false)
  })

  it('a bundle (a folder asset) deleted or put in the recycle bin is staged whole', async () => {
    const root = library()
    write(root, 'ships/sloop.bundle/hull.obj', 'hull')
    write(root, 'ships/sloop.bundle/tex/wood.png', 'wood')
    write(root, 'ships/sloop.bundle.bmeta', '{"bb":1}\n')
    write(root, 'ships/brig.bundle/hull.obj', 'brig hull')
    write(root, 'ships/brig.bundle.bmeta', '{"bb":1,"x":2}\n')
    const { store } = await managed(root)
    expect(tracked(root, 'ships/sloop.bundle/tex/wood.png')).toBe(true)
    fs.rmSync(path.join(root, 'ships/sloop.bundle'), { recursive: true })
    fs.rmSync(path.join(root, 'ships/sloop.bundle.bmeta'))
    expect(await store.commit({ paths: ['ships/sloop.bundle', 'ships/sloop.bundle.bmeta'] }, meta('user:a', 'delete'))).not.toBeNull()
    expect(tracked(root, 'ships/sloop.bundle/tex/wood.png')).toBe(false)
    expect(tracked(root, 'ships/sloop.bundle/hull.obj')).toBe(false)
    const bin = path.join(root, '.bowerbird/trash/T2')
    fs.mkdirSync(bin, { recursive: true })
    fs.renameSync(path.join(root, 'ships/brig.bundle'), path.join(bin, 'brig.bundle'))
    fs.renameSync(path.join(root, 'ships/brig.bundle.bmeta'), path.join(bin, 'brig.bundle.bmeta'))
    expect(await store.commit({ paths: ['ships/brig.bundle', 'ships/brig.bundle.bmeta'] }, meta('user:a', 'trash'))).not.toBeNull()
    expect(tracked(root, 'ships/brig.bundle/hull.obj')).toBe(false)
    expect(tracked(root, '.bowerbird/trash/T2/brig.bundle/hull.obj')).toBe(true)
    expect((await store.status()).dirty).toBe(false)
  })

  it('a file whose name starts with - is a file like any other, never an option', async () => {
    const root = library()
    const { store } = await managed(root)
    write(root, '-concept.png', 'concept v1')
    expect(await store.commit({ paths: ['-concept.png'] }, meta('user:a', 'register'))).not.toBeNull()
    write(root, '-concept.png', 'concept v2')
    expect(await store.commit({ paths: ['-concept.png'] }, meta('user:a', 'content'))).not.toBeNull()
    const h = await store.history('-concept.png')
    expect(h.map(v => v.hash)).toEqual([sha('concept v2'), sha('concept v1')])
    expect(await text(await store.read('-concept.png', h[1]!.id))).toBe('concept v1')
  })

  it('a history read only in part is kept a short while, then read again: the versions that could not be read come back', async () => {
    const root = library()
    const { store, dataDir } = makeStore(root, { mode: 'managed' }, { retryMs: 300 })
    await store.init({ id: 'lib', name: 'x', root })
    // the folder content is read out into cannot be made: no version's content can be read
    fs.rmSync(path.join(dataDir, 'tmp'), { recursive: true, force: true })
    fs.writeFileSync(path.join(dataDir, 'tmp'), 'in the way')
    expect(await store.history('props/chest.png')).toEqual([])
    fs.rmSync(path.join(dataDir, 'tmp'))
    // the versions tab asks once per version record: those asks reuse the answer instead of trying again each time
    expect(await store.has('props/chest.png', sha('chest v1'))).toBe(false)
    await new Promise(r => setTimeout(r, 350))
    expect((await store.history('props/chest.png')).map(v => v.hash)).toEqual([sha('chest v1')])
  })

  it('two files with the same content back out of the recycle bin in another order: each gets its own history back', async () => {
    const root = library()
    write(root, 'ui/a.png', 'a before')
    write(root, 'ui/b.png', 'b before')
    const { store } = await managed(root)
    write(root, 'ui/a.png', 'same')
    write(root, 'ui/b.png', 'same')
    await store.commit({ paths: ['ui/a.png', 'ui/b.png'] }, meta('user:a', 'content'))
    for (const [n, id] of [['a', 'TA'], ['b', 'TB']] as const) {
      fs.mkdirSync(path.join(root, `.bowerbird/trash/${id}`), { recursive: true })
      fs.renameSync(path.join(root, `ui/${n}.png`), path.join(root, `.bowerbird/trash/${id}/${n}.png`))
    }
    await store.commit({ paths: ['ui/a.png', 'ui/b.png'] }, meta('user:a', 'trash'))
    for (const [n, id] of [['b', 'TB'], ['a', 'TA']] as const) {
      fs.renameSync(path.join(root, `.bowerbird/trash/${id}/${n}.png`), path.join(root, `ui/${n}.png`))
      fs.rmSync(path.join(root, `.bowerbird/trash/${id}`), { recursive: true })
    }
    await store.commit({ paths: ['ui/b.png', 'ui/a.png'] }, meta('user:a', 'restore'))
    expect((await store.history('ui/a.png')).map(v => v.hash)).toEqual([sha('same'), sha('a before')])
    expect((await store.history('ui/b.png')).map(v => v.hash)).toEqual([sha('same'), sha('b before')])
  })

  it('new .bbignore rules are in .loreignore before the next commit; the user\'s own lines stay', async () => {
    const root = library()
    write(root, '.loreignore', 'Saved/\n')
    const { store } = await managed(root)
    write(root, '.bbignore', '*.blend1\n*.psb\n')
    write(root, 'big.psb', 'huge')
    write(root, 'note.md', 'hello')
    await store.commit({ paths: ['note.md', 'big.psb'] }, meta('user:a', 'register'))
    const ignore = fs.readFileSync(path.join(root, '.loreignore'), 'utf8')
    // the block goes first, so the user's own lines below it win
    expect(ignore.startsWith(IGNORE_BEGIN)).toBe(true)
    expect(ignore.endsWith('\nSaved/\n')).toBe(true)
    expect(ignore).toContain('*.psb')
    expect(tracked(root, 'note.md')).toBe(true)
    expect(tracked(root, 'big.psb')).toBe(false)
  })

  it('changes made while the plugin was not watching are collected when the library is opened again; moves keep their history', async () => {
    const root = library()
    await managed(root)
    write(root, 'props/outside.md', 'made outside')
    fs.mkdirSync(path.join(root, 'chests'))
    fs.renameSync(path.join(root, 'props/chest.png'), path.join(root, 'chests/chest.png'))
    const again = makeStore(root, { mode: 'managed' })
    expect((await again.store.status()).dirty).toBe(true)
    await again.store.init({ id: 'lib', name: 'x', root })
    expect(messages(root)[0]).toBe('Bowerbird：收进资产库里还没提交的改动')
    expect(tracked(root, 'props/outside.md')).toBe(true)
    expect(tracked(root, 'props/chest.png')).toBe(false)
    expect(L(root, '-P', 'file', 'history', 'chests/chest.png', '10')).toMatch(/props\/chest\.png -> chests\/chest\.png/)
    expect((await again.store.history('chests/chest.png')).map(v => v.hash)).toEqual([sha('chest v1')])
    expect((await again.store.status()).dirty).toBe(false)
  })

  it('an offline workspace has no server to sync with', async () => {
    const root = library()
    const { store } = await managed(root)
    await expect(store.sync()).rejects.toThrow(/离线/)
    expect(await store.describe()).toMatchObject({ mode: 'managed', state: 'managed', server: null, workspace: root, folder: '', repository: null })
  })

  it('a renamed folder spelled differently only by case follows the disk', async () => {
    const root = library()
    const { store } = await managed(root)
    fs.renameSync(path.join(root, 'props/chest.png'), path.join(root, 'props/tmp'))
    fs.renameSync(path.join(root, 'props/tmp'), path.join(root, 'props/Chest.png'))
    expect(await store.commit({ paths: ['props/chest.png', 'props/Chest.png'] }, meta('user:a', 'rename'))).not.toBeNull()
    expect(LJ(root, '--offline', 'status', '--scan').find(e => e.tagName === 'repositoryStatusSummary')!.data).toMatchObject({ adds: 0, deletes: 0, modifies: 0, moves: 0 })
    expect((await store.history('props/Chest.png')).map(v => v.hash)).toEqual([sha('chest v1')])
  })
})
