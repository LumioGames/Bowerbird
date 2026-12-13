/**
 * The source's product and its file on disk, as the editor reaches them through the shell (modeling-plugin.md「文件：
 * 源与成品」): the GLB next to the source with the same name, written by the one rule of `writeProducts` (ADR-123);
 * whether that GLB is behind the source (its `source` relation to it is stale); the source's text as it is on disk
 * now, and saving the text over it.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { writeProducts } from '@bowerbird/schema/products'
import { assetAt } from '@bowerbird/three-kit/web/lookdev/catalog'
import type { ProductWritten } from './state'

/** The role of the product's relation back to its source, and the provenance it is registered with. */
export const PRODUCT_ROLE = 'model-source'
export const BUILD_METHOD = 'bowerbird.modeling/build'

const SUFFIX = '.model.ts'

/** The product's file name: `stool.model.ts` → `stool.glb` (any other `.ts` name loses just that). */
export function productName(sourceName: string): string {
  const stem = sourceName.endsWith(SUFFIX) ? sourceName.slice(0, -SUFFIX.length) : sourceName.replace(/\.ts$/, '')
  return stem + '.glb'
}

/** The product's library path: next to the source. */
export function productPath(sourcePath: string): string {
  const cut = sourcePath.lastIndexOf('/')
  return (cut >= 0 ? sourcePath.slice(0, cut + 1) : '') + productName(cut >= 0 ? sourcePath.slice(cut + 1) : sourcePath)
}

/** Write `model` as the source's product (GLB) next to it. Throws what `writeGlb` or the API throws. */
export async function writeProduct(shell: ShellApi, source: Pick<AssetDetail, 'id' | 'name'>, model: BuiltModel): Promise<ProductWritten> {
  const data = writeGlb(model)
  const [r] = await writeProducts(shell.api, shell.library.id, source.id, [{ name: productName(source.name), role: PRODUCT_ROLE, data }], { method: BUILD_METHOD })
  if (!r) throw new Error(productName(source.name))
  return { outcome: r.outcome, path: r.path }
}

/**
 * The GLB next to the source with its name, when it is this source's product: its id, and whether its relation to
 * the source is stale (the source changed after it was made). null: no such file, or one this source did not make.
 */
export async function productState(shell: ShellApi, source: Pick<AssetDetail, 'id' | 'path'>, signal?: AbortSignal): Promise<{ id: string; stale: boolean } | null> {
  const found = await assetAt(shell, productPath(source.path), signal, true)
  if (!found) return null
  const detail = await shell.api.assets.get(shell.library.id, found.id)
  const rel = detail.relations.outgoing.find(r => r.type === 'source' && r.to === source.id)
  return rel ? { id: detail.id, stale: rel.stale } : null
}

/** The source's text on disk now (not a cached copy). */
export async function readDiskText(shell: ShellApi, source: Pick<AssetDetail, 'id'>, signal?: AbortSignal): Promise<string> {
  const url = shell.api.assets.fileUrl(shell.library.id, source.id)
  const res = await fetch(url, { signal, cache: 'no-store' })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.text()
}

/** Write `text` over the source (a new version of it; `note` is the version's note). */
export async function saveSourceText(shell: ShellApi, source: Pick<AssetDetail, 'id' | 'name'>, text: string, note: string): Promise<void> {
  await shell.api.assets.replaceContent(shell.library.id, source.id, new File([text], source.name), note)
}
