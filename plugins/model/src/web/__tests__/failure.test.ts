/**
 * Draco-compressed meshes and machines without WebGL get a specific sentence, and render failures that cannot
 * change on a retry say so (`retryable: false`), so the pipeline does not retry them forever.
 */
import { describe, expect, it } from 'vitest'
import type { FileSource } from '@bowerbird/plugin-sdk/web'
import { packGlb } from '../../__tests__/builders'
import { loadModel, ModelLoadError } from '../three/load'
import { describeFailure, NoWebGLError, toRenderFailure } from '../failure'
import { renderSummary, renderThumbnail } from '../thumbnail'
import { en, zh } from '../i18n'
import { LookdevDocError, LookdevFileError, SceneLookDocError } from '../lookdev/catalog'
import { SceneMemberError } from '../three/scene-load'
import { ShaderFileError } from '../lookdev/glsl'
import { SceneLookError } from '../../shared/scene/compose'
import { SceneError } from '../../shared/scene/format'
import { LookdevError } from '../../shared/lookdev/format'
import { PreviewLookError } from '../../shared/preview-look'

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
    expect(toRenderFailure(new NoWebGLError(), zh)).toMatchObject({ retryable: false, message: expect.stringContaining('WebGL') })
    expect(toRenderFailure(new ModelLoadError('unsupported', 'x', 'draco'), zh)).toMatchObject({ retryable: false, message: expect.stringContaining('Draco') })
    expect(toRenderFailure(new ModelLoadError('decode', 'bad bytes'), zh)).toMatchObject({ retryable: false })
    expect(toRenderFailure(new ModelLoadError('load', 'HTTP 503'), zh)).toMatchObject({ retryable: true })
    expect(toRenderFailure(new Error('boom'), zh)).toMatchObject({ retryable: true, message: expect.stringContaining('boom') })
  })

  it.skipIf(typeof document !== 'undefined')('the render worker hears「no WebGL」as a final failure (no canvas here)', async () => {
    const s = source(dracoGlb())
    await expect(renderThumbnail(asset('crate.glb'), s)).rejects.toMatchObject({ retryable: false })
    await expect(renderSummary(asset('crate.glb'), s)).rejects.toMatchObject({ retryable: false })
  })
})

/**
 * Thumbnails and summaries draw with the asset's preview look (ADR-114): a scene's own look that cannot be used, a
 * folder listed twice in the settings, a LookDev that does not check — each is said in the page's words, and only
 * a file that could not be fetched is worth another try (fixing the others changes the thumbnail's cache key).
 */
describe('a look that cannot be used', () => {
  const gone = () => new SceneLookError('lookdev.base', 'noBase', { base: 'stage/looks/gone.lookdev.json', reason: 'missing' })

  it("a scene's own look that does not resolve (SceneLookDocError) is a scene error: titled, named, final", () => {
    const e = new SceneLookDocError('stage/route.scene.json', gone(), zh)
    expect(describeFailure(e, zh)).toEqual({ title: '无法加载场景', detail: 'stage/route.scene.json 的 lookdev.base：资产库里没有 stage/looks/gone.lookdev.json' })
    // in the language asked for, whatever the error was made with
    expect(describeFailure(e, en)).toEqual({ title: 'Could not load scene', detail: 'stage/route.scene.json, lookdev.base: stage/looks/gone.lookdev.json is not in the library' })
    expect(toRenderFailure(e, zh)).toMatchObject({
      retryable: false, message: '无法加载场景: stage/route.scene.json 的 lookdev.base：资产库里没有 stage/looks/gone.lookdev.json'
    })
  })

  it('a scene file that does not check, read for its look, is the same kind of failure', () => {
    const e = new SceneLookDocError('stage/route.scene.json', new SceneError('defaults.camera', 'unknownCamera', { camera: 'nope' }), zh)
    const d = describeFailure(e, zh)
    expect(d.title).toBe('无法加载场景')
    expect(d.detail).toMatch(/^stage\/route\.scene\.json 的 defaults\.camera：/)
    expect(d.raw).toBeFalsy()
    expect(toRenderFailure(e, zh)).toMatchObject({ retryable: false, message: `无法加载场景: ${d.detail}` })
  })

  it('a folder listed twice in lookdevByFolder says which folder, and is final', () => {
    const e = new PreviewLookError('folderTwice', { folder: 'rig' })
    expect(describeFailure(e, zh)).toEqual({ title: '读不出这个 LookDev', detail: '设置 lookdevByFolder 里文件夹 rig 写了两行' })
    expect(toRenderFailure(e, en)).toMatchObject({ retryable: false, message: 'Could not use this LookDev: Setting lookdevByFolder lists the folder rig twice' })
  })

  it('a LookDev that does not check, or a shader that does not compile, is final; a file that could not be fetched is retried', () => {
    const doc = new LookdevDocError('stage/looks/dusk.lookdev.json', new LookdevError('resolution', 'resolutionConflict'))
    expect(describeFailure(doc, zh).title).toBe('读不出这个 LookDev')
    expect(describeFailure(doc, zh).detail).toMatch(/^stage\/looks\/dusk\.lookdev\.json 的 resolution：/)
    expect(toRenderFailure(doc, zh)).toMatchObject({ retryable: false, message: expect.stringMatching(/^读不出这个 LookDev: stage\/looks\/dusk\.lookdev\.json 的 resolution：/) })
    const shader = new ShaderFileError('look/toon.glsl', 12, "'x' : undeclared identifier", 'compile')
    expect(toRenderFailure(shader, zh)).toMatchObject({ retryable: false, message: "读不出这个 LookDev: look/toon.glsl 第 12 行编译不过：'x' : undeclared identifier" })
    expect(toRenderFailure(new LookdevFileError('look/sky.hdr', 'missing'), zh)).toMatchObject({ retryable: false, message: '读不出这个 LookDev: 资产库里没有 look/sky.hdr' })
    expect(toRenderFailure(new LookdevFileError('look/sky.hdr', 'http', 503), zh)).toMatchObject({ retryable: true, message: '读不出这个 LookDev: 读不到 look/sky.hdr（HTTP 503）' })
  })

  it('a scene thumbnail taken before the page remembered a shell is tried again; a member that is not there is not', () => {
    const early = new SceneMemberError('stage/route.scene.json', 'walker', '/rig/puppet.glb', 'rig/puppet.glb', 'noShell')
    expect(toRenderFailure(early, zh)).toMatchObject({ retryable: true, message: '无法加载场景: 成员「walker」（/rig/puppet.glb）需要通过资产库加载' })
    const missing = new SceneMemberError('stage/route.scene.json', 'walker', '/rig/gone.glb', 'rig/gone.glb', 'missing')
    expect(toRenderFailure(missing, zh).retryable).toBe(false)
  })
})
