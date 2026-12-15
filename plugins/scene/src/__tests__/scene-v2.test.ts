/**
 * Scene files version 2 (ADR-113, scenes.md): the scene's look (a LookDev base plus what the scene changes), the
 * default view, the timeline (key tracks, action tracks, shots), item tags and clipFile — strict checking that names
 * the field, version 1 unchanged, schema parity with `scene.v2.schema.json`, and a sentence for every new error code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkScene, parseScene, parseSetPath, SceneError, type SceneDoc, type SceneErrorCode } from '../shared/scene/format'
import type { ItemState, PoseState, SceneState } from '../shared/scene/state'
import { describeSceneError } from '../web/failure'
import { DICTS, en, zh, type Key } from '../web/i18n'

function fails(v: unknown): SceneError {
  try { checkScene(v) } catch (e) { if (e instanceof SceneError) return e; throw e }
  throw new Error('accepted')
}

const v1 = {
  bowerbird: 'scene',
  version: 1,
  items: [{ name: 'boy', file: '../models/boy.glb', clip: 'idle' }, { file: 'models/shore.glb' }],
  cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } }
}

/** A version 2 document with every part, one value of each kind. */
function full(): Record<string, unknown> {
  return {
    bowerbird: 'scene',
    version: 2,
    name: 'dock',
    coordinates: 'gltf',
    lookdev: {
      base: 'share-3x.lookdev.json',
      lights: [
        { id: 'sun', shadow: { size: 8192 } },
        { id: 'lantern', type: 'point', color: '#FFC680', power: 40, position: [0.4, 0.9, 0.6], radius: 0.05, shadow: false }
      ],
      set: { 'shading.default.params.pxSteps': 4 }
    },
    defaults: { camera: 'dock', time: 0, size: [1920, 1080] },
    items: [
      { name: 'shore', file: 'models/shore-hd2.glb' },
      { name: 'dock', file: 'models/dock.glb', position: [-0.33, 0, 0.6], rotation: [0, -28.5, 0] },
      { name: 'boy', file: '../models/boy.glb', scale: 0.9509, tags: ['角色'] }
    ],
    cameras: {
      wide: { projection: 'ortho', position: [-2.75, 6, 7.49], target: [-2.75, 0, -2.9], height: 3.64 },
      follow: { projection: 'ortho', position: [-2.6, 6.45, 8.1], target: [-2.6, 0.45, -2.29], height: 2.73 },
      dock: { projection: 'ortho', position: [0.25, 6, 10.69], target: [0.25, 0, 0.3], height: 3.64 },
      close: { position: [0, 1, 3], target: [0, 1, 0], fov: 30 }
    },
    timeline: {
      duration: 18.53,
      fps: 60,
      tracks: [
        { item: 'boy', property: 'position', interp: 'smooth', keys: [
          { t: 0, value: [-3.05, 0.035, -3.45] },
          { t: 2.8, value: [-2.55, 0.035, -2.75] },
          { t: 17.6, value: [0.02, 0.27, 0.79] }
        ] },
        { item: 'boy', property: 'rotation', keys: [{ t: 0, value: [0, 35, 0] }, { t: 17.6, value: [0, 62, 0], interp: 'step' }] },
        { item: 'boy', actions: [{ clip: 'walk', from: 0, to: 17.6, loop: true, inPlace: true, sample: 12 }] },
        { camera: 'follow', property: 'position', interp: 'step', keys: [{ t: 4.5, value: [-2.6, 6.45, 8.1] }, { t: 4.5167, value: [-2.59, 6.45, 8.11] }] },
        { lookdev: 'lights.sun.direction', keys: [{ t: 0, value: [0.55, -1, 0.2] }, { t: 18.53, value: [0.45, -1, 0.3] }] }
      ],
      shots: [
        { name: '开场', camera: 'wide', from: 0, to: 4.5 },
        { name: '跟拍', camera: 'follow', from: 4.5, to: 12, set: { 'resolution.height': 274 } },
        { name: '码头', camera: 'dock', from: 12, to: 18.53 }
      ]
    }
  }
}

/** `full()` with one part replaced (a shallow edit at a dotted path). */
function edit(pathParts: Array<string | number>, value: unknown): Record<string, unknown> {
  const doc = full()
  let cur = doc as Record<string | number, unknown>
  pathParts.slice(0, -1).forEach(k => { cur = cur[k] as Record<string | number, unknown> })
  const last = pathParts[pathParts.length - 1]!
  if (value === undefined) delete cur[last]
  else cur[last] = value
  return doc
}

const tl = (patch: Record<string, unknown>) => ({ ...full(), timeline: { duration: 10, ...patch } })
const track = (t: Record<string, unknown>) => tl({ tracks: [t] })

describe('version 1 stays as it was', () => {
  it('reads a version 1 file with empty version 2 parts', () => {
    const doc = checkScene(v1)
    expect(doc.version).toBe(1)
    expect(doc.lookdev).toBeNull()
    expect(doc.defaults).toEqual({ camera: null, time: 0, range: null, size: null })
    expect(doc.timeline).toBeNull()
    expect(doc.items.map(i => i.tags)).toEqual([[], []])
    expect(doc.items[0]!.clipFile).toBeUndefined()
  })

  it('says a version 2 field needs version 2, naming the field', () => {
    for (const k of ['lookdev', 'defaults', 'timeline']) {
      expect(fails({ ...v1, [k]: {} })).toMatchObject({ field: k, code: 'v2Field', detail: { field: k } })
    }
    const items = [...v1.items, { file: 'a.glb' }, { file: 'b.glb', tags: ['x'] }]
    expect(fails({ ...v1, items })).toMatchObject({ field: 'items[3].tags', code: 'v2Field', detail: { field: 'tags' } })
    expect(fails({ ...v1, items: [{ file: 'a.glb', clip: 'walk', clipFile: 'a@walk.glb' }] })).toMatchObject({ field: 'items[0].clipFile', code: 'v2Field', detail: { field: 'clipFile' } })
  })

  it('accepts versions 1 and 2 only', () => {
    expect(checkScene({ bowerbird: 'scene', version: 2, items: [] }).version).toBe(2)
    expect(fails({ bowerbird: 'scene', version: 3, items: [] })).toMatchObject({ field: 'version', code: 'version', detail: { supported: '1, 2' } })
    expect(fails({ bowerbird: 'scene', version: '2', items: [] })).toMatchObject({ field: 'version', code: 'version' })
  })
})

