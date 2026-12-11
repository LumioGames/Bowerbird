import { describe, expect, it } from 'vitest'
import {
  advance, bindTracks, cameraAt, changesLook, evaluateSceneV3, hasOwnLook, keyAtTime, lookChangesV3, lookSet, loopRange,
  lookTrackFields, modelPositionSamples, pointInScene, sceneMoves, trackFor, valuesOf
} from '../evaluate.js'
import { momentLook } from '../../scene/compose.js'
import { indexObjects } from '../paths.js'
import { readScene } from '../../read.js'
import { parseScene } from '../../scene/format.js'
import { evaluateScene } from '../../scene/timeline.js'
import type { SceneDocV3 } from '../types.js'
import { parseOk, sampleV3, shareLikeV2 } from './helpers.js'

type Json = Record<string, any>

const v3 = (objects: Json[], timeline?: Json, extra: Json = {}): SceneDocV3 =>
  parseOk({ bowerbird: 'scene', version: 3, coordinates: 'gltf', objects, ...(timeline ? { timeline } : {}), ...extra }).doc

describe('evaluateSceneV3: transforms', () => {
  it('gives every object its file transform relative to its parent, keys applied', () => {
    const doc = v3([
      { name: 'cart', position: [1, 0, 0], children: [{ name: 'box', position: [0, 1, 0], scale: 2 }] },
      { name: 'still' }
    ], { duration: 4, tracks: [{ object: 'cart', property: 'position', keys: [{ t: 0, value: [1, 0, 0] }, { t: 4, value: [5, 0, 0] }] }] })
    const m = evaluateSceneV3(doc, indexObjects(doc), 2)
    expect(Object.keys(m.transforms)).toEqual(['cart', 'cart/box', 'still'])
    expect(m.transforms.cart).toEqual({ position: [3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true })
    // the child keeps its own values: the parent carries it (the runtime's tree, or pointInScene)
    expect(m.transforms['cart/box']).toEqual({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [2, 2, 2], visible: true })
    expect(m.transforms.still!.position).toEqual([0, 0, 0])
  })

  it('reads a scale key of one number as three, and steps visible', () => {
    const doc = v3([{ name: 'a' }], { duration: 2, tracks: [
      { object: 'a', property: 'scale', keys: [{ t: 0, value: 1 }, { t: 2, value: [3, 3, 3] }] },
      { object: 'a', property: 'visible', keys: [{ t: 0, value: true }, { t: 1, value: false }] }
    ] })
    const ix = indexObjects(doc)
    expect(evaluateSceneV3(doc, ix, 1).transforms.a!.scale).toEqual([2, 2, 2])
    expect(evaluateSceneV3(doc, ix, 0.99).transforms.a!.visible).toBe(true)
    expect(evaluateSceneV3(doc, ix, 1).transforms.a!.visible).toBe(false)
  })

  it('carries a child along: pointInScene applies the ancestors of the moment', () => {
    const doc = v3([{ name: 'cart', rotation: [0, 90, 0], children: [{ name: 'box', position: [1, 0, 0] }] }],
      { duration: 2, tracks: [{ object: 'cart', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 2, value: [0, 0, 4] }] }] })
    const ix = indexObjects(doc)
    const m = evaluateSceneV3(doc, ix, 1)
    const moving = new Set(['cart'])
    expect(pointInScene(ix, m.transforms, moving, 'cart', m.transforms['cart/box']!.position)).toEqual([0, 0, 1])
    // under ancestors that place nothing a point is as written
    expect(pointInScene(ix, m.transforms, new Set(), null, [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])
  })
})

