import * as React from 'react'
import type { AssetDetail, PluginInfo } from '@bowerbird/schema'
import { ShellContext, type Contribution, type FileSource, type FormatView, type LookdevContribution, type ShellApi, type UiContributions, type ValidatorView, type WebPlugin } from '@bowerbird/plugin-sdk/web'
import { api, errorText } from '../lib/api'
import { textOf } from './text'

/**
 * Plugin web modules: loaded dynamically from `GET /api/v1/plugins/{id}/web` for every enabled plugin with a web part
 * (plugin-system.md 生命周期 5). Built-in and third-party plugins load the same way; the shell never imports a plugin.
 * Owner: line web-1 (loading, slot registry, ShellApi provider, render worker). web-2 consumes the hooks.
 */
export interface LoadedWebPlugin { info: PluginInfo; module: WebPlugin }

export interface PluginRegistry {
  plugins: LoadedWebPlugin[]
  ready: boolean
  /** Format view for a format id (from whichever enabled plugin provides it). */
  formatView(format: string): { pluginId: string; view: FormatView } | null
  /** How a validator's check results read (from the plugin that declares the validator id). */
  validatorView?(validator: string): { pluginId: string; view: ValidatorView } | null
  /** All UI contributions with their plugin id. */
  ui: { [K in keyof UiContributions]-?: Array<NonNullable<UiContributions[K]>[number] & { pluginId: string }> }
  /** Plugins whose web module failed to load, with why. */
  failed?: Array<{ id: string; reason: string }>
  /** LookDev presets and parts, in plugin order, with the plugin each came from (ADR-075 §8). */
  lookdev?: Array<{ plugin: string; contribution: LookdevContribution }>
  /** Manifest contributions to a plugin-defined point (`<definer>:<point>`), by plugin id; empty unless the definer is enabled and declares it. */
  contributions?(point: string): Contribution[]
  /** The same for the contributions in loaded web modules (`defineWebPlugin({ contributes })`). */
  webContributions?(point: string): Contribution[]
  /** What the plugin with this id declared it reads (`reads.settings`), for the shell it hands that plugin. */
  readsSettings?(pluginId: string): string[]
}

const EMPTY_UI: PluginRegistry['ui'] = { inspectorSections: [], detailTabs: [], toolbarItems: [], sidebarSections: [], pages: [], settingsPages: [] }

export const PluginRegistryContext = React.createContext<PluginRegistry>({
  plugins: [], ready: false, formatView: () => null, validatorView: () => null, ui: EMPTY_UI
})
export function usePluginRegistry(): PluginRegistry { return React.useContext(PluginRegistryContext) }
export function useFormatView(format: string | null | undefined) { const r = usePluginRegistry(); return format ? r.formatView(format) : null }

/** Load one plugin's web module (ES module at a URL). */
export async function loadWebPlugin(info: PluginInfo): Promise<LoadedWebPlugin> {
  const mod = await import(/* @vite-ignore */ api.plugins.webUrl(info.id) + `?v=${encodeURIComponent(info.version ?? '')}`)
  return { info, module: (mod.default ?? mod) as WebPlugin }
}

/**
 * Merge loaded modules into one registry. For a format several plugins can view, the first enabled one in list
 * order wins (the kernel already decided who claims the file; the list comes in the kernel's order).
 * Slot entries keep their plugin id; ids are unique per plugin (`<pluginId>:<id>` when two plugins clash). Slot titles
 * are shown in the shell's language through the plugin's manifest translations (the shell remounts on a language
 * change, so this runs again).
 */