describe('a whole version 2 document', () => {
  it('parses the scenes.md example and fills defaults', () => {
    const doc: SceneDoc = parseScene(JSON.stringify(full()))
    expect(doc.version).toBe(2)
    expect(doc.lookdev).toEqual({
      base: 'share-3x.lookdev.json',
      lights: [
        { id: 'sun', shadow: { size: 8192 } },
        { id: 'lantern', type: 'point', color: '#FFC680', power: 40, position: [0.4, 0.9, 0.6], radius: 0.05, shadow: false }
      ],
      set: { 'shading.default.params.pxSteps': 4 }
    })
    expect(doc.defaults).toEqual({ camera: 'dock', time: 0, range: null, size: [1920, 1080] })
    expect(doc.items[2]).toMatchObject({ name: 'boy', scale: [0.9509, 0.9509, 0.9509], tags: ['角色'] })
    expect(doc.items[0]!.tags).toEqual([])
    const t = doc.timeline!
    expect(t.duration).toBe(18.53)
    expect(t.fps).toBe(60)
    expect(t.tracks).toEqual([
      { kind: 'item', item: 'boy', property: 'position', interp: 'smooth', keys: [
        { t: 0, value: [-3.05, 0.035, -3.45] }, { t: 2.8, value: [-2.55, 0.035, -2.75] }, { t: 17.6, value: [0.02, 0.27, 0.79] }
      ] },
      { kind: 'item', item: 'boy', property: 'rotation', interp: 'linear', keys: [{ t: 0, value: [0, 35, 0] }, { t: 17.6, value: [0, 62, 0], interp: 'step' }] },
      { kind: 'actions', item: 'boy', actions: [{ clip: 'walk', from: 0, to: 17.6, offset: 0, speed: 1, loop: true, sample: 12, inPlace: true }] },
      { kind: 'camera', camera: 'follow', property: 'position', interp: 'step', keys: [{ t: 4.5, value: [-2.6, 6.45, 8.1] }, { t: 4.5167, value: [-2.59, 6.45, 8.11] }] },
      { kind: 'lookdev', path: 'lights.sun.direction', interp: 'linear', keys: [{ t: 0, value: [0.55, -1, 0.2] }, { t: 18.53, value: [0.45, -1, 0.3] }] }
    ])
    expect(t.shots).toEqual([
      { name: '开场', camera: 'wide', from: 0, to: 4.5, set: {} },
      { name: '跟拍', camera: 'follow', from: 4.5, to: 12, set: { 'resolution.height': 274 } },
      { name: '码头', camera: 'dock', from: 12, to: 18.53, set: {} }
    ])
  })

  it('a version 2 file without the new parts gets the same empty parts as version 1', () => {
    const doc = checkScene({ bowerbird: 'scene', version: 2, items: [{ file: 'a.glb' }] })
    expect(doc).toMatchObject({ lookdev: null, defaults: { camera: null, time: 0, range: null, size: null }, timeline: null })
  })

  it('does not keep references to the input', () => {
    const raw = full()
    const doc = checkScene(raw)
    ;((raw.lookdev as { lights: Array<Record<string, unknown>> }).lights[0]!).id = 'moon'
    expect(doc.lookdev!.lights[0]!.id).toBe('sun')
  })

  it('names unknown fields at every level', () => {
    expect(fails({ ...full(), extra: 1 })).toMatchObject({ field: 'extra', code: 'unknownField' })
    expect(fails(edit(['lookdev', 'extra'], 1))).toMatchObject({ field: 'lookdev.extra', code: 'unknownField' })
    expect(fails(edit(['defaults', 'extra'], 1))).toMatchObject({ field: 'defaults.extra', code: 'unknownField' })
    expect(fails(edit(['timeline', 'extra'], 1))).toMatchObject({ field: 'timeline.extra', code: 'unknownField' })
    expect(fails(edit(['items', 0, 'extra'], 1))).toMatchObject({ field: 'items[0].extra', code: 'unknownField' })
  })
})

describe('items: tags and clipFile', () => {
  const doc = (item: Record<string, unknown>) => ({ bowerbird: 'scene', version: 2, items: [item] })
  it('reads tags and clipFile', () => {
    expect(checkScene(doc({ file: 'a.glb', clip: 'wave', clipFile: 'a@wave.glb', tags: ['角色', 'npc'] })).items[0]).toMatchObject({ clip: 'wave', clipFile: 'a@wave.glb', tags: ['角色', 'npc'] })
  })
  it('refuses bad tags, and a clipFile without a clip', () => {
    expect(fails(doc({ file: 'a.glb', tags: 'npc' }))).toMatchObject({ field: 'items[0].tags', code: 'type' })
    expect(fails(doc({ file: 'a.glb', tags: ['npc', ''] }))).toMatchObject({ field: 'items[0].tags[1]', code: 'type' })
    expect(fails(doc({ file: 'a.glb', clipFile: '' }))).toMatchObject({ field: 'items[0].clipFile', code: 'type' })
    expect(fails(doc({ file: 'a.glb', clipFile: 'a@wave.glb' }))).toMatchObject({ field: 'items[0].clip', code: 'required' })
  })
})

