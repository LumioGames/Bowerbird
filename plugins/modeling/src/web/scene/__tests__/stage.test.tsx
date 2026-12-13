/**
 * The stage as the editor uses it (V1), with a stand-in for the page's renderer (jsdom has no WebGL; real pictures are
 * the agent and editor cards' browser tests): picking follows the view, the size and what is shown; `only` names a
 * part or says which there are; no WebGL is `NoWebGLError`; the preview look on an orthographic view leaves out its
 * background (S3a).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { getHub } from '@bowerbird/three-kit/web/three/hub'
import { NoWebGLError } from '@bowerbird/three-kit/web/failure'
import { ModelStage as KitStage, type StagePass } from '@bowerbird/three-kit/web/three/stage'
import { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import { lookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import { createModelStage, renderSheet, renderView } from '../index'
import { BACKGROUND, Viewport } from '../stage'
import { twoParts } from './fixtures'

vi.mock('@bowerbird/three-kit/web/three/hub', async orig => ({ ...(await orig<object>()), getHub: vi.fn() }))

function fakeHub() {
  return { canvas: document.createElement('canvas'), renderer: {}, draw: vi.fn(), ensure: vi.fn(), copyTo: vi.fn(), snapshot: vi.fn() }
}

function shell(locale = 'zh-CN'): ShellApi {
  return {
    library: { id: 'lib' }, locale,
    settingsOf: async () => ({}),
    api: { plugins: { librarySettings: async () => ({ values: {} }) } },
    onAssetChange: () => () => {},
    lookdevContributions: () => []
  } as unknown as ShellApi
}

/** A canvas the stage can draw into without a 2D context (jsdom has none). */
const target = () => ({ width: 0, height: 0, getContext: () => null }) as unknown as HTMLCanvasElement

let hub: ReturnType<typeof fakeHub>
beforeEach(() => { hub = fakeHub(); vi.mocked(getHub).mockReturnValue(hub as never) })
afterEach(() => { vi.mocked(getHub).mockReset() })

describe('createModelStage', () => {
  it('picks through the view and size it was given', async () => {
    const stage = await createModelStage(target(), { shell: shell(), libraryId: 'lib' })
    stage.setShading('solid')
    stage.setModel(twoParts())
    stage.resize(400, 300)
    stage.view('front')
    expect(stage.pick(100, 150)).toMatchObject({ part: 'a', faceNames: ['front'], step: 0 })
    expect(stage.pick(300, 150)).toMatchObject({ part: 'b', faceNames: ['front'], step: 10 })
    expect(stage.pick(200, 150)).toBeNull()
    expect(stage.pickEdge(100, 92)).toEqual({ part: 'a', edge: 0, names: ['front|top'] })
    // the top view looks down: a's top face
    stage.view('top')
    expect(stage.pick(100, 150)).toMatchObject({ part: 'a', faceNames: ['top'] })
    stage.dispose()
  })

  it('path: the preview look is the one for the folder the source is in (S2a, ADR-114)', async () => {
    const looks = { lookdev: 'builtin:night', lookdevByFolder: [{ folder: 'props', lookdev: 'builtin:sunset' }] }
    const withLooks = { ...shell(), settingsOf: async () => looks } as unknown as ShellApi
    type Opened = { opts: { lookId: Promise<string>; path?: string } }
    const inProps = await createModelStage(target(), { shell: withLooks, libraryId: 'lib', path: 'props/stool.model.ts' })
    expect(await (inProps as unknown as Opened).opts.lookId).toBe('builtin:sunset')
    expect((inProps as unknown as Opened).opts.path).toBe('props/stool.model.ts')
    const noPath = await createModelStage(target(), { shell: withLooks, libraryId: 'lib' })
    expect(await (noPath as unknown as Opened).opts.lookId).toBe('builtin:night')
    inProps.dispose()
    noPath.dispose()
  })

  it('hidden parts are not picked; a group or null shows them again', async () => {
    const stage = await createModelStage(target(), { shell: shell(), libraryId: 'lib' })
    stage.setShading('wire')
    stage.setModel(twoParts())
    stage.resize(400, 300)
    stage.view('front')
    stage.setVisible(new Set(['b']))
    expect(stage.pick(100, 150)).toBeNull()
    expect(stage.pick(300, 150)?.part).toBe('b')
    stage.setVisible(new Set(['']))
    expect(stage.pick(100, 150)?.part).toBe('a')
    stage.setVisible(null)
    expect(stage.pick(100, 150)?.part).toBe('a')
    stage.dispose()
  })

  it('a highlight on a part that is not there, or no model at all, is harmless', async () => {
    const stage = await createModelStage(target(), { shell: shell(), libraryId: 'lib' })
    stage.setHighlight({ part: 'nothing', faces: [1] })
    expect(stage.pick(10, 10)).toBeNull()
    stage.setShading('solid')
    stage.setModel(twoParts())
    stage.setHighlight({ part: 'a', faces: [0, 4] })
    stage.setModel(null)
    expect(stage.pick(10, 10)).toBeNull()
    stage.dispose()
  })

  it('without WebGL it says so', async () => {
    vi.mocked(getHub).mockReturnValue(null)
    await expect(createModelStage(target(), { shell: shell(), libraryId: 'lib' })).rejects.toBeInstanceOf(NoWebGLError)
    await expect(renderSheet(twoParts(), { shell: shell(), libraryId: 'lib', shading: 'solid', width: 300, height: 200 })).rejects.toBeInstanceOf(NoWebGLError)
  })
})

