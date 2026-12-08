import type { ApiClient, AssetDetail, LibraryInfo, PluginInfo } from '@bowerbird/schema'
import { BowerbirdApiError } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { api as shellApiClient } from '../lib/api'
import { createFileSource, loadRegistry, loadWebPlugin, type PluginLoader } from '../plugins/registry'
import { createShellApi } from '../plugins/shell-api'
import { setPluginTexts } from '../plugins/text'

/**
 * The page `bb render` opens in a headless browser (ADR-077): `/render?library=&id=&width=&height=&params=`. It loads
 * the library's web plugins, calls the asset's format view `render(asset, source, options)` — the viewer's own code —
 * and hands the PNG back on `window.__bowerbirdRender`. No shell chrome and no words of its own: the command says
 * what went wrong (from `code`), passing on the plugin's or the server's own sentence (`message`).
 */
export interface RenderQuery { library: string; id: string; width: number; height: number; params: Record<string, unknown> }

export type RenderOutcome =
  | { ok: true; png: string; type: string; bytes: number }
  | { ok: true; pngs: string[]; type: string; bytes: number }
  | {
    ok: false
    /** validation_failed: bad page address; not_found / …: the API's code; unsupported: no format view or no `render`; render_failed: `render` threw or gave no picture. */
    code: string
    message: string
    format?: string
    plugin?: string
    /** Plugins whose web module did not load (the format's own may be among them). */
    failed?: Array<{ id: string; reason: string }>
  }

declare global {
  interface Window { __bowerbirdRender?: Promise<RenderOutcome> }
}

const MAX_EDGE = 8192

/** Read the page address; a wrong one is answered, never guessed. */
export function parseRenderQuery(search: string): RenderQuery | { error: string } {
  const sp = new URLSearchParams(search)
  const library = sp.get('library') ?? ''
  const id = sp.get('id') ?? ''
  const width = Number(sp.get('width'))
  const height = Number(sp.get('height'))
  if (!library || !id) return { error: 'library, id' }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_EDGE || height > MAX_EDGE) return { error: 'width, height' }
  let params: Record<string, unknown> = {}
  const raw = sp.get('params')
  if (raw) {
    try { params = JSON.parse(raw) as Record<string, unknown> } catch { return { error: 'params' } }
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { error: 'params' }
  }
  return { library, id, width, height, params }
}

async function base64Of(blob: Blob): Promise<string> {
  const buf = typeof blob.arrayBuffer === 'function'
    ? await blob.arrayBuffer()
    : await new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result as ArrayBuffer)
      r.onerror = () => reject(r.error)
      r.readAsArrayBuffer(blob)
    })
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export interface RenderDeps {
  api: Pick<ApiClient, 'libraries' | 'plugins' | 'assets'>
  loader: PluginLoader
  /** The file source of the asset (default: over the HTTP API). */
  source?: typeof createFileSource
}

const noShell: Partial<Pick<ShellApi, 'toast' | 'confirm' | 'pickAsset'>> = {
  toast: () => {},
  confirm: async () => false,
  pickAsset: async () => null
}

/** Render one picture; every failure comes back as an outcome, never as a thrown error. */
export async function runRender(q: RenderQuery, deps: RenderDeps = { api: shellApiClient, loader: loadWebPlugin }): Promise<RenderOutcome> {
  let info: LibraryInfo
  let plugins: PluginInfo[]
  let asset: AssetDetail
  try {
    const [i, p, a] = await Promise.all([deps.api.libraries.get(q.library), deps.api.plugins.list(), deps.api.assets.get(q.library, q.id)])
    info = i as LibraryInfo
    plugins = p.plugins
    asset = a
  } catch (e) {
    if (e instanceof BowerbirdApiError) return { ok: false, code: e.code, message: e.message }
    return { ok: false, code: 'internal', message: String((e as Error)?.message ?? e) }
  }
  setPluginTexts(plugins)
  const registry = await loadRegistry(plugins, deps.loader)
  const found = registry.formatView(asset.format)
  const failed = registry.failed?.length ? { failed: registry.failed } : {}
  const plugin = found?.pluginId ?? asset.plugin ?? undefined
  if (!found || !found.view.render) return { ok: false, code: 'unsupported', message: '', format: asset.format, ...(plugin ? { plugin } : {}), ...failed }
  const shell = createShellApi({ lib: q.library, info, theme: 'dark', go: () => {}, registry: () => registry, overrides: noShell })
  const source = (deps.source ?? createFileSource)(q.library, asset)
  const wantSequence = q.params.frames !== undefined && q.params.frames !== null && String(q.params.frames).trim() !== ''
  if (wantSequence) {
    if (!found.view.renderSequence) {
      return { ok: false, code: 'unsupported', message: '', format: asset.format, plugin: found.pluginId, ...failed }
    }
    let blobs: unknown
    try {
      blobs = await found.view.renderSequence(asset, source, { width: q.width, height: q.height, params: q.params, shell })
    } catch (e) {
      const o = (e ?? {}) as { message?: unknown }
      const message = typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : String(e)
      return { ok: false, code: 'render_failed', message, format: asset.format, plugin: found.pluginId }
    }
    if (!Array.isArray(blobs) || blobs.length === 0 || !blobs.every(b => b instanceof Blob && b.size > 0)) {
      return { ok: false, code: 'render_failed', message: '', format: asset.format, plugin: found.pluginId }
    }
    const pngs: string[] = []
    let bytes = 0
    for (const b of blobs as Blob[]) {
      pngs.push(await base64Of(b))
      bytes += b.size
    }
    return { ok: true, pngs, type: (blobs[0] as Blob).type || 'image/png', bytes }
  }
  let blob: unknown
  try {
    blob = await found.view.render(asset, source, { width: q.width, height: q.height, params: q.params, shell })
  } catch (e) {
    const o = (e ?? {}) as { message?: unknown }
    const message = typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : String(e)
    return { ok: false, code: 'render_failed', message, format: asset.format, plugin: found.pluginId }
  }
  if (!(blob instanceof Blob) || blob.size === 0) return { ok: false, code: 'render_failed', message: '', format: asset.format, plugin: found.pluginId }
  return { ok: true, png: await base64Of(blob), type: blob.type || 'image/png', bytes: blob.size }
}

/** Start the render the page address asks for, once, and publish its outcome for the controlling process. */
export function startRenderFromLocation(search: string, deps?: RenderDeps): Promise<RenderOutcome> {
  if (window.__bowerbirdRender) return window.__bowerbirdRender
  const q = parseRenderQuery(search)
  const p: Promise<RenderOutcome> = 'error' in q
    ? Promise.resolve({ ok: false, code: 'validation_failed', message: q.error })
    : runRender(q, deps).catch(e => ({ ok: false as const, code: 'internal', message: String((e as Error)?.message ?? e) }))
  window.__bowerbirdRender = p
  return p
}
