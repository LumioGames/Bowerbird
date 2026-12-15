/**
 * Writing the products of a source (ADR-123) over a fake API client: next to the source, registered with a source
 * relation, the source's belongs relations and its provenance; replaced and acknowledged when this source made it;
 * refused when the file of that name is not one of its products.
 */
import { describe, expect, it } from 'vitest'
import { formatMessage, messageOf, type LocalizedMessage } from './messages.js'
import type { ApiClient, FileLike } from './client.js'
import { writeProducts, type ProductFile } from './products.js'

const SRC = '0192f3a4-0000-7000-8000-000000000001'
const OTHER = '0192f3a4-0000-7000-8000-000000000002'
const CHAIR = '0192f3a4-0000-7000-8000-0000000000c1'
const TABLE = '0192f3a4-0000-7000-8000-0000000000c2'
const OLD = '0192f3a4-0000-7000-8000-0000000000c3'
const PRODUCT = '0192f3a4-0000-7000-8000-0000000000a1'
const PICTURE = '0192f3a4-0000-7000-8000-0000000000a2'
const BUILD = { method: 'bowerbird.modeling/build' }

interface Rec { id: string; path: string; hash: string; outgoing: Array<{ type: string; to: string; role?: string }> }

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const bytesOf = async (f: FileLike): Promise<Uint8Array> => (f instanceof Blob ? new Uint8Array(await f.arrayBuffer()) : new Uint8Array(f.data))
const hashOf = (b: ArrayLike<number>) => `sha256:${Array.from(b).join('.')}`

/** A library in memory behind the client calls `writeProducts` makes; every call is recorded (without the library). */
function fakeLibrary(assets: Rec[], o: { pageSize?: number; applyError?: string; errorI18n?: LocalizedMessage; skip?: boolean } = {}) {
  const calls: unknown[][] = []
  const all = new Map(assets.map(a => [a.id, structuredClone(a)]))
  let n = 0
  const detail = (id: string) => {
    const a = all.get(id)
    if (!a) throw new Error(`no asset ${id}`)
    return { id: a.id, path: a.path, name: a.path.slice(a.path.lastIndexOf('/') + 1), hash: a.hash, relations: { outgoing: a.outgoing.map(r => ({ ...r, from: a.id })), incoming: [] } }
  }
  const client = {
    search: async (_lib: string, body: { filter: { folder: string }; limit: number; cursor?: string }) => {
      calls.push(['search', body])
      const items = [...all.values()].filter(a => dirOf(a.path) === body.filter.folder).map(a => ({ id: a.id, path: a.path, name: a.path.slice(a.path.lastIndexOf('/') + 1) }))
      const size = o.pageSize ?? 1000
      const start = body.cursor ? Number(body.cursor) : 0
      const next = start + size < items.length ? String(start + size) : null
      return { items: items.slice(start, start + size), cursor: next, total: items.length }
    },
    assets: {
      get: async (_lib: string, id: string) => { calls.push(['get', id]); return detail(id) },
      register: async (_lib: string, fields: { folder: string; name: string; relations: Array<{ type: string; to: string; role?: string }> }, file: FileLike) => {
        calls.push(['register', fields, file])
        if (o.skip) return { skipped: true }
        const id = `0192f3a4-0000-7000-8000-00000000f00${++n}`
        all.set(id, { id, path: fields.folder ? `${fields.folder}/${fields.name}` : fields.name, hash: hashOf(await bytesOf(file)), outgoing: fields.relations })
        return { asset: detail(id), skipped: false, newTags: [] }
      },
      replaceContent: async (_lib: string, id: string, file: FileLike, note?: string) => {
        calls.push(['replaceContent', id, file, note])
        all.get(id)!.hash = hashOf(await bytesOf(file))
        return detail(id)
      },
      apply: async (_lib: string, body: { items: Array<{ id: string; relations: { add?: Array<{ type: string; to: string }>; remove?: Array<{ type: string; to: string }> } }> }) => {
        calls.push(['apply', body])
        const it = body.items[0]!
        if (o.applyError) return { results: [{ index: 0, id: it.id, path: null, changed: false, changes: [], error: { code: 'validation_failed', message: o.applyError, errorI18n: o.errorI18n } }], dryRun: false, newTags: [] }
        const a = all.get(it.id)!
        a.outgoing = [...a.outgoing.filter(r => !(it.relations.remove ?? []).some(x => x.type === r.type && x.to === r.to)), ...(it.relations.add ?? [])]
        return { results: [{ index: 0, id: it.id, path: a.path, changed: true, changes: [] }], dryRun: false, newTags: [] }
      }
    },
    relations: {
      acknowledge: async (_lib: string, id: string, to: string) => { calls.push(['acknowledge', id, to]); return detail(id) }
    }
  }
  return { client: client as unknown as ApiClient, calls, all, kinds: () => calls.map(c => c[0]) }
}

