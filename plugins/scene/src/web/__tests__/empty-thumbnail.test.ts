import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createSceneRuntime } from '../runtime/index'
import { renderSummary, renderThumbnail } from '../thumbnail'
import { toRenderFailure } from '../failure'
import { makeGlb } from '@bowerbird/plugin-sdk/testing'
import * as THREE from 'three'

// Supply a transparent framebuffer (no model pixels), retaining the real camera, runtime and alpha check.
const fake = vi.hoisted(() => ({ prepare: vi.fn(), drawImage: vi.fn(), display: vi.fn(), lost: vi.fn(() => false), opaque: false, render: vi.fn() }))
vi.mock('@bowerbird/three-kit/web/three/hub', async original => ({
  ...await original<typeof import('@bowerbird/three-kit/web/three/hub')>(),
  canvasToBlob: async (canvas: HTMLCanvasElement) => {
    expect(canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[3]).toBe(255)
    return new Blob()
  }
}))
vi.mock('@bowerbird/three-kit/web/thumbnail', async original => ({
  ...await original<typeof import('@bowerbird/three-kit/web/thumbnail')>(),
  prepare: fake.prepare, renderStill: fake.render,
  forWorker: (_: unknown, work: (shell: unknown) => Promise<unknown>) => work({}).catch((e: unknown) => { throw toRenderFailure(e) }),
  thumbnailChoice: async () => ({ mode: fake.opaque ? 'full' : 'studio', own: false, id: 'builtin:studio' }),
  buildLook: async () => ({ setShadowRegion() {} }),
  requireHub: () => ({
    renderer: { getContext: () => ({ isContextLost: fake.lost }) },
    snapshot(width: number, height: number, background?: (ctx: unknown) => void) {
      const data = new Uint8ClampedArray(4)
      if (fake.opaque) data[3] = 255
      const ctx = { getImageData: () => ({ data }), fillRect: () => { data[3] = 255 } }
      background?.(ctx)
      return { width, height, getContext: () => ctx }
    }
  })
}))

function prepare(missed: boolean, hidden = false, missing = false) {
  const json = {
    bowerbird: 'scene', version: 3, coordinates: 'gltf', defaults: { camera: 'Camera' },
    objects: [
      { name: 'Camera', position: [4, 3, 6], components: { camera: { projection: 'persp', fov: 45, target: missed ? [8, 3, 6] : [0, 0, 0] } } },
      { name: 'Volume', components: { volume: {} } },
      ...(missed || hidden || missing ? [{ name: 'tree', visible: !hidden, components: { model: { file: 'tree.glb' } } }] : [])
    ]
  }
  const asset = { id: 'tree', path: 'tree.glb', name: 'tree.glb', format: 'model', tags: [], relations: { incoming: [], outgoing: [] } }
  const shell = {
    library: { id: 'test' },
    api: { search: async () => ({ items: missing ? [] : [asset] }), assets: { get: async () => asset } },
    fileSource: () => ({ url: 'data:application/octet-stream;base64,' + Buffer.from(makeGlb()).toString('base64') })
  }
  fake.prepare.mockImplementationOnce(async () => {
    const scene = await createSceneRuntime({ json, file: 'stage.scene.json' }, { shell: shell as never })
    const stage = { bounds: () => new THREE.Box3(), setDisplay: fake.display, dispose: () => scene.dispose() }
    return { stage, info: { radius: 1 }, scene }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  fake.opaque = false
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: fake.drawImage, fillRect() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) })
  }) })
})
afterEach(() => { vi.unstubAllGlobals() })

it.each([['empty', false, false], ['out of shot', true, false], ['hidden', false, true]] as const)(
  'draws an opaque stage for a transparent frame (%s)', async (_, missed, hidden) => {
    prepare(missed, hidden)
    expect((await renderThumbnail({} as never, {} as never)).thumb).toBeInstanceOf(Blob)
    expect(fake.render).toHaveBeenCalledTimes(2)
    expect(fake.display).toHaveBeenLastCalledWith({ ground: true, grid: true })
  })

it('keeps an opaque background in a single pass', async () => {
  fake.opaque = true
  prepare(true)
  await renderThumbnail({} as never, {} as never)
  expect(fake.render).toHaveBeenCalledOnce()
})

it('checks transparent summary tiles before compositing', async () => {
  prepare(false)
  expect(await renderSummary({} as never, {} as never)).toBeInstanceOf(Blob)
  expect(fake.drawImage).toHaveBeenCalledTimes(4)
  expect(fake.render).toHaveBeenCalledTimes(8)
})

for (const render of [renderThumbnail, renderSummary]) {
  it.each([0, 1])(`${render.name} retries context loss after %i renders`, async n => {
    prepare(false)
    fake.lost.mockImplementation(() => fake.render.mock.calls.length >= n)
    try {
      await expect(render({} as never, {} as never)).rejects.toMatchObject({
        retryable: true, message: '画布的图形上下文丢失了，稍后重试',
        errorI18n: { translations: { en: expect.stringContaining('graphics context') } }
      })
      expect(fake.render).toHaveBeenCalledTimes(n)
    } finally { fake.lost.mockReturnValue(false) }
  })
  it(`${render.name} retains the missing model error`, async () => {
    prepare(false, false, true)
    await expect(render({} as never, {} as never)).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('在资产库里找不到') })
  })
}
