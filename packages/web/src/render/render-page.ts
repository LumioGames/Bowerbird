import type { ApiClient, AssetDetail, LibraryInfo, PluginInfo } from '@bowerbird/schema'
import { BowerbirdApiError } from '@bowerbird/schema'
import type { BuildOptions, RenderFrameInfo, RenderOptions, RenderSink, RenderSummary, ShellApi } from '@bowerbird/plugin-sdk/web'
import { api as shellApiClient } from '../lib/api'
import { createFileSource, loadRegistry, loadWebPlugin, type PluginLoader, type PluginRegistry } from '../plugins/registry'
import { createShellApi } from '../plugins/shell-api'
import { setPluginTexts } from '../plugins/text'

/**
 * The page `bb render` opens in a headless browser (ADR-077): `/render?library=&id=&width=&height=&sized=&params=`. It
 * loads the library's web plugins and runs the asset's format view — the viewer's own code — once for the whole
 * request: `renderStream` when the view has it, else `render` (one picture) or `renderSequence` (a sequence), whose
 * pictures the page hands over itself. Each frame goes to the controlling process as soon as it is drawn, through
 * `window.__bowerbirdFrame` (Playwright `exposeBinding`): `plan`, then every `frame`, then `done`; each call returns
 * once the controller has stored it, so the next frame waits. The outcome is on `window.__bowerbirdRender`. No shell
 * chrome and no words of its own: the command says what went wrong (from `code`), passing on the plugin's or the
 * server's own sentence (`message`).
 *
 * `mode=build` (`bb build`, ADR-123): the format view's `build` instead of drawing; each file it made goes through
 * `__bowerbirdFrame` as a `file` message, then `done` with its summary. The page writes nothing: the command does.
 */
export interface RenderQuery {
  library: string
  id: string
  width: number
  height: number
  /** `sized=1`: the caller gave the size (`--size`); `sized=0`: its default, the plugin may use the asset's own. */
  sized: boolean
  params: Record<string, unknown>
  /** `mode=build`: run the format view's `build` (`bb build`, ADR-123); absent: draw. */
  mode?: 'build'
}

/** One message to the controlling process; frames carry the PNG as base64 and their 0-based index. */
export type FrameMessage =
  | { kind: 'plan'; frames: number; width: number; height: number; fps: number | null }
  | { kind: 'frame'; index: number; png: string; info: RenderFrameInfo }
  /** `mode=build`: one file the build made, in order (0-based `index`); `data` is its content as base64. */
  | { kind: 'file'; index: number; name: string; role?: string; data: string }
  | { kind: 'done'; summary: RenderSummary | null }

export type RenderOutcome =
  /** Every frame went through `__bowerbirdFrame`. */
  | { ok: true; streamed: true }
  /** No frame channel (an older controller): the pictures in one answer. */
  | { ok: true; png: string; type: string; bytes: number }
  | { ok: true; pngs: string[]; type: string; bytes: number }
  | {
    ok: false
    /**
     * validation_failed: bad page address; not_found / …: the API's code; unsupported: no format view or no way to
     * render (or build) this request; render_failed: the plugin threw or gave no picture; build_failed: the plugin's
     * build threw, gave no file, or gave a `name` that is not a bare file name.
     */
    code: string
    message: string
    format?: string
    plugin?: string
    /** build_failed: the output name that is not a bare file name (empty, or with `/`, `\` or `..`). */
    name?: string
    /** Plugins whose web module did not load (the format's own may be among them). */
    failed?: Array<{ id: string; reason: string }>
  }

declare global {
  interface Window {
    __bowerbirdRender?: Promise<RenderOutcome>
    /** Exposed by the controlling process before the page loads; resolves once it has handled the message. */
    __bowerbirdFrame?: (msg: FrameMessage) => Promise<void>
  }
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
  const sizedRaw = sp.get('sized')
  if (sizedRaw !== null && sizedRaw !== '0' && sizedRaw !== '1') return { error: 'sized' }
  const mode = sp.get('mode')
  if (mode !== null && mode !== 'build') return { error: 'mode' }
  let params: Record<string, unknown> = {}
  const raw = sp.get('params')
  if (raw) {
    try { params = JSON.parse(raw) as Record<string, unknown> } catch { return { error: 'params' } }
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { error: 'params' }
  }
  return { library, id, width, height, sized: sizedRaw !== '0', ...(mode ? { mode } : {}), params }
}