const source = (o: Partial<Rec> = {}): Rec => ({ id: SRC, path: 'props/stool/stool.model.ts', hash: 'sha256:src', outgoing: [{ type: 'belongs', to: CHAIR }], ...o })
const glb = (bytes: number[] = [1, 2, 3], o: Partial<ProductFile> = {}): ProductFile => ({ name: 'stool.glb', role: 'model-source', data: new Uint8Array(bytes), ...o })

describe('writeProducts (ADR-123)', () => {
  it('preserves the original and English messages for all three failures, including nested errors', async () => {
    const product: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: 'sha256:9', outgoing: [{ type: 'source', to: SRC }] }
    const nested = { source: '关系的对方不存在', translations: { en: 'Relation target not found.' } }
    for (const [lib, file, zh, en] of [
      [fakeLibrary([]), glb([], { name: '/' }), '成品的文件名「/」不对：只能是一个文件名，不能为空，不能有 /、\\ 或 ..', 'Invalid product file name “/”. Use a single, nonempty file name without /, \\ or ..'],
      [fakeLibrary([source()], { skip: true }), glb(), 'props/stool/stool.glb：没有登记上', 'Could not register props/stool/stool.glb.'],
      [fakeLibrary([source(), product], { applyError: nested.source, errorI18n: nested }), glb(), 'props/stool/stool.glb：关系的对方不存在', 'props/stool/stool.glb: Relation target not found.']
    ] as const) {
      const error = await writeProducts(lib.client, 'lib', SRC, [file], BUILD).catch(e => e)
      expect(error.message).toBe(zh)
      expect(formatMessage(messageOf(error), 'en')).toBe(en)
    }
  })

  it('nothing at that path: registered next to the source, with a source relation in its role, the source’s belongs relations and the method', async () => {
    const lib = fakeLibrary([source()])
    const out = await writeProducts(lib.client, 'lib', SRC, [glb()], BUILD)
    expect(out).toEqual([{ name: 'stool.glb', path: 'props/stool/stool.glb', id: expect.any(String), outcome: 'registered' }])
    // the folder is listed the way lookups list it: every review state, auxiliary files too
    expect(lib.calls.filter(c => c[0] === 'search')).toEqual([['search', { filter: { folder: 'props/stool', folderExact: true, includeAuxiliary: true, review: ['pending', 'approved', 'rejected', 'exempt'] }, limit: 1000 }]])
    const reg = lib.calls.find(c => c[0] === 'register')!
    expect(reg[1]).toEqual({
      folder: 'props/stool', name: 'stool.glb',
      relations: [{ type: 'source', to: SRC, role: 'model-source' }, { type: 'belongs', to: CHAIR }],
      provenance: { method: 'bowerbird.modeling/build' }
    })
    expect(reg[2]).toEqual({ data: new Uint8Array([1, 2, 3]), name: 'stool.glb' })
    expect(lib.kinds()).not.toContain('replaceContent')
    expect(lib.kinds()).not.toContain('acknowledge')
  })

  it('without a role the source relation has none; a source at the library root writes at the root; a Blob is uploaded as it is', async () => {
    const lib = fakeLibrary([source({ path: 'stool.model.ts', outgoing: [] })])
    const blob = new Blob([new Uint8Array([7])], { type: 'model/gltf-binary' })
    const out = await writeProducts(lib.client, 'lib', SRC, [{ name: 'stool.glb', data: blob }], BUILD)
    expect(out).toEqual([{ name: 'stool.glb', path: 'stool.glb', id: expect.any(String), outcome: 'registered' }])
    const reg = lib.calls.find(c => c[0] === 'register')!
    expect(reg[1]).toEqual({ folder: '', name: 'stool.glb', relations: [{ type: 'source', to: SRC }], provenance: { method: 'bowerbird.modeling/build' } })
    expect(reg[2]).toBe(blob)
  })

  it('a product of this source with other content: replaced (the note, else the method), then its source relation acknowledged', async () => {
    const product: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: 'sha256:9', outgoing: [{ type: 'source', to: SRC, role: 'model-source' }, { type: 'belongs', to: CHAIR }] }
    const lib = fakeLibrary([source(), product])
    expect(await writeProducts(lib.client, 'lib', SRC, [glb([4, 5])], BUILD)).toEqual([{ name: 'stool.glb', path: 'props/stool/stool.glb', id: PRODUCT, outcome: 'replaced' }])
    expect(lib.calls.filter(c => c[0] === 'replaceContent' || c[0] === 'acknowledge')).toEqual([
      ['replaceContent', PRODUCT, { data: new Uint8Array([4, 5]), name: 'stool.glb' }, 'bowerbird.modeling/build'],
      ['acknowledge', PRODUCT, SRC]
    ])
    // the belongs relations already match: nothing else is written
    expect(lib.kinds()).not.toContain('apply')
    expect(lib.kinds()).not.toContain('register')

    const noted = fakeLibrary([source(), product])
    await writeProducts(noted.client, 'lib', SRC, [glb([4, 5])], { ...BUILD, note: '编辑器保存' })
    expect(noted.calls.find(c => c[0] === 'replaceContent')![3]).toBe('编辑器保存')
  })

  it('the same content but the source changed: unchanged, and the source relation is still acknowledged', async () => {
    const product: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: hashOf([1, 2, 3]), outgoing: [{ type: 'source', to: SRC }, { type: 'belongs', to: CHAIR }] }
    const lib = fakeLibrary([source({ hash: 'sha256:edited' }), product])
    expect(await writeProducts(lib.client, 'lib', SRC, [glb()], BUILD)).toEqual([{ name: 'stool.glb', path: 'props/stool/stool.glb', id: PRODUCT, outcome: 'unchanged' }])
    expect(lib.calls.filter(c => c[0] === 'acknowledge')).toEqual([['acknowledge', PRODUCT, SRC]])
  })

  it('a file of that name this source did not make: refused, nothing written', async () => {
    const someoneElses: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: 'sha256:9', outgoing: [{ type: 'source', to: OTHER }, { type: 'reference', to: SRC }] }
    const lib = fakeLibrary([source(), someoneElses])
    expect(await writeProducts(lib.client, 'lib', SRC, [glb()], BUILD)).toEqual([{ name: 'stool.glb', path: 'props/stool/stool.glb', outcome: 'refused', reason: 'not-a-product' }])
    expect(lib.kinds().filter(k => k !== 'get' && k !== 'search')).toEqual([])
    expect(lib.all.get(PRODUCT)!.hash).toBe('sha256:9')
  })

  it('the source gained a belongs relation and lost one: the product follows, the missing one added, the extra one removed', async () => {
    const product: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: 'sha256:9', outgoing: [{ type: 'source', to: SRC }, { type: 'belongs', to: CHAIR }, { type: 'belongs', to: OLD }] }
    const lib = fakeLibrary([source({ outgoing: [{ type: 'belongs', to: CHAIR }, { type: 'belongs', to: TABLE }] }), product])
    expect(await writeProducts(lib.client, 'lib', SRC, [glb()], BUILD)).toEqual([{ name: 'stool.glb', path: 'props/stool/stool.glb', id: PRODUCT, outcome: 'replaced' }])
    expect(lib.calls.find(c => c[0] === 'apply')![1]).toEqual({
      items: [{ id: PRODUCT, relations: { add: [{ type: 'belongs', to: TABLE }], remove: [{ type: 'belongs', to: OLD }] } }]
    })
    expect(lib.all.get(PRODUCT)!.outgoing.filter(r => r.type === 'belongs').map(r => r.to).sort()).toEqual([CHAIR, TABLE].sort())
    // replaced and acknowledged before the relations are set
    expect(lib.kinds().filter(k => k !== 'get' && k !== 'search')).toEqual(['replaceContent', 'acknowledge', 'apply'])
  })

  it('a belongs relation the product could not take is an error naming the file', async () => {
    const product: Rec = { id: PRODUCT, path: 'props/stool/stool.glb', hash: 'sha256:9', outgoing: [{ type: 'source', to: SRC }] }
    const lib = fakeLibrary([source(), product], { applyError: '关系的对方不存在' })
    await expect(writeProducts(lib.client, 'lib', SRC, [glb()], BUILD)).rejects.toThrow('props/stool/stool.glb：关系的对方不存在')
  })

  it('two files, one registered and one refused: each has its own result, in the order given', async () => {
    const picture: Rec = { id: PICTURE, path: 'props/stool/stool.png', hash: 'sha256:p', outgoing: [] }
    const lib = fakeLibrary([source(), picture], { pageSize: 1 })
    const out = await writeProducts(lib.client, 'lib', SRC, [glb(), { name: 'stool.png', data: new Uint8Array([8]) }], BUILD)
    expect(out).toEqual([
      { name: 'stool.glb', path: 'props/stool/stool.glb', id: expect.any(String), outcome: 'registered' },
      { name: 'stool.png', path: 'props/stool/stool.png', outcome: 'refused', reason: 'not-a-product' }
    ])
    // the folder is listed page by page (one asset a page here), so the picture on the second page is found
    expect(lib.calls.filter(c => c[0] === 'search')).toHaveLength(2)
    expect(lib.all.get(PICTURE)!.hash).toBe('sha256:p')
  })

  it('a name that is not a bare file name is refused before anything is written', async () => {
    for (const name of ['', 'parts/stool.glb', 'parts\\stool.glb', '..', '../stool.glb', 'stool..glb']) {
      const lib = fakeLibrary([source()])
      await expect(writeProducts(lib.client, 'lib', SRC, [glb(), glb([1], { name })], BUILD)).rejects.toThrow('成品的文件名')
      expect(lib.calls).toEqual([])
    }
  })
})
