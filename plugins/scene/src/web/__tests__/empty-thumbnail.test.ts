import { expect, it, vi } from 'vitest'
import { createSceneRuntime } from '../runtime/index'
import { renderSummary, renderThumbnail } from '../thumbnail'
import { BlankRenderError } from '@bowerbird/three-kit/web/failure'
import * as THREE from 'three'

// Supply a transparent framebuffer (no model pixels), retaining the real camera, runtime and alpha check.
const fake = vi.hoisted(() => ({ prepare: vi.fn(), display: vi.fn(), sheet: vi.fn(), render: vi.fn() }))
vi.mock('@bowerbird/three-kit/web/three/hub', async original => ({
  ...await original<typeof import('@bowerbird/three-kit/web/three/hub')>(),
  canvasToBlob: async (canvas: HTMLCanvasElement) => {
    expect(canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[3]).toBe(255)
    return new Blob()
  }
}))
vi.mock('@bowerbird/three-kit/web/thumbnail', async original => ({
  ...await original<typeof import('@bowerbird/three-kit/web/thumbnail')>(),
  prepare: fake.prepare, summarySheet: fake.sheet, renderStill: fake.render,
  forWorker: (_: unknown, work: (shell: unknown) => unknown) => work({}),
  thumbnailChoice: async () => ({ mode: 'studio', own: false, id: 'builtin:studio' }),
  buildLook: async () => ({ setShadowRegion() {} }),
  requireHub: () => ({
    snapshot(width: number, height: number, background?: (ctx: unknown) => void) {
      const data = new Uint8ClampedArray(4)
      const ctx = { getImageData: () => ({ data }), fillRect: () => { data[3] = 255 } }
      background?.(ctx)
      return { width, height, getContext: () => ctx }
    }
  })
}))

async function prepare(missed: boolean) {
  const json = {
    bowerbird: 'scene', version: 3, coordinates: 'gltf', defaults: { camera: 'Camera' },
    objects: [
      { name: 'Camera', position: [4, 3, 6], components: { camera: { projection: 'persp', fov: 45, target: missed ? [8, 3, 6] : [0, 0, 0] } } },
      { name: 'Volume', components: { volume: {} } }
    ]
  }
  const scene = await createSceneRuntime({ json, file: 'stage.scene.json' }, { shell: null })
  const stage = { bounds: () => new THREE.Box3(), setDisplay: fake.display, dispose: () => scene.dispose() }
  fake.prepare.mockResolvedValueOnce({ stage, info: { radius: 1 }, scene: new Proxy(scene, {
    get(obj, key) {
      if (key === 'members' && missed) return [{}]
      const value = Reflect.get(obj, key)
      return typeof value === 'function' ? value.bind(obj) : value
    }
  }) })
}

it('returns an opaque thumbnail and draws a grid for both empty scene jobs', async () => {
  await prepare(false)
  const { thumb } = await renderThumbnail({} as never, {} as never)
  expect(thumb).toEqual(expect.any(Blob))
  expect(fake.render).toHaveBeenCalledOnce()
  expect(fake.display).toHaveBeenLastCalledWith({ ground: true, grid: true })
  fake.display.mockClear()
  await prepare(false)
  await renderSummary({} as never, {} as never)
  expect(fake.display).toHaveBeenCalledWith({ ground: true, grid: true })
  expect(fake.sheet).toHaveBeenCalledOnce()
})

it('still rejects transparent pixels when a model is out of shot', async () => {
  await prepare(true)
  await expect(renderThumbnail({} as never, {} as never)).rejects.toBeInstanceOf(BlankRenderError)
})
