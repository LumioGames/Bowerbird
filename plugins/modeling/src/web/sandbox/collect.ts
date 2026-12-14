/**
 * What one run of a model source needs from the library, gathered on the page before the sandbox gets it (ADR-122:
 * the sandbox reads no files itself). Read without running anything (`readSourceInfo`, K3), level by level: the
 * other `*.model.ts` the source imports, the ones those import, and the data files each of them names (base meshes,
 * textures), every path relative to the source that wrote it. Each is found by its library path (`assetAt`) and read
 * through the shell. What cannot be read goes into `missing`, by library path (as written, when it leaves the
 * library). Imports the sandbox refuses anyway (other specifiers, paths that are not `*.model.ts`, paths out of the
 * library) are not looked for: the run says why (sandbox-worker/link.ts).
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { readSourceInfo, resolveSourcePath } from '@bowerbird/modeling-kernel/static/read-source'
import { assetAt } from '@bowerbird/three-kit/web/lookdev/catalog'

export interface CollectedInput {
  /** Library path → TypeScript text; the entry's is the text given, as it is in the editor. */
  sources: Record<string, string>
  /** Library path → bytes of each data file named. */
  files: Record<string, Uint8Array>
  /** Library paths of the sources and files that could not be read. */
  missing: string[]
}

const SOURCE_SUFFIX = '.model.ts'

export async function collectInput(
  shell: ShellApi,
  asset: Pick<AssetDetail, 'id' | 'path'>,
  entryText: string,
  opts: { signal?: AbortSignal } = {}
): Promise<CollectedInput> {
  const { signal } = opts
  const sources: Record<string, string> = { [asset.path]: entryText }
  const files: Record<string, Uint8Array> = {}
  const missing = new Set<string>()
  const wanted = new Set<string>([asset.path])            // every source and file asked for so far

  /** The bytes of the library file at `path`; null when it is not there or cannot be read. */
  async function read(path: string): Promise<Uint8Array | null> {
    try {
      const found = await assetAt(shell, path, signal)
      if (found === null) return null
      const detail = await shell.api.assets.get(shell.library.id, found.id)
      return new Uint8Array(await shell.fileSource(detail).fetch(signal))
    } catch (e) {
      if (signal?.aborted) throw e
      return null
    }
  }

  let level = [asset.path]
  while (level.length > 0) {
    signal?.throwIfAborted()
    const nextSources: string[] = []
    const nextFiles: string[] = []
    for (const from of level) {
      const info = readSourceInfo(sources[from] ?? '')
      for (const spec of info.imports) {
        const path = resolveSourcePath(from, spec)
        if (path === null || !path.endsWith(SOURCE_SUFFIX) || wanted.has(path)) continue
        wanted.add(path)
        nextSources.push(path)
      }
      for (const spec of info.files) {
        const path = resolveSourcePath(from, spec)
        if (path === null) { missing.add(spec); continue }
        if (wanted.has(path)) continue
        wanted.add(path)
        nextFiles.push(path)
      }
    }
    const decoder = new TextDecoder()
    const [texts, datas] = await Promise.all([Promise.all(nextSources.map(read)), Promise.all(nextFiles.map(read))])
    level = []
    nextSources.forEach((path, i) => {
      const bytes = texts[i]
      if (bytes == null) { missing.add(path); return }
      sources[path] = decoder.decode(bytes)
      level.push(path)
    })
    nextFiles.forEach((path, i) => {
      const bytes = datas[i]
      if (bytes == null) missing.add(path)
      else files[path] = bytes
    })
  }
  return { sources, files, missing: [...missing] }
}
