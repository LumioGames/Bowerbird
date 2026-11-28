/**
 * Where LookDev presets come from (ADR-075 §1, §8) and how their files are read: the plugin's built-ins (HDRs
 * shipped next to the web module), `*.lookdev.json` files in the library, and presets brought by web plugins.
 * Every preset has an id — `builtin:<name>`, `lib:<library path>`, `<plugin id>:<name>` — and reads its files
 * (shaders, textures, HDRs, LUTs) by the paths written in it.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { checkLookdev, isLookdevPath, LookdevError, resolvePath, type LookdevDoc } from '../../shared/lookdev/format'
import { BUILTIN_IDS, builtinJson, isBuiltinId, type BuiltinId } from '../../shared/lookdev/builtin'
export { settingToId } from '../../shared/lookdev/builtin'
import { t, type T } from '../i18n'

export type Origin = 'builtin' | 'library' | 'plugin'

export interface CatalogEntry {
  id: string
  title: string
  origin: Origin
  /** Library path of the document (library presets). */
  path?: string
  /** Plugin that brought it (plugin presets). */
  plugin?: string
}

export interface Resolved extends CatalogEntry {
  raw: Record<string, unknown>
  doc: LookdevDoc
  /** Read a file the document names (path as written in it). */
  fetchFile(rel: string, signal?: AbortSignal): Promise<Blob>
  /** URL of a file the document names, when it has one (HDRs are loaded by URL). */
  fileUrl(rel: string, signal?: AbortSignal): Promise<string>
  /** Library asset ids read so far (the document and its files): a change to one reloads the preset. */
  readonly watched: Set<string>
  /** Bumped each time the preset is read again (a file changed): cached HDRs of an older read are not reused. */
  readonly epoch: number
}

let epochs = 0

export class LookdevFileError extends Error {
  constructor(readonly file: string, readonly reason: 'missing' | 'http' | 'plugin', readonly status?: number) {
    super(`${file}: ${reason}${status ? ' ' + status : ''}`)
    this.name = 'LookdevFileError'
  }
}

/** A document that failed its check, with where it came from. */
export class LookdevDocError extends Error {
  constructor(readonly source: string, readonly problem: LookdevError) { super(`${source}: ${problem.message}`); this.name = 'LookdevDocError' }
}

export type Shell = Pick<ShellApi, 'api' | 'library' | 'lookdevContributions'>

const BUILTIN_NAME: Record<BuiltinId, Parameters<T>[0]> = {
  studio: 'ld.builtin.studio', interior: 'ld.builtin.interior', outdoor: 'ld.builtin.outdoor',
  overcast: 'ld.builtin.overcast', sunset: 'ld.builtin.sunset', night: 'ld.builtin.night'
}

export function builtinTitle(id: BuiltinId, tr: T = t): string { return tr(BUILTIN_NAME[id]) }

/** The bundled HDR of a built-in environment, next to the plugin's web module (`dist/hdri/`). */
export function builtinHdrUrl(id: BuiltinId): string {
  const here = import.meta.url // kept apart, so bundlers do not try to resolve the file at build time
  return new URL('hdri/' + id + '.hdr', here).href
}

export function builtinEntries(tr: T = t): CatalogEntry[] {
  return BUILTIN_IDS.map(id => ({ id: `builtin:${id}`, title: builtinTitle(id, tr), origin: 'builtin' as const }))
}

/* ───────────── library files by path ───────────── */

interface FolderCache { at: number; items: Promise<Array<{ id: string; path: string; name: string }>> }
const folders = new Map<string, FolderCache>()

/** Assets directly in a folder (cached for a few seconds; `fresh` skips the cache after a change). */
function folderItems(shell: Shell, folder: string, signal?: AbortSignal, fresh = false) {
  const key = shell.library.id + '\0' + folder
  const hit = folders.get(key)
  if (hit && !fresh && performance.now() - hit.at < 3000) return hit.items
  const items = shell.api.search(shell.library.id, { filter: { folder, folderExact: true }, limit: 1000 }, signal)
    .then(r => r.items.map(a => ({ id: a.id, path: a.path, name: a.name })))
  items.catch(() => folders.delete(key))
  folders.set(key, { at: performance.now(), items })
  return items
}

export function forgetFolders(): void { folders.clear() }

/** The asset at a library path, or null. */
export async function assetAt(shell: Shell, path: string, signal?: AbortSignal, fresh = false): Promise<{ id: string; path: string } | null> {
  const cut = path.lastIndexOf('/')
  const folder = cut >= 0 ? path.slice(0, cut) : ''
  const items = await folderItems(shell, folder, signal, fresh)
  return items.find(a => a.path === path) ?? null
}

async function fetchBlob(url: string, what: string, signal?: AbortSignal): Promise<Blob> {
  const r = await fetch(url, { signal, cache: 'no-store' })
  if (!r.ok) throw new LookdevFileError(what, 'http', r.status)
  return r.blob()
}

/* ───────────── listing ───────────── */

/** The `*.lookdev.json` files in the library. */
export async function libraryEntries(shell: Shell, signal?: AbortSignal): Promise<CatalogEntry[]> {
  const r = await shell.api.search(shell.library.id, { q: 'lookdev', sort: 'name', limit: 1000 }, signal).catch(() => null)
  return (r?.items ?? []).filter(a => isLookdevPath(a.path)).map(a => ({
    id: `lib:${a.path}`, title: a.name.replace(/\.lookdev\.json$/i, ''), origin: 'library' as const, path: a.path
  }))
}

