/**
 * Draco-compressed meshes and machines without WebGL get a specific sentence, and render failures that cannot
 * change on a retry say so (`retryable: false`), so the pipeline does not retry them forever.
 */
import { describe, expect, it, vi } from 'vitest'
import type { FileSource } from '@bowerbird/plugin-sdk/web'
import { packGlb } from '../../__tests__/builders'
import { loadModel, ModelLoadError } from '@bowerbird/three-kit/web/three/load'
import { describeFailure, NoWebGLError, toRenderFailure } from '@bowerbird/three-kit/web/failure'
import { renderSummary, renderThumbnail } from '@bowerbird/three-kit/web/thumbnail'
import { en, zh } from '../i18n'
import { LookdevDocError, LookdevFileError } from '@bowerbird/three-kit/web/lookdev/catalog'
import { ShaderFileError } from '@bowerbird/three-kit/web/lookdev/glsl'
import { LookdevError } from '@bowerbird/three-kit/shared/lookdev/format'
import { PreviewLookError } from '@bowerbird/three-kit/shared/preview-look'

function source(main: Uint8Array): FileSource {
  const url = 'data:application/octet-stream;base64,' + Buffer.from(main).toString('base64')
  return { url, version: null, fetch: async () => (await fetch(url)).arrayBuffer(), slotUrl: () => null, fetchSlot: async () => null, bundleUrl: i => i }
}

/** A GLB whose mesh is Draco-compressed (the extension is required, so there is no uncompressed fallback). */
function dracoGlb(): Uint8Array {
  return packGlb({
    asset: { version: '2.0' }, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'],
    scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } } }] }],
    buffers: [{ byteLength: 4 }], bufferViews: [{ buffer: 0, byteLength: 4 }],
    accessors: [{ componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }]
  }, new Uint8Array(4))
}

const asset = (name: string) => ({ name, id: '00000000-0000-7000-8000-000000000001' }) as never

describe('Draco and WebGL failures', () => {
  it('a Draco-compressed GLB is「unsupported」with a reason, not a generic decode failure', async () => {
    const err = await loadModel(source(dracoGlb()), 'crate.glb').catch(e => e)
    expect(err).toBeInstanceOf(ModelLoadError)
    expect(err).toMatchObject({ kind: 'unsupported', reason: 'draco', retryable: false })
    expect(describeFailure(err, zh).title).toBe('这个模型的网格用 Draco 压缩过，当前版本还显示不了')
    expect(describeFailure(err, en).title).toBe("This model's meshes are Draco-compressed, which this version cannot display yet")
  })

  it('no WebGL has its own sentence and hint', () => {
    const d = describeFailure(new NoWebGLError(), zh)
    expect(d.title).toBe('这台电脑的浏览器没有可用的 WebGL，显示不了 3D 模型')
    expect(d.detail).toBeTruthy()
  })

  it('render failures carry retryable: false unless a fetch failed', () => {
    expect(toRenderFailure(new NoWebGLError())).toMatchObject({ retryable: false, message: expect.stringContaining('WebGL') })
    expect(toRenderFailure(new ModelLoadError('unsupported', 'x', 'draco'))).toMatchObject({ retryable: false, message: expect.stringContaining('Draco') })
    expect(toRenderFailure(new ModelLoadError('decode', 'bad bytes'))).toMatchObject({ retryable: false })
    expect(toRenderFailure(new ModelLoadError('load', 'HTTP 503'))).toMatchObject({ retryable: true })
    expect(toRenderFailure(new Error('boom'))).toMatchObject({ retryable: true, message: expect.stringContaining('boom') })
  })

  it.skipIf(typeof document === 'undefined')('returns all WebGL messages on an English worker page', async () => {
    const lang = document.documentElement.lang
    document.documentElement.lang = 'en'
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    try {
      const message = '这台电脑的浏览器没有可用的 WebGL，显示不了 3D 模型: 在浏览器设置里打开硬件加速，或换一台电脑打开这一页'
      await expect(renderThumbnail(asset('crate.glb'), source(dracoGlb()))).rejects.toMatchObject({
        retryable: false, message, errorI18n: { source: message, translations: {
          en: expect.stringContaining('Turn on hardware acceleration'), ja: expect.stringContaining('使えない'), ko: expect.stringContaining('사용할 수 없어서')
        } }
      })
    } finally {
      context.mockRestore()
      document.documentElement.lang = lang
    }
  })

  it.skipIf(typeof document !== 'undefined')('the render worker hears「no WebGL」as a final failure (no canvas here)', async () => {
    const s = source(dracoGlb())
    await expect(renderThumbnail(asset('crate.glb'), s)).rejects.toMatchObject({ retryable: false })
    await expect(renderSummary(asset('crate.glb'), s)).rejects.toMatchObject({ retryable: false })
  })
})

/**
 * Thumbnails and summaries draw with the asset's preview look (ADR-114): a folder listed twice in the settings, a
 * LookDev that does not check — each is said in the page's words, and only
 * a file that could not be fetched is worth another try (fixing the others changes the thumbnail's cache key).
 */
describe('a look that cannot be used', () => {
  it('a folder listed twice in lookdevByFolder says which folder, and is final', () => {
    const e = new PreviewLookError('folderTwice', { folder: 'rig' })
    expect(describeFailure(e, zh)).toEqual({ title: '读不出这个 LookDev', detail: '设置 lookdevByFolder 里文件夹 rig 写了两行' })
    expect(toRenderFailure(e)).toMatchObject({ retryable: false, errorI18n: { translations: { en: 'Could not use this LookDev: Setting lookdevByFolder lists the folder rig twice' } } })
  })

  it('a LookDev that does not check, or a shader that does not compile, is final; a file that could not be fetched is retried', () => {
    const doc = new LookdevDocError('stage/looks/dusk.lookdev.json', new LookdevError('resolution', 'resolutionConflict'))
    expect(describeFailure(doc, zh).title).toBe('读不出这个 LookDev')
    expect(describeFailure(doc, zh).detail).toMatch(/^stage\/looks\/dusk\.lookdev\.json 的 resolution：/)
    expect(toRenderFailure(doc)).toMatchObject({ retryable: false, message: expect.stringMatching(/^读不出这个 LookDev: stage\/looks\/dusk\.lookdev\.json 的 resolution：/) })
    const shader = new ShaderFileError('look/toon.glsl', 12, "'x' : undeclared identifier", 'compile')
    expect(toRenderFailure(shader)).toMatchObject({ retryable: false, message: "读不出这个 LookDev: look/toon.glsl 第 12 行编译不过：'x' : undeclared identifier" })
    expect(toRenderFailure(new LookdevFileError('look/sky.hdr', 'missing'))).toMatchObject({ retryable: false, message: '读不出这个 LookDev: 资产库里没有 look/sky.hdr' })
    expect(toRenderFailure(new LookdevFileError('look/sky.hdr', 'http', 503))).toMatchObject({ retryable: true, message: '读不出这个 LookDev: 读不到 look/sky.hdr（HTTP 503）' })
  })

})
