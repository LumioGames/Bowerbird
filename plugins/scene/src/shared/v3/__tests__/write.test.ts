import { describe, expect, it } from 'vitest'
import { readScene } from '../../read.js'
import { convertToV3 } from '../convert.js'
import { indexObjects } from '../paths.js'
import { applyEdit, edits, serializeJson, serializeV3 } from '../write.js'
import type { SceneDocV3 } from '../types.js'
import { clone, messageOf, parseOk, sampleV3, shareLikeV2 } from './helpers.js'

const text = (v: unknown): string => serializeJson(v)
const diffLines = (a: string, b: string): number[] => {
  const x = a.split('\n'), y = b.split('\n')
  expect(y.length).toBe(x.length)
  return x.flatMap((l, i) => (l === y[i] ? [] : [i]))
}

describe('serializeV3', () => {
  it('two-space indent, fixed key order, final newline', () => {
    const shuffled = {
      timeline: { shots: [{ to: 2, from: 0, camera: 'c', name: 's' }], tracks: [{ keys: [{ value: 1, t: 0 }], property: 'x', component: 'camera', object: 'o' }], fps: 30, duration: 3 },
      objects: [{ children: [{ name: 'k' }], components: { model: { file: 'a.glb' } }, tags: ['t'], visible: false, scale: 2, rotation: [0, 0, 0], position: [1, 2, 3], name: 'o' }],
      defaults: { time: 0 }, coordinates: 'gltf', name: 'N', version: 3, bowerbird: 'scene'
    } as unknown as SceneDocV3
    const out = serializeV3(shuffled)
    expect(out.endsWith('}\n')).toBe(true)
    expect(out.startsWith('{\n  "bowerbird": "scene",\n  "version": 3,\n  "name": "N",\n  "coordinates": "gltf",\n  "defaults"')).toBe(true)
    const parsed = JSON.parse(out)
    expect(Object.keys(parsed)).toEqual(['bowerbird', 'version', 'name', 'coordinates', 'defaults', 'objects', 'timeline'])
    expect(Object.keys(parsed.objects[0])).toEqual(['name', 'position', 'rotation', 'scale', 'visible', 'tags', 'components', 'children'])
    expect(Object.keys(parsed.timeline)).toEqual(['duration', 'fps', 'tracks', 'shots'])
    expect(Object.keys(parsed.timeline.tracks[0])).toEqual(['object', 'component', 'property', 'keys'])
    expect(Object.keys(parsed.timeline.shots[0])).toEqual(['name', 'camera', 'from', 'to'])
  })

  it('what it writes reads back to the same document', () => {
    const { doc } = parseOk(sampleV3())
    expect(parseOk(JSON.parse(serializeV3(doc))).doc).toEqual(doc)
    const { doc: converted } = convertToV3(shareLikeV2(), 2)
    expect(parseOk(JSON.parse(serializeV3(converted))).doc).toEqual(converted)
  })
})

