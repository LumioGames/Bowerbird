import { describe, expect, it } from 'vitest'
import { readScene } from '../shared/read.js'

const v2 = {
  bowerbird: 'scene', version: 2,
  items: [{ name: 'boy', file: 'boy.glb', position: [1, 0, 2] }],
  cameras: { wide: { projection: 'ortho', position: [0, 5, 5], target: [0, 0, 0], height: 3 } },
  defaults: { camera: 'wide' },
  timeline: { duration: 4, fps: 30, tracks: [{ item: 'boy', property: 'position', keys: [{ t: 0, value: [1, 0, 2] }, { t: 4, value: [3, 0, 2] }] }], shots: [{ name: 'a', camera: 'wide', from: 0, to: 4 }] }
}

describe('readScene', () => {
  it('converts version 2 into objects with components and remembers where each came from', () => {
    const r = readScene(v2, 's.scene.json')
    expect(r.sourceVersion).toBe(2)
    expect(r.doc.version).toBe(3)
    expect(r.doc.objects.find(o => o.name === 'boy')?.components?.model).toEqual({ file: 'boy.glb' })
    expect(r.doc.defaults?.camera).toBe('镜头/wide')
    expect(r.origins?.get('boy')).toMatchObject({ kind: 'item', name: 'boy' })
  })

  it('keeps the legacy parser\'s error for a broken version 2 file', () => {
    expect(() => readScene({ ...v2, items: [{ name: 'boy' }] }, 's.scene.json')).toThrow(/file/)
  })

  it('reads version 3 as it is', () => {
    const r = readScene({ bowerbird: 'scene', version: 3, objects: [{ name: 'a', components: { model: { file: 'a.glb' } } }] }, 's.scene.json')
    expect(r.sourceVersion).toBe(3)
    expect(r.origins).toBeUndefined()
    expect(r.doc.objects[0]?.name).toBe('a')
  })
})