describe('evaluateSceneV3: shots, cameras and clips', () => {
  const doc = parseOk(sampleV3()).doc
  const ix = indexObjects(doc)

  it('finds the shot and its camera by path; outside shots defaults.camera', () => {
    expect(evaluateSceneV3(doc, ix, 5).shot?.name).toBe('跟拍')
    expect(evaluateSceneV3(doc, ix, 5).camera).toBe('镜头/follow')
    expect(evaluateSceneV3(doc, ix, 12).shot).toBeNull()
    expect(evaluateSceneV3(doc, ix, 12).camera).toBe('镜头/wide')
    expect(cameraAt(doc, ix, 1)).toBe('镜头/wide')
  })

  it('poses an animator by its clip track: sample holds the clock, offset and speed as version 2', () => {
    expect(evaluateSceneV3(doc, ix, 1.05).poses.boy).toEqual({ clip: 'walk', clipFile: null, time: 1, loop: true, inPlace: false })
    const d = v3([{ name: 'a', components: { model: { file: 'a.glb' }, animator: {} } }], { duration: 10, tracks: [
      { object: 'a', component: 'animator', clips: [{ clip: 'x', from: 2, to: 4, offset: 0.5, speed: 2, loop: false, inPlace: true }, { clip: 'y', from: 4, to: 6 }] }
    ] })
    const di = indexObjects(d)
    expect(evaluateSceneV3(d, di, 3).poses.a).toEqual({ clip: 'x', clipFile: null, time: 2.5, loop: false, inPlace: true })
    expect(evaluateSceneV3(d, di, 6).poses.a).toEqual({ clip: 'y', clipFile: null, time: 2, loop: true, inPlace: false })
    expect(evaluateSceneV3(d, di, 1).poses.a).toBeNull()
    expect(evaluateSceneV3(d, di, 7).poses.a).toBeNull()
  })

  it('plays an animator\'s own clip on the scene clock', () => {
    const d = v3([{ name: 'a', components: { model: { file: 'a.glb' }, animator: { clip: 'wave', speed: 0.5 } } }])
    expect(evaluateSceneV3(d, indexObjects(d), 3).poses.a).toEqual({ clip: 'wave', clipFile: null, time: 1.5, loop: true, inPlace: false })
    expect(sceneMoves(d, indexObjects(d))).toBe(true)
  })

  it('keys component properties: values, the driving track, keys at a moment', () => {
    const m = evaluateSceneV3(doc, ix, 4.5)
    expect((m.keyed['画面/sun']!.light!.direction as number[])[0]).toBeCloseTo(0.3, 12)
    const values = valuesOf(ix, m, '镜头/follow')
    expect(values.transform!.position).toEqual([-2.25, 6.48, 8.27])
    expect(values.camera!.target).toEqual([-2.25, 0.48, -2.12])
    expect(trackFor(doc, ix, 'boy', 'transform', 'position')).not.toBeNull()
    expect(trackFor(doc, ix, 'boy', 'transform', 'rotation')).toBeNull()
    expect(trackFor(doc, ix, 'boy', 'animator', 'clip')).not.toBeNull()
    expect(keyAtTime(trackFor(doc, ix, 'boy', 'transform', 'position'), 10)).toBe(true)
    expect(keyAtTime(trackFor(doc, ix, 'boy', 'transform', 'position'), 9)).toBe(false)
  })

  it('loops a shot, the range or the timeline', () => {
    expect(loopRange(doc, '跟拍')).toEqual([4.5, 12])
    expect(loopRange(doc, null)).toEqual([0, 18.5])
    expect(advance(17, 2, [0, 18.5])).toBeCloseTo(0.5)
    expect(advance(1, 2, null)).toBe(3)
  })

  it('samples where each model goes for the shadow region', () => {
    expect(modelPositionSamples(doc, ix).boy).toEqual([[-3.05, 0.046, -3.44], [-3.05, 0.046, -3.44], [-1, 0.046, -1.2]])
  })
})