describe('the look: lookdev', () => {
  it('a string is just the base', () => {
    expect(checkScene({ ...full(), lookdev: 'sample-hd2.lookdev.json' }).lookdev).toEqual({ base: 'sample-hd2.lookdev.json', lights: [], set: {} })
    expect(checkScene({ ...full(), lookdev: { base: 'builtin:studio' } }).lookdev).toEqual({ base: 'builtin:studio', lights: [], set: {} })
  })
  it('needs a base, lights with ids, and set values that can be set', () => {
    expect(fails({ ...full(), lookdev: '' })).toMatchObject({ field: 'lookdev', code: 'type' })
    expect(fails({ ...full(), lookdev: 3 })).toMatchObject({ field: 'lookdev', code: 'type' })
    expect(fails({ ...full(), lookdev: { lights: [] } })).toMatchObject({ field: 'lookdev.base', code: 'required' })
    expect(fails({ ...full(), lookdev: { base: 'a', lights: {} } })).toMatchObject({ field: 'lookdev.lights', code: 'type' })
    expect(fails({ ...full(), lookdev: { base: 'a', lights: ['sun'] } })).toMatchObject({ field: 'lookdev.lights[0]', code: 'type' })
    expect(fails({ ...full(), lookdev: { base: 'a', lights: [{ direction: [0, -1, 0] }] } })).toMatchObject({ field: 'lookdev.lights[0].id', code: 'required' })
    expect(fails({ ...full(), lookdev: { base: 'a', lights: [{ id: ' ' }] } })).toMatchObject({ field: 'lookdev.lights[0].id', code: 'type' })
    expect(fails({ ...full(), lookdev: { base: 'a', set: [] } })).toMatchObject({ field: 'lookdev.set', code: 'type' })
  })
  it('each light id once', () => {
    const lights = [{ id: 'sun', direction: [0, -1, 0] }, { id: 'lamp', type: 'point', position: [0, 1, 0] }, { id: 'sun', enabled: false }]
    expect(fails({ ...full(), lookdev: { base: 'a', lights } })).toMatchObject({
      field: 'lookdev.lights[2].id', code: 'duplicateLight', detail: { id: 'sun', other: 'lookdev.lights[0]' }
    })
  })
  it('set: numbers, booleans, number arrays and #RRGGBB, at a well-formed path', () => {
    const set = { 'a.b': 1, 'post.steps[1].enabled': false, 'lights.sun.direction': [0, -1, 0], 'background.color': '#2a2c31' }
    expect(checkScene({ ...full(), lookdev: { base: 'a', set } }).lookdev!.set).toEqual(set)
    const bad = (v: unknown) => fails({ ...full(), lookdev: { base: 'a', set: { 'x.y': v } } })
    expect(bad('red')).toMatchObject({ field: 'lookdev.set["x.y"]', code: 'type' })
    expect(bad([])).toMatchObject({ field: 'lookdev.set["x.y"]', code: 'type' })
    expect(bad([1, 'a'])).toMatchObject({ field: 'lookdev.set["x.y"][1]', code: 'type' })
    expect(bad({ texture: 'a.png' })).toMatchObject({ field: 'lookdev.set["x.y"]', code: 'type' })
    expect(bad(null)).toMatchObject({ field: 'lookdev.set["x.y"]', code: 'type' })
    expect(bad(Infinity)).toMatchObject({ field: 'lookdev.set["x.y"]', code: 'type' })
    expect(fails({ ...full(), lookdev: { base: 'a', set: { 'post..x': 1 } } })).toMatchObject({ field: 'lookdev.set["post..x"]', code: 'setPath' })
  })
})

describe('set paths', () => {
  it('splits keys at dots and reads [n] as an index', () => {
    expect(parseSetPath('post.steps[1].params.x', 'f')).toEqual([{ key: 'post' }, { key: 'steps' }, { index: 1 }, { key: 'params' }, { key: 'x' }])
    expect(parseSetPath('lights.sun.direction', 'f')).toEqual([{ key: 'lights' }, { key: 'sun' }, { key: 'direction' }])
    expect(parseSetPath('post.steps.edge.params.pxEdgeDark', 'f')).toEqual([{ key: 'post' }, { key: 'steps' }, { key: 'edge' }, { key: 'params' }, { key: 'pxEdgeDark' }])
    expect(parseSetPath('a[0][12]', 'f')).toEqual([{ key: 'a' }, { index: 0 }, { index: 12 }])
    expect(parseSetPath('resolution', 'f')).toEqual([{ key: 'resolution' }])
  })
  it('refuses a malformed path, naming the field and a reason', () => {
    for (const p of ['', '.a', 'a.', 'a..b', '[0].a', 'a[', 'a[x]', 'a[-1]', 'a[1]b', 'a]', 'a.[0]']) {
      let err: unknown
      try { parseSetPath(p, 'lookdev.set["?"]') } catch (e) { err = e }
      expect(err, p).toBeInstanceOf(SceneError)
      expect(err, p).toMatchObject({ field: 'lookdev.set["?"]', code: 'setPath' })
      expect(String((err as SceneError).detail.reason), p).not.toBe('')
    }
  })
})