export function mergeRegistry(loaded: readonly LoadedWebPlugin[], ready = true, failed: Array<{ id: string; reason: string }> = [], allInfos: readonly PluginInfo[] = []): PluginRegistry {
  const formats = new Map<string, { pluginId: string; view: FormatView }>()
  const validators = new Map<string, { pluginId: string; view: ValidatorView }>()
  const ui: PluginRegistry['ui'] = { inspectorSections: [], detailTabs: [], toolbarItems: [], sidebarSections: [], pages: [], settingsPages: [] }
  const lookdev: NonNullable<PluginRegistry['lookdev']> = []
  for (const p of loaded) {
    const pid = p.info.id
    if (p.module.lookdev) lookdev.push({ plugin: pid, contribution: p.module.lookdev })
    for (const [fmt, view] of Object.entries(p.module.formats ?? {})) if (!formats.has(fmt)) formats.set(fmt, { pluginId: pid, view })
    for (const [id, view] of Object.entries(p.module.validators ?? {})) if (!validators.has(id)) validators.set(id, { pluginId: pid, view })
    const u = p.module.ui ?? {}
    for (const key of Object.keys(ui) as Array<keyof PluginRegistry['ui']>) {
      const list = (u[key] ?? []) as Array<{ id: string; title?: string }>
      const target = ui[key] as Array<{ id: string; pluginId: string }>
      for (const item of list) {
        const clash = target.some(x => x.id === item.id)
        const title = typeof item.title === 'string' ? { title: textOf(p.info, item.title) } : {}
        target.push({ ...item, ...title, id: clash ? `${pid}:${item.id}` : item.id, pluginId: pid })
      }
    }
  }
  // Plugins whose manifests count: every enabled one, with or without a web part (loaded ones fill in when no list is given).
  const infos = allInfos.length ? allInfos.filter(i => i.status === 'enabled') : loaded.map(l => l.info)
  const byPlugin = (a: { plugin: string }, b: { plugin: string }) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0)
  const defined = (point: string): boolean => {
    const at = point.lastIndexOf(':')
    return at > 0 && infos.some(i => i.id === point.slice(0, at) && !!i.extensionPoints?.some(e => e.id === point.slice(at + 1)))
  }
  const contributions = (point: string): Contribution[] => {
    if (!defined(point)) return []
    return infos.flatMap(i => { const c = i.pluginContributions?.find(x => x.key === point); return c ? [{ plugin: i.id, items: [...c.items] }] : [] }).sort(byPlugin)
  }
  const webContributions = (point: string): Contribution[] => {
    if (!defined(point)) return []
    const enabled = new Set(infos.map(i => i.id))
    return loaded.flatMap(p => { const items = p.module.contributes?.[point]; return Array.isArray(items) && enabled.has(p.info.id) ? [{ plugin: p.info.id, items: [...items] }] : [] }).sort(byPlugin)
  }
  const reads = new Map(infos.map(i => [i.id, i.readsSettings ?? []]))
  return {
    plugins: [...loaded], ready, formatView: f => formats.get(f) ?? null, validatorView: v => validators.get(v) ?? null, ui, failed, lookdev,
    contributions, webContributions, readsSettings: id => reads.get(id) ?? []
  }
}

export type PluginLoader = (info: PluginInfo) => Promise<LoadedWebPlugin>

/** The enabled plugins with a web part (the ones whose modules the shell loads). */
export function webPluginsOf(plugins: readonly PluginInfo[]): PluginInfo[] { return plugins.filter(p => p.status === 'enabled' && p.hasWeb) }

/** Load the enabled plugins' web modules and merge them; a module that fails is listed in `failed`, the rest load. */
export async function loadRegistry(plugins: readonly PluginInfo[], loader: PluginLoader = loadWebPlugin): Promise<PluginRegistry> {
  const wanted = webPluginsOf(plugins)
  const results = await Promise.allSettled(wanted.map(p => loader(p)))
  const ok: LoadedWebPlugin[] = []
  const failed: Array<{ id: string; reason: string }> = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') ok.push(r.value)
    else {
      const id = wanted[i]!.id
      failed.push({ id, get reason() { return errorText(r.reason, id) } })
      console.warn(`[bowerbird] plugin ${id} web module failed to load`, r.reason)
    }
  })
  return mergeRegistry(ok, true, failed, plugins)
}