describe('evaluateSceneV3: the look of a moment', () => {
  it('keys light and volume tracks by their LookDev paths', () => {
    const doc = parseOk(sampleV3()).doc
    const ix = indexObjects(doc)
    expect(evaluateSceneV3(doc, ix, 9).set).toEqual({ 'lights.sun.direction': [0.5, -1, 0] })
    expect(hasOwnLook(ix)).toBe(true)
    expect(changesLook(doc, ix)).toBe(true)
    expect(lookChangesV3(doc, ix)).toEqual({ lights: ['sun'], set: ['resolution.height'], shots: { 跟拍: ['resolution.height'] }, tracks: ['lights.sun.direction'], count: 4 })
  })

  it('a null step key sets nothing from there on: the look\'s own value applies (D1)', () => {
    const doc = v3([
      { name: '画面', components: { volume: { lookdev: 'a.lookdev.json', set: { 'background.blur': 0.5 } } }, children: [{ name: 'sun', components: { light: {} } }] }
    ], { duration: 10, tracks: [
      { object: '画面', component: 'volume', property: 'background.blur', interp: 'step', keys: [{ t: 0, value: null }, { t: 2, value: 0.9 }, { t: 5, value: null }] },
      { object: '画面/sun', component: 'light', property: 'strength', interp: 'step', keys: [{ t: 3, value: 4 }, { t: 6, value: null }] }
    ] })
    const ix = indexObjects(doc)
    const at = (t: number) => evaluateSceneV3(doc, ix, t).set
    // before its first key a track holds that key's value (a leading null key, as the converter writes, says nothing)
    expect(at(1)).toEqual({ 'lights.sun.strength': 4 })
    expect(at(2)).toEqual({ 'background.blur': 0.9, 'lights.sun.strength': 4 })
    expect(at(4)).toEqual({ 'background.blur': 0.9, 'lights.sun.strength': 4 })
    expect(at(5)).toEqual({ 'lights.sun.strength': 4 })
    expect(at(8)).toEqual({})
    // the base set is what the look keeps where the key says nothing (momentLook: extraSet over volume.set)
    const look = (t: number) => (momentLook(doc, ix, t, null, { raw: { bowerbird: 'lookdev', version: 1, name: 'a', lights: [{ id: 'sun', type: 'sun', direction: [0, -1, 0] }], background: { type: 'environment', blur: 0.1 } }, name: 'a.lookdev.json' }, { scenePath: 'x.scene.json' }).raw.background as Json).blur
    expect([look(1), look(3), look(7)]).toEqual([0.5, 0.9, 0.5])
  })

  it('smooth keys around a null blend only among the values next to them', () => {
    const doc = v3([{ name: '画面', components: { volume: {} } }], { duration: 10, tracks: [
      { object: '画面', component: 'volume', property: 'resolution.height', keys: [
        { t: 0, value: 100, interp: 'smooth' }, { t: 2, value: 200, interp: 'step' }, { t: 3, value: null, interp: 'step' }, { t: 5, value: 400, interp: 'smooth' }, { t: 7, value: 500 }
      ] }
    ] })
    const ix = indexObjects(doc)
    const h = (t: number) => evaluateSceneV3(doc, ix, t).set['resolution.height']
    expect(h(0)).toBe(100)
    expect(h(2.5)).toBe(200)
    expect(h(4)).toBeUndefined()
    expect(h(5)).toBe(400)
    expect(h(6)).toBeCloseTo(450)
    expect(h(9)).toBe(500)
  })

  it('applies a camera volume\'s keys only through that camera', () => {
    const doc = v3([
      { name: 'look', components: { volume: { lookdev: 'a.lookdev.json' } } },
      { name: 'a', components: { camera: { target: [0, 0, 0] }, volume: {} }, position: [0, 0, 5] },
      { name: 'b', components: { camera: { target: [0, 0, 0] } }, position: [0, 0, -5] }
    ], { duration: 4, tracks: [
      { object: 'a', component: 'volume', property: 'resolution.height', keys: [{ t: 0, value: 100 }, { t: 4, value: 300 }] },
      { object: 'look', component: 'volume', property: 'post.steps.vig.strength', keys: [{ t: 0, value: 0.5 }] }
    ], shots: [{ name: 'one', camera: 'a', from: 0, to: 2 }, { name: 'two', camera: 'b', from: 2, to: 4 }] })
    const ix = indexObjects(doc)
    expect(evaluateSceneV3(doc, ix, 1).set).toEqual({ 'resolution.height': 150, 'post.steps.vig.strength': 0.5 })
    const later = evaluateSceneV3(doc, ix, 3)
    expect(later.set).toEqual({ 'post.steps.vig.strength': 0.5 })
    expect(lookSet(ix, later.look, 'a')).toEqual({ 'resolution.height': 250, 'post.steps.vig.strength': 0.5 })
  })

  it('leaves the global keys out under a camera whose volume has its own lookdev; added lights stay', () => {
    const doc = v3([
      { name: 'look', components: { volume: { lookdev: 'a.lookdev.json' } }, children: [{ name: 'sun', components: { light: {} } }] },
      { name: 'lamp', components: { light: { type: 'point' } } },
      { name: 'close', components: { camera: { target: [0, 0, 0] }, volume: { lookdev: 'b.lookdev.json' } }, position: [0, 0, 5] }
    ], { duration: 4, tracks: [
      { object: 'sun', component: 'light', property: 'strength', keys: [{ t: 0, value: 2 }] },
      { object: 'lamp', component: 'light', property: 'strength', keys: [{ t: 0, value: 7 }] },
      { object: 'look', component: 'volume', property: 'resolution.height', keys: [{ t: 0, value: 200 }] }
    ] })
    const m = evaluateSceneV3(doc, indexObjects(doc), 1)
    expect(m.set).toEqual({ 'lights.sun.strength': 2, 'lights.lamp.strength': 7, 'resolution.height': 200 })
    expect(lookSet(indexObjects(doc), m.look, 'close')).toEqual({ 'lights.lamp.strength': 7 })
  })

  it('moves a point light with its moving parent; a patch of the global base without a position stays put', () => {
    const doc = v3([
      { name: 'look', components: { volume: { lookdev: 'a.lookdev.json' } }, children: [{ name: 'sun', components: { light: { strength: 2 } } }] },
      { name: 'cart', children: [{ name: 'lamp', position: [0, 1, 0], components: { light: { type: 'point' } } }] }
    ], { duration: 2, tracks: [
      { object: 'cart', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 2, value: [4, 0, 0] }] },
      { object: 'look', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 2, value: [0, 2, 0] }] }
    ] })
    expect(evaluateSceneV3(doc, indexObjects(doc), 1).set).toEqual({ 'lights.lamp.position': [2, 1, 0] })
  })

  it('turns a light off while the timeline hides it or an ancestor; a light the file turns off stays off', () => {
    const doc = v3([
      { name: 'look', components: { volume: { lookdev: 'a.lookdev.json' } }, children: [{ name: 'sun', components: { light: {} } }] },
      { name: 'lamp', components: { light: { type: 'point' } } },
      { name: 'cart', children: [{ name: 'torch', components: { light: { type: 'spot' } } }] },
      { name: 'off', visible: false, components: { light: { type: 'point' } } },
      { name: 'close', components: { camera: { target: [0, 0, 0] }, volume: { lookdev: 'b.lookdev.json' } }, position: [0, 0, 5] }
    ], { duration: 4, tracks: [
      { object: 'sun', property: 'visible', keys: [{ t: 0, value: true }, { t: 1, value: false }, { t: 2, value: true }] },
      { object: 'lamp', property: 'visible', keys: [{ t: 0, value: false }, { t: 3, value: true }] },
      { object: 'cart', property: 'visible', keys: [{ t: 0, value: true }, { t: 2, value: false }] },
      { object: 'off', property: 'visible', keys: [{ t: 0, value: true }] }
    ] })
    const ix = indexObjects(doc)
    expect(evaluateSceneV3(doc, ix, 0.5).set).toEqual({ 'lights.lamp.enabled': false })
    expect(evaluateSceneV3(doc, ix, 1.5).set).toEqual({ 'lights.sun.enabled': false, 'lights.lamp.enabled': false })
    expect(evaluateSceneV3(doc, ix, 2.5).set).toEqual({ 'lights.lamp.enabled': false, 'lights.torch.enabled': false })
    expect(evaluateSceneV3(doc, ix, 3.5).set).toEqual({ 'lights.torch.enabled': false })
    // a patch of the global base is left out under a camera with its own look; added lights stay
    expect(lookSet(ix, evaluateSceneV3(doc, ix, 1.5).look, 'close')).toEqual({ 'lights.lamp.enabled': false })
    expect(changesLook(doc, ix)).toBe(true)
    expect(lookChangesV3(doc, ix).tracks).toEqual(['lights.sun.enabled', 'lights.lamp.enabled', 'lights.torch.enabled', 'lights.off.enabled'])
    expect(lookTrackFields(doc, ix)['lights.torch.enabled']).toBe('轨道 cart.visible')
  })

  it('a keyed visibility turns the light off in the composed look of that moment', () => {
    const doc = v3([
      { name: 'look', components: { volume: { lookdev: 'a.lookdev.json' } }, children: [{ name: 'sun', components: { light: {} } }] },
      { name: 'lamp', position: [0, 2, 0], components: { light: { type: 'point', power: 50 } } }
    ], { duration: 4, tracks: [
      { object: 'sun', property: 'visible', keys: [{ t: 0, value: true }, { t: 2, value: false }] },
      { object: 'lamp', property: 'visible', keys: [{ t: 0, value: false }, { t: 1, value: true }] }
    ] })
    const ix = indexObjects(doc)
    const base = { raw: { bowerbird: 'lookdev', version: 1, name: 'base', coordinates: 'gltf', lights: [{ id: 'sun', type: 'sun', direction: [0, -1, 0], strength: 3 }] }, name: 'a.lookdev.json' }
    const lit = (t: number) => (momentLook(doc, ix, t, null, base, { scenePath: 's.scene.json' }).raw.lights as Array<{ id: string; enabled?: boolean }>)
      .filter(l => l.enabled !== false).map(l => l.id)
    expect(lit(0.5)).toEqual(['sun'])
    expect(lit(1.5)).toEqual(['sun', 'lamp'])
    expect(lit(2.5)).toEqual(['lamp'])
  })

  it('does not change the document and is repeatable', () => {
    const doc = parseOk(sampleV3()).doc
    const copy = structuredClone(doc)
    const ix = indexObjects(doc)
    const a = evaluateSceneV3(doc, ix, 7.3)
    const b = evaluateSceneV3(doc, ix, 7.3, bindTracks(doc, ix))
    expect(a).toEqual(b)
    expect(doc).toEqual(copy)
  })
})

