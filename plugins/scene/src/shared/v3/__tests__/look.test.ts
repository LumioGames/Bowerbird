import { describe, expect, it } from 'vitest'
import { indexObjects } from '../paths.js'
import { scenePosition, trackSetPath, volumeLook } from '../look.js'
import type { SceneDocV3 } from '../types.js'
import { legacyPlaces, readScene } from '../../read.js'

const doc = (objects: SceneDocV3['objects']): SceneDocV3 => ({ bowerbird: 'scene', version: 3, coordinates: 'gltf', objects })

const scene = doc([
  { name: '画面', components: { volume: { lookdev: 'a.lookdev.json', set: { 'resolution.height': 368 } } }, children: [
    { name: 'sun', components: { light: { intensity: 2 } } },
    { name: 'fill', visible: false, components: { light: {} } }
  ] },
  { name: 'lamp', position: [1, 2, 3], components: { light: { type: 'point', intensity: 5, color: '#ffffff' } } },
  { name: '镜头', position: [0, 1, 0], children: [
    { name: 'wide', components: { camera: {} } },
    { name: 'follow', position: [1, 0, 0], components: { camera: {}, volume: { set: { 'resolution.height': 276 } } } },
    { name: 'close', components: { camera: {}, volume: { lookdev: 'b.lookdev.json' } } }
  ] }
])
const index = indexObjects(scene)

describe('volumeLook', () => {
  it('builds the global look: base, set, a patch per child light and an addition per other light', () => {
    const v = volumeLook(scene, index, '镜头/wide')
    expect(v.base).toBe('a.lookdev.json')
    expect(v.set).toEqual({ 'resolution.height': 368 })
    expect(v.extraSet).toEqual({})
    expect(v.lights).toEqual([
      { id: 'sun', intensity: 2 },
      { id: 'fill', enabled: false },
      { id: 'lamp', type: 'point', intensity: 5, color: '#ffffff', position: [1, 2, 3] }
    ])
  })

  it('puts a camera volume without lookdev on top of the global look', () => {
    const v = volumeLook(scene, index, '镜头/follow')
    expect(v.base).toBe('a.lookdev.json')
    expect(v.extraSet).toEqual({ 'resolution.height': 276 })
    expect(v.where('resolution.height')).toBe('镜头/follow 上的 volume.set["resolution.height"]')
  })

  it('lets a camera volume with lookdev replace the global look, its child lights included', () => {
    const v = volumeLook(scene, index, '镜头/close')
    expect(v.base).toBe('b.lookdev.json')
    expect(v.set).toEqual({})
    expect(v.baseObject).toBe('镜头/close')
    expect(v.lights).toEqual([{ id: 'lamp', type: 'point', intensity: 5, color: '#ffffff', position: [1, 2, 3] }])
  })

  it('gives an added light a position only when its type has one', () => {
    const s = doc([{ name: 'key', position: [0, 3, 0], components: { light: { type: 'sun', direction: [0, -1, 0] } } }])
    expect(volumeLook(s, indexObjects(s), null).lights).toEqual([{ id: 'key', type: 'sun', direction: [0, -1, 0] }])
  })

  it('names the object behind a composer error', () => {
    const v = volumeLook(scene, index, null)
    expect(v.where('lookdev.base')).toBe('画面 上的 volume.lookdev')
    expect(v.where('lookdev.lights[2].type')).toBe('lamp 上的 light.type')
    expect(v.where('lookdev.set["resolution.height"]')).toBe('画面 上的 volume.set["resolution.height"]')
  })

  it('a file read from version 2 is named by its own fields (legacy places)', () => {
    const v2 = {
      bowerbird: 'scene', version: 2, items: [{ name: 'a', file: 'a.glb' }], cameras: { wide: { position: [0, 1, 5], target: [0, 0, 0] } },
      lookdev: { base: 'b.lookdev.json', set: { 'resolution.height': 240 }, lights: [{ id: 'sun', strength: 2 }, { id: 'rim', type: 'spot', position: [0, 2, 0] }] },
      timeline: { duration: 4, tracks: [{ lookdev: 'lights.key.strength', keys: [{ t: 0, value: 1 }] }], shots: [{ name: 's', camera: 'wide', from: 0, to: 2, set: { 'lights.fog.color': '#000000' } }] }
    }
    const read = readScene(v2, 'x.scene.json')
    const idx = indexObjects(read.doc)
    const v = volumeLook(read.doc, idx, null, legacyPlaces(read))
    expect(v.lights.map(l => l.id)).toEqual(['sun', 'rim', 'key', 'fog'])
    expect(v.where('lookdev.base')).toBe('lookdev.base')
    expect(v.where('lookdev.lights[1].position')).toBe('lookdev.lights[1].position')
    expect(v.where('lookdev.set["resolution.height"]')).toBe('lookdev.set["resolution.height"]')
    expect(v.where('lookdev')).toBe('lookdev')
    // a light only a shot's set or a track names: that shot or that track
    expect(v.where('lookdev.lights[2]')).toBe('timeline.tracks[0]')
    expect(v.where('lookdev.lights[3]')).toBe('timeline.shots[0].set["lights.fog.color"]')
    // the same file as version 3 (no legacy places): objects and components
    expect(volumeLook(read.doc, idx, null).where('lookdev.lights[1].position')).toBe('画面/rim 上的 light.position')
  })

  it('uses the default preview settings when there is no global volume', () => {
    const plain = doc([{ name: 'a', components: { model: { file: 'a.glb' } } }])
    const v = volumeLook(plain, indexObjects(plain), null)
    expect(v.base).toBeNull()
    expect(v.lights).toEqual([])
  })
})

describe('scenePosition', () => {
  it('applies the ancestors\' transforms', () => {
    expect(scenePosition(index, '镜头/follow')).toEqual([1, 1, 0])
    const turned = doc([{ name: 'g', position: [0, 0, 1], rotation: [0, 90, 0], scale: 2, children: [{ name: 'p', position: [1, 0, 0] }] }])
    expect(scenePosition(indexObjects(turned), 'g/p')).toEqual([0, 0, -1])
  })
})

describe('trackSetPath', () => {
  it('maps volume and light tracks onto LookDev paths', () => {
    expect(trackSetPath(index, { object: '画面', component: 'volume', property: 'resolution.height', keys: [] })).toBe('resolution.height')
    expect(trackSetPath(index, { object: '画面/sun', component: 'light', property: 'direction', keys: [] })).toBe('lights.sun.direction')
    expect(trackSetPath(index, { object: 'lamp', property: 'position', keys: [] })).toBe('lights.lamp.position')
    expect(trackSetPath(index, { object: '镜头/wide', property: 'position', keys: [] })).toBeNull()
  })
})
