/**
 * Products of a source (ADR-123): the files a format's `build` made of one asset, written next to it through the
 * existing API — `bb build` and a plugin's own editor (from `@bowerbird/schema/products`) write them by one rule:
 *
 * - nothing at that path: registered, with a `source` relation back to the source (in the file's role), the
 *   source's `belongs` relations and the provenance `opts.method`;
 * - a product of this source (it has a `source` relation to it): its content replaced — `unchanged` when the content
 *   is what it was — its source relation acknowledged, and its `belongs` relations made the source's;
 * - a file of that name this source did not make: not written (`refused`).
 *
 * Nothing is removed. The web editor and command line share the same localized errors.
 */
import { formatMessage, messageOf, type MessageTemplate } from './messages.js'
import { msg } from './messages.en.js'
import type { ApiClient, FileLike } from './client.js'
import type { AssetDetail } from './views.js'

function productError(messageTemplate: MessageTemplate): Error {
  return Object.defineProperty(new Error(formatMessage(messageTemplate)), 'messageTemplate', { value: messageTemplate })
}

export interface ProductFile { name: string; role?: string; data: Uint8Array | Blob }
export type ProductResult =
  | { name: string; path: string; id: string; outcome: 'registered' | 'replaced' | 'unchanged' }
  | { name: string; path: string; outcome: 'refused'; reason: 'not-a-product' }

/** Every review state (REVIEW_STATUSES): a lookup by path, which the agent search scope must not narrow. */
const ALL_REVIEW = ['pending', 'approved', 'rejected', 'exempt'] as const

const dirOf = (p: string): string => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i) }

/** Only a file name: written next to the source, never into another folder. */
const isBareName = (name: string): boolean => typeof name === 'string' && name !== '' && !/[\\/]/.test(name) && !name.includes('..')

const upload = (f: ProductFile): FileLike => (f.data instanceof Uint8Array ? { data: f.data, name: f.name } : f.data)

const belongsOf = (a: AssetDetail): string[] => [...new Set(a.relations.outgoing.filter(r => r.type === 'belongs').map(r => r.to))]

/** The assets directly in a folder, path → id (every page). */
async function folderAssets(client: ApiClient, lib: string, folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let cursor: string | null = null
  do {
    const r: Awaited<ReturnType<ApiClient['search']>> = await client.search(lib, {
      filter: { folder, folderExact: true, includeAuxiliary: true, review: [...ALL_REVIEW] }, limit: 1000, ...(cursor ? { cursor } : {})
    })
    for (const a of r.items) out.set(a.path, a.id)
    cursor = r.items.length ? r.cursor : null
  } while (cursor)
  return out
}

/** Write `files` next to the source `sourceId` by the rule above; one result per file, in their order. */
export async function writeProducts(client: ApiClient, lib: string, sourceId: string, files: ProductFile[], opts: { method: string; note?: string }): Promise<ProductResult[]> {
  const bad = files.find(f => !isBareName(f.name))
  if (bad) throw productError(msg`成品的文件名「${bad.name}」不对：只能是一个文件名，不能为空，不能有 /、\\ 或 ..`)
  const source = await client.assets.get(lib, sourceId)
  const folder = dirOf(source.path)
  const belongs = belongsOf(source)
  const here = await folderAssets(client, lib, folder)

  const out: ProductResult[] = []
  for (const f of files) {
    const path = folder ? `${folder}/${f.name}` : f.name
    const existing = here.get(path)
    if (!existing) {
      const r = await client.assets.register(lib, {
        folder, name: f.name,
        relations: [{ type: 'source', to: sourceId, ...(f.role ? { role: f.role } : {}) }, ...belongs.map(to => ({ type: 'belongs', to }))],
        provenance: { method: opts.method }
      }, upload(f))
      if (!r.asset) throw productError(msg`${path}：没有登记上`)
      here.set(r.asset.path, r.asset.id)
      out.push({ name: f.name, path: r.asset.path, id: r.asset.id, outcome: 'registered' })
      continue
    }
    const product = await client.assets.get(lib, existing)
    if (!product.relations.outgoing.some(r => r.type === 'source' && r.to === sourceId)) {
      out.push({ name: f.name, path, outcome: 'refused', reason: 'not-a-product' })
      continue
    }
    const after = await client.assets.replaceContent(lib, product.id, upload(f), opts.note ?? opts.method)
    await client.relations.acknowledge(lib, product.id, sourceId)
    const has = belongsOf(product)
    const add = belongs.filter(to => !has.includes(to))
    const remove = has.filter(to => !belongs.includes(to))
    if (add.length || remove.length) {
      const res = await client.assets.apply(lib, {
        items: [{
          id: product.id,
          relations: {
            ...(add.length ? { add: add.map(to => ({ type: 'belongs', to })) } : {}),
            ...(remove.length ? { remove: remove.map(to => ({ type: 'belongs', to })) } : {})
          }
        }]
      })
      const err = res.results[0]?.error
      if (err) throw productError(msg`${product.path}：${messageOf(err)}`)
    }
    out.push({ name: f.name, path: product.path, id: product.id, outcome: after.hash === product.hash ? 'unchanged' : 'replaced' })
  }
  return out
}