describe('applyEdit on version 2: stays in version 2 when it fits', () => {
  const src = (): any => shareLikeV2()

  it('moving an item changes only its position (no upgrade)', () => {
    const v2 = src()
    const before = text(v2)
    const r = applyEdit({ json: v2, version: 2 }, edits.setTransform('boy', { position: [9, 0, 9] }))
    expect(r.upgraded).toBe(false)
    expect(r.version).toBe(2)
    const expected = clone(v2)
    expected.items[2].position = [9, 0, 9]
    expect(r.json).toEqual(expected)
    // the text differs in the three numbers of that position and nowhere else
    const after = text(r.json)
    expect(diffLines(before, after)).toHaveLength(3)
    expect(v2).toEqual(src())
  })

  it('rotation and scale of an item; equal three-number scale is written as one number; visible', () => {
    const v2 = src()
    const r = applyEdit({ json: v2, version: 2 }, edits.setTransform('dock', { rotation: [0, 10, 0], scale: [2, 2, 2], visible: false }))
    expect(r.upgraded).toBe(false)
    const items = (r.json as any).items
    expect(items[1]).toMatchObject({ rotation: [0, 10, 0], scale: 2, visible: false })
    const r2 = applyEdit({ json: r.json, version: 2 }, edits.setTransform('dock', { visible: true }))
    expect((r2.json as any).items[1].visible).toBeUndefined()
  })

  it('moving a camera changes its position; a camera cannot be rotated, scaled or hidden in version 2 → upgrade', () => {
    const r = applyEdit({ json: src(), version: 2 }, edits.setTransform('镜头/dock', { position: [1, 2, 3] }))
    expect(r.upgraded).toBe(false)
    expect((r.json as any).cameras.dock.position).toEqual([1, 2, 3])
    const up = applyEdit({ json: src(), version: 2 }, edits.setTransform('镜头/dock', { rotation: [0, 5, 0] }))
    expect(up.upgraded).toBe(true)
    expect(up.version).toBe(3)
    expect(indexObjects(up.json as any).get('镜头/dock')?.object.rotation).toEqual([0, 5, 0])
  })

  it('setCamera: fields, projection switch, near/far removal', () => {
    const v2 = src()
    const r = applyEdit({ json: v2, version: 2 }, edits.setCamera('follow', { height: 3, target: [0, 0, 0], position: [5, 5, 5] }))
    expect(r.upgraded).toBe(false)
    expect((r.json as any).cameras.follow).toMatchObject({ height: 3, target: [0, 0, 0], position: [5, 5, 5], projection: 'ortho' })
    const sw = applyEdit({ json: v2, version: 2 }, edits.setCamera('wide', { projection: 'persp', fov: 50 }))
    expect((sw.json as any).cameras.wide.projection).toBe('persp')
    expect((sw.json as any).cameras.wide.fov).toBe(50)
    expect('height' in (sw.json as any).cameras.wide).toBe(false)
    expect(messageOf(() => applyEdit({ json: src(), version: 2 }, edits.setCamera('boy', { fov: 30 })))).toContain('物体 boy 上没有 camera 组件')
  })

  it('setDefaults: camera, time, lookdev stay in version 2', () => {
    const v2 = src()
    const r = applyEdit({ json: v2, version: 2 }, edits.setDefaults({ camera: '镜头/follow', time: 5, lookdev: 'other.lookdev.json' }))
    expect(r.upgraded).toBe(false)
    expect((r.json as any).defaults).toEqual({ camera: 'follow', time: 5, size: [1944, 1104] })
    expect((r.json as any).lookdev).toEqual({ base: 'other.lookdev.json', set: { 'resolution.height': 368 } })
  })

  it('setDefaults creates `defaults` and `lookdev` in their place when the file has none', () => {
    const v2: any = { bowerbird: 'scene', version: 2, name: 'N', items: [{ name: 'a', file: 'a.glb' }], cameras: { main: { position: [0, 1, 5], target: [0, 0, 0] } } }
    const r = applyEdit({ json: v2, version: 2 }, edits.setDefaults({ camera: 'main', lookdev: 'x.lookdev.json' }))
    expect(r.upgraded).toBe(false)
    expect(Object.keys(r.json as object)).toEqual(['bowerbird', 'version', 'name', 'lookdev', 'defaults', 'items', 'cameras'])
    expect((r.json as any).lookdev).toBe('x.lookdev.json')
  })

  it('version 1 taking defaults or a look becomes version 2, the smallest step up (ADR-113 §4), not 3', () => {
    const v1 = { bowerbird: 'scene', version: 1, items: [{ name: 'a', file: 'a.glb' }], cameras: { main: { position: [0, 1, 5], target: [0, 0, 0] } } }
    const r = applyEdit({ json: v1, version: 1 }, edits.setDefaults({ camera: 'main', time: 1.5 }))
    expect(r).toMatchObject({ version: 2, upgraded: false })
    expect(r.json).toEqual({ ...v1, version: 2, defaults: { camera: 'main', time: 1.5 } })
    expect(Object.keys(r.json as object)).toEqual(['bowerbird', 'version', 'defaults', 'items', 'cameras'])
    const look = applyEdit({ json: v1, version: 1 }, edits.setDefaults({ lookdev: 'builtin:night' }))
    expect(look).toMatchObject({ version: 2, upgraded: false })
    expect((look.json as any).lookdev).toBe('builtin:night')
    // the version 2 file reads (the legacy checker accepts it) and means the same plus what was set
    expect(() => readScene(r.json, 'x.scene.json')).not.toThrow()
    expect(readScene(look.json, 'x.scene.json').sourceVersion).toBe(2)
    expect(v1.version).toBe(1)
    const moved = applyEdit({ json: v1, version: 1 }, edits.setTransform('a', { position: [1, 1, 1] }))
    expect(moved).toMatchObject({ version: 1, upgraded: false })
  })

  it('adding a child object or a component does not fit → version 3, edit applied, result valid', () => {
    const r = applyEdit({ json: src(), version: 2 }, edits.addObject('boy', { name: 'hat', position: [0, 1, 0], components: { model: { file: 'hat.glb' } } }))
    expect(r).toMatchObject({ version: 3, upgraded: true })
    const { doc } = parseOk(r.json)
    expect(indexObjects(doc).get('boy/hat')?.object.components?.model).toEqual({ file: 'hat.glb' })
    const c = applyEdit({ json: src(), version: 2 }, edits.setComponent('shore', 'animator', {}))
    expect(c.upgraded).toBe(true)
  })

  it('the upgraded file is the same as converting first and then editing', () => {
    const viaEdit = applyEdit({ json: src(), version: 2 }, edits.setTransform('镜头', { position: [0, 1, 0] })).json
    const { doc } = convertToV3(src(), 2)
    const direct = applyEdit({ json: JSON.parse(serializeV3(doc)), version: 3 }, edits.setTransform('镜头', { position: [0, 1, 0] })).json
    expect(viaEdit).toEqual(direct)
  })

  it('uses the origins it is given', () => {
    const v2 = src()
    const { origins } = convertToV3(v2, 2)
    const r = applyEdit({ json: v2, version: 2, origins }, edits.setTransform('shore', { position: [1, 0, 0] }))
    expect(r.upgraded).toBe(false)
    expect((r.json as any).items[0].position).toEqual([1, 0, 0])
  })

  it('an unknown or ambiguous path is an error naming it', () => {
    expect(messageOf(() => applyEdit({ json: src(), version: 2 }, edits.setTransform('nobody', { position: [0, 0, 0] })))).toContain('没有物体 nobody')
  })
})

