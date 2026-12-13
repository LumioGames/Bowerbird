/**
 * The stage as the editor uses it (V1), with a stand-in for the page's renderer (jsdom has no WebGL; real pictures are
 * the agent and editor cards' browser tests): picking follows the view, the size and what is shown; `only` names a
 * part or says which there are; no WebGL is `NoWebGLError`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { getHub } from '@bowerbird/three-kit/web/three/hub'
import { NoWebGLError } from '@bowerbird/three-kit/web/failure'
import { createModelStage, renderSheet, renderView } from '../index'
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

describe('renderView', () => {
  it('only: a name that is no part says which parts there are, in the shell\'s language', async () => {
    const opts = { libraryId: 'lib', view: 'front' as const, shading: 'solid' as const, width: 200, height: 200, only: 'seat' }
    await expect(renderView(twoParts(), { ...opts, shell: shell() })).rejects.toThrow('模型 pair 里没有叫 seat 的部件，现有的部件是 a、b')
    await expect(renderView(twoParts(), { ...opts, shell: shell('en') })).rejects.toThrow('Model pair has no part named seat; its parts are a, b')
  })
})
