import * as React from 'react'
import type { EventType, JobInfo, LibraryInfo } from '@bowerbird/schema'
import type { AssetChangeEvent, ShellApi, ShellRoute, ViewParams } from '@bowerbird/plugin-sdk/web'
import { api } from '../lib/api'
import { displayActor } from '../lib/actor'
import { getLocale } from '../lib/i18n'
import { onLibraryEvent } from '../lib/events'
import { toast } from '../overlays/toast'
import { confirm } from '../overlays/dialogs'
import { pickAsset } from '../shell/picker'
import { createFileSource, pluginStorage, type PluginRegistry } from './registry'
import { libPath } from '../shell/runtime'

/** Public detail tab names (plugin-sdk ShellRoute) → the detail page's own ids; short ids pass through. */
const TAB_IDS: Record<string, string> = { relations: 'rel', versions: 'ver', review: 'rev' }
export function detailTabId(tab: string | undefined): string | undefined { return tab ? TAB_IDS[tab] ?? tab : tab }

/** Where a ShellRoute leads (web-shell.md 页面清单; compare keeps `?a=&b=&av=&bv=`). */
export function routePath(lib: string, r: ShellRoute): string {
  const qs = (o: Record<string, string | undefined>) => {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(o)) if (v != null && v !== '') sp.set(k, v)
    const s = sp.toString()
    return s ? '?' + s : ''
  }
  switch (r.to) {
    case 'browse': return libPath(lib, qs({ folder: r.folder, view: r.view, q: r.query }))
    case 'asset': return libPath(lib, `/asset/${encodeURIComponent(r.id)}${qs({ tab: detailTabId(r.tab) })}`)
    case 'compare': return libPath(lib, `/compare${qs({ a: r.left, b: r.right, av: r.leftVersion, bv: r.rightVersion })}`)
    case 'plugin-page': return libPath(lib, `/plugins/${encodeURIComponent(r.plugin)}/${encodeURIComponent(r.page)}${qs(r.params ?? {})}`)
    case 'settings': return libPath(lib, r.section ? `/settings/${encodeURIComponent(r.section)}` : '/settings')
  }
}

/**
 * An event of the library's stream as the asset change a plugin subscribes to (ADR-075 §9): created with its path,
 * updated with the fields that changed (`content` when the file changed on disk), removed. Anything else: null.
 */
export function assetChangeOf(type: EventType, data: unknown): AssetChangeEvent | null {
  const d = (data ?? {}) as { id?: unknown; path?: unknown; fields?: unknown }
  if (typeof d.id !== 'string') return null
  switch (type) {
    case 'asset.created': return { kind: 'created', id: d.id, path: typeof d.path === 'string' ? d.path : '' }
    case 'asset.updated': return { kind: 'updated', id: d.id, fields: Array.isArray(d.fields) ? d.fields.map(String) : [] }
    case 'asset.removed': return { kind: 'removed', id: d.id }
    default: return null
  }
}

export interface ShellApiInput {
  lib: string
  info: LibraryInfo | undefined
  theme: 'dark' | 'light'
  go: (path: string) => void
  /** The loaded web plugins, read when asked (the value stays the same object while plugins load). */
  registry: () => Pick<PluginRegistry, 'lookdev' | 'contributions' | 'webContributions'>
  /** Stand-ins for the overlays (the render page has none). */
  overrides?: Partial<Pick<ShellApi, 'toast' | 'confirm' | 'pickAsset' | 'viewParams'>>
}

/**
 * The viewer's state in the page address (ShellApi.viewParams): reads the query string at call time and writes it back
 * through `write` (a replace navigation, so no history entry). Keys the page itself reads (`owned`) are refused.
 */
export function createViewParams(o: { search: () => string; write: (search: string) => void; owned: readonly string[] }): ViewParams {
  return {
    get: key => new URLSearchParams(o.search()).get(key),
    set(values) {
      for (const k of Object.keys(values)) if (o.owned.includes(k)) throw new Error(`viewParams: "${k}" belongs to the shell and cannot be set by a plugin`)
      const sp = new URLSearchParams(o.search())
      for (const [k, v] of Object.entries(values)) { if (v == null) sp.delete(k); else sp.set(k, v) }
      const next = sp.toString()
      o.write(next ? '?' + next : '')
    }
  }
}

/** The ShellApi value (no React): the shell frame and the render page build theirs from it. */
export function createShellApi(o: ShellApiInput): ShellApi {
  const { lib, info, theme, go } = o
  return {
    library: {
      id: info?.id ?? lib,
      name: info?.name ?? lib,
      isLocal: info?.isLocal ?? false,
      versionStore: info?.versionStore ?? null,
      hasCreators: info?.hasCreators ?? false
    },
    api,
    get actor() { return displayActor() },
    theme,
    get locale() { return getLocale() },
    storage: pluginStorage('shell'),
    toast: o.overrides?.toast ?? toast,
    confirm: o.overrides?.confirm ?? confirm,
    navigate: route => go(routePath(lib, route)),
    pickAsset: o.overrides?.pickAsset ?? (x => pickAsset(x ?? {})),
    fileSource: (asset, versionHash) => createFileSource(lib, asset, versionHash),
    onJob: (handler: (job: JobInfo) => void) => onLibraryEvent((type, data) => { if (type === 'job.updated') handler(data as JobInfo) }),
    onAssetChange: handler => onLibraryEvent((type, data) => { const c = assetChangeOf(type, data); if (c) handler(c) }),
    viewParams: o.overrides?.viewParams ?? null,
    contributions: point => o.registry().contributions?.(point) ?? [],
    webContributions: point => o.registry().webContributions?.(point) ?? [],
    // The shell itself declares no reads: a plugin gets a working one from `bindShellToPlugin`.
    settingsOf: (_lib, pluginId) => Promise.reject(new Error(`shell.settingsOf(${pluginId}): only a plugin that lists it in its manifest reads.settings can read another plugin's settings`)),
    lookdevContributions: () => (o.registry().lookdev ?? []).map(x => ({ plugin: x.plugin, contribution: x.contribution }))
  }
}

/** Build the ShellApi plugins read through `useShell()`. */
export function useShellApiValue(lib: string, info: LibraryInfo | undefined, theme: 'dark' | 'light', go: (path: string) => void, registry?: Pick<PluginRegistry, 'lookdev' | 'contributions' | 'webContributions'>): ShellApi {
  // plugins load after the frame mounts: read them through a ref, so the ShellApi object does not change when they arrive
  const reg = React.useRef(registry)
  reg.current = registry
  return React.useMemo<ShellApi>(() => createShellApi({ lib, info, theme, go, registry: () => reg.current ?? {} }), [lib, info, theme, go])
}
