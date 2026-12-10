/**
 * The defensive check of decision D1: `applyEdit` never writes a version 3 file that leaves out part of the old one.
 * Nothing in the conversion drops data any more, so the loss is made here by a converter that reports one.
 */
import { describe, expect, it, vi } from 'vitest'
import { SceneFormatError } from '../errors.js'

vi.mock('../convert.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../convert.js')>()
  return { ...real, convertDetailed: (...a: Parameters<typeof real.convertDetailed>) => ({ ...real.convertDetailed(...a), lost: ['分镜的 set 有 1 项要带过去，只带过去 0 项'] }) }
})

const { applyEdit, edits } = await import('../write.js')
const { readScene } = await import('../../read.js')

describe('applyEdit refuses an upgrade that would lose something', () => {
  it('throws a SceneFormatError naming what would be lost, and returns nothing to write', () => {
    const json = { bowerbird: 'scene', version: 2, items: [{ name: 'box', file: 'box.glb' }] }
    const origins = readScene(structuredClone(json), 'x.scene.json').origins!
    let err: unknown
    try { applyEdit({ json, version: 2, origins }, edits.addObject('box', { name: 'hat', components: { model: { file: 'hat.glb' } } })) } catch (e) { err = e }
    expect(err).toBeInstanceOf(SceneFormatError)
    expect((err as Error).message).toContain('升级会丢掉：分镜的 set 有 1 项要带过去，只带过去 0 项')
    expect((err as Error).message).toContain('没有保存')
    // an edit version 2 holds does not convert, so it is not refused
    expect(applyEdit({ json, version: 2, origins }, edits.setTransform('box', { position: [1, 0, 0] })).version).toBe(2)
  })
})
