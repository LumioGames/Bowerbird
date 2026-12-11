import { describe, expect, it } from 'vitest'
import { PreviewLookError, folderLooks, previewLookFor, thumbnailsSetting } from '@bowerbird/three-kit/shared/preview-look'

const s = (lookdev: string | null, rows: Array<{ folder: string; lookdev: string }> = []) => ({ lookdev, lookdevByFolder: rows })

describe('thumbnailsSetting', () => {
  it('uses thumbnails when it is one of the three', () => {
    for (const m of ['studio', 'preview', 'full'] as const) expect(thumbnailsSetting({ thumbnails: m })).toBe(m)
  })
  it('maps the old boolean', () => {
    expect(thumbnailsSetting({ thumbnailLookdev: true })).toBe('preview')
    expect(thumbnailsSetting({ thumbnailLookdev: false })).toBe('studio')
  })
  it('falls to studio on junk or nothing', () => {
    expect(thumbnailsSetting({ thumbnails: 'x', thumbnailLookdev: true })).toBe('preview')
    expect(thumbnailsSetting(undefined)).toBe('studio')
    expect(thumbnailsSetting({})).toBe('studio')
  })
})

describe('folderLooks', () => {
  it('drops malformed rows and trims slashes', () => {
    expect(folderLooks({ lookdevByFolder: [{ folder: '/a/b/', lookdev: 'x' }, { folder: 1, lookdev: 'x' }, { folder: 'c', lookdev: '' }, null, { folder: '', lookdev: 'r' }] }))
      .toEqual([{ folder: 'a/b', lookdev: 'x' }, { folder: '', lookdev: 'r' }])
    expect(folderLooks(undefined)).toEqual([])
    expect(folderLooks({ lookdevByFolder: 'no' })).toEqual([])
  })
})

describe('previewLookFor', () => {
  it('falls to builtin studio, then library setting', () => {
    expect(previewLookFor('a.glb', s(null))).toEqual({ id: 'builtin:studio', source: 'builtin' })
    expect(previewLookFor('a.glb', s('  '))).toEqual({ id: 'builtin:studio', source: 'builtin' })
    expect(previewLookFor('a.glb', s('looks/x.lookdev.json'))).toEqual({ id: 'lib:looks/x.lookdev.json', source: 'library' })
    expect(previewLookFor('a.glb', s('builtin:sunset'))).toEqual({ id: 'builtin:sunset', source: 'library' })
  })
  it('matches the root row for a file at the root', () => {
    expect(previewLookFor('a.glb', s('builtin:night', [{ folder: '/', lookdev: 'builtin:dusk' }]))).toEqual({ id: 'builtin:dusk', source: 'folder', folder: '' })
  })
  it('picks the deepest folder', () => {
    const rows = [{ folder: 'a', lookdev: 'builtin:one' }, { folder: 'a/b/', lookdev: 'builtin:two' }, { folder: '', lookdev: 'builtin:root' }]
    expect(previewLookFor('a/x.glb', s(null, rows))).toMatchObject({ id: 'builtin:one', folder: 'a' })
    expect(previewLookFor('a/b/x.glb', s(null, rows))).toMatchObject({ id: 'builtin:two', folder: 'a/b' })
    expect(previewLookFor('a/b/c/x.glb', s(null, rows))).toMatchObject({ id: 'builtin:two', source: 'folder' })
    expect(previewLookFor('z/x.glb', s(null, rows))).toMatchObject({ id: 'builtin:root', folder: '' })
  })
  it('does not match by prefix', () => {
    expect(previewLookFor('a/bc/x.glb', s(null, [{ folder: 'a/b', lookdev: 'builtin:two' }]))).toEqual({ id: 'builtin:studio', source: 'builtin' })
  })
  it('converts library paths via settingToId', () => {
    expect(previewLookFor('a/x.glb', s(null, [{ folder: 'a', lookdev: 'l/y.lookdev.json' }])).id).toBe('lib:l/y.lookdev.json')
  })
  it('throws on a folder listed twice, after normalising', () => {
    const rows = [{ folder: 'a/b', lookdev: 'builtin:one' }, { folder: '/a/b/', lookdev: 'builtin:two' }]
    expect(() => previewLookFor('q.glb', s(null, rows))).toThrow(PreviewLookError)
    try { previewLookFor('q.glb', s(null, rows)) } catch (e) {
      expect((e as PreviewLookError).code).toBe('folderTwice')
      expect((e as PreviewLookError).detail).toEqual({ folder: 'a/b' })
      expect((e as Error).message).toBe('lookdevByFolder lists folder a/b twice')
    }
  })
})
