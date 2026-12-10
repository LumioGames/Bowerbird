/**
 * A scene that cannot be shown says so in the page's words (ADR-114): its own look that does not resolve, its file
 * that does not check, a member not there — titled as a scene, and only what can change on a retry is retried.
 */
import { describe, expect, it } from 'vitest'
import { describeFailure, toRenderFailure } from '../failure'
import { en, zh } from '../i18n'
import { SceneLookDocError } from '../lookdev/catalog'
import { SceneMemberError } from '../three/scene-load'
import { SceneLookError } from '../../shared/scene/compose'
import { SceneError } from '../../shared/scene/format'
import { SceneFormatError } from '../../shared/v3/errors'

describe('a scene that cannot be used', () => {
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

  it('a scene thumbnail taken before the page remembered a shell is tried again; a member that is not there is not', () => {
    const early = new SceneMemberError('stage/route.scene.json', 'walker', '/rig/puppet.glb', 'rig/puppet.glb', 'noShell')
    expect(toRenderFailure(early, zh)).toMatchObject({ retryable: true, message: '无法加载场景: 成员「walker」（/rig/puppet.glb）需要通过资产库加载' })
    const missing = new SceneMemberError('stage/route.scene.json', 'walker', '/rig/gone.glb', 'rig/gone.glb', 'missing')
    expect(toRenderFailure(missing, zh).retryable).toBe(false)
  })
})

describe('a version 3 scene that cannot be used', () => {
  it('an object whose model is not there is said as an object (its path), not as a member', () => {
    const e = new SceneMemberError('stage/v3.scene.json', 'stage/walker', 'rig/gone.glb', 'rig/gone.glb', 'missing')
    e.object = true
    expect(describeFailure(e, zh)).toEqual({ title: '无法加载场景', detail: '物体「stage/walker」的模型 rig/gone.glb（解析为 rig/gone.glb）在资产库里找不到' })
    expect(describeFailure(e, en).detail).toBe('object "stage/walker": model rig/gone.glb (resolved to rig/gone.glb) is not in the library')
    expect(toRenderFailure(e, zh).retryable).toBe(false)
  })

  it('a version 3 file that does not check is titled as a scene, its sentence the detail, and final', () => {
    const e = new SceneFormatError('stage/v3.scene.json：物体 walker 的组件 model 缺少 file', 'stage/v3.scene.json', 'walker')
    expect(describeFailure(e, zh)).toEqual({ title: '无法加载场景', detail: e.message })
    expect(describeFailure(e, en)).toEqual({ title: 'Could not load scene', detail: e.message })
    expect(toRenderFailure(e, en)).toMatchObject({ retryable: false })
  })
})
