import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CanvasStore } from './store.js'

describe('machine-local canvas drafts', () => {
  let home: string
  let dir: string
  let store: CanvasStore
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-canvases-'))
    dir = path.join(home, 'canvases')
    store = new CanvasStore(home)
  })
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

  it('lists only summaries, most recently modified first, and isolates libraries', async () => {
    expect(await store.list()).toEqual([])
    expect(fs.existsSync(dir)).toBe(false)
    const old = await store.put('ws-old', { id: 'ws-old', title: 'Old', versions: [{ nodes: ['large'] }] })
    fs.writeFileSync(path.join(dir, 'ws-old.json'), JSON.stringify({ ...old, updatedAt: '2024-01-01T00:00:00.000Z' }))
    const recent = await store.put('asset-a', { id: 'asset-a', title: 'Recent', versions: [] })
    expect(await store.list()).toEqual([
      { id: 'asset-a', title: 'Recent', updatedAt: recent.updatedAt },
      { id: 'ws-old', title: 'Old', updatedAt: '2024-01-01T00:00:00.000Z' }
    ])
    expect(await new CanvasStore(path.join(home, 'another')).list()).toEqual([])
    await store.delete('asset-a')
    expect(await store.get('asset-a')).toBeNull()
    expect((await store.list()).map(w => w.id)).toEqual(['ws-old'])
    await expect(store.delete('asset-a')).rejects.toMatchObject({ code: 'not_found', messageTemplate: expect.anything() })
  })

  it('prefers the current file, removes stale legacy copies and respects colliding legacy names', async () => {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'a__b.json'), JSON.stringify({ id: 'a:b', title: 'Legacy', versions: [] }))
    expect(await store.list()).toMatchObject([{ id: 'a:b', title: 'Legacy' }])
    await store.put('a:b', { id: 'a:b', title: 'New', versions: [] })
    expect(await store.list()).toMatchObject([{ id: 'a:b', title: 'New' }])
    await store.put('a__b', { id: 'a__b', title: 'Other', versions: [] })
    await store.delete('a__b')
    expect(fs.existsSync(path.join(dir, 'a__b.json'))).toBe(true)
    await store.delete('a:b')
    expect(await store.get('a:b')).toBeNull()
    expect(await store.list()).toEqual([])
  })

  it('skips malformed files, mismatched names and symlinks and refuses unsafe deletion', async () => {
    await store.put('good', { id: 'good', versions: [] })
    fs.writeFileSync(path.join(dir, 'broken.json'), '{')
    fs.writeFileSync(path.join(dir, 'wrong.json'), '{"id":"elsewhere","versions":[]}')
    fs.writeFileSync(path.join(home, 'outside.json'), '{"id":"link","versions":[]}')
    fs.symlinkSync(path.join(home, 'outside.json'), path.join(dir, 'link.json'))
    expect((await store.list()).map(w => w.id)).toEqual(['good'])
    await expect(store.delete('wrong')).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.delete('link')).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.delete('broken')).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.delete('../outside')).rejects.toMatchObject({ code: 'validation_failed', messageTemplate: expect.anything() })
    expect(fs.existsSync(path.join(home, 'outside.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'wrong.json'))).toBe(true)
  })

  it('can still delete the current draft when an unrelated legacy file is malformed', async () => {
    await store.put('a:b', { id: 'a:b', versions: [] })
    fs.writeFileSync(path.join(dir, 'a__b.json'), '{')
    await store.delete('a:b')
    expect(await store.list()).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'a__b.json'), 'utf8')).toBe('{')
  })

  const permissionTest = it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)

  permissionTest('reports a listable directory without search permission', async () => {
    await store.put('draft', { id: 'draft', versions: [] })
    fs.chmodSync(dir, 0o400)
    try {
      expect(fs.readdirSync(dir)).toEqual(['draft.json'])
      await expect(store.list()).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      fs.chmodSync(dir, 0o700)
    }
  })

  permissionTest('reports permission failure when every draft is unreadable', async () => {
    for (const id of ['first', 'second']) {
      await store.put(id, { id, versions: [] })
      fs.chmodSync(path.join(dir, id + '.json'), 0o000)
    }
    await expect(store.list()).rejects.toMatchObject({ code: 'EACCES' })
  })

  permissionTest('skips unreadable drafts only when listing', async () => {
    await store.put('good', { id: 'good', versions: [] })
    await store.put('private', { id: 'private', versions: [] })
    fs.chmodSync(path.join(dir, 'private.json'), 0o000)
    await expect(store.get('private')).rejects.toMatchObject({ code: 'EACCES' })
    expect((await store.list()).map(row => row.id)).toEqual(['good'])
    await expect(store.delete('private')).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('rejects a symlinked draft directory for both operations', async () => {
    fs.symlinkSync(home, dir, 'dir')
    await expect(store.list()).rejects.toMatchObject({ code: 'validation_failed', messageTemplate: expect.anything() })
    await expect(store.delete('test')).rejects.toMatchObject({ code: 'validation_failed' })
  })
})