describe('applyEdit on version 3', () => {
  const src = (): any => sampleV3()

  it('setTransform writes the fields; a path or a unique name both find the object', () => {
    const r = applyEdit({ json: src(), version: 3 }, edits.setTransform('follow', { position: [1, 2, 3], scale: [1, 1, 1] }))
    expect(r).toMatchObject({ version: 3, upgraded: false })
    const o = indexObjects(r.json as any).get('镜头/follow')!.object
    expect(o.position).toEqual([1, 2, 3])
    expect(o.scale).toBe(1)
    expect(parseOk(r.json).doc).toBeDefined()
  })

  it('setCamera needs a camera component; position goes to the object', () => {
    const r = applyEdit({ json: src(), version: 3 }, edits.setCamera('镜头/wide', { height: 5, position: [0, 9, 0] }))
    const o = indexObjects(r.json as any).get('镜头/wide')!.object
    expect(o.components?.camera?.height).toBe(5)
    expect(o.position).toEqual([0, 9, 0])
    expect(messageOf(() => applyEdit({ json: src(), version: 3 }, edits.setCamera('boy', { fov: 30 })))).toContain('物体 boy 上没有 camera 组件')
  })

  it('setDefaults: camera must be a camera object; lookdev goes to the global volume, or a new 画面', () => {
    const r = applyEdit({ json: src(), version: 3 }, edits.setDefaults({ camera: 'follow', time: 2, lookdev: 'new.lookdev.json' }))
    expect((r.json as any).defaults).toMatchObject({ camera: '镜头/follow', time: 2 })
    expect(indexObjects(r.json as any).get('画面')?.object.components?.volume?.lookdev).toBe('new.lookdev.json')
    expect(messageOf(() => applyEdit({ json: src(), version: 3 }, edits.setDefaults({ camera: 'boy' })))).toContain('boy 上没有 camera 组件')
    const bare = { bowerbird: 'scene', version: 3, objects: [{ name: '画面' }] }
    const b = applyEdit({ json: bare, version: 3 }, edits.setDefaults({ lookdev: 'x.lookdev.json', time: 1 }))
    expect((b.json as any).objects.map((o: any) => o.name)).toEqual(['画面2', '画面'])
    expect(Object.keys(b.json as object)).toEqual(['bowerbird', 'version', 'defaults', 'objects'])
  })

  it('addObject: under a parent or at the top; same-level names stay unique', () => {
    const r = applyEdit({ json: src(), version: 3 }, edits.addObject('镜头', { name: 'extra', components: { camera: { fov: 30 } } }))
    expect(indexObjects(r.json as any).get('镜头/extra')).toBeDefined()
    const top = applyEdit({ json: src(), version: 3 }, edits.addObject(null, { name: 'rock', components: { model: { file: 'r.glb' } } }))
    expect((top.json as any).objects.at(-1).name).toBe('rock')
    expect(messageOf(() => applyEdit({ json: src(), version: 3 }, edits.addObject(null, { name: 'boy' })))).toContain('同一层里不能重名')
    expect(messageOf(() => applyEdit({ json: src(), version: 3 }, edits.addObject(null, { name: 'a/b' })))).toContain('不能是空的或含 "/"')
  })

  it('setComponent sets or removes one component', () => {
    const r = applyEdit({ json: src(), version: 3 }, edits.setComponent('boy', 'animator', { clip: 'idle' }))
    expect(indexObjects(r.json as any).get('boy')?.object.components?.animator).toEqual({ clip: 'idle' })
    const gone = applyEdit({ json: r.json, version: 3 }, edits.setComponent('boy', 'animator', null))
    expect(indexObjects(gone.json as any).get('boy')?.object.components?.animator).toBeUndefined()
  })

  it('does not change its input', () => {
    const s = src()
    const before = JSON.stringify(s)
    applyEdit({ json: s, version: 3 }, edits.setTransform('boy', { position: [0, 0, 0] }))
    expect(JSON.stringify(s)).toBe(before)
  })
})