describe('the preview look on the orthographic views', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('front, side, back, top: the look without its background (a transparent pass) over BACKGROUND; persp keeps it; solid is as it was', async () => {
    const look = { dispose: vi.fn(), checkPost: () => null }
    vi.spyOn(lookdevStore, 'get').mockResolvedValue({} as never)
    vi.spyOn(LookdevScene, 'create').mockResolvedValue(look as never)
    const renderer = {
      autoClear: true, toneMapping: THREE.NoToneMapping, toneMappingExposure: 1,
      setClearColor: vi.fn(), clear: vi.fn(), clearDepth: vi.fn(), setRenderTarget: vi.fn(), render: vi.fn()
    }
    // what the look was given, and the tone mapping it drew with (the model lit by the look, as before)
    const passes: Array<{ passes: StagePass[]; toneMapping: THREE.ToneMapping }> = []
    vi.spyOn(KitStage.prototype, 'render').mockImplementation((r, _cam, p) => { passes.push({ passes: p, toneMapping: r.toneMapping }) })
    hub.draw.mockImplementation((_t: unknown, _w: number, _h: number, draw: (r: unknown) => void) => draw(renderer))
    // what reaches the caller's canvas, in order
    const painted: unknown[][] = []
    const ctx = {
      fillStyle: '' as string,
      clearRect: vi.fn(),
      fillRect: vi.fn((...a: number[]) => { painted.push(['fill', ctx.fillStyle, ...a]) }),
      drawImage: vi.fn(() => { painted.push(['image']) })
    }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
    const stage = new Viewport(canvas, hub as never, { shell: shell(), lookId: Promise.resolve('builtin:studio'), live: false })
    stage.setModel(twoParts())
    stage.resize(200, 100)
    await stage.ready()

    for (const key of ['front', 'side', 'back', 'top'] as const) {
      stage.view(key)
      painted.length = 0
      stage.flush(true)
      expect(passes.at(-1), key).toEqual({ passes: [{ channel: 'full', look, transparent: true }], toneMapping: THREE.ACESFilmicToneMapping })
      expect(painted, key).toEqual([['fill', BACKGROUND, 0, 0, 200, 100], ['image']])
    }

    stage.view('persp')
    painted.length = 0
    stage.flush(true)
    expect(passes.at(-1)).toEqual({ passes: [{ channel: 'full', look }], toneMapping: THREE.ACESFilmicToneMapping })
    expect(painted).toEqual([['image']])

    // solid draws its own background in WebGL, as before: nothing for the look, nothing painted under it
    const drawn = passes.length
    stage.setShading('solid')
    stage.view('front')
    painted.length = 0
    stage.flush(true)
    expect(passes).toHaveLength(drawn)
    expect(renderer.setClearColor).toHaveBeenCalledWith(BACKGROUND, 1)
    expect(painted).toEqual([['image']])
    stage.dispose()
  })
})

describe('renderView', () => {
  it('only: a name that is no part says which parts there are, in the shell\'s language', async () => {
    const opts = { libraryId: 'lib', view: 'front' as const, shading: 'solid' as const, width: 200, height: 200, only: 'seat' }
    await expect(renderView(twoParts(), { ...opts, shell: shell() })).rejects.toThrow('模型 pair 里没有叫 seat 的部件，现有的部件是 a、b')
    await expect(renderView(twoParts(), { ...opts, shell: shell('en') })).rejects.toThrow('Model pair has no part named seat; its parts are a, b')
  })
})
