/**
 * The read-only way (ADR-096): the library is a folder of a repository someone else looks after. Old content is
 * found in the commits that are already there; nothing in the repository is ever written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bytes, cleanup, commitAll, commitLfs, g, isolateGitConfig, makeStore, sha, snapshot, text, tmp, write } from './repos.js'

let restore: () => void
beforeAll(() => { restore = isolateGitConfig() })
afterAll(() => restore())
afterEach(() => cleanup())

const LIB = { id: 'lib', name: 'lib', root: '' }

/** A game repository with the library in `Art/`, like the project this plugin was written for. */
function gameRepo(): { repo: string; art: string } {
  const repo = tmp('game')
  g(repo, 'init', '--quiet')
  write(repo, 'README.md', 'game\n')
  write(repo, 'Art/.bowerbird/library.json', '{}\n')
  commitAll(repo, 'start')
  return { repo, art: path.join(repo, 'Art') }
}

describe('finding old content in the history', () => {
  it('ordinary files: every committed content is found by its fingerprint and read back byte for byte', async () => {
    const { repo, art } = gameRepo()
    write(art, 'docs/notes.md', 'one\n'); commitAll(repo, 'notes v1')
    write(art, 'docs/notes.md', 'two\n'); commitAll(repo, 'notes v2')
    write(art, 'docs/notes.md', 'never committed\n')
    const { store } = makeStore(art)

    expect(await store.has('docs/notes.md', sha('one\n'))).toBe(true)
    expect(await store.has('docs/notes.md', sha('two\n'))).toBe(true)
    expect(await store.has('docs/notes.md', sha('never committed\n'))).toBe(false)
    expect(await store.has('docs/other.md', sha('one\n'))).toBe(false)

    const points = await store.history('docs/notes.md')
    expect(points.map(p => [p.message, p.hash])).toEqual([['notes v2', sha('two\n')], ['notes v1', sha('one\n')]])
    expect(points[0]!.actor).toBe('Tester')
    expect(Number.isNaN(Date.parse(points[0]!.at))).toBe(false)
    expect(await text(await store.read('docs/notes.md', points[1]!.id))).toBe('one\n')
    expect(await store.history('docs/notes.md', { limit: 1 })).toHaveLength(1)
  })

  it('Git LFS files: the pointer names the content, which is read from the local LFS store', async () => {
    const { repo, art } = gameRepo()
    const v1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1])
    const v2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2, 2, 2, 2, 2])
    const gone = Buffer.from('this object was never fetched to this machine')
    commitLfs(repo, 'Art/ui/boat.png', v1, 'boat v1')
    commitLfs(repo, 'Art/ui/boat.png', gone, 'boat v2', { keepObject: false })
    commitLfs(repo, 'Art/ui/boat.png', v2, 'boat v3')
    const { store, settings } = makeStore(art)

    expect(await store.has('ui/boat.png', sha(v1))).toBe(true)
    expect(await store.has('ui/boat.png', sha(v2))).toBe(true)
    const points = await store.history('ui/boat.png')
    expect(points.map(p => p.hash)).toEqual([sha(v2), sha(gone), sha(v1)])
    expect((await bytes(await store.read('ui/boat.png', points[2]!.id))).equals(v1)).toBe(true)

    // the pointer is in the history but the object is not on this machine: not readable, and said so
    expect(await store.has('ui/boat.png', sha(gone))).toBe(false)
    await expect(store.read('ui/boat.png', points[1]!.id)).rejects.toThrow(/Git LFS 对象/)
    // with「取回本机没有的 LFS 对象」on, it counts as readable (reading it would ask the remote)
    settings.fetchLfs = true
    expect(await store.has('ui/boat.png', sha(gone))).toBe(true)
  })

  it('a repository that moved to LFS later: content committed both ways is read from the copy this machine has', async () => {
    const { repo, art } = gameRepo()
    const pic = Buffer.from('the same picture, before and after the move to LFS')
    write(art, 'pic.png', pic); commitAll(repo, 'as an ordinary file')
    commitLfs(repo, 'Art/pic.png', pic, 'as an LFS pointer', { keepObject: false })
    const { store } = makeStore(art)
    const points = await store.history('pic.png')
    expect(points.map(p => [p.message, p.hash])).toEqual([['as an LFS pointer', sha(pic)], ['as an ordinary file', sha(pic)]])
    expect(await store.has('pic.png', sha(pic))).toBe(true)
    // the kernel asks for the newest point with that fingerprint: the pointer, whose object is not here
    expect((await bytes(await store.read('pic.png', points[0]!.id))).equals(pic)).toBe(true)
  })

  it('follows a file that was renamed or moved, and comes back after it was deleted', async () => {
    const { repo, art } = gameRepo()
    write(art, 'a [1].md', 'first\n'); commitAll(repo, 'add')
    fs.mkdirSync(path.join(art, 'moved'))
    g(repo, 'mv', 'Art/a [1].md', 'Art/moved/b.md'); commitAll(repo, 'move')
    write(art, 'moved/b.md', 'second\n'); commitAll(repo, 'edit')
    g(repo, 'rm', '--quiet', 'Art/moved/b.md'); commitAll(repo, 'delete')
    write(art, 'moved/b.md', 'third\n'); commitAll(repo, 'again')
    const { store } = makeStore(art)
    const points = await store.history('moved/b.md')
    expect(points.map(p => p.hash)).toEqual([sha('third\n'), sha('second\n'), sha('first\n'), sha('first\n')])
    expect(await text(await store.read('moved/b.md', points[3]!.id))).toBe('first\n')
    // names with pattern characters are taken literally
    expect(await store.has('a [1].md', sha('first\n'))).toBe(true)
    expect(await store.has('a ?1?.md', sha('first\n'))).toBe(false)
  })

  it('a file checked out with converted line endings matches by what is on disk, not by the stored blob', async () => {
    const { repo, art } = gameRepo()
    g(repo, 'config', 'core.autocrlf', 'true')
    write(art, 'readme.txt', 'a\r\nb\r\n'); commitAll(repo, 'crlf in the working tree, lf in the repository')
    expect(g(repo, 'cat-file', '-s', 'HEAD:Art/readme.txt')).toBe('4')
    const { store } = makeStore(art)
    expect(await store.has('readme.txt', sha('a\r\nb\r\n'))).toBe(true)
    const [point] = await store.history('readme.txt')
    expect(await text(await store.read('readme.txt', point!.id))).toBe('a\r\nb\r\n')
  })

  it('sees new commits, and keeps the fingerprints it worked out in its data folder', async () => {
    const { repo, art } = gameRepo()
    write(art, 'n.md', 'one\n'); commitAll(repo, 'v1')
    const first = makeStore(art)
    expect(await first.store.has('n.md', sha('two\n'))).toBe(false)
    write(art, 'n.md', 'two\n'); commitAll(repo, 'v2')
    expect(await first.store.has('n.md', sha('two\n'))).toBe(true)
    await first.store.close()
    const saved = JSON.parse(fs.readFileSync(path.join(first.dataDir, 'fingerprints.json'), 'utf8')) as { v: number; blobs: Record<string, string> }
    expect(saved.v).toBe(1)
    expect(Object.values(saved.blobs).sort()).toEqual([sha('one\n'), sha('two\n')].sort())
    expect(Object.keys(saved.blobs).every(k => k.endsWith(' Art/n.md'))).toBe(true)
    const second = makeStore(art, {}, { dataDir: first.dataDir })
    expect(await second.store.has('n.md', sha('one\n'))).toBe(true)
  })

  it('bundles (folders) and paths outside the library have no history', async () => {
    const { repo, art } = gameRepo()
    write(art, 'shop/index.html', '<html>'); commitAll(repo, 'bundle')
    const { store } = makeStore(art)
    expect(await store.history('shop')).toEqual([])
    expect(await store.has('shop', sha('<html>'))).toBe(false)
    expect(await store.history('../README.md')).toEqual([])
    expect(await store.has('../README.md', sha('game\n'))).toBe(false)
    await expect(store.read('shop/index.html', 'not-a-point')).rejects.toThrow('不认识的版本点')
  })
})

