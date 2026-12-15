import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail, LibraryInfo, PluginInfo } from '@bowerbird/schema'
import { BowerbirdApiError } from '@bowerbird/schema'
import type { AssetChangeEvent, BuildOptions, BuildResult, FormatView, LookdevContribution, RenderOptions, RenderSink } from '@bowerbird/plugin-sdk/web'
import { emitLibraryEvent } from '../lib/events'
import { mergeRegistry, type LoadedWebPlugin } from '../plugins/registry'
import { assetChangeOf, createShellApi } from '../plugins/shell-api'
import { parseRenderQuery, runRender, startRenderFromLocation, type FrameMessage, type RenderDeps, type RenderQuery } from './render-page'

const info = (id: string, o: Partial<PluginInfo> = {}): PluginInfo => ({
  id, packageName: id, version: '1.0.0', displayName: id, builtin: false, status: 'enabled', contributes: [], formats: [], hasWeb: true,
  settings: null, missingTools: [], consecutiveFailures: null, update: null, source: 'npm', ...o
})
const asset = (o: Partial<AssetDetail> = {}): AssetDetail => ({
  id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201', name: 'chest.glb', path: 'props/chest.glb', format: 'model', plugin: 'bowerbird.model',
  hash: 'sha256:22', versions: [], relations: { outgoing: [], incoming: [] }, ...o
} as unknown as AssetDetail)
const Viewer = () => null
/** A 2×1 PNG (its header is what the page reads for the size of a plugin's picture). */
const ONE_PX = Uint8Array.from('89504e470d0a1a0a0000000d49484452000000020000000108060000007b40e8dd0000000d49444154789c6360000002000001e221bc330000000049454e44ae426082'.match(/../g)!.map(h => parseInt(h, 16)))
const b64 = (bytes: ArrayLike<number>) => btoa(String.fromCharCode(...Array.from(bytes)))
const q = (o: Partial<RenderQuery> = {}): RenderQuery => ({ library: 'lib', id: asset().id, width: 8, height: 8, sized: true, params: {}, ...o })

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
  afterEach(() => { delete window.__bowerbirdRender; delete window.__bowerbirdFrame })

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
          type Src = Parameters<NonNullable<FormatView['render']>>[1]
          const wrapped = view && {
            ...view,
            ...(view.render ? { render: async (a: AssetDetail, s: Src, opts: RenderOptions) => { calls.push(opts); return view.render!(a, s, opts) } } : {}),
            ...(view.renderSequence ? { renderSequence: async (a: AssetDetail, s: Src, opts: RenderOptions) => { calls.push(opts); return view.renderSequence!(a, s, opts) } } : {}),
            ...(view.renderStream ? { renderStream: async (a: AssetDetail, s: Src, opts: RenderOptions, sink: RenderSink) => { calls.push(opts); return view.renderStream!(a, s, opts, sink) } } : {})
          }
          return { info: p, module: wrapped ? { formats: { model: wrapped } } : {} }
        }
        return { info: p, module: { lookdev: { presets: [{ name: 'day', doc: {} }] } } }
      }
    }
  }

  it('reads the page address; a wrong one is refused', () => {
    expect(parseRenderQuery('?library=lib&id=a&width=640&height=480&params=%7B%22view%22%3A%22front%22%7D')).toEqual({ library: 'lib', id: 'a', width: 640, height: 480, sized: true, params: { view: 'front' } })
    expect(parseRenderQuery('?library=lib&id=a&width=640&height=480')).toMatchObject({ params: {} })
    expect(parseRenderQuery('?library=lib&width=640&height=480')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=0&height=480')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&params=nope')).toHaveProperty('error')
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&params=%5B1%5D')).toHaveProperty('error')
  })

  it('sized=0|1 says whether the size was given (--size); without it the size in the address counts as given', () => {
    expect(parseRenderQuery('?library=lib&id=a&width=1024&height=1024&sized=0')).toMatchObject({ width: 1024, height: 1024, sized: false })
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&sized=1')).toMatchObject({ sized: true })
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64')).toMatchObject({ sized: true })
    expect(parseRenderQuery('?library=lib&id=a&width=64&height=64&sized=yes')).toEqual({ error: 'sized' })
  })

  it('calls the format view’s render with size, params and the shell, and hands back the PNG as base64', async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], { type: 'image/png' })
    const d = deps({ Viewer, render: async () => png })
    const out = await runRender(q({ width: 320, height: 200, params: { view: 'front' } }), d)
    expect(out).toEqual({ ok: true, png: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2, 3)), type: 'image/png', bytes: 7 })
    expect(d.calls).toHaveLength(1)
    expect(d.calls[0]).toMatchObject({ width: 320, height: 200, params: { view: 'front' } })
    // the shell given to render knows the library and the other plugins' LookDev contributions
    expect(d.calls[0]!.shell!.library.id).toBe('lib')
    expect(d.calls[0]!.shell!.lookdevContributions().map(c => c.plugin)).toEqual(['studio.looks'])
  })

  it('a format without render is unsupported; a plugin that did not load is named', async () => {
    expect(await runRender(q(), deps({ Viewer }))).toMatchObject({ ok: false, code: 'unsupported', format: 'model', plugin: 'bowerbird.model' })
    const out = await runRender(q(), deps({ Viewer, render: async () => new Blob(['x']) }, { failLoad: true }))
    expect(out).toMatchObject({ ok: false, code: 'unsupported', failed: [{ id: 'bowerbird.model', reason: '404 web.js' }] })
  })

  it('what render throws comes back as its message; an API error keeps its code', async () => {
    const thrown = deps({ Viewer, render: async () => { throw new Error('looks/project.lookdev.json：lights[0].strength 要是数字') } })
    expect(await runRender(q(), thrown)).toEqual({
      ok: false, code: 'render_failed', message: 'looks/project.lookdev.json：lights[0].strength 要是数字', format: 'model', plugin: 'bowerbird.model'
    })
    const gone = deps({ Viewer }, { assetError: new BowerbirdApiError(404, 'not_found', '没有这个资产') })
    expect(await runRender(q(), gone)).toEqual({ ok: false, code: 'not_found', message: '没有这个资产' })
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
    const out = await runRender(q({ width: 64, height: 64, params: { frames: 2, fps: 12 } }), d)
    expect(out).toEqual({
      ok: true,
      pngs: [btoa(String.fromCharCode(1, 2)), btoa(String.fromCharCode(3, 4, 5))],
      type: 'image/png',
      bytes: 5
    })
    const unsupported = deps({ Viewer, render: async () => a })
    expect(await runRender(q({ width: 64, height: 64, params: { frames: 2 } }), unsupported))
      .toMatchObject({ ok: false, code: 'unsupported', format: 'model', plugin: 'bowerbird.model' })
  })

  /** The controlling process's side of `__bowerbirdFrame`: records each message, and takes a moment to store a frame. */
  const controller = (log: string[] = []) => {
    const msgs: FrameMessage[] = []
    const send = async (m: FrameMessage) => {
      msgs.push(m)
      log.push(m.kind === 'frame' ? `got ${m.index}` : `got ${m.kind}`)
      if (m.kind === 'frame') { await new Promise(r => setTimeout(r, 2)); log.push(`stored ${m.index}`) }
    }
    return { msgs, send, log }
  }

  it('streams through renderStream: the plan, each frame as base64 with its index once the last one is stored, then done with the summary', async () => {
    const c = controller()
    const view: FormatView = {
      Viewer,
      renderStream: async (_a, _s, _o, sink) => {
        await sink.plan({ frames: 2, width: 2, height: 1, fps: 24 })
        await sink.frame(new Blob([ONE_PX], { type: 'image/png' }), { time: 0, shot: '开场', camera: 'wide' })
        c.log.push('drawing 1')
        await sink.frame(new Blob([new Uint8Array([3, 4])], { type: 'image/png' }), { time: 1 / 24 })
        return { lines: ['场景 shore：2 帧'], data: { shots: 1 }, warnings: ['镜头 far 没有用上'] }
      }
    }
    const d = deps(view)
    const out = await runRender(q({ width: 1024, height: 1024, sized: false, params: { range: 'all' } }), { ...d, send: c.send })
    expect(out).toEqual({ ok: true, streamed: true })
    expect(c.msgs).toEqual([
      { kind: 'plan', frames: 2, width: 2, height: 1, fps: 24 },
      { kind: 'frame', index: 0, png: b64(ONE_PX), info: { time: 0, shot: '开场', camera: 'wide' } },
      { kind: 'frame', index: 1, png: b64([3, 4]), info: { time: 1 / 24 } },
      { kind: 'done', summary: { lines: ['场景 shore：2 帧'], data: { shots: 1 }, warnings: ['镜头 far 没有用上'] } }
    ])
    // the next frame is drawn only after the controller stored the previous one
    expect(c.log).toEqual(['got plan', 'got 0', 'stored 0', 'drawing 1', 'got 1', 'stored 1', 'got done'])
    // params pass through untouched; whether --size was given reaches the plugin
    expect(d.calls[0]).toMatchObject({ width: 1024, height: 1024, sizeGiven: false, params: { range: 'all' } })
    expect(d.calls[0]!.shell!.library.id).toBe('lib')
  })

  it('a plugin without renderStream: the page plans and hands over the frames of render / renderSequence itself', async () => {
    const single = controller()
    const d = deps({ Viewer, render: async () => new Blob([ONE_PX], { type: 'image/png' }) })
    expect(await runRender(q({ params: { view: 'front', time: 1.5 } }), { ...d, send: single.send })).toEqual({ ok: true, streamed: true })
    expect(single.msgs).toEqual([
      { kind: 'plan', frames: 1, width: 2, height: 1, fps: null },
      { kind: 'frame', index: 0, png: b64(ONE_PX), info: { time: 1.5 } },
      { kind: 'done', summary: null }
    ])
    expect(d.calls[0]).toMatchObject({ sizeGiven: true })

    const seq = controller()
    const a = new Blob([ONE_PX], { type: 'image/png' })
    const s = deps({ Viewer, render: async () => a, renderSequence: async () => [a, a, a] })
    expect(await runRender(q({ params: { frames: 3, fps: 6, time: 1 } }), { ...s, send: seq.send })).toEqual({ ok: true, streamed: true })
    expect(seq.msgs[0]).toEqual({ kind: 'plan', frames: 3, width: 2, height: 1, fps: 6 })
    expect(seq.msgs.filter(m => m.kind === 'frame').map(m => m.kind === 'frame' && [m.index, m.info.time])).toEqual([[0, 1], [1, 1 + 1 / 6], [2, 1 + 2 / 6]])
    expect(seq.msgs.at(-1)).toEqual({ kind: 'done', summary: null })
    // fps defaults to 12, as the plugins' renderSequence does
    const twelve = controller()
    await runRender(q({ params: { frames: 2 } }), { ...s, send: twelve.send })
    expect(twelve.msgs[0]).toMatchObject({ fps: 12 })
  })

  it('frames, range or shot ask for a sequence; without renderStream that needs renderSequence. Empty values ask for nothing', async () => {
    const render = async () => new Blob([ONE_PX], { type: 'image/png' })
    for (const params of [{ range: 'all' }, { shot: ['开场'] }, { frames: 2 }]) {
      expect(await runRender(q({ params }), deps({ Viewer, render }))).toMatchObject({ ok: false, code: 'unsupported', format: 'model', plugin: 'bowerbird.model' })
    }
    const c = controller()
    expect(await runRender(q({ params: { frames: '', range: null, shot: [] } }), { ...deps({ Viewer, render }), send: c.send })).toEqual({ ok: true, streamed: true })
    expect(c.msgs[0]).toMatchObject({ kind: 'plan', frames: 1 })
    // a format with renderStream only also renders a single picture
    const only = controller()
    const stream: FormatView['renderStream'] = async (_a, _s, _o, sink) => { await sink.plan({ frames: 1, width: 2, height: 1, fps: null }); await sink.frame(new Blob([ONE_PX]), { time: 0 }); return { lines: [], data: {}, warnings: [] } }
    expect(await runRender(q(), { ...deps({ Viewer, renderStream: stream }), send: only.send })).toEqual({ ok: true, streamed: true })
  })

  it('what renderStream throws, mid-way too, comes back as its message; a frame that is no picture is render_failed without words', async () => {
    const c = controller()
    const thrown: FormatView['renderStream'] = async (_a, _s, _o, sink) => {
      await sink.plan({ frames: 3, width: 2, height: 1, fps: 12 })
      await sink.frame(new Blob([ONE_PX]), { time: 0 })
      throw new Error('stage/route.scene.json：members[2].asset 找不到')
    }
    expect(await runRender(q({ params: { range: 'all' } }), { ...deps({ Viewer, renderStream: thrown }), send: c.send })).toEqual({
      ok: false, code: 'render_failed', message: 'stage/route.scene.json：members[2].asset 找不到', format: 'model', plugin: 'bowerbird.model'
    })
    expect(c.msgs.map(m => m.kind)).toEqual(['plan', 'frame'])
    const empty: FormatView['renderStream'] = async (_a, _s, _o, sink) => {
      await sink.plan({ frames: 1, width: 2, height: 1, fps: null })
      await sink.frame(new Blob([]), { time: 0 })
      return { lines: [], data: {}, warnings: [] }
    }
    expect(await runRender(q(), { ...deps({ Viewer, renderStream: empty }), send: controller().send })).toEqual({ ok: false, code: 'render_failed', message: '', format: 'model', plugin: 'bowerbird.model' })
  })

  it('a renderStream plugin still answers a controller without the frame channel in one outcome', async () => {
    const stream: FormatView['renderStream'] = async (_a, _s, o, sink) => {
      const n = o.params.frames ? 2 : 1
      await sink.plan({ frames: n, width: 2, height: 1, fps: n > 1 ? 12 : null })
      for (let i = 0; i < n; i++) await sink.frame(new Blob([ONE_PX], { type: 'image/png' }), { time: i / 12 })
      return { lines: [], data: {}, warnings: [] }
    }
    expect(await runRender(q(), deps({ Viewer, renderStream: stream }))).toEqual({ ok: true, png: b64(ONE_PX), type: 'image/png', bytes: ONE_PX.length })
    expect(await runRender(q({ params: { frames: 2 } }), deps({ Viewer, renderStream: stream }))).toEqual({ ok: true, pngs: [b64(ONE_PX), b64(ONE_PX)], type: 'image/png', bytes: 2 * ONE_PX.length })
  })

  it('the page streams through window.__bowerbirdFrame when the controller exposed it, and says so in its outcome', async () => {
    const c = controller()
    window.__bowerbirdFrame = c.send
    const p = startRenderFromLocation('?library=lib&id=a&width=8&height=8&sized=0', deps({ Viewer, render: async () => new Blob([ONE_PX], { type: 'image/png' }) }))
    expect(await p).toEqual({ ok: true, streamed: true })
    expect(c.msgs.map(m => m.kind)).toEqual(['plan', 'frame', 'done'])
  })

  describe('mode=build (bb build, ADR-123)', () => {
    const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])
    const SUMMARY = { lines: ['模型 stool：3 个部件'], data: { parts: 3 }, warnings: ['材质 wood 只给了名字'] }
    /** A format view whose build hands back `outputs` (or throws), recording what it was asked with. */
    const builder = (outputs: () => unknown, o: { render?: boolean } = {}) => {
      const asked: BuildOptions[] = []
      const view: FormatView = {
        Viewer,
        ...(o.render ? { render: async () => new Blob([ONE_PX], { type: 'image/png' }) } : {}),
        build: async (_a, _s, opts) => { asked.push(opts); return { outputs: outputs(), summary: SUMMARY } as BuildResult }
      }
      return { view, asked }
    }

    it('reads mode=build from the page address; another mode is refused; without it the query is as before', () => {
      expect(parseRenderQuery('?library=lib&id=a&width=1024&height=1024&sized=0&mode=build&params=%7B%22p.legs%22%3A4%7D'))
        .toEqual({ library: 'lib', id: 'a', width: 1024, height: 1024, sized: false, mode: 'build', params: { 'p.legs': 4 } })
      expect(parseRenderQuery('?library=lib&id=a&width=8&height=8&mode=bake')).toEqual({ error: 'mode' })
      expect(parseRenderQuery('?library=lib&id=a&width=8&height=8')).not.toHaveProperty('mode')
    })

    it('calls the format view’s build with the params and the shell, sends each file with its index, name, role and base64 data, then done with the summary', async () => {
      const c = controller()
      const b = builder(() => [
        { name: 'stool.glb', data: new Blob([GLB], { type: 'model/gltf-binary' }), role: 'model-source' },
        { name: 'stool.parts.json', data: new Blob(['{}'], { type: 'application/json' }) }
      ])
      const out = await runRender(q({ mode: 'build', params: { 'p.legs': 4 } }), { ...deps(b.view), send: c.send })
      expect(out).toEqual({ ok: true, streamed: true })
      expect(c.msgs).toEqual([
        { kind: 'file', index: 0, name: 'stool.glb', role: 'model-source', data: b64(GLB) },
        { kind: 'file', index: 1, name: 'stool.parts.json', data: btoa('{}') },
        { kind: 'done', summary: SUMMARY }
      ])
      expect(b.asked).toHaveLength(1)
      expect(b.asked[0]!.params).toEqual({ 'p.legs': 4 })
      expect(b.asked[0]!.shell!.library.id).toBe('lib')
    })

    it('a format without build is unsupported, even when it renders; a plugin that did not load is named', async () => {
      const renders = deps({ Viewer, render: async () => new Blob([ONE_PX], { type: 'image/png' }) })
      expect(await runRender(q({ mode: 'build' }), { ...renders, send: controller().send })).toEqual({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model' })
      expect(renders.calls).toEqual([])
      const out = await runRender(q({ mode: 'build' }), { ...deps(builder(() => []).view, { failLoad: true }), send: controller().send })
      expect(out).toMatchObject({ ok: false, code: 'unsupported', failed: [{ id: 'bowerbird.model', reason: '404 web.js' }] })
    })

    it('a name with /, \\ or .., or an empty one, is build_failed naming it; nothing is sent', async () => {
      for (const name of ['parts/leg.glb', 'parts\\leg.glb', '..', '../stool.glb', '']) {
        const c = controller()
        const b = builder(() => [{ name: 'stool.glb', data: new Blob([GLB]) }, { name, data: new Blob([GLB]) }])
        expect(await runRender(q({ mode: 'build' }), { ...deps(b.view), send: c.send })).toEqual({ ok: false, code: 'build_failed', message: '', name, format: 'model', plugin: 'bowerbird.model' })
        expect(c.msgs).toEqual([])
      }
    })

    it('what build throws comes back as its own sentence; no files, or a file that is no Blob, is build_failed without words', async () => {
      const thrown: FormatView = { Viewer, build: async () => { throw new Error('props/stool.model.ts:12:5 bevel(seat, \'top\', 0.004)：没有叫 top 的面') } }
      const c = controller()
      expect(await runRender(q({ mode: 'build' }), { ...deps(thrown), send: c.send })).toEqual({
        ok: false, code: 'build_failed', message: 'props/stool.model.ts:12:5 bevel(seat, \'top\', 0.004)：没有叫 top 的面', format: 'model', plugin: 'bowerbird.model'
      })
      expect(c.msgs).toEqual([])
      for (const outputs of [[], null, [{ name: 'stool.glb', data: 'not a blob' }]]) {
        const sent = controller()
        expect(await runRender(q({ mode: 'build' }), { ...deps(builder(() => outputs).view), send: sent.send })).toEqual({ ok: false, code: 'build_failed', message: '', format: 'model', plugin: 'bowerbird.model' })
        expect(sent.msgs).toEqual([])
      }
    })

    it('without the frame channel the files cannot be handed over: build_failed, build not called', async () => {
      const b = builder(() => [{ name: 'stool.glb', data: new Blob([GLB]) }])
      expect(await runRender(q({ mode: 'build' }), deps(b.view))).toEqual({ ok: false, code: 'build_failed', message: '', format: 'model', plugin: 'bowerbird.model' })
      expect(b.asked).toEqual([])
    })

    it('without mode the page renders as before, even when the format can build', async () => {
      const c = controller()
      const b = builder(() => [{ name: 'stool.glb', data: new Blob([GLB]) }], { render: true })
      const d = deps(b.view)
      expect(await runRender(q(), { ...d, send: c.send })).toEqual({ ok: true, streamed: true })
      expect(c.msgs.map(m => m.kind)).toEqual(['plan', 'frame', 'done'])
      expect(d.calls).toHaveLength(1)
      expect(b.asked).toEqual([])
    })

    it('the page builds through window.__bowerbirdFrame from its address', async () => {
      const c = controller()
      window.__bowerbirdFrame = c.send
      const b = builder(() => [{ name: 'stool.glb', data: new Blob([GLB]) }])
      expect(await startRenderFromLocation('?library=lib&id=a&width=1024&height=1024&sized=0&mode=build', deps(b.view))).toEqual({ ok: true, streamed: true })
      expect(c.msgs.map(m => m.kind)).toEqual(['file', 'done'])
    })
  })
})
