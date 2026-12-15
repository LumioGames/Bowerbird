/**
 * The managed way (ADR-096): the library folder is the repository root and the user chose「托管仓库」. The plugin
 * creates the repository, hands binary files to Git LFS, commits what the kernel reports, and pushes or pulls only
 * when asked. Needs git-lfs; without it these tests are skipped (the last one checks exactly that case).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ATTRIBUTES_BEGIN, ATTRIBUTES_END } from '../store.js'
import { bytes, cleanup, g, hasGitLfs, isolateGitConfig, makeStore, sha, text, tmp, write } from './repos.js'

let restore: () => void
beforeAll(() => { restore = isolateGitConfig() })
afterAll(() => restore())
afterEach(() => cleanup())

const LFS = hasGitLfs()
const PNG_1 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2048, 1)])
const PNG_2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(4096, 2)])
const meta = (actor: string, message: string) => ({ actor, message, at: '2026-11-30T08:00:00.000Z' })

/** macOS and Windows by default: `Boat.md` and `boat.md` are the same file. */
function caseInsensitiveDisk(): boolean {
  const dir = tmp('case')
  fs.writeFileSync(path.join(dir, 'Probe'), '')
  return fs.existsSync(path.join(dir, 'probe'))
}

/** A library folder with a picture, its sidecar and a note; not a repository yet. */
function library(): string {
  const root = tmp('lib')
  write(root, '.bowerbird/library.json', '{"bb":1}\n')
  write(root, 'props/chest.png', PNG_1)
  write(root, 'props/chest.png.bmeta', '{"bb":1}\n')
  write(root, 'docs/notes.md', 'one\r\n')
  return root
}

async function managed(root: string) {
  const t = makeStore(root, { mode: 'managed' })
  await t.store.init({ id: 'lib', name: 'lib', root })
  return t
}