/* ───────────── version 2 and its conversion agree ───────────── */

/** A version 2 scene with everything that moves: items, cameras, shots with and without a `set`, lights, look tracks. */
function routeLikeV2(): Json {
  return {
    bowerbird: 'scene', version: 2, name: 'route', coordinates: 'gltf',
    lookdev: { base: 'looks/dusk.lookdev.json', lights: [{ id: 'sun', direction: [0.2, -1, 0.1] }], set: { 'post.steps.grade.saturation': 1.1 } },
    defaults: { camera: 'wide', time: 0.5 },
    items: [
      { name: 'walker', file: 'models/puppet.glb', position: [0, 0, 0] },
      { name: 'crate', file: 'models/crate.glb', position: [2, 0, 1], rotation: [0, 30, 0], scale: [1, 2, 1], visible: false },
      { name: 'waver', file: 'models/puppet.glb', clip: 'wave', position: [-2, 0, 0] }
    ],
    cameras: {
      wide: { position: [0, 4, 10], target: [0, 1, 0], fov: 40 },
      follow: { position: [0, 2, 6], target: [0, 1, 0], fov: 30 },
      dock: { projection: 'ortho', position: [5, 5, 5], target: [0, 0, 0], height: 4 }
    },
    timeline: {
      duration: 6, fps: 24,
      tracks: [
        { item: 'walker', property: 'position', interp: 'smooth', keys: [{ t: 0, value: [0, 0, 0] }, { t: 2, value: [1, 0, 2] }, { t: 6, value: [3, 0, 6] }] },
        { item: 'walker', property: 'rotation', keys: [{ t: 0, value: [0, 0, 0] }, { t: 6, value: [0, 90, 0] }] },
        { item: 'crate', property: 'visible', keys: [{ t: 0, value: false }, { t: 3, value: true }] },
        { camera: 'follow', property: 'position', keys: [{ t: 0, value: [0, 2, 6] }, { t: 6, value: [3, 2, 12] }] },
        { camera: 'follow', property: 'target', keys: [{ t: 0, value: [0, 1, 0] }, { t: 6, value: [3, 1, 6] }] },
        { lookdev: 'lights.sun.direction', keys: [{ t: 0, value: [0.2, -1, 0.1] }, { t: 6, value: [-0.2, -1, 0.3] }] },
        { lookdev: 'post.steps.grade.contrast', interp: 'step', keys: [{ t: 0, value: 1 }, { t: 4, value: 1.2 }] },
        { item: 'walker', actions: [{ clip: 'walk', from: 0, to: 4, inPlace: true, sample: 12 }, { clip: 'idle', from: 4, to: 6, offset: 0.25, speed: 0.5, loop: false }] }
      ],
      shots: [
        { name: '开场', camera: 'wide', from: 0, to: 2 },
        { name: '跟拍', camera: 'follow', from: 2, to: 4, set: { 'resolution.height': 180 } },
        { name: '码头', camera: 'dock', from: 4, to: 6 }
      ]
    }
  }
}

