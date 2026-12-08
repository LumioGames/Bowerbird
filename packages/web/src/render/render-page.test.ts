import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail, LibraryInfo, PluginInfo } from '@bowerbird/schema'
import { BowerbirdApiError } from '@bowerbird/schema'
import type { AssetChangeEvent, FormatView, LookdevContribution, RenderOptions } from '@bowerbird/plugin-sdk/web'
import { emitLibraryEvent } from '../lib/events'
import { mergeRegistry, type LoadedWebPlugin } from '../plugins/registry'
import { assetChangeOf, createShellApi } from '../plugins/shell-api'
import { parseRenderQuery, runRender, startRenderFromLocation, type RenderDeps } from './render-page'

const info = (id: string, o: Partial<PluginInfo> = {}): PluginInfo => ({
  id, packageName: id, version: '1.0.0', displayName: id, builtin: false, status: 'enabled', contributes: [], formats: [], hasWeb: true,
  settings: null, missingTools: [], consecutiveFailures: null, update: null, source: 'npm', ...o
})
const asset = (o: Partial<AssetDetail> = {}): AssetDetail => ({
  id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201', name: 'chest.glb', path: 'props/chest.glb', format: 'model', plugin: 'bowerbird.model',
  hash: 'sha256:22', versions: [], relations: { outgoing: [], incoming: [] }, ...o
} as unknown as AssetDetail)
const Viewer = () => null

describe('ShellApi.onAssetChange (ADR-075 §9)', () => {
  it('maps the library event stream to asset changes', () => {
    expect(assetChangeOf('asset.created', { id: 'a', path: 'looks/a.lookdev.json', by: 'user:lin' })).toEqual({ kind: 'created', id: 'a', path: 'looks/a.lookdev.json' })
    expect(assetChangeOf('asset.updated', { id: 'a', fields: ['content'], version: 2 })).toEqual({ kind: 'updated', id: 'a', fields: ['content'] })
    expect(assetChangeOf('asset.removed', { id: 'a', reason: 'trash' })).toEqual({ kind: 'removed', id: 'a' })
    expect(assetChangeOf('asset.thumbnail', { id: 'a', url: null })).toBeNull()
    expect(assetChangeOf('job.updated', { id: 'j' })).toBeNull()
    expect(assetChangeOf('asset.updated', null)).toBeNull()
  })

  it('a subscriber hears asset events only, until it unsubscribes', () => {
    const shell = createShellApi({ lib: 'lib', info: undefined, theme: 'dark', go: () => {}, registry: () => ({}) })
    const heard: AssetChangeEvent[] = []
    const off = shell.onAssetChange(c => heard.push(c))
    emitLibraryEvent('asset.updated', { id: 'look', fields: ['content'] })
    emitLibraryEvent('job.updated', { id: 'j1' })
    emitLibraryEvent('asset.removed', { id: 'tex', reason: 'gone' })
    off()
    emitLibraryEvent('asset.created', { id: 'late', path: 'x.png' })
    expect(heard).toEqual([{ kind: 'updated', id: 'look', fields: ['content'] }, { kind: 'removed', id: 'tex' }])
  })
})

describe('ShellApi.lookdevContributions (ADR-075 §8)', () => {
  it('lists every loaded plugin’s LookDev contribution with its plugin id, in plugin order', () => {
    const toon: LookdevContribution = { shading: { toon: { glsl: 'vec3 toon(vec3 c){return c;}', entry: 'toon', inputs: ['baseColor'], space: 'linear' } } }
    const presets: LookdevContribution = { presets: [{ name: 'day', doc: { bowerbird: 'lookdev', version: 1, name: 'Day' } }] }
    const reg = mergeRegistry([
      { info: info('bowerbird.model'), module: { formats: { model: { Viewer } } } },
      { info: info('studio.toon'), module: { lookdev: toon } },
      { info: info('studio.looks'), module: { lookdev: presets } }
    ])
    let current: { lookdev?: typeof reg.lookdev } = {}
    const shell = createShellApi({ lib: 'lib', info: undefined, theme: 'dark', go: () => {}, registry: () => current })
    expect(shell.lookdevContributions()).toEqual([])
    current = reg // plugins loaded after the ShellApi was made: read when asked
    expect(shell.lookdevContributions()).toEqual([{ plugin: 'studio.toon', contribution: toon }, { plugin: 'studio.looks', contribution: presets }])
  })
})

