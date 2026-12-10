/**
 * The page's LookDev presets (ADR-075 §9): loaded once per page and shared by every viewer and compare view, so a
 * preset tuned in one is the same「（已修改）」entry in the others (and in wipe and strips). Files that change on
 * disk drop the presets that read them; viewers rebuild and redraw.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { builtinEntries, forgetFolders, libraryEntries, pluginEntries, readsLibraryPathsById, resolveLookdev, settingToId, withDoc, type CatalogEntry, type Resolved, type Shell } from './catalog'
import { t, type T } from '../i18n'

type Listener = (changed: Set<string>) => void

/** The edited copy of a preset has the base id plus `~`. */
export const MODIFIED = '~'
export function baseOf(id: string): string { return id.endsWith(MODIFIED) ? id.slice(0, -1) : id }

/** Presets that find files by library path (a library file, an asset's own look): a file that comes or goes may be one. */
function readsLibraryPaths(id: string): boolean { return id.startsWith('lib:') || readsLibraryPathsById(id) }

export class LookdevStore {
  private resolved = new Map<string, Promise<Resolved>>()
  private edits = new Map<string, Record<string, unknown>>()
  private listeners = new Set<Listener>()
  private watching: (() => void) | null = null
  private shell: Shell | null = null
  /** Bumped on every change (React effects can depend on it). */
  version = 0

  attach(shell: Shell & Pick<ShellApi, 'onAssetChange'>): void {
    if (this.shell && this.shell.library.id !== shell.library.id) this.reset()
    this.shell = shell
    if (this.watching) return
    this.watching = shell.onAssetChange?.(c => {
      if (c.kind === 'updated' && !c.fields.some(f => f === 'content' || f === 'path' || f === 'missing')) return
      forgetFolders()
      void this.dropReading(c.id, c.kind !== 'updated')
    }) ?? null
  }

  private reset(): void {
    this.resolved.clear(); this.edits.clear(); this.watching?.(); this.watching = null; this.version++
  }

  /** Forget presets that read this asset (or, when files came or went, every library preset and asset's own look). */
  private async dropReading(assetId: string, any: boolean): Promise<void> {
    const changed = new Set<string>()
    for (const [id, p] of this.resolved) {
      const r = await p.catch(() => null)
      if (any ? readsLibraryPaths(id) || !r : r?.watched.has(assetId) || !r) { this.resolved.delete(id); changed.add(id); changed.add(id + MODIFIED) }
    }
    if (changed.size || any) this.emit(changed)
  }

  private emit(changed: Set<string>): void { this.version++; for (const l of this.listeners) l(changed) }

  subscribe(l: Listener): () => void { this.listeners.add(l); return () => this.listeners.delete(l) }

  /** Every preset to choose from: built-ins, the library's files, plugins' presets, and the edited copies. */
  async list(shell: Shell, tr: T = t, signal?: AbortSignal): Promise<CatalogEntry[]> {
    const lib = await libraryEntries(shell, signal)
    const all = [...builtinEntries(tr), ...lib, ...pluginEntries(shell)]
    const out: CatalogEntry[] = []
    for (const e of all) {
      out.push(e)
      if (this.edits.has(e.id)) out.push({ ...e, id: e.id + MODIFIED, title: e.title + tr('ld.modified') })
    }
    return out
  }

  /** A preset by id (`…~` is the edited copy, while there is one). */
  get(shell: Shell, id: string, tr: T = t): Promise<Resolved> {
    const base = baseOf(id)
    let p = this.resolved.get(base)
    if (!p) {
      p = resolveLookdev(shell, base, undefined, tr)
      p.catch(() => this.resolved.delete(base))
      this.resolved.set(base, p)
    }
    if (id.endsWith(MODIFIED)) {
      const raw = this.edits.get(base)
      if (raw) return p.then(r => withDoc(r, raw, tr('ld.modified')))
    }
    return p
  }

  isModified(id: string): boolean { return this.edits.has(baseOf(id)) }
  editedRaw(id: string): Record<string, unknown> | null { return this.edits.get(baseOf(id)) ?? null }

  /** Replace the edited copy of a preset (the raw JSON). */
  edit(id: string, raw: Record<string, unknown>): void {
    const base = baseOf(id)
    this.edits.set(base, raw)
    this.emit(new Set([base + MODIFIED]))
  }

  revert(id: string): void {
    const base = baseOf(id)
    if (!this.edits.delete(base)) return
    this.emit(new Set([base + MODIFIED]))
  }

  /** After saving: the edit is now the file (library) or a new preset (built-in / plugin). */
  saved(id: string): void {
    const base = baseOf(id)
    this.edits.delete(base)
    this.resolved.delete(base)
    forgetFolders()
    this.emit(new Set([base, base + MODIFIED]))
  }
}

export const lookdevStore = new LookdevStore()

/** The library's default preset from the plugin settings (`lookdev`, else the old `defaultEnvironment`). */
export function defaultLookdev(settings: { lookdev: string }): string { return settingToId(settings.lookdev) }