const MOMENTS = [0, 0.004, 0.5, 1.3, 2, 2.75, 3.999, 4, 5.21, 6]

function compareAt(legacy: Json, moments: number[]): void {
  const old = parseScene(JSON.stringify(legacy))
  const read = readScene(legacy, 'x.scene.json')
  const doc = read.doc
  const ix = indexObjects(doc)
  const bound = bindTracks(doc, ix)
  const pathOf = new Map<string, string>()
  for (const [p, o] of read.origins!) {
    if (o.kind === 'item') pathOf.set(`item:${o.index ?? old.items.findIndex(i => i.name === o.name)}`, p)
    if (o.kind === 'camera') pathOf.set(`camera:${o.name}`, p)
  }
  const nameOf = (p: string | null) => {
    if (p === null) return null
    const o = read.origins!.get(p)
    return o && 'name' in o ? o.name : p
  }
  for (const t of moments) {
    const a = evaluateScene(old, t)
    const b = evaluateSceneV3(doc, ix, t, bound)
    expect(nameOf(b.camera), `camera at ${t}`).toBe(a.camera)
    expect(b.shot?.name ?? null, `shot at ${t}`).toBe(a.shot)
    for (const it of a.items) {
      const p = pathOf.get(`item:${it.index}`)!
      const tr = b.transforms[p]!
      expect({ position: tr.position, rotation: tr.rotation, scale: tr.scale, visible: tr.visible, pose: b.poses[p] ?? null }, `${p} at ${t}`)
        .toEqual({ position: it.position, rotation: it.rotation, scale: it.scale, visible: it.visible, pose: it.pose })
    }
    for (const [name, cam] of Object.entries(a.cameras)) {
      const p = pathOf.get(`camera:${name}`)!
      const values = valuesOf(ix, b, p)
      expect(values.transform!.position, `${name}.position at ${t}`).toEqual(cam.position)
      expect(values.camera!.target, `${name}.target at ${t}`).toEqual(cam.target)
    }
    // the look: lookdev.set < shot.set < keys, against the global volume < the camera's volume < keys
    const global = ix.get('画面')?.object.components?.volume?.set ?? {}
    const cam = b.camera ? ix.get(b.camera)!.object.components?.volume?.set ?? {} : {}
    const light = Object.fromEntries(Object.entries(b.set).filter(([k]) => k.startsWith('lights.')))
    const oldLight = Object.fromEntries(Object.entries(a.set).filter(([k]) => k.startsWith('lights.')))
    expect({ ...global, ...cam, ...b.set }, `look at ${t}`).toEqual({ ...a.set })
    expect(light).toEqual(oldLight)
  }
}

describe('version 2 and the same scene read as version 3 evaluate alike', () => {
  it('a scene with items, cameras, shots, look tracks and actions, at 10 moments', () => {
    compareAt(routeLikeV2(), MOMENTS)
  })

  it('a real share scene with step camera tracks and a sampled walk, at 10 moments', () => {
    compareAt(shareLikeV2(), [0, 0.008333, 0.01, 3, 4.5, 6, 9.99, 10, 12, 18.53333])
  })

  it('a version 1 scene with a clip on a member', () => {
    const v1 = { bowerbird: 'scene', version: 1, name: 'still', items: [{ name: 'walker', file: 'p.glb', clip: 'wave' }, { name: 'crate', file: 'c.glb', position: [1, 0, 0] }], cameras: { main: { position: [0, 1, 4], target: [0, 1, 0] } } }
    compareAt(v1, [0, 0.4, 1, 2.5, 7])
  })
})