/** Loads the enabled plugins' web modules once the plugin list is known; failures are isolated per plugin. */
export function PluginRegistryProvider({ plugins, loader = loadWebPlugin, children }: { plugins: PluginInfo[] | undefined; loader?: PluginLoader; children: React.ReactNode }) {
  const [reg, setReg] = React.useState<PluginRegistry>(() => mergeRegistry([], false))
  const key = webPluginsOf(plugins ?? []).map(p => `${p.id}@${p.version ?? ''}`).join(',')
  React.useEffect(() => {
    if (!plugins) return
    let alive = true
    void loadRegistry(plugins, loader).then(r => { if (alive) setReg(r) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return <PluginRegistryContext.Provider value={reg}>{children}</PluginRegistryContext.Provider>
}

/**
 * The current content's address, keyed by its fingerprint: once the content changes (a new version, a restored one) the
 * page asks for the new bytes instead of reusing the image or file it already holds for that address. The server
 * ignores `v`.
 */
function currentFileUrl(lib: string, asset: Pick<AssetDetail, 'id' | 'hash'>): string {
  const url = api.assets.fileUrl(lib, asset.id)
  return asset.hash ? `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(asset.hash)}` : url
}

/** FileSource over the HTTP API (current content or a version), resolving slots through relations (ADR-018). */
export function createFileSource(lib: string, asset: AssetDetail, versionHash?: string | null): FileSource {
  const current = !versionHash || versionHash === asset.hash
  const url = current ? currentFileUrl(lib, asset) : api.assets.versionFileUrl(lib, asset.id, versionHash!)
  const slots = new Set(asset.relations.outgoing.filter(r => r.slot && !r.broken).map(r => r.slot!))
  const get = async (u: string, signal?: AbortSignal) => { const res = await fetch(u, { signal }); if (!res.ok) throw new Error(`${res.status} ${u}`); return res.arrayBuffer() }
  const n = current ? asset.versions.length : asset.versions.findIndex(v => v.hash === versionHash) + 1
  return {
    url,
    version: current ? null : { n, hash: versionHash! },
    fetch: signal => get(url, signal),
    slotUrl: slot => (slots.has(slot) ? api.assets.slotUrl(lib, asset.id, slot) : null),
    fetchSlot: async (slot, signal) => (slots.has(slot) ? get(api.assets.slotUrl(lib, asset.id, slot), signal) : null),
    bundleUrl: inner => api.assets.bundleFileUrl(lib, asset.id, inner)
  }
}

/** The ShellApi handed to plugin components (ShellContext provider is mounted by ShellLayout). */
export type { ShellApi }

/** Per-plugin storage in this browser (`bowerbird.plugin.<id>.<key>`). */
export function pluginStorage(pluginId: string): ShellApi['storage'] {
  const k = (key: string) => `bowerbird.plugin.${pluginId}.${key}`
  return {
    get<T>(key: string): T | undefined { try { const v = localStorage.getItem(k(key)); return v == null ? undefined : (JSON.parse(v) as T) } catch { return undefined } },
    set(key: string, value: unknown) { try { localStorage.setItem(k(key), JSON.stringify(value)) } catch { /* private mode */ } }
  }
}

/** A copy frozen all the way down: no row of a list or field of an object in it can be changed, and `v` stays as it was. */
function frozenCopy<T>(v: T): T {
  const freeze = (x: unknown): unknown => {
    if (typeof x === 'object' && x !== null) {
      for (const k of Object.keys(x)) freeze((x as Record<string, unknown>)[k])
      Object.freeze(x)
    }
    return x
  }
  return freeze(structuredClone(v)) as T
}

/**
 * Library-scope values of a plugin's settings as `shell.settingsOf` returns them: stored values over the schema's
 * defaults, only keys the schema declares with `scope: 'library'`, frozen all the way down (a copy: the values given
 * stay as they are).
 */
export function effectiveLibrarySettings(values: Record<string, unknown>, schema: Record<string, unknown> | null): Readonly<Record<string, unknown>> {
  const props = ((schema?.properties ?? {}) as Record<string, { scope?: string; default?: unknown }>)
  const out: Record<string, unknown> = {}
  for (const [key, p] of Object.entries(props)) {
    if (p?.scope !== 'library') continue
    const v = values[key] !== undefined ? values[key] : p.default
    if (v !== undefined) out[key] = v
  }
  return frozenCopy(out)
}

/** The shell as one plugin sees it: its own storage namespace, and `settingsOf` limited to what its manifest `reads.settings` lists. */
export function bindShellToPlugin(base: ShellApi, pluginId: string, reads: readonly string[]): ShellApi {
  return {
    ...base,
    storage: pluginStorage(pluginId),
    settingsOf: async (lib, otherId) => {
      if (!reads.includes(otherId)) throw new Error(`plugin ${pluginId} did not declare reads.settings for ${otherId}`)
      const r = await base.api.plugins.librarySettings(lib, otherId)
      return effectiveLibrarySettings(r.values, r.schema)
    }
  }
}

/** Error boundary around one plugin's component: a crash shows the reason, the shell keeps working. */
export class PluginErrorBoundary extends React.Component<{ pluginId: string; fallback?: (error: Error) => React.ReactNode; children: React.ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  override componentDidCatch(error: Error) { console.error(`[bowerbird] plugin ${this.props.pluginId} crashed`, error) }
  override render() {
    if (this.state.error) {
      return this.props.fallback?.(this.state.error) ?? (
        <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[12px] leading-4 text-ink-1">
          <b className="font-mono">{this.props.pluginId}</b> · {errorText(this.state.error, this.props.pluginId)}
        </div>
      )
    }
    return this.props.children
  }
}

/**
 * Render a plugin component inside its own ShellContext (storage namespaced to the plugin) and error boundary.
 * web-2 uses it for detail tabs and viewers; the shell for inspector sections, tool bar items, side bar sections,
 * pages and settings pages.
 */
export function PluginSlot<P extends object>({ pluginId, component: C, props, fallback }: { pluginId: string; component: React.ComponentType<P>; props: P; fallback?: (error: Error) => React.ReactNode }) {
  const base = React.useContext(ShellContext)
  const registry = usePluginRegistry()
  const reads = registry.readsSettings?.(pluginId)
  const readsKey = (reads ?? []).join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = React.useMemo(() => (base ? bindShellToPlugin(base, pluginId, reads ?? []) : null), [base, pluginId, readsKey])
  return (
    <PluginErrorBoundary pluginId={pluginId} fallback={fallback}>
      <ShellContext.Provider value={value}>
        <C {...props} />
      </ShellContext.Provider>
    </PluginErrorBoundary>
  )
}