/** A sequence is asked for when any of `frames`, `range`, `shot` has a value; what the value means is the plugin's. */
export function isSequenceRequest(params: Record<string, unknown>): boolean {
  return ['frames', 'range', 'shot'].some(k => params[k] !== undefined && params[k] !== null && String(params[k]).trim() !== '')
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  const buf = typeof blob.arrayBuffer === 'function'
    ? await blob.arrayBuffer()
    : await new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result as ArrayBuffer)
      r.onerror = () => reject(r.error)
      r.readAsArrayBuffer(blob)
    })
  return new Uint8Array(buf)
}

function base64Of(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Width and height from a PNG's header, or null when the bytes are not a PNG. */
function pngSize(b: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (b.length < 24 || sig.some((x, i) => b[i] !== x)) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  return { width: dv.getUint32(16), height: dv.getUint32(20) }
}

const numberParam = (v: unknown): number | null => {
  if (v === undefined || v === null || String(v).trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export interface RenderDeps {
  api: Pick<ApiClient, 'libraries' | 'plugins' | 'assets'>
  loader: PluginLoader
  /** The file source of the asset (default: over the HTTP API). */
  source?: typeof createFileSource
  /** Where the frames go (default: `window.__bowerbirdFrame`, when the controller exposed it). */
  send?: (msg: FrameMessage) => Promise<void>
}

const noShell: Partial<Pick<ShellApi, 'toast' | 'confirm' | 'pickAsset'>> = {
  toast: () => {},
  confirm: async () => false,
  pickAsset: async () => null
}

/** A frame that is no picture: the command says the plugin gave none (the page has no words of its own). */
class NoPicture extends Error {}

type Failure = Extract<RenderOutcome, { ok: false }>
interface Loaded { info: LibraryInfo; asset: AssetDetail; registry: PluginRegistry }

/** The library, the asset and the web plugins of the library, loaded; an API error is the outcome. */
async function load(q: RenderQuery, deps: RenderDeps): Promise<Loaded | Failure> {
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
  return { info, asset, registry }
}

/** What the plugin threw, as its own sentence. */
function thrownMessage(e: unknown): string {
  const o = (e ?? {}) as { message?: unknown }
  return typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : String(e)
}

/**
 * Render what the page address asks for, frame by frame to `deps.send` (default: `window.__bowerbirdFrame`); every
 * failure comes back as an outcome, never as a thrown error. `mode=build` builds instead (`runBuild`).
 */
export async function runRender(q: RenderQuery, deps: RenderDeps = { api: shellApiClient, loader: loadWebPlugin }): Promise<RenderOutcome> {
  const loaded = await load(q, deps)
  if ('ok' in loaded) return loaded
  if (q.mode === 'build') return runBuild(q, deps, loaded)
  const { info, asset, registry } = loaded
  const found = registry.formatView(asset.format)
  const failed = registry.failed?.length ? { failed: registry.failed } : {}
  const plugin = found?.pluginId ?? asset.plugin ?? undefined
  const sequence = isSequenceRequest(q.params)
  const view = found?.view
  if (!found || !view || !(view.renderStream ?? (sequence ? view.renderSequence : view.render))) {
    return { ok: false, code: 'unsupported', message: '', format: asset.format, ...(plugin ? { plugin } : {}), ...failed }
  }
  const shell = createShellApi({ lib: q.library, info, theme: 'dark', go: () => {}, registry: () => registry, overrides: noShell })
  const source = (deps.source ?? createFileSource)(q.library, asset)
  const options: RenderOptions = { width: q.width, height: q.height, params: q.params, shell, sizeGiven: q.sized }

  // without a frame channel (an older controller) the frames are kept and answered together
  const channel = deps.send ?? window.__bowerbirdFrame
  const kept: string[] = []
  let bytes = 0
  let type = ''
  const send = channel ?? (async (m: FrameMessage) => { if (m.kind === 'frame') kept.push(m.png) })
  let index = 0
  const sendFrame = async (blob: unknown, info: RenderFrameInfo, data?: Uint8Array) => {
    if (!(blob instanceof Blob) || blob.size === 0) throw new NoPicture()
    const b = data ?? await bytesOf(blob)
    bytes += blob.size
    type ||= blob.type
    await send({ kind: 'frame', index: index++, png: base64Of(b), info })
  }

  let summary: RenderSummary | null = null
  try {
    if (view.renderStream) {
      const sink: RenderSink = {
        plan: async p => send({ kind: 'plan', frames: p.frames, width: p.width, height: p.height, fps: p.fps }),
        frame: async (png, frameInfo) => sendFrame(png, frameInfo)
      }
      summary = (await view.renderStream(asset, source, options, sink)) ?? null
    } else {
      // an older plugin draws everything first; the page plans from its pictures and hands them over one by one
      const got: unknown = sequence ? await view.renderSequence!(asset, source, options) : [await view.render!(asset, source, options)]
      if (!Array.isArray(got) || got.length === 0 || !got.every(b => b instanceof Blob && b.size > 0)) throw new NoPicture()
      const blobs = got as Blob[]
      const first = await bytesOf(blobs[0]!)
      const size = pngSize(first) ?? { width: q.width, height: q.height }
      const fpsGiven = numberParam(q.params.fps)
      const fps = sequence ? (fpsGiven !== null && fpsGiven > 0 ? fpsGiven : 12) : null
      const start = numberParam(q.params.time) ?? 0
      await send({ kind: 'plan', frames: blobs.length, ...size, fps })
      for (const [i, b] of blobs.entries()) await sendFrame(b, { time: start + (fps ? i / fps : 0) }, i === 0 ? first : undefined)
    }
    await send({ kind: 'done', summary })
  } catch (e) {
    if (e instanceof NoPicture) return { ok: false, code: 'render_failed', message: '', format: asset.format, plugin: found.pluginId }
    return { ok: false, code: 'render_failed', message: thrownMessage(e), format: asset.format, plugin: found.pluginId }
  }
  if (channel) return { ok: true, streamed: true }
  if (!kept.length) return { ok: false, code: 'render_failed', message: '', format: asset.format, plugin: found.pluginId }
  return sequence ? { ok: true, pngs: kept, type: type || 'image/png', bytes } : { ok: true, png: kept[0]!, type: type || 'image/png', bytes }
}

/** A name the command can write next to the asset: a file name only, never another folder. */
const isBareName = (name: unknown): name is string => typeof name === 'string' && name !== '' && !/[\\/]/.test(name) && !name.includes('..')

/**
 * `mode=build`: the format view's `build`, its files one by one to `deps.send` (default: `window.__bowerbirdFrame`),
 * then `done` with its summary. Every name is checked before the first file goes: a wrong one sends nothing.
 */
async function runBuild(q: RenderQuery, deps: RenderDeps, { info, asset, registry }: Loaded): Promise<RenderOutcome> {
  const found = registry.formatView(asset.format)
  const failed = registry.failed?.length ? { failed: registry.failed } : {}
  const plugin = found?.pluginId ?? asset.plugin ?? undefined
  const view = found?.view
  if (!found || !view?.build) return { ok: false, code: 'unsupported', message: '', format: asset.format, ...(plugin ? { plugin } : {}), ...failed }
  const said = { format: asset.format, plugin: found.pluginId }
  // the files go only through the channel: without one (an older controller) there is nowhere to hand them
  const send = deps.send ?? window.__bowerbirdFrame
  if (!send) return { ok: false, code: 'build_failed', message: '', ...said }
  const shell = createShellApi({ lib: q.library, info, theme: 'dark', go: () => {}, registry: () => registry, overrides: noShell })
  const source = (deps.source ?? createFileSource)(q.library, asset)
  const options: BuildOptions = { params: q.params, shell }
  try {
    const got = await view.build(asset, source, options)
    const outputs: unknown = got?.outputs
    if (!Array.isArray(outputs) || outputs.length === 0) return { ok: false, code: 'build_failed', message: '', ...said }
    for (const o of outputs as Array<{ name?: unknown; data?: unknown }>) {
      if (!isBareName(o?.name)) return { ok: false, code: 'build_failed', message: '', name: String(o?.name ?? ''), ...said }
      if (!(o.data instanceof Blob)) return { ok: false, code: 'build_failed', message: '', ...said }
    }
    for (const [index, o] of (outputs as Array<{ name: string; data: Blob; role?: unknown }>).entries()) {
      const role = typeof o.role === 'string' && o.role ? { role: o.role } : {}
      await send({ kind: 'file', index, name: o.name, ...role, data: base64Of(await bytesOf(o.data)) })
    }
    await send({ kind: 'done', summary: got.summary ?? null })
  } catch (e) {
    return { ok: false, code: 'build_failed', message: thrownMessage(e), ...said }
  }
  return { ok: true, streamed: true }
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
