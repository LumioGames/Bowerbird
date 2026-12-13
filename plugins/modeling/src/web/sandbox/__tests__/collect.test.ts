import { beforeEach, describe, expect, it } from 'vitest'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { forgetFolders } from '@bowerbird/three-kit/web/lookdev/catalog'
import { collectInput } from '../collect'

const enc = new TextEncoder()

/** A library of files by path, behind the few calls collectInput makes; counts what it reads. */
function library(files: Record<string, string | Uint8Array>) {
  const ids = Object.keys(files)
  const reads: string[] = []
  const shell = {
    library: { id: 'lib-collect', name: 'x', isLocal: true, versionStore: null, hasCreators: false },
    lookdevContributions: () => [],
    api: {
      search: async (_lib: string, body: { filter: { folder: string } }) => ({
        items: ids
          .filter(p => (p.lastIndexOf('/') >= 0 ? p.slice(0, p.lastIndexOf('/')) : '') === body.filter.folder)
          .map(p => ({ id: 'id:' + p, path: p, name: p.split('/').pop() }))
      }),
      assets: { get: async (_lib: string, id: string) => ({ id, path: id.slice(3) }) }
    },
    fileSource: (detail: { path: string }) => ({
      fetch: async (signal?: AbortSignal) => {
        signal?.throwIfAborted()
        reads.push(detail.path)
        const v = files[detail.path]!
        const bytes = typeof v === 'string' ? enc.encode(v) : v
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      }
    })
  } as unknown as ShellApi
  return { shell, reads }
}

beforeEach(() => forgetFolders())

const ENTRY = 'furniture/stool.model.ts'
const STOOL = [
  "import { defineModel, defineMaterial } from 'bowerbird:modeling'",
  "import { leg } from './parts/legs.model.ts'",
  "import { top } from '../shared/top.model.ts'",
  "const oak = defineMaterial('oak', { colorMap: './tex/oak.png', normalMap: '../shared/tex/oak-n.png' })",
  "export default defineModel({ name: 'stool', build() { return [leg, top, oak] } })"
].join('\n')

describe('collectInput: the sources and files a run needs, by path', () => {
  it('follows imports level by level, files relative to the source that names them', async () => {
    const { shell, reads } = library({
      [ENTRY]: 'not read: the text in the editor is used',
      'furniture/parts/legs.model.ts': "import { importGlb } from 'bowerbird:modeling'\nimport { top } from '../../shared/top.model.ts'\nexport const leg = importGlb('leg', '../base/leg.glb')\n",
      'shared/top.model.ts': "export const top = 1\n",
      'furniture/tex/oak.png': new Uint8Array([137, 80, 78, 71]),
      'shared/tex/oak-n.png': new Uint8Array([1]),
      'furniture/base/leg.glb': new Uint8Array([103, 108, 84, 70])
    })
    const out = await collectInput(shell, { id: 'id:' + ENTRY, path: ENTRY }, STOOL)
    expect(out.missing).toEqual([])
    expect(Object.keys(out.sources).sort()).toEqual(['furniture/parts/legs.model.ts', ENTRY, 'shared/top.model.ts'])
    expect(out.sources[ENTRY]).toBe(STOOL)
    expect(out.sources['shared/top.model.ts']).toBe('export const top = 1\n')
    expect(Object.keys(out.files).sort()).toEqual(['furniture/base/leg.glb', 'furniture/tex/oak.png', 'shared/tex/oak-n.png'])
    expect([...out.files['furniture/tex/oak.png']!]).toEqual([137, 80, 78, 71])
    expect(out.files['furniture/base/leg.glb']).toBeInstanceOf(Uint8Array)
    // each read once, the entry not at all
    expect(reads.filter(p => p === 'shared/top.model.ts')).toHaveLength(1)
    expect(reads).not.toContain(ENTRY)
  })

  it('what is not in the library goes into missing, by library path', async () => {
    const { shell } = library({ [ENTRY]: '', 'shared/top.model.ts': "import { x } from './gone.model.ts'\nexport const top = x\n" })
    const out = await collectInput(shell, { id: 'id:' + ENTRY, path: ENTRY }, STOOL)
    expect(out.missing.sort()).toEqual(['furniture/parts/legs.model.ts', 'furniture/tex/oak.png', 'shared/gone.model.ts', 'shared/tex/oak-n.png'])
    expect(Object.keys(out.sources).sort()).toEqual([ENTRY, 'shared/top.model.ts'])
  })

  it('a ring of sources is read once each and ends', async () => {
    const { shell, reads } = library({
      'a.model.ts': '',
      'b.model.ts': "import { a } from './a.model.ts'\nexport const b = a\n"
    })
    const out = await collectInput(shell, { id: 'id:a.model.ts', path: 'a.model.ts' }, "import { b } from './b.model.ts'\nexport const a = b\n")
    expect(Object.keys(out.sources).sort()).toEqual(['a.model.ts', 'b.model.ts'])
    expect(reads).toEqual(['b.model.ts'])
    expect(out.missing).toEqual([])
  })

  it('leaves to the sandbox what it refuses anyway: other specifiers and paths that are not model sources', async () => {
    const { shell, reads } = library({ 'a.model.ts': '', 'helpers.ts': 'export const h = 1' })
    const text = "import fs from 'fs'\nimport { h } from './helpers.ts'\nimport { o } from '../../outside.model.ts'\nexport default [fs, h, o]\n"
    const out = await collectInput(shell, { id: 'id:a.model.ts', path: 'a.model.ts' }, text)
    expect(out).toEqual({ sources: { 'a.model.ts': text }, files: {}, missing: [] })
    expect(reads).toEqual([])
  })

  it('a file named with a path out of the library is missing as written', async () => {
    const { shell } = library({ 'a.model.ts': '' })
    const text = "import { defineMaterial } from 'bowerbird:modeling'\nexport const m = defineMaterial('m', { colorMap: '../../x.png' })\n"
    const out = await collectInput(shell, { id: 'id:a.model.ts', path: 'a.model.ts' }, text)
    expect(out.missing).toEqual(['../../x.png'])
  })

  it('stops when the signal is aborted', async () => {
    const { shell } = library({ [ENTRY]: '', 'furniture/parts/legs.model.ts': '', 'shared/top.model.ts': '' })
    const ac = new AbortController()
    ac.abort()
    await expect(collectInput(shell, { id: 'id:' + ENTRY, path: ENTRY }, STOOL, { signal: ac.signal })).rejects.toThrow()
  })
})