describe.skipIf(!LFS)('managed repository', () => {
  it('first use: creates the repository, writes its LFS rules, and commits what is there', async () => {
    const root = library()
    const { store } = await managed(root)
    expect(await store.state()).toMatchObject({ code: 'managed', mode: 'managed', ready: true })
    expect(fs.existsSync(path.join(root, '.git'))).toBe(true)
    const attrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8')
    expect(attrs).toContain(ATTRIBUTES_BEGIN)
    expect(attrs).toContain('* filter=lfs diff=lfs merge=lfs -text')
    expect(attrs).toContain('*.bmeta !filter !diff !merge -text')

    expect(g(root, 'log', '--format=%an <%ae> %s')).toBe('Bowerbird <bowerbird@bowerbird.invalid> Bowerbird：开始保存版本')
    expect(g(root, 'ls-files').split('\n').sort()).toEqual(['.bowerbird/library.json', '.gitattributes', 'docs/notes.md', 'props/chest.png', 'props/chest.png.bmeta'])
    // the picture went to Git LFS, text stayed ordinary and byte for byte
    expect(g(root, 'cat-file', '-p', 'HEAD:props/chest.png')).toContain(`oid ${sha(PNG_1)}`)
    expect(g(root, 'cat-file', '-p', 'HEAD:props/chest.png.bmeta')).toBe('{"bb":1}')
    expect(g(root, 'cat-file', '-s', 'HEAD:docs/notes.md')).toBe('5')
    expect(await store.status()).toMatchObject({ ready: true, dirty: false })
    // what was there when the plugin was switched on can be read back later
    expect(await store.has('props/chest.png', sha(PNG_1))).toBe(true)
    expect(await store.has('docs/notes.md', sha('one\r\n'))).toBe(true)
  })

  it('commits what the kernel reports, with the actor as author; old content stays readable', async () => {
    const root = library()
    const { store } = await managed(root)
    write(root, 'props/chest.png', PNG_2)
    write(root, 'props/chest.png.bmeta', '{"bb":1,"hash":"v2"}\n')
    write(root, 'stray.txt', 'the kernel did not mention this file\n')
    const point = await store.commit({ paths: ['props/chest.png', 'props/chest.png.bmeta'] }, meta('agent:concept-artist', 'content（执行者：agent:concept-artist）'))
    expect(point).toMatchObject({ actor: 'agent:concept-artist', message: 'content（执行者：agent:concept-artist）', at: '2026-11-30T08:00:00.000Z' })
    expect(point!.id).toBe(g(root, 'rev-parse', 'HEAD'))
    expect(g(root, 'log', '-1', '--format=%an <%ae>|%s|%aI')).toBe('agent:concept-artist <agent.concept-artist@bowerbird.invalid>|content（执行者：agent:concept-artist）|2026-11-30T08:00:00Z')
    expect(g(root, 'show', '--stat', '--format=', 'HEAD').split('\n').map(l => l.trim().split(' ')[0]).filter(Boolean).slice(0, 2).sort()).toEqual(['props/chest.png', 'props/chest.png.bmeta'])
    expect(g(root, 'status', '--porcelain')).toBe('?? stray.txt')

    const points = await store.history('props/chest.png')
    expect(points.map(p => p.hash)).toEqual([sha(PNG_2), sha(PNG_1)])
    expect((await bytes(await store.read('props/chest.png', points[1]!.id))).equals(PNG_1)).toBe(true)
    expect(await text(await store.read('docs/notes.md', (await store.history('docs/notes.md'))[0]!.id))).toBe('one\r\n')

    // nothing changed since: no empty commit
    const head = g(root, 'rev-parse', 'HEAD')
    expect(await store.commit({ paths: ['props/chest.png'] }, meta('user:cui', 'metadata'))).toBeNull()
    expect(g(root, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('moves and deletions: a path that is gone is taken out of the commit, wherever it went', async () => {
    const root = library()
    const { store } = await managed(root)
    fs.mkdirSync(path.join(root, 'archive'))
    fs.renameSync(path.join(root, 'props/chest.png'), path.join(root, 'archive/chest.png'))
    fs.renameSync(path.join(root, 'props/chest.png.bmeta'), path.join(root, 'archive/chest.png.bmeta'))
    fs.rmSync(path.join(root, 'docs/notes.md'))
    await store.commit({
      paths: ['props/chest.png', 'props/chest.png.bmeta', 'archive/chest.png', 'archive/chest.png.bmeta', 'docs/notes.md', 'never/existed.png', '../outside.txt', '.git/config']
    }, meta('user:cui', 'move'))
    expect(g(root, 'ls-files').split('\n').sort()).toEqual(['.bowerbird/library.json', '.gitattributes', 'archive/chest.png', 'archive/chest.png.bmeta'])
    expect(g(root, 'status', '--porcelain')).toBe('')
    // the moved file is followed back to where it was: the commit that moved it, and the one that first had it
    expect((await store.history('archive/chest.png')).map(p => [p.message, p.hash])).toEqual([['move', sha(PNG_1)], ['Bowerbird：开始保存版本', sha(PNG_1)]])
  })

  it('an existing repository at the library root keeps its history, hooks and .gitattributes lines', async () => {
    const root = library()
    g(root, 'init', '--quiet')
    write(root, '.gitattributes', '*.psd binary')
    write(root, '.git/hooks/pre-push', '#!/bin/sh\nexit 0\n')
    g(root, 'add', 'docs/notes.md'); g(root, 'commit', '--quiet', '-m', 'mine')
    const { store, logs } = await managed(root)
    expect(g(root, 'log', '--format=%s').split('\n')).toEqual(['Bowerbird：收进资产库里还没提交的改动', 'mine'])
    const attrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8')
    expect(attrs.startsWith('*.psd binary\n' + ATTRIBUTES_BEGIN)).toBe(true)
    expect(fs.readFileSync(path.join(root, '.git/hooks/pre-push'), 'utf8')).toBe('#!/bin/sh\nexit 0\n')
    expect(logs.some(l => l.level === 'warn' && l.msg.includes('钩子'))).toBe(true)
    // a second init (settings saved again, server restarted) adds nothing
    await store.init({ id: 'lib', name: 'lib', root })
    const again = await managed(root)
    await again.store.init({ id: 'lib', name: 'lib', root })
    expect(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8')).toBe(attrs)
    expect(attrs.split(ATTRIBUTES_END).length).toBe(2)
    expect(g(root, 'rev-list', '--count', 'HEAD')).toBe('2')
  })

  it('never pushes by itself; sync pushes, fast-forwards, and refuses to merge', async () => {
    const root = library()
    const remote = tmp('remote')
    g(remote, 'init', '--quiet', '--bare')
    const { store } = await managed(root)
    await expect(store.sync()).rejects.toThrow(/还没有配置远端仓库/)
    g(root, 'remote', 'add', 'origin', remote)
    write(root, 'props/chest.png', PNG_2)
    await store.commit({ paths: ['props/chest.png'] }, meta('user:cui', 'content'))
    expect(g(remote, 'for-each-ref')).toBe('')

    expect(await store.sync()).toEqual({ pushed: 2, pulled: 0, conflicts: [] })
    expect(g(remote, 'rev-parse', 'refs/heads/main')).toBe(g(root, 'rev-parse', 'HEAD'))
    // the LFS objects went along
    const oid = sha(PNG_2).slice('sha256:'.length)
    expect(fs.existsSync(path.join(remote, 'lfs/objects', oid.slice(0, 2), oid.slice(2, 4), oid))).toBe(true)
    expect(await store.sync()).toEqual({ pushed: 0, pulled: 0, conflicts: [] })

    // someone else pushes a text change: sync fast-forwards
    const other = tmp('other')
    g(other, 'clone', '--quiet', remote, '.')
    write(other, 'docs/notes.md', 'two\r\n')
    g(other, 'commit', '--quiet', '-am', 'theirs'); g(other, 'push', '--quiet', 'origin', 'main')
    expect(await store.sync()).toEqual({ pushed: 0, pulled: 1, conflicts: [] })
    expect(fs.readFileSync(path.join(root, 'docs/notes.md'), 'utf8')).toBe('two\r\n')

    // both sides have new commits: nothing is merged, pushed or pulled
    write(other, 'docs/notes.md', 'three\r\n')
    g(other, 'commit', '--quiet', '-am', 'theirs again'); g(other, 'push', '--quiet', 'origin', 'main')
    write(root, 'docs/notes.md', 'mine\r\n')
    await store.commit({ paths: ['docs/notes.md'] }, meta('user:cui', 'content'))
    const head = g(root, 'rev-parse', 'HEAD')
    const r = await store.sync()
    expect(r).toMatchObject({ pushed: 0, pulled: 0 })
    expect(r.conflicts).toEqual(['这台电脑有 1 个、远端有 1 个对方没有的提交，没有自动合并。'])
    expect(g(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(g(remote, 'rev-parse', 'refs/heads/main')).toBe(g(other, 'rev-parse', 'HEAD'))
  })

  it('commits one after another when the kernel reports twice at once', async () => {
    const root = library()
    const { store } = await managed(root)
    write(root, 'docs/notes.md', 'a\n')
    const first = store.commit({ paths: ['docs/notes.md'] }, meta('user:a', 'first'))
    write(root, 'docs/extra.md', 'b\n')
    const second = store.commit({ paths: ['docs/extra.md'] }, meta('user:b', 'second'))
    const points = await Promise.all([first, second])
    expect(points.every(Boolean)).toBe(true)
    expect(g(root, 'log', '--format=%s', '-2').split('\n')).toEqual(['second', 'first'])
  })

  it('commits in the order the reports came in, even when an earlier one is slower to look at the repository', async () => {
    const root = library()
    const { store } = await managed(root)
    // the first look at the repository after this answers late: under load any of them may
    const look = store.state.bind(store)
    let looks = 0
    vi.spyOn(store, 'state').mockImplementation(async fresh => {
      const late = looks++ === 0
      const s = await look(fresh)
      if (late) await new Promise(r => setTimeout(r, 200))
      return s
    })
    write(root, 'docs/notes.md', 'a\n')
    write(root, 'docs/extra.md', 'b\n')
    // both reports name the note: the earlier one is the one that records it, under its own actor
    const first = store.commit({ paths: ['docs/notes.md'] }, meta('user:a', 'first'))
    const second = store.commit({ paths: ['docs/notes.md', 'docs/extra.md'] }, meta('user:b', 'second'))
    const third = store.commit({ paths: ['docs/extra.md'] }, meta('user:c', 'third'))
    const points = await Promise.all([first, second, third])
    expect(points.map(p => p?.message ?? null)).toEqual(['first', 'second', null])
    expect(g(root, 'log', '--format=%an %s', '-3').split('\n')).toEqual(['user:b second', 'user:a first', 'Bowerbird Bowerbird：开始保存版本'])
    expect(g(root, 'show', '--name-only', '--format=', 'HEAD~1')).toBe('docs/notes.md')
    expect(g(root, 'show', '--name-only', '--format=', 'HEAD')).toBe('docs/extra.md')
    expect(g(root, 'rev-list', '--count', '--merges', 'HEAD')).toBe('0')
  })

  it('files Bowerbird keeps out of the library stay out of the repository; .bbignore only for the whole-library commit', async () => {
    const root = library()
    for (const junk of ['.DS_Store', 'props/clip.mp4.part', 'props/~$plan.docx', 'render.tmp', 'Thumbs.db', 'big.zip.crdownload', 'raw/sketch.psd', 'notes.json', '.bowerbird/.tmp-1']) write(root, junk, PNG_1)
    write(root, '.bowerbird/tags.json', '{}\n')
    write(root, '.bowerbird/cache/ab/thumb.png', PNG_2)
    write(root, '.bowerbird/versions/objects/ab/abc', PNG_1)
    // rules for assets: they must not reach the library's own data
    write(root, '.bbignore', 'raw/\n*.json\ncache/\n')
    g(root, 'init', '--quiet')
    write(root, '.git/info/exclude', '# mine\n*.log\n')
    const { store } = await managed(root)
    expect(g(root, 'ls-files').split('\n').sort()).toEqual([
      '.bbignore', '.bowerbird/cache/ab/thumb.png', '.bowerbird/library.json', '.bowerbird/tags.json', '.gitattributes',
      'docs/notes.md', 'props/chest.png', 'props/chest.png.bmeta'
    ])
    const exclude = fs.readFileSync(path.join(root, '.git/info/exclude'), 'utf8')
    expect(exclude.startsWith('# mine\n*.log\n' + ATTRIBUTES_BEGIN)).toBe(true)
    expect(exclude).not.toContain('raw/')
    // what the kernel reports is committed whatever .bbignore says (a bundle's files, for one)
    write(root, '.bowerbird/versions/history/ab/abc.json', '{}')
    write(root, 'ui/shop/data.json', '{"a":1}\n')
    write(root, 'ui/shop/.DS_Store', PNG_1)
    expect(await store.commit({ paths: ['ui/shop'] }, meta('user:cui', 'bundle'))).not.toBeNull()
    expect(g(root, 'ls-files', 'ui')).toBe('ui/shop/data.json')
    expect(g(root, 'ls-files', '.bowerbird/versions')).toBe('')
    // opened again: the block is not added twice; .bbignore read again for the sweep
    write(root, '.bbignore', 'raw/\n*.json\ncache/\nwip/\n')
    write(root, 'wip/draft.png', PNG_2)
    await (await managed(root)).store.init({ id: 'lib', name: 'lib', root })
    expect(fs.readFileSync(path.join(root, '.git/info/exclude'), 'utf8')).toBe(exclude)
    expect(g(root, 'ls-files', 'wip')).toBe('')
    expect(g(root, 'ls-files', '.bbignore')).toBe('.bbignore')
  })

  it.skipIf(!caseInsensitiveDisk())('a rename the disk does not tell apart (Boat.md → boat.md) is committed as one, and later changes too', async () => {
    const root = library()
    write(root, 'ui/Boat.md', 'v1\n')
    const { store, logs } = await managed(root)
    fs.renameSync(path.join(root, 'ui/Boat.md'), path.join(root, 'ui/boat.md'))
    // the kernel reports both spellings
    expect(await store.commit({ paths: ['ui/Boat.md', 'ui/boat.md'] }, meta('user:cui', 'rename'))).not.toBeNull()
    expect(g(root, 'ls-files', 'ui')).toBe('ui/boat.md')
    expect((await store.history('ui/boat.md')).map(p => p.hash)).toEqual([sha('v1\n'), sha('v1\n')])
    write(root, 'ui/boat.md', 'v2\n')
    expect(await store.commit({ paths: ['ui/boat.md'] }, meta('user:cui', 'content'))).not.toBeNull()
    expect(await store.has('ui/boat.md', sha('v2\n'))).toBe(true)
    // only the new spelling reported: the old one still leaves the index
    fs.renameSync(path.join(root, 'ui/boat.md'), path.join(root, 'ui/BOAT.md'))
    expect(await store.commit({ paths: ['ui/BOAT.md'] }, meta('user:cui', 'rename again'))).not.toBeNull()
    expect(g(root, 'ls-files', 'ui')).toBe('ui/BOAT.md')
    expect(g(root, 'status', '--porcelain')).toBe('')
    expect(await store.has('ui/BOAT.md', sha('v2\n'))).toBe(true)
    expect(logs.filter(l => l.level === 'warn')).toEqual([])
  })

  it.skipIf(process.platform !== 'darwin')('a file name stored decomposed (NFD) on disk is committed under the name Git keeps', async () => {
    const root = library()
    const name = 'docs/ガイド.md'.normalize('NFD')
    write(root, name, 'v1\n')
    const { store } = await managed(root)
    expect(fs.readdirSync(path.join(root, 'docs')).some(n => n !== n.normalize('NFC'))).toBe(true)
    write(root, name, 'v2\n')
    expect(await store.commit({ paths: [name] }, meta('user:cui', 'content'))).not.toBeNull()
    expect(g(root, 'status', '--porcelain')).toBe('')
    expect(await store.has(name, sha('v1\n'))).toBe(true)
    expect(await store.has(name, sha('v2\n'))).toBe(true)
  })

  it('a sync asked for after a report waits for that report to be committed', async () => {
    const root = library()
    const remote = tmp('remote')
    g(remote, 'init', '--quiet', '--bare')
    const { store } = await managed(root)
    g(root, 'remote', 'add', 'origin', remote)
    write(root, 'docs/notes.md', 'a\n')
    const committed = store.commit({ paths: ['docs/notes.md'] }, meta('user:a', 'first'))
    const synced = store.sync()
    expect(await synced).toEqual({ pushed: 2, pulled: 0, conflicts: [] })
    expect(g(remote, 'rev-parse', 'refs/heads/main')).toBe((await committed)!.id)
  })
})

describe('managed repository without git-lfs', () => {
  it('does nothing and says why', async () => {
    const root = library()
    const dir = tmp('nolfs')
    // a PATH with git but without git-lfs: git itself is found through its absolute path
    const gitPath = g(root, '--exec-path')
    const realGit = fs.realpathSync(path.join(gitPath, 'git'))
    fs.symlinkSync(realGit, path.join(dir, 'git'))
    const savedPath = process.env.PATH
    const savedExec = process.env.GIT_EXEC_PATH
    process.env.PATH = dir
    process.env.GIT_EXEC_PATH = dir
    try {
      const { store, logs } = makeStore(root, { mode: 'managed' })
      await store.init({ id: 'lib', name: 'lib', root })
      const s = await store.state()
      expect(s).toMatchObject({ code: 'needs-git-lfs', mode: 'readonly', ready: false })
      expect(logs.some(l => l.level === 'warn' && l.msg.includes('git-lfs'))).toBe(true)
      expect(await store.commit({ paths: ['docs/notes.md'] }, meta('user:cui', 'content'))).toBeNull()
      expect(fs.existsSync(path.join(root, '.git'))).toBe(false)
      expect(fs.existsSync(path.join(root, '.gitattributes'))).toBe(false)
    } finally {
      process.env.PATH = savedPath
      if (savedExec === undefined) delete process.env.GIT_EXEC_PATH; else process.env.GIT_EXEC_PATH = savedExec
    }
  })
})

describe.skipIf(!LFS)('reading an LFS object this machine does not have', () => {
  it('is refused by default, and fetched from the remote when「取回本机没有的 LFS 对象」is on', async () => {
    const root = library()
    const remote = tmp('remote')
    g(remote, 'init', '--quiet', '--bare')
    const first = await managed(root)
    g(root, 'remote', 'add', 'origin', remote)
    await first.store.sync()

    // a fresh clone that did not download the pictures (as after `GIT_LFS_SKIP_SMUDGE=1 git clone`)
    const clone = tmp('clone')
    process.env.GIT_LFS_SKIP_SMUDGE = '1'
    try { g(clone, 'clone', '--quiet', remote, '.') } finally { delete process.env.GIT_LFS_SKIP_SMUDGE }
    g(clone, 'lfs', 'install', '--local')
    const { store, settings } = makeStore(clone)
    const [point] = await store.history('props/chest.png')
    expect(point!.hash).toBe(sha(PNG_1))
    expect(await store.has('props/chest.png', sha(PNG_1))).toBe(false)
    await expect(store.read('props/chest.png', point!.id)).rejects.toThrow(/这台电脑上还没有/)

    settings.fetchLfs = true
    expect(await store.has('props/chest.png', sha(PNG_1))).toBe(true)
    expect((await bytes(await store.read('props/chest.png', point!.id))).equals(PNG_1)).toBe(true)
  })
})

it('excludes snapshot storage from incremental and whole-library staging', async () => {
  const rules = await import('../store.js')
  expect(rules.excludeBlock()).toContain('.bowerbird/versions/')
  expect(rules.snapshotExcludes('*')).toContain('!.bowerbird/**\n.bowerbird/versions/')
})