describe('the default view: defaults', () => {
  it('reads camera, time, range and size', () => {
    expect(checkScene(edit(['defaults'], { camera: 'wide', time: 3, range: [2, 10], size: [640, 360] })).defaults)
      .toEqual({ camera: 'wide', time: 3, range: [2, 10], size: [640, 360] })
    expect(checkScene(edit(['defaults'], {})).defaults).toEqual({ camera: null, time: 0, range: null, size: null })
  })
  it('the camera must be one of the named cameras', () => {
    expect(fails(edit(['defaults', 'camera'], 'main'))).toMatchObject({
      field: 'defaults.camera', code: 'unknownCamera', detail: { camera: 'main', cameras: 'wide, follow, dock, close' }
    })
  })
  it('range is a forward stretch of the timeline, and time lies in it', () => {
    expect(fails(edit(['defaults', 'range'], [5, 2]))).toMatchObject({ field: 'defaults.range[1]', code: 'range' })
    expect(fails(edit(['defaults', 'range'], [5, 5]))).toMatchObject({ field: 'defaults.range[1]', code: 'range' })
    expect(fails(edit(['defaults', 'range'], [0, 30]))).toMatchObject({ field: 'defaults.range[1]', code: 'range', detail: { min: 0, max: 18.53 } })
    expect(fails(edit(['defaults', 'range'], [-1, 3]))).toMatchObject({ field: 'defaults.range[0]', code: 'range' })
    expect(fails(edit(['defaults', 'range'], [1]))).toMatchObject({ field: 'defaults.range', code: 'type' })
    expect(fails(edit(['defaults'], { time: 1, range: [2, 10] }))).toMatchObject({ field: 'defaults.time', code: 'range', detail: { min: 2, max: 10 } })
    expect(fails(edit(['defaults'], { time: 20 }))).toMatchObject({ field: 'defaults.time', code: 'range', detail: { min: 0, max: 18.53 } })
    expect(checkScene(edit(['defaults'], { time: 18.53 })).defaults.time).toBe(18.53)
  })
  it('without a timeline: no range, and time only not below 0', () => {
    const noTl = (d: unknown) => ({ ...full(), timeline: undefined, defaults: d })
    expect(fails(noTl({ range: [0, 1] }))).toMatchObject({ field: 'defaults.range', code: 'needsTimeline' })
    expect(fails(noTl({ time: -1 }))).toMatchObject({ field: 'defaults.time', code: 'range' })
    expect(checkScene(noTl({ time: 120 })).defaults.time).toBe(120)
  })
  it('size is two whole numbers from 1 to 8192', () => {
    expect(fails(edit(['defaults', 'size'], [0, 10]))).toMatchObject({ field: 'defaults.size[0]', code: 'range' })
    expect(fails(edit(['defaults', 'size'], [100, 8193]))).toMatchObject({ field: 'defaults.size[1]', code: 'range' })
    expect(fails(edit(['defaults', 'size'], [10.5, 2]))).toMatchObject({ field: 'defaults.size[0]', code: 'type' })
    expect(fails(edit(['defaults', 'size'], [1, 2, 3]))).toMatchObject({ field: 'defaults.size', code: 'type' })
    expect(checkScene(edit(['defaults', 'size'], [8192, 1])).defaults.size).toEqual([8192, 1])
  })
})

describe('the timeline', () => {
  it('needs a duration above 0; fps defaults to 30 and lies in (0, 240]', () => {
    expect(fails({ ...full(), timeline: {} })).toMatchObject({ field: 'timeline.duration', code: 'required' })
    expect(fails({ ...full(), timeline: { duration: 0 } })).toMatchObject({ field: 'timeline.duration', code: 'range' })
    const t = checkScene({ ...full(), timeline: { duration: 3 } }).timeline
    expect(t).toEqual({ duration: 3, fps: 30, tracks: [], shots: [] })
    expect(fails({ ...full(), timeline: { duration: 3, fps: 0 } })).toMatchObject({ field: 'timeline.fps', code: 'range' })
    expect(fails({ ...full(), timeline: { duration: 3, fps: 241 } })).toMatchObject({ field: 'timeline.fps', code: 'range' })
    expect(checkScene({ ...full(), timeline: { duration: 3, fps: 240 } }).timeline!.fps).toBe(240)
    expect(fails({ ...full(), timeline: { duration: 3, tracks: {} } })).toMatchObject({ field: 'timeline.tracks', code: 'type' })
    expect(fails({ ...full(), timeline: { duration: 3, shots: {} } })).toMatchObject({ field: 'timeline.shots', code: 'type' })
  })
})