describe('render page (bb render, ADR-077)', () => {
  afterEach(() => { delete window.__bowerbirdRender })

  const deps = (view: FormatView | null, o: { failLoad?: boolean; assetError?: unknown } = {}): RenderDeps & { calls: RenderOptions[] } => {
    const calls: RenderOptions[] = []
    const lib = { id: 'lib', name: '星落镇', isLocal: true } as LibraryInfo
    return {
      calls,
      api: {
        libraries: { get: async () => lib },
        plugins: { list: async () => ({ plugins: [info('bowerbird.model'), info('studio.looks')] }) },
        assets: { get: async () => { if (o.assetError) throw o.assetError; return asset() } }
      } as unknown as RenderDeps['api'],
      loader: async (p: PluginInfo): Promise<LoadedWebPlugin> => {
        if (p.id === 'bowerbird.model') {
          if (o.failLoad) throw new Error('404 web.js')
          const wrapped = view?.render ? { ...view, render: async (a: AssetDetail, s: Parameters<NonNullable<FormatView['render']>>[1], opts: RenderOptions) => { calls.push(opts); return view.render!(a, s, opts) } } : view
          return { info: p, module: wrapped ? { formats: { model: wrapped } } : {} }
        }
        return { info: p, module: { lookdev: { presets: [{ name: 'day', doc: {} }] } } }
      }
    }
  }

  it('reads the page address; a wrong one is refused', () => {
    expect(parseRenderQuery('?library=lib&id=a&width=640&height=480&params=%7B%22view%22%3A%22front%22%7D')).toEqual({ library: 'lib', id: 'a', width: 640, height: 480, params: { view: 'front' } })
    expect(parseRenderQuery('?library=lib&id=a&width=640&height=480')).toMatchObject({ params: {} })
    expect(parseRenderQuery('?library=lib&width=640&height=480')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=0&height=480')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&params=nope')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&params=%5B1%5D')).toHaveProperty('error')
  })

  it('calls the format view’s render with size, params and the shell, and hands back the PNG as base64', async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], { type: 'image/png' })
    const d = deps({ Viewer, render: async () => png })
    const out = await runRender({ library: 'lib', id: asset().id, width: 320, height: 200, params: { view: 'front' } }, d)
    expect(out).toEqual({ ok: true, png: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2, 3)), type: 'image/png', bytes: 7 })
    expect(d.calls).toHaveLength(1)
    expect(d.calls[0]).toMatchObject({ width: 320, height: 200, params: { view: 'front' } })
    // the shell given to render knows the library and the other plugins' LookDev contributions
    expect(d.calls[0]!.shell!.library.id).toBe('lib')
    expect(d.calls[0]!.shell!.lookdevContributions().map(c => c.plugin)).toEqual(['studio.looks'])
  })

  it('a format without render is unsupported; a plugin that did not load is named', async () => {
    expect(await runRender({ library: 'lib', id: 'a', width: 8, height: 8, params: {} }, deps({ Viewer }))).toMatchObject({ ok: false, code: 'unsupported', format: 'model', plugin: 'bowerbird.model' })
    const out = await runRender({ library: 'lib', id: 'a', width: 8, height: 8, params: {} }, deps({ Viewer, render: async () => new Blob(['x']) }, { failLoad: true }))
    expect(out).toMatchObject({ ok: false, code: 'unsupported', failed: [{ id: 'bowerbird.model', reason: '404 web.js' }] })
  })

  it('what render throws comes back as its message; an API error keeps its code', async () => {
    const thrown = deps({ Viewer, render: async () => { throw new Error('looks/clear.lookdev.json：lights[0].strength 要是数字') } })
    expect(await runRender({ library: 'lib', id: 'a', width: 8, height: 8, params: {} }, thrown)).toEqual({
      ok: false, code: 'render_failed', message: 'looks/clear.lookdev.json：lights[0].strength 要是数字', format: 'model', plugin: 'bowerbird.model'
    })
    const gone = deps({ Viewer }, { assetError: new BowerbirdApiError(404, 'not_found', '没有这个资产') })
    expect(await runRender({ library: 'lib', id: 'a', width: 8, height: 8, params: {} }, gone)).toEqual({ ok: false, code: 'not_found', message: '没有这个资产' })
  })

  it('publishes one outcome on window for the controlling process', async () => {
    const d = deps({ Viewer, render: async () => new Blob(['png'], { type: 'image/png' }) })
    const p = startRenderFromLocation('?library=lib&id=a&width=8&height=8', d)
    expect(window.__bowerbirdRender).toBe(p)
    expect(startRenderFromLocation('?library=lib&id=b&width=8&height=8', d)).toBe(p)
    expect(await p).toMatchObject({ ok: true, bytes: 3 })
    delete window.__bowerbirdRender
    expect(await startRenderFromLocation('?id=a', d)).toMatchObject({ ok: false, code: 'validation_failed' })
    vi.restoreAllMocks()
  })

  it('routes params.frames to renderSequence and returns base64 pngs[]', async () => {
    const a = new Blob([new Uint8Array([1, 2])], { type: 'image/png' })
    const b = new Blob([new Uint8Array([3, 4, 5])], { type: 'image/png' })
    const d = deps({ Viewer, render: async () => a, renderSequence: async () => [a, b] })
    const out = await runRender({ library: 'lib', id: asset().id, width: 64, height: 64, params: { frames: 2, fps: 12 } }, d)
    expect(out).toEqual({
      ok: true,
      pngs: [btoa(String.fromCharCode(1, 2)), btoa(String.fromCharCode(3, 4, 5))],
      type: 'image/png',
      bytes: 5
    })
    const unsupported = deps({ Viewer, render: async () => a })
    expect(await runRender({ library: 'lib', id: asset().id, width: 64, height: 64, params: { frames: 2 } }, unsupported))
      .toMatchObject({ ok: false, code: 'unsupported', format: 'model', plugin: 'bowerbird.model' })
  })
})