export function pluginEntries(shell: Shell): CatalogEntry[] {
  const out: CatalogEntry[] = []
  for (const { plugin, contribution } of shell.lookdevContributions?.() ?? []) {
    for (const p of contribution.presets ?? []) {
      const doc = p.doc as { name?: unknown } | null
      out.push({ id: `${plugin}:${p.name}`, title: p.title ?? (typeof doc?.name === 'string' ? doc.name : p.name), origin: 'plugin', plugin })
    }
  }
  return out
}

/* ───────────── resolving ───────────── */

/** A library file named from the library root (`/folder/file.hdr`): built-in and plugin presets after an edit. */
async function libraryUrl(shell: Shell, rel: string, watched: Set<string>, signal?: AbortSignal): Promise<string> {
  const p = resolvePath('', rel)
  const f = await assetAt(shell, p, signal)
  if (!f) throw new LookdevFileError(p, 'missing')
  watched.add(f.id)
  return shell.api.assets.fileUrl(shell.library.id, f.id)
}

function check(raw: unknown, source: string): LookdevDoc {
  try { return checkLookdev(raw) } catch (e) { if (e instanceof LookdevError) throw new LookdevDocError(source, e); throw e }
}

/** Load one preset by id: its JSON, checked, and a reader for its files. */
export async function resolveLookdev(shell: Shell, id: string, signal?: AbortSignal, tr: T = t): Promise<Resolved> {
  const watched = new Set<string>()
  const epoch = ++epochs
  if (id.startsWith('builtin:')) {
    const b = id.slice(8)
    if (!isBuiltinId(b)) throw new LookdevFileError(id, 'missing')
    const raw = builtinJson(b, builtinTitle(b, tr))
    return {
      id, title: builtinTitle(b, tr), origin: 'builtin', raw, doc: check(raw, id), watched, epoch,
      fetchFile: async (rel, sig) => fetchBlob(await libraryUrl(shell, rel, watched, sig), rel, sig),
      fileUrl: async (rel, sig) => {
        if (rel.startsWith('builtin:') && isBuiltinId(rel.slice(8))) return builtinHdrUrl(rel.slice(8) as BuiltinId)
        return libraryUrl(shell, rel, watched, sig)
      }
    }
  }
  if (id.startsWith('lib:')) {
    const path = id.slice(4)
    const a = await assetAt(shell, path, signal, true)
    if (!a) throw new LookdevFileError(path, 'missing')
    watched.add(a.id)
    const text = await (await fetchBlob(shell.api.assets.fileUrl(shell.library.id, a.id), path, signal)).text()
    let raw: Record<string, unknown>
    try { raw = JSON.parse(text) } catch (e) { throw new LookdevDocError(path, new LookdevError('', 'json', { reason: (e as Error).message })) }
    const doc = check(raw, path)
    const url = async (rel: string, sig?: AbortSignal) => {
      if (rel.startsWith('builtin:') && isBuiltinId(rel.slice(8))) return builtinHdrUrl(rel.slice(8) as BuiltinId)
      const p = resolvePath(path, rel)
      const f = await assetAt(shell, p, sig)
      if (!f) throw new LookdevFileError(p, 'missing')
      watched.add(f.id)
      return shell.api.assets.fileUrl(shell.library.id, f.id)
    }
    return {
      id, title: doc.name, origin: 'library', path, raw, doc, watched, epoch,
      fileUrl: url,
      fetchFile: async (rel, sig) => fetchBlob(await url(rel, sig), resolvePath(path, rel), sig)
    }
  }
  const cut = id.indexOf(':')
  const plugin = id.slice(0, cut), name = id.slice(cut + 1)
  const found = (shell.lookdevContributions?.() ?? []).find(c => c.plugin === plugin)?.contribution.presets?.find(p => p.name === name)
  if (!found) throw new LookdevFileError(plugin, 'plugin')
  const raw = (found.doc ?? {}) as Record<string, unknown>
  const doc = check(raw, id)
  const blobUrls = new Map<string, string>()
  const fetchFile = async (rel: string, sig?: AbortSignal): Promise<Blob> => {
    if (rel.startsWith('/')) return fetchBlob(await libraryUrl(shell, rel, watched, sig), rel, sig)
    if (!found.fetchFile) throw new LookdevFileError(rel, 'missing')
    return found.fetchFile(rel, sig)
  }
  return {
    id, title: found.title ?? doc.name, origin: 'plugin', plugin, raw, doc, watched, epoch, fetchFile,
    fileUrl: async (rel, sig) => {
      if (rel.startsWith('builtin:') && isBuiltinId(rel.slice(8))) return builtinHdrUrl(rel.slice(8) as BuiltinId)
      if (rel.startsWith('/')) return libraryUrl(shell, rel, watched, sig)
      let u = blobUrls.get(rel)
      if (!u) { u = URL.createObjectURL(await fetchFile(rel, sig)); blobUrls.set(rel, u) }
      return u
    }
  }
}

/** A preset made from another one with an edited document (「已修改」): same files, new JSON. */
export function withDoc(base: Resolved, raw: Record<string, unknown>, suffix: string): Resolved {
  return { ...base, id: base.id + '~', title: base.title + suffix, raw, doc: check(raw, base.id) }
}