describe('key tracks', () => {
  const k = (...ts: number[]) => ts.map(t => ({ t, value: [t, 0, 0] }))
  it('point at exactly one thing', () => {
    expect(fails(track({ property: 'position', keys: k(0) }))).toMatchObject({ field: 'timeline.tracks[0]', code: 'required' })
    expect(fails(track({ item: 'boy', camera: 'wide', property: 'position', keys: k(0) }))).toMatchObject({ field: 'timeline.tracks[0].camera', code: 'unknownField' })
    expect(fails(track({ lookdev: 'a.b', property: 'position', keys: [{ t: 0, value: 1 }] }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'unknownField' })
  })
  it('only the properties each kind has', () => {
    expect(fails(track({ item: 'boy', property: 'fov', keys: [{ t: 0, value: 30 }] }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'enum', detail: { allowed: 'position, rotation, scale, visible' } })
    expect(fails(track({ camera: 'wide', property: 'scale', keys: k(0) }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'enum', detail: { allowed: 'position, target, fov, height' } })
    expect(fails(track({ item: 'boy', keys: k(0) }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'required' })
  })
  it('fov only on a perspective camera, height only on an orthographic one', () => {
    expect(fails(track({ camera: 'wide', property: 'fov', keys: [{ t: 0, value: 30 }] }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'cameraConflict', detail: { projection: 'ortho' } })
    expect(fails(track({ camera: 'close', property: 'height', keys: [{ t: 0, value: 3 }] }))).toMatchObject({ field: 'timeline.tracks[0].property', code: 'cameraConflict', detail: { projection: 'persp' } })
    expect(fails(track({ camera: 'close', property: 'fov', keys: [{ t: 0, value: 200 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'range' })
    expect(fails(track({ camera: 'wide', property: 'height', keys: [{ t: 0, value: 0 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'range' })
    const t = checkScene(track({ camera: 'close', property: 'fov', keys: [{ t: 0, value: 30 }, { t: 2, value: 50 }] })).timeline!.tracks[0]
    expect(t).toEqual({ kind: 'camera', camera: 'close', property: 'fov', interp: 'linear', keys: [{ t: 0, value: 30 }, { t: 2, value: 50 }] })
  })
  it('keys: not empty, t increasing and within the timeline', () => {
    expect(fails(track({ item: 'boy', property: 'position', keys: [] }))).toMatchObject({ field: 'timeline.tracks[0].keys', code: 'type' })
    expect(fails(track({ item: 'boy', property: 'position' }))).toMatchObject({ field: 'timeline.tracks[0].keys', code: 'required' })
    expect(fails(track({ item: 'boy', property: 'position', keys: k(0, 2.8, 2.8) }))).toMatchObject({ field: 'timeline.tracks[0].keys[2].t', code: 'order', detail: { prev: 2.8 } })
    expect(fails(track({ item: 'boy', property: 'position', keys: k(3, 1) }))).toMatchObject({ field: 'timeline.tracks[0].keys[1].t', code: 'order', detail: { prev: 3 } })
    expect(fails(track({ item: 'boy', property: 'position', keys: k(0, 11) }))).toMatchObject({ field: 'timeline.tracks[0].keys[1].t', code: 'range', detail: { min: 0, max: 10 } })
    expect(fails(track({ item: 'boy', property: 'position', keys: k(-1) }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].t', code: 'range' })
    expect(fails(track({ item: 'boy', property: 'position', keys: [{ t: 0 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'required' })
    expect(fails(track({ item: 'boy', property: 'position', keys: [{ t: 0, value: [1, 2, 3], ease: 'in' }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].ease', code: 'unknownField' })
  })
  it('values have the shape of the property; a scale may be one number', () => {
    expect(fails(track({ item: 'boy', property: 'position', keys: [{ t: 0, value: 1 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'type' })
    expect(fails(track({ item: 'boy', property: 'visible', keys: [{ t: 0, value: 1 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'type' })
    expect(fails(track({ item: 'boy', property: 'scale', keys: [{ t: 0, value: 0 }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'range' })
    const s = checkScene(track({ item: 'boy', property: 'scale', keys: [{ t: 0, value: 2 }, { t: 1, value: [1, 2, 3] }] })).timeline!.tracks[0]
    expect(s).toMatchObject({ kind: 'item', property: 'scale', keys: [{ t: 0, value: [2, 2, 2] }, { t: 1, value: [1, 2, 3] }] })
  })
  it('interpolation: step, linear or smooth; visible only step', () => {
    expect(fails(track({ item: 'boy', property: 'position', interp: 'cubic', keys: k(0) }))).toMatchObject({ field: 'timeline.tracks[0].interp', code: 'enum', detail: { allowed: 'step, linear, smooth' } })
    expect(fails(track({ item: 'boy', property: 'position', keys: [{ t: 0, value: [0, 0, 0], interp: 'ease' }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[0].interp', code: 'enum' })
    const vis = checkScene(track({ item: 'boy', property: 'visible', keys: [{ t: 0, value: true }, { t: 1, value: false, interp: 'step' }] })).timeline!.tracks[0]
    expect(vis).toEqual({ kind: 'item', item: 'boy', property: 'visible', interp: 'step', keys: [{ t: 0, value: true }, { t: 1, value: false, interp: 'step' }] })
    expect(fails(track({ item: 'boy', property: 'visible', interp: 'linear', keys: [{ t: 0, value: true }] }))).toMatchObject({ field: 'timeline.tracks[0].interp', code: 'interp' })
    expect(fails(track({ item: 'boy', property: 'visible', keys: [{ t: 0, value: true }, { t: 1, value: false, interp: 'smooth' }] }))).toMatchObject({ field: 'timeline.tracks[0].keys[1].interp', code: 'interp' })
  })
  it('lookdev tracks: a well-formed path and values of one type and shape', () => {
    const lt = (keys: unknown[], p = 'background.params.projectTop') => track({ lookdev: p, keys })
    expect(checkScene(lt([{ t: 0, value: '#FF0000' }, { t: 1, value: '#00ff00' }])).timeline!.tracks[0])
      .toEqual({ kind: 'lookdev', path: 'background.params.projectTop', interp: 'linear', keys: [{ t: 0, value: '#FF0000' }, { t: 1, value: '#00ff00' }] })
    expect(fails(lt([{ t: 0, value: [1, 2, 3] }, { t: 1, value: [1, 2] }]))).toMatchObject({ field: 'timeline.tracks[0].keys[1].value', code: 'type', detail: { expected: 'number[3]' } })
    expect(fails(lt([{ t: 0, value: 1 }, { t: 1, value: true }]))).toMatchObject({ field: 'timeline.tracks[0].keys[1].value', code: 'type', detail: { expected: 'number' } })
    expect(fails(lt([{ t: 0, value: '#FF0000' }, { t: 1, value: 2 }]))).toMatchObject({ field: 'timeline.tracks[0].keys[1].value', code: 'type', detail: { expected: '#RRGGBB' } })
    expect(fails(lt([{ t: 0, value: 'red' }]))).toMatchObject({ field: 'timeline.tracks[0].keys[0].value', code: 'type' })
    expect(fails(lt([{ t: 0, value: 1 }], 'post.steps[x]'))).toMatchObject({ field: 'timeline.tracks[0].lookdev', code: 'setPath' })
  })
})

describe('what tracks and shots point at', () => {
  it('an item that is not there, or a name several items share', () => {
    expect(fails(track({ item: 'girl', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] })))
      .toMatchObject({ field: 'timeline.tracks[0].item', code: 'unknownItem', detail: { item: 'girl', items: 'shore, dock, boy' } })
    const twin = { ...full(), items: [{ name: 'tree', file: 'a.glb' }, { file: 'boy.glb' }, { name: 'tree', file: 'b.glb' }], timeline: { duration: 5, tracks: [{ item: 'tree', property: 'visible', keys: [{ t: 0, value: false }] }] } }
    expect(fails(twin)).toMatchObject({ field: 'timeline.tracks[0].item', code: 'duplicateName', detail: { name: 'tree', items: '0, 2' } })
    // a shared name nobody points at is fine, and unnamed items go by their file name
    expect(() => checkScene({ ...twin, timeline: { duration: 5, tracks: [{ item: 'boy', property: 'visible', keys: [{ t: 0, value: false }] }] } })).not.toThrow()
  })
  it('a camera that is not there', () => {
    expect(fails(track({ camera: 'main', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] })))
      .toMatchObject({ field: 'timeline.tracks[0].camera', code: 'unknownCamera', detail: { camera: 'main', cameras: 'wide, follow, dock, close' } })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'main', from: 0, to: 1 }] })))
      .toMatchObject({ field: 'timeline.shots[0].camera', code: 'unknownCamera', detail: { camera: 'main' } })
  })
  it('one track per property of one thing', () => {
    const pos = { item: 'boy', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] }
    expect(fails(tl({ tracks: [pos, { item: 'dock', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] }, pos] })))
      .toMatchObject({ field: 'timeline.tracks[2]', code: 'duplicateTrack', detail: { other: 'tracks[0]' } })
    const acts = { item: 'boy', actions: [{ clip: 'walk', from: 0, to: 1 }] }
    expect(fails(tl({ tracks: [acts, acts] }))).toMatchObject({ field: 'timeline.tracks[1]', code: 'duplicateTrack', detail: { other: 'tracks[0]' } })
    const cam = { camera: 'wide', property: 'height', keys: [{ t: 0, value: 3 }] }
    expect(fails(tl({ tracks: [cam, cam] }))).toMatchObject({ field: 'timeline.tracks[1]', code: 'duplicateTrack' })
    const look = (p: string) => ({ lookdev: p, keys: [{ t: 0, value: 1 }] })
    expect(fails(tl({ tracks: [look('post.steps[1].ev'), look('post.steps[1].ev')] }))).toMatchObject({ field: 'timeline.tracks[1]', code: 'duplicateTrack' })
    expect(() => checkScene(tl({ tracks: [pos, acts, { ...pos, property: 'rotation' }, look('post.steps[1].ev'), look('post.steps[2].ev')] }))).not.toThrow()
  })
})

describe('action tracks', () => {
  const at = (actions: unknown, item = 'boy') => track({ item, actions })
  it('fill offset, speed, loop and inPlace; keep clipFile and sample', () => {
    const t = checkScene(at([
      { clip: 'walk', from: 0, to: 5.2, loop: true, inPlace: true, sample: 12 },
      { clip: 'wave', clipFile: '../models/boy@wave.glb', from: 5.2, to: 8.5, offset: 0.4, speed: 0.8, loop: false }
    ])).timeline!.tracks[0]
    expect(t).toEqual({
      kind: 'actions', item: 'boy', actions: [
        { clip: 'walk', from: 0, to: 5.2, offset: 0, speed: 1, loop: true, sample: 12, inPlace: true },
        { clip: 'wave', clipFile: '../models/boy@wave.glb', from: 5.2, to: 8.5, offset: 0.4, speed: 0.8, loop: false, inPlace: false }
      ]
    })
  })
  it('each segment: a clip, from before to, inside the timeline, sensible numbers', () => {
    expect(fails(at([{ from: 0, to: 1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].clip', code: 'required' })
    expect(fails(at([{ clip: 'walk', from: 2, to: 1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].to', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 1, to: 1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].to', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 12 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].to', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: -1, to: 1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].from', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, offset: -0.1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].offset', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, speed: 0 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].speed', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, sample: 0 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].sample', code: 'range' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, loop: 'yes' }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].loop', code: 'type' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, inPlace: 1 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].inPlace', code: 'type' })
    expect(fails(at([{ clip: 'walk', from: 0, to: 1, blend: 0.2 }]))).toMatchObject({ field: 'timeline.tracks[0].actions[0].blend', code: 'unknownField' })
    expect(fails(at([]))).toMatchObject({ field: 'timeline.tracks[0].actions', code: 'type' })
    expect(fails(at({}))).toMatchObject({ field: 'timeline.tracks[0].actions', code: 'type' })
  })
  it('segments in order without overlap', () => {
    expect(fails(at([{ clip: 'walk', from: 0, to: 4.5 }, { clip: 'wave', from: 4.2, to: 6 }])))
      .toMatchObject({ field: 'timeline.tracks[0].actions[1]', code: 'overlap', detail: { other: 'actions[0]', from: 4.2, to: 4.5 } })
    expect(fails(at([{ clip: 'walk', from: 5, to: 6 }, { clip: 'wave', from: 1, to: 2 }])))
      .toMatchObject({ field: 'timeline.tracks[0].actions[1].from', code: 'range' })
    expect(() => checkScene(at([{ clip: 'walk', from: 0, to: 4.5 }, { clip: 'wave', from: 4.5, to: 6 }]))).not.toThrow()
  })
  it('an item with an action track cannot also have clip', () => {
    const doc = { ...full(), items: [{ name: 'boy', file: 'boy.glb', clip: 'idle' }], timeline: { duration: 5, tracks: [{ item: 'boy', actions: [{ clip: 'walk', from: 0, to: 1 }] }] } }
    expect(fails(doc)).toMatchObject({ field: 'items[0].clip', code: 'clipAndActions', detail: { item: 'boy' } })
  })
})

describe('shots', () => {
  it('in order, without overlap, each with its own set', () => {
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 0, to: 4.5 }, { name: 'b', camera: 'dock', from: 4.2, to: 6 }] })))
      .toMatchObject({ field: 'timeline.shots[1]', code: 'overlap', detail: { other: 'shots[0]', from: 4.2, to: 4.5 } })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 5, to: 6 }, { name: 'b', camera: 'dock', from: 0, to: 2 }] })))
      .toMatchObject({ field: 'timeline.shots[1].from', code: 'range' })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 0, to: 11 }] }))).toMatchObject({ field: 'timeline.shots[0].to', code: 'range' })
    expect(fails(tl({ shots: [{ camera: 'wide', from: 0, to: 1 }] }))).toMatchObject({ field: 'timeline.shots[0].name', code: 'required' })
    expect(fails(tl({ shots: [{ name: 'a', from: 0, to: 1 }] }))).toMatchObject({ field: 'timeline.shots[0].camera', code: 'required' })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 0, to: 1, set: { 'a..b': 1 } }] }))).toMatchObject({ field: 'timeline.shots[0].set["a..b"]', code: 'setPath' })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 0, to: 1, set: { 'a.b': 'red' } }] }))).toMatchObject({ field: 'timeline.shots[0].set["a.b"]', code: 'type' })
    expect(fails(tl({ shots: [{ name: 'a', camera: 'wide', from: 0, to: 1, look: 'x' }] }))).toMatchObject({ field: 'timeline.shots[0].look', code: 'unknownField' })
  })
  it('each shot name once', () => {
    const shots = [{ name: '开场', camera: 'wide', from: 0, to: 2 }, { name: '跟拍', camera: 'follow', from: 2, to: 4 }, { name: '开场', camera: 'dock', from: 4, to: 6 }]
    expect(fails(tl({ shots }))).toMatchObject({ field: 'timeline.shots[2].name', code: 'duplicateShot', detail: { name: '开场', other: 'timeline.shots[0]' } })
  })
})

describe('scene.v2.schema.json describes both versions like the checker', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../scene.v2.schema.json'), 'utf8'))
  const allowed = (v: unknown) => String(fails(v).detail.allowed)
  type Node = { $ref?: string; properties?: Record<string, unknown>; propertyNames?: { enum: string[] } }
  const deref = (o: Node): Node => (o.$ref ? schema.$defs[o.$ref.replace('#/$defs/', '')] : o)
  const names = (o: Node) => { const d = deref(o); return (d.propertyNames?.enum ?? Object.keys(d.properties ?? {})).join(', ') }
  const byVersion = (n: number) => (schema.oneOf as Node[]).map(deref).find(b => (b.properties!.version as { const: number }).const === n) as {
    properties: { version: { const: number }; items: { items: Node } }
  } & Node
  const v2min = { bowerbird: 'scene', version: 2, items: [{ file: 'a.glb' }] }

  it('one branch per version', () => {
    expect(schema.oneOf).toHaveLength(2)
    expect(names(byVersion(1))).toBe(allowed({ ...v1, zzz: 1 }))
    expect(names(byVersion(2))).toBe(allowed({ ...v2min, zzz: 1 }))
    expect(names(byVersion(1).properties.items.items)).toBe(allowed({ ...v1, items: [{ file: 'a.glb', zzz: 1 }] }))
    expect(names(byVersion(2).properties.items.items)).toBe(allowed({ ...v2min, items: [{ file: 'a.glb', zzz: 1 }] }))
  })
  it('the version 2 parts list the same fields', () => {
    const d = schema.$defs
    expect(names(d.lookdev.oneOf[1])).toBe(allowed({ ...v2min, lookdev: { base: 'a', zzz: 1 } }))
    expect(names(d.defaults)).toBe(allowed({ ...v2min, defaults: { zzz: 1 } }))
    expect(names(d.timeline)).toBe(allowed({ ...v2min, timeline: { duration: 1, zzz: 1 } }))
    const t = (tr: unknown) => allowed({ ...v2min, cameras: { c: { position: [0, 0, 1], target: [0, 0, 0] } }, timeline: { duration: 1, tracks: [tr] } })
    expect(names(d.itemKeyTrack)).toBe(t({ item: 'a', zzz: 1 }))
    expect(names(d.actionTrack)).toBe(t({ item: 'a', actions: [], zzz: 1 }))
    expect(names(d.cameraKeyTrack)).toBe(t({ camera: 'c', zzz: 1 }))
    expect(names(d.lookdevKeyTrack)).toBe(t({ lookdev: 'a', zzz: 1 }))
    expect(names(d.key)).toBe(t({ item: 'a', property: 'visible', keys: [{ zzz: 1 }] }))
    expect(names(d.action)).toBe(t({ item: 'a', actions: [{ zzz: 1 }] }))
    expect(names(d.shot)).toBe(allowed({ ...v2min, timeline: { duration: 1, shots: [{ zzz: 1 }] } }))
    expect(d.timeline.properties.tracks.items.oneOf.map((r: { $ref: string }) => r.$ref)).toEqual(['#/$defs/itemKeyTrack', '#/$defs/actionTrack', '#/$defs/cameraKeyTrack', '#/$defs/lookdevKeyTrack'])
  })
  it('the same enums', () => {
    const d = schema.$defs
    const enumOf = (v: unknown) => String(fails(v).detail.allowed)
    const t = (tr: unknown) => ({ ...v2min, cameras: { c: { position: [0, 0, 1], target: [0, 0, 0] } }, timeline: { duration: 1, tracks: [tr] } })
    expect(d.interp.enum.join(', ')).toBe(enumOf(t({ item: 'a', property: 'position', interp: 'x', keys: [] })))
    expect(d.itemKeyTrack.properties.property.enum.join(', ')).toBe(enumOf(t({ item: 'a', property: 'x' })))
    expect(d.cameraKeyTrack.properties.property.enum.join(', ')).toBe(enumOf(t({ camera: 'c', property: 'x' })))
    expect(d.defaults.properties.size.items).toMatchObject({ type: 'integer', minimum: 1, maximum: 8192 })
    expect(d.timeline.properties.fps).toMatchObject({ exclusiveMinimum: 0, maximum: 240, default: 30 })
  })
})

describe('a sentence for every new error code', () => {
  const codes: Array<[SceneErrorCode, Record<string, string | number>]> = [
    ['v2Field', { field: 'tags' }], ['duplicateName', { name: 'tree', items: '0, 2' }], ['unknownItem', { item: 'girl', items: 'boy, dock' }],
    ['unknownCamera', { camera: 'main', cameras: 'wide, dock' }], ['order', { prev: 2.8 }], ['overlap', { other: 'shots[0]', from: 4.2, to: 4.5 }],
    ['duplicateTrack', { other: 'tracks[0]' }], ['clipAndActions', { item: 'boy' }], ['setPath', { reason: 'empty name' }], ['interp', {}], ['needsTimeline', {}],
    ['duplicateShot', { name: '开场', other: 'timeline.shots[0]' }], ['duplicateLight', { id: 'sun', other: 'lookdev.lights[0]' }]
  ]
  it('in Chinese and English, every placeholder filled', () => {
    for (const [code, detail] of codes) {
      for (const tr of [zh, en]) {
        const s = describeSceneError(new SceneError('timeline.tracks[0]', code, detail), tr)
        expect(s, code).not.toMatch(/[{}]/)
        expect(s, code).not.toContain(`scene.err.${code}`)
        for (const v of Object.values(detail)) expect(s, code).toContain(String(v))
      }
    }
    expect(describeSceneError(new SceneError('items[3].tags', 'v2Field', { field: 'tags' }), zh)).toBe(' 的 items[3].tags：这是 version 2 的字段 tags，把 version 改成 2')
    expect(describeSceneError(new SceneError('timeline.tracks[0].keys[2].t', 'order', { prev: 2.8 }), zh)).toContain('要比上一个关键帧（2.8）大')
    expect(describeSceneError(new SceneError('version', 'version', { supported: '1, 2' }), en)).toContain('1, 2')
    expect(DICTS['zh-CN']['scene.err.duplicateShot']).toBe('分镜名「{name}」和 {other} 重复了')
    expect(DICTS.en['scene.err.duplicateShot']).toBe('Shot name "{name}" is already used by {other}')
    expect(DICTS['zh-CN']['scene.err.duplicateLight']).toBe('光的 id「{id}」和 {other} 重复了')
    expect(DICTS.en['scene.err.duplicateLight']).toBe('Light id "{id}" is already used by {other}')
  })
  it('every message of the phase is in the dictionary, with the same placeholders in English', () => {
    const keys: Key[] = [
      'scene.err.v2Field', 'scene.err.duplicateName', 'scene.err.unknownItem', 'scene.err.unknownCamera', 'scene.err.order', 'scene.err.overlap',
      'scene.err.duplicateTrack', 'scene.err.clipAndActions', 'scene.err.setPath', 'scene.err.interp', 'scene.err.needsTimeline', 'ld.err.duplicateStepId',
      'scene.err.member.ambiguousClip', 'scene.err.member.noClipFile', 'scene.err.member.noRootMotion', 'scene.err.member.twoRoots',
      'scene.err.look.noBase', 'scene.err.look.badBase', 'scene.err.look.noLight', 'scene.err.look.lightType', 'scene.err.look.noPath', 'scene.err.look.valueType', 'scene.err.look.invalid',
      'render.badRange', 'render.rangeOut', 'render.noShot', 'render.noShots', 'render.seqConflict', 'render.tooManyFrames', 'render.noTimeline',
      'look.err.folderTwice', 'render.sum.look', 'render.sum.lookParam', 'render.sum.frames', 'render.sum.still', 'render.warn.idleClips'
    ]
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
    for (const k of keys) {
      expect(DICTS['zh-CN'][k], k).toBeTruthy()
      expect(DICTS.en[k], k).toBeTruthy()
      expect(ph(DICTS.en[k]), k).toEqual(ph(DICTS['zh-CN'][k]))
    }
    expect(DICTS['zh-CN']['scene.err.overlap']).toBe('和 {other} 重叠（{from}–{to} 秒）')
    expect(DICTS.en['render.sum.frames']).toBe('{width}×{height}, {shots} {shots|shot|shots}, {frames} {frames|frame|frames}')
    expect(en('render.sum.frames', { width: 1920, height: 1080, shots: 1, frames: 1 })).toBe('1920×1080, 1 shot, 1 frame')
    expect(en('render.sum.frames', { width: 1920, height: 1080, shots: 3, frames: 24 })).toBe('1920×1080, 3 shots, 24 frames')
  })
})

describe('the evaluated state (types for the timeline cards)', () => {
  it('has the shape the evaluator returns', () => {
    const pose: PoseState = { clip: 'walk', clipFile: null, time: 1.5, loop: true, inPlace: true }
    const item: ItemState = { index: 0, position: [0, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1], visible: true, pose }
    const state: SceneState = { time: 1.5, items: [item], cameras: {}, camera: null, shot: null, set: { 'a.b': 1 } }
    expect(state.items[0]!.pose!.clip).toBe('walk')
  })
})