describe('never writes to a repository it does not manage', () => {
  it('reading, the kernel\'s commits and init leave every file of the repository as it was', async () => {
    const { repo, art } = gameRepo()
    write(art, 'n.md', 'one\n'); commitAll(repo, 'v1')
    commitLfs(repo, 'Art/p.png', Buffer.from('png-1'), 'p v1')
    write(art, 'n.md', 'edited, not committed\n')
    write(art, 'new.md', 'untracked\n')
    const before = snapshot(repo)
    const head = g(repo, 'rev-parse', 'HEAD')
    const status = g(repo, 'status', '--porcelain')

    const { store } = makeStore(art)
    await store.init({ ...LIB, root: art })
    expect(await store.status()).toMatchObject({ ready: true, dirty: false })
    expect(await store.commit({ paths: ['n.md', 'n.md.bmeta', 'new.md'] }, { actor: 'user:cui', message: 'content', at: new Date().toISOString() })).toBeNull()
    await store.has('n.md', sha('one\n'))
    await store.has('p.png', sha('png-1'))
    const [point] = await store.history('n.md')
    await text(await store.read('n.md', point!.id))
    await expect(store.sync()).rejects.toThrow(/只有托管仓库才同步/)
    await store.close()

    expect(snapshot(repo)).toBe(before)
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head)
    expect(g(repo, 'status', '--porcelain')).toBe(status)
    expect(fs.existsSync(path.join(art, '.gitattributes'))).toBe(false)
    expect(fs.existsSync(path.join(repo, '.gitattributes'))).toBe(false)
  })

  it('「托管仓库」is refused for a library inside a larger repository: it keeps working read-only', async () => {
    const { repo, art } = gameRepo()
    write(art, 'n.md', 'one\n'); commitAll(repo, 'v1')
    write(art, 'n.md', 'two\n')
    const before = snapshot(repo)
    const { store, logs } = makeStore(art, { mode: 'managed' })
    await store.init({ ...LIB, root: art })
    const s = await store.state()
    expect(s).toMatchObject({ code: 'inside-larger-repository', mode: 'readonly', ready: true })
    expect(s.message).toContain('更大的 Git 仓库')
    expect(logs.filter(l => l.level === 'warn')).toHaveLength(1)
    expect(await store.commit({ paths: ['n.md'] }, { actor: 'user:cui', message: 'content', at: new Date().toISOString() })).toBeNull()
    expect(await store.has('n.md', sha('one\n'))).toBe(true)
    await expect(store.sync()).rejects.toThrow()
    expect(snapshot(repo)).toBe(before)
    expect(fs.existsSync(path.join(art, '.git'))).toBe(false)
  })

  it('a library that is the repository root is still read-only unless the user chose otherwise', async () => {
    const repo = tmp('root')
    g(repo, 'init', '--quiet')
    write(repo, 'n.md', 'one\n'); commitAll(repo, 'v1')
    write(repo, 'n.md', 'two\n')
    const before = snapshot(repo)
    const { store } = makeStore(repo)
    await store.init({ ...LIB, root: repo })
    expect(await store.state()).toMatchObject({ code: 'readonly', mode: 'readonly' })
    expect(await store.commit({ paths: ['n.md'] }, { actor: 'user:cui', message: 'content', at: new Date().toISOString() })).toBeNull()
    expect(await store.has('n.md', sha('one\n'))).toBe(true)
    expect(snapshot(repo)).toBe(before)
  })

  it('a folder that is not in a repository: not ready, nothing to read, nothing created', async () => {
    const dir = tmp('plain')
    write(dir, 'n.md', 'one\n')
    const { store } = makeStore(dir)
    await store.init({ ...LIB, root: dir })
    expect(await store.state()).toMatchObject({ code: 'no-repository', ready: false })
    expect(await store.status()).toMatchObject({ ready: false, dirty: false })
    expect(await store.has('n.md', sha('one\n'))).toBe(false)
    expect(await store.history('n.md')).toEqual([])
    expect(await store.commit({ paths: ['n.md'] }, { actor: 'user:cui', message: 'content', at: new Date().toISOString() })).toBeNull()
    expect(fs.readdirSync(dir)).toEqual(['n.md'])
    expect((await store.describe()).state).toBe('no-repository')
  })
})
