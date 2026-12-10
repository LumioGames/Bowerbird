import { describe, expect, it } from 'vitest'
import { convertToV3, convertDetailed } from '../convert.js'
import { describeUpgrade } from '../summary.js'
import { indexObjects } from '../paths.js'
import { parseSceneV3 } from '../parse.js'
import { clone, parseOk, shareLikeV2 } from './helpers.js'

const miniV2 = (extra: Record<string, unknown> = {}): any => ({
  bowerbird: 'scene', version: 2, coordinates: 'gltf',
  items: [{ name: 'a', file: 'a.glb' }],
  cameras: { main: { projection: 'persp', position: [0, 1, 5], target: [0, 0, 0], fov: 35 } },
  ...extra
})
const find = (doc: any, path: string): any => indexObjects(doc).get(path)?.object

describe('convertToV3: the mapping table', () => {
  it('lookdev as a string → object 画面 with volume.lookdev', () => {
    const { doc, origins } = convertToV3(miniV2({ lookdev: 'looks/dusk.lookdev.json' }), 2)
    expect(doc.objects[0]).toEqual({ name: '画面', components: { volume: { lookdev: 'looks/dusk.lookdev.json' } } })
    expect(origins.get('画面')).toEqual({ kind: 'volume' })
  })

  it('lookdev {base, set, lights}: set on the volume, each light a child named by id with position on the object', () => {
    const { doc, origins } = convertToV3(miniV2({
      lookdev: { base: 'b.lookdev.json', set: { 'resolution.height': 240 }, lights: [{ id: 'sun', direction: [0, -1, 0] }, { id: 'lamp', type: 'point', position: [1, 2, 3], color: '#ffeedd', power: 5 }] }
    }), 2)
    expect(doc.objects[0]?.components?.volume).toEqual({ lookdev: 'b.lookdev.json', set: { 'resolution.height': 240 } })
    expect(doc.objects[0]?.children).toEqual([
      { name: 'sun', components: { light: { direction: [0, -1, 0] } } },
      { name: 'lamp', position: [1, 2, 3], components: { light: { type: 'point', color: '#ffeedd', power: 5 } } }
    ])
    expect(origins.get('画面/lamp')).toEqual({ kind: 'light', id: 'lamp', index: 1 })
  })

  it('no lookdev → no 画面 object', () => {
    expect(convertToV3(miniV2(), 2).doc.objects.map(o => o.name)).toEqual(['a', '镜头'])
  })

  it('items → objects: transform, visible, tags on the object; file is the model component; clip (and clipFile) or an action track adds animator', () => {
    const v2 = miniV2({
      items: [
        { name: 'boy', file: 'boy.glb', position: [1, 2, 3], rotation: [0, 90, 0], scale: [1, 2, 1], visible: false, tags: ['角色'], clip: 'idle', clipFile: 'boy.anim.glb' },
        { name: 'dog', file: 'dog.glb' },
        { file: 'models/tree-cloud.glb' },
        { name: 'rock', file: 'rock.glb', tags: [] }
      ],
      timeline: { duration: 4, tracks: [{ item: 'dog', actions: [{ clip: 'walk', from: 0, to: 4 }] }], shots: [] }
    })
    const { doc, origins } = convertToV3(v2, 2)
    expect(doc.objects[0]).toEqual({
      name: 'boy', position: [1, 2, 3], rotation: [0, 90, 0], scale: [1, 2, 1], visible: false, tags: ['角色'],
      components: { model: { file: 'boy.glb' }, animator: { clip: 'idle', clipFile: 'boy.anim.glb' } }
    })
    expect(doc.objects[1]).toEqual({ name: 'dog', components: { model: { file: 'dog.glb' }, animator: {} } })
    expect(doc.objects[2]?.name).toBe('tree-cloud')
    expect(doc.objects[3]).toEqual({ name: 'rock', components: { model: { file: 'rock.glb' } } })
    expect(origins.get('boy')).toEqual({ kind: 'item', name: 'boy', index: 0 })
  })

  it('cameras → group 镜头; position on the object, the rest is the camera component', () => {
    const { doc, origins } = convertToV3(miniV2({ cameras: {
      wide: { position: [0, 1, 5], target: [0, 0, 0], fov: 40, near: 0.1 },
      top: { position: [0, 9, 0], target: [0, 0, 1], height: 3 }
    } }), 2)
    const group = doc.objects.find(o => o.name === '镜头')!
    expect(group.components).toBeUndefined()
    expect(group.children).toEqual([
      { name: 'wide', position: [0, 1, 5], components: { camera: { projection: 'persp', fov: 40, near: 0.1, target: [0, 0, 0] } } },
      { name: 'top', position: [0, 9, 0], components: { camera: { projection: 'ortho', height: 3, target: [0, 0, 1] } } }
    ])
    expect(origins.get('镜头')).toEqual({ kind: 'group' })
    expect(origins.get('镜头/top')).toEqual({ kind: 'camera', name: 'top' })
  })

  it('tracks: item / camera position / camera other / lookdev lights path / lookdev other / actions', () => {
    const v2 = miniV2({
      lookdev: { base: 'b.lookdev.json', lights: [{ id: 'sun' }] },
      timeline: {
        duration: 10, fps: 24,
        tracks: [
          { item: 'a', property: 'position', interp: 'smooth', keys: [{ t: 0, value: [0, 0, 0] }] },
          { item: 'a', actions: [{ clip: 'walk', from: 0, to: 5, sample: 12 }] },
          { camera: 'main', property: 'position', keys: [{ t: 0, value: [0, 1, 5] }] },
          { camera: 'main', property: 'target', interp: 'step', keys: [{ t: 0, value: [0, 0, 0] }] },
          { camera: 'main', property: 'fov', keys: [{ t: 0, value: 30 }] },
          { lookdev: 'lights.sun.direction', keys: [{ t: 0, value: [0, -1, 0] }] },
          { lookdev: 'post.steps.grade.saturation', keys: [{ t: 0, value: 1 }] }
        ],
        shots: []
      }
    })
    const { doc } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks).toEqual([
      { object: 'a', property: 'position', interp: 'smooth', keys: [{ t: 0, value: [0, 0, 0] }] },
      { object: 'a', component: 'animator', clips: [{ clip: 'walk', from: 0, to: 5, sample: 12 }] },
      { object: '镜头/main', property: 'position', keys: [{ t: 0, value: [0, 1, 5] }] },
      { object: '镜头/main', component: 'camera', property: 'target', interp: 'step', keys: [{ t: 0, value: [0, 0, 0] }] },
      { object: '镜头/main', component: 'camera', property: 'fov', keys: [{ t: 0, value: 30 }] },
      { object: '画面/sun', component: 'light', property: 'direction', keys: [{ t: 0, value: [0, -1, 0] }] },
      { object: '画面', component: 'volume', property: 'post.steps.grade.saturation', keys: [{ t: 0, value: 1 }] }
    ])
    expect(doc.timeline?.fps).toBe(24)
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('a lights.<id> track for a light the scene never patched stays a LookDev path on the volume (the base drawn may lack it)', () => {
    const { doc, origins } = convertToV3(miniV2({
      lookdev: 'b.lookdev.json',
      timeline: { duration: 2, tracks: [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 1, value: 2 }] }], shots: [] }
    }), 2)
    expect(find(doc, '画面/sun')).toBeUndefined()
    expect(origins.has('画面/sun')).toBe(false)
    expect(doc.timeline!.tracks).toEqual([{ object: '画面', component: 'volume', property: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 1, value: 2 }] }])
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('a lights.<id> track for a light the scene patches keys that light object', () => {
    const { doc } = convertToV3(miniV2({
      lookdev: { base: 'b.lookdev.json', lights: [{ id: 'sun', strength: 2 }] },
      timeline: { duration: 2, tracks: [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 1, value: 2 }] }], shots: [] }
    }), 2)
    expect(doc.timeline!.tracks).toEqual([{ object: '画面/sun', component: 'light', property: 'strength', keys: [{ t: 0, value: 1 }, { t: 1, value: 2 }] }])
  })

  it('shots lose set; their camera becomes a path; defaults.camera becomes a path', () => {
    const { doc } = convertToV3(miniV2({
      defaults: { camera: 'main', time: 1, range: [0, 4], size: [640, 360] },
      timeline: { duration: 5, tracks: [], shots: [{ name: 's', camera: 'main', from: 0, to: 4 }] }
    }), 2)
    expect(doc.timeline?.shots).toEqual([{ name: 's', camera: '镜头/main', from: 0, to: 4 }])
    expect(doc.defaults).toEqual({ camera: '镜头/main', time: 1, range: [0, 4], size: [640, 360] })
  })

  it('version 1: items and cameras only, no defaults, no timeline', () => {
    const v1 = { bowerbird: 'scene', version: 1, name: 'Still', items: [{ name: 'w', file: 'w.glb', clip: 'wave' }], cameras: { main: { position: [2, 1, 4], target: [0, 0, 0] } } }
    const { doc } = convertToV3(v1, 1)
    expect(doc.name).toBe('Still')
    expect(doc.coordinates).toBe('gltf')
    expect(doc.defaults).toBeUndefined()
    expect(doc.timeline).toBeUndefined()
    expect(find(doc, 'w').components.animator).toEqual({ clip: 'wave' })
    expect(find(doc, '镜头/main').components.camera.projection).toBe('persp')
    expect(() => parseOk(doc)).not.toThrow()
  })
})

describe('convertToV3: a shot\'s set becomes step keys that end in null (version 2 meaning, D1)', () => {
  const withShots = (shots: any[], extra: any = {}): any => miniV2({
    lookdev: { base: 'b.lookdev.json', set: { 'resolution.height': 368 } },
    cameras: {
      wide: { position: [0, 1, 5], target: [0, 0, 0], fov: 35 },
      follow: { position: [1, 1, 5], target: [1, 0, 0], fov: 35 }
    },
    timeline: { duration: 20, tracks: [], shots },
    ...extra
  })

  it('never a camera volume, even when every shot of a camera writes the same set', () => {
    const v2 = withShots([
      { name: 'a', camera: 'wide', from: 0, to: 4 },
      { name: 'b', camera: 'follow', from: 4, to: 8, set: { 'resolution.height': 276 } },
      { name: 'c', camera: 'follow', from: 8, to: 12, set: { 'resolution.height': 276 } }
    ])
    const { doc } = convertToV3(v2, 2)
    expect(find(doc, '镜头/follow').components.volume).toBeUndefined()
    expect(find(doc, '镜头/wide').components.volume).toBeUndefined()
    // the two shots back to back: one key at their shared time with the later one's value, null where none follows
    expect(doc.timeline?.tracks).toEqual([{
      object: '画面', component: 'volume', property: 'resolution.height', interp: 'step',
      keys: [{ t: 0, value: null }, { t: 4, value: 276 }, { t: 8, value: 276 }, { t: 12, value: null }]
    }])
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('the value at the shot start, null at its end; no base value is needed', () => {
    const v2 = withShots([
      { name: 'a', camera: 'wide', from: 0, to: 4 },
      { name: 'b', camera: 'follow', from: 4, to: 8, set: { 'resolution.height': 276 } },
      { name: 'c', camera: 'follow', from: 8, to: 12 }
    ])
    const r = convertDetailed(v2, 2)
    expect(r.lost).toEqual([])
    expect(r.doc.timeline?.tracks).toEqual([{
      object: '画面', component: 'volume', property: 'resolution.height', interp: 'step',
      keys: [{ t: 0, value: null }, { t: 4, value: 276 }, { t: 8, value: null }]
    }])
    expect(() => parseOk(r.doc)).not.toThrow()
  })

  it('back to back with different values: the later shot\'s value replaces the null at the shared time; a shot from 0 needs no leading null', () => {
    const v2 = withShots([
      { name: 'b', camera: 'follow', from: 0, to: 4, set: { 'resolution.height': 276 } },
      { name: 'c', camera: 'follow', from: 4, to: 8, set: { 'resolution.height': 200 } }
    ])
    const { doc } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks[0]).toMatchObject({ keys: [{ t: 0, value: 276 }, { t: 4, value: 200 }, { t: 8, value: null }] })
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('a path the scene set does not name converts all the same', () => {
    const v2 = withShots([{ name: 'b', camera: 'wide', from: 2, to: 4, set: { 'background.color': '#112233' } }, { name: 'c', camera: 'wide', from: 4, to: 6 }])
    const r = convertDetailed(v2, 2)
    expect(r.lost).toEqual([])
    expect(r.doc.timeline?.tracks[0]).toMatchObject({ property: 'background.color', keys: [{ t: 0, value: null }, { t: 2, value: '#112233' }, { t: 4, value: null }] })
  })

  it('shots without a lookdev: step keys on a 画面 object that has no look of its own', () => {
    const v2 = miniV2({
      cameras: { wide: { position: [0, 1, 5], target: [0, 0, 0] }, other: { position: [0, 1, 6], target: [0, 0, 0] } },
      timeline: { duration: 10, tracks: [], shots: [
        { name: 'x', camera: 'wide', from: 0, to: 2, set: { 'resolution.height': 100 } },
        { name: 'y', camera: 'wide', from: 2, to: 4 }
      ] }
    })
    const r = convertDetailed(v2, 2)
    expect(find(r.doc, '画面').components.volume).toEqual({})
    expect(r.doc.timeline?.tracks[0]).toMatchObject({ keys: [{ t: 0, value: 100 }, { t: 2, value: null }] })
    expect(() => parseOk(r.doc)).not.toThrow()
  })

  it('a light field a light keys goes onto the light object of a light the file patches; any other light path stays on the volume', () => {
    const v2 = withShots([
      { name: 'b', camera: 'wide', from: 1, to: 3, set: { 'lights.sun.strength': 4, 'lights.sun.enabled': false } }
    ], { lookdev: { base: 'b.lookdev.json', lights: [{ id: 'sun' }] } })
    const { doc } = convertToV3(v2, 2)
    expect(find(doc, '画面/sun')).toEqual({ name: 'sun', components: { light: {} } })
    expect(doc.timeline?.tracks).toEqual([
      { object: '画面/sun', component: 'light', property: 'strength', interp: 'step', keys: [{ t: 0, value: null }, { t: 1, value: 4 }, { t: 3, value: null }] },
      { object: '画面', component: 'volume', property: 'lights.sun.enabled', interp: 'step', keys: [{ t: 0, value: null }, { t: 1, value: false }, { t: 3, value: null }] }
    ])
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('a shot set on a light the file does not patch stays a LookDev path on the volume: only that shot needs the light (version 2)', () => {
    const v2 = withShots([{ name: 'b', camera: 'wide', from: 1, to: 3, set: { 'lights.key.strength': 4 } }])
    const { doc, notes } = convertDetailed(v2, 2)
    expect(find(doc, '画面/key')).toBeUndefined()
    expect(doc.timeline?.tracks).toEqual([
      { object: '画面', component: 'volume', property: 'lights.key.strength', interp: 'step', keys: [{ t: 0, value: null }, { t: 1, value: 4 }, { t: 3, value: null }] }
    ])
    expect(notes.join('\n')).toContain('分镜「b」的 set「lights.key.strength」→ 物体「画面」上的 step 关键帧')
  })

  it('a lookdev track on the same path wins at every moment in version 2: that shot set is not carried over (and said so)', () => {
    const v2 = withShots([{ name: 'b', camera: 'wide', from: 1, to: 3, set: { 'background.blur': 0.9, 'resolution.height': 100 } }])
    v2.timeline.tracks = [{ lookdev: 'background.blur', keys: [{ t: 0, value: 0.1 }, { t: 5, value: 0.2 }] }]
    const r = convertDetailed(v2, 2)
    expect(r.lost).toEqual([])
    expect(r.doc.timeline?.tracks).toEqual([
      { object: '画面', component: 'volume', property: 'resolution.height', interp: 'step', keys: [{ t: 0, value: null }, { t: 1, value: 100 }, { t: 3, value: null }] },
      { object: '画面', component: 'volume', property: 'background.blur', keys: [{ t: 0, value: 0.1 }, { t: 5, value: 0.2 }] }
    ])
    expect(r.notes).toContain('分镜「b」的 set「background.blur」被同一项的 lookdev 轨道盖住（version 2 里也不起作用），不带过去')
  })

  it('shot step tracks go in front of the lookdev tracks (the order version 2 put values in)', () => {
    const v2 = withShots([{ name: 'b', camera: 'wide', from: 1, to: 3, set: { 'resolution.height': 100 } }])
    v2.timeline.tracks = [
      { item: 'a', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] },
      { lookdev: 'post.steps.grade.saturation', keys: [{ t: 0, value: 1 }] }
    ]
    const { doc } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks.map(t => (t as any).property)).toEqual(['position', 'resolution.height', 'post.steps.grade.saturation'])
  })

  it('a lookdev light path no light keys (enabled) goes onto the volume, so the version 2 file still reads', () => {
    const v2 = withShots([])
    v2.timeline.tracks = [{ lookdev: 'lights.sun.enabled', interp: 'step', keys: [{ t: 0, value: true }, { t: 2, value: false }] }]
    const { doc } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks).toEqual([{ object: '画面', component: 'volume', property: 'lights.sun.enabled', interp: 'step', keys: [{ t: 0, value: true }, { t: 2, value: false }] }])
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('two shots spelling one path two ways share one track (C1: the file still reads)', () => {
    const v2 = withShots([
      { name: 'a', camera: 'wide', from: 0, to: 2, set: { 'post.steps[1].ev': -2 } },
      { name: 'b', camera: 'follow', from: 4, to: 6, set: { 'post.steps[01].ev': -4 } }
    ])
    const { doc, tracks } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks).toEqual([{
      object: '画面', component: 'volume', property: 'post.steps[1].ev', interp: 'step',
      keys: [{ t: 0, value: -2 }, { t: 2, value: null }, { t: 4, value: -4 }, { t: 6, value: null }]
    }])
    // each shot keeps its own spelling for the errors that name it
    expect(tracks).toEqual([{ kind: 'shots', shots: [{ index: 0, path: 'post.steps[1].ev' }, { index: 1, path: 'post.steps[01].ev' }] }])
    expect(() => parseOk(doc)).not.toThrow()
    expect(convertDetailed(v2, 2).lost).toEqual([])
  })

  it('a value of another kind than the light field takes stays a LookDev path on the volume (the file still reads; its moment is refused, as in version 2)', () => {
    const v2 = withShots([{ name: 'a', camera: 'wide', from: 0, to: 2, set: { 'lights.sun.color': 5 } }], { lookdev: { base: 'b.lookdev.json', lights: [{ id: 'sun' }, { id: 'key' }] } })
    v2.timeline.tracks = [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: true }] }, { lookdev: 'lights.key.strength', keys: [{ t: 0, value: 2 }] }]
    const { doc } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks.map(t => [t.object, (t as any).component, (t as any).property])).toEqual([
      ['画面', 'volume', 'lights.sun.color'], ['画面', 'volume', 'lights.sun.strength'], ['画面/key', 'light', 'strength']
    ])
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('every track says where it came from: the file\'s track index, or the shots that set the path', () => {
    const v2 = withShots([{ name: 'b', camera: 'wide', from: 1, to: 3, set: { 'resolution.height': 100 } }, { name: 'c', camera: 'wide', from: 3, to: 5, set: { 'resolution.height': 200 } }])
    v2.timeline.tracks = [
      { item: 'a', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] },
      { lookdev: 'post.steps.grade.saturation', keys: [{ t: 0, value: 1 }] }
    ]
    const { doc, tracks } = convertToV3(v2, 2)
    expect(doc.timeline?.tracks).toHaveLength(3)
    expect(tracks).toEqual([
      { kind: 'track', index: 0 },
      { kind: 'shots', shots: [{ index: 0, path: 'resolution.height' }, { index: 1, path: 'resolution.height' }] },
      { kind: 'track', index: 1 }
    ])
  })
})

describe('convertToV3: names', () => {
  it('「画面」and「镜头」taken by a member: a number is appended', () => {
    const v2 = miniV2({
      lookdev: 'b.lookdev.json',
      items: [{ name: '画面', file: 'a.glb' }, { name: '镜头', file: 'b.glb' }, { name: '镜头2', file: 'c.glb' }],
      defaults: { camera: 'main' }
    })
    const { doc, origins } = convertToV3(v2, 2)
    expect(doc.objects.map(o => o.name)).toEqual(['画面2', '画面', '镜头', '镜头2', '镜头3'])
    expect(origins.get('画面2')).toEqual({ kind: 'volume' })
    expect(origins.get('镜头3')).toEqual({ kind: 'group' })
    expect(doc.defaults?.camera).toBe('镜头3/main')
    expect(() => parseOk(doc)).not.toThrow()
  })

  it('repeated item names and names with "/" become valid distinct object names; tracks follow the first', () => {
    const v2 = miniV2({
      items: [{ name: 'a/b', file: 'x.glb' }, { name: 'crate', file: 'c.glb' }, { name: 'crate', file: 'c.glb' }],
      timeline: { duration: 2, tracks: [{ item: 'a/b', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] }], shots: [] }
    })
    const { doc, origins } = convertToV3(v2, 2)
    expect(doc.objects.slice(0, 3).map(o => o.name)).toEqual(['a-b', 'crate', 'crate2'])
    expect(doc.timeline?.tracks[0]).toMatchObject({ object: 'a-b' })
    expect(origins.get('crate2')).toEqual({ kind: 'item', name: 'crate', index: 2 })
    expect(() => parseOk(doc)).not.toThrow()
  })
})

describe('convertToV3: real-looking scenes become valid version 3', () => {
  it('the reduced copy of a shared video scene (3 cameras, boy tracks and walk, set only on 跟拍)', () => {
    const v2 = shareLikeV2()
    const { doc } = convertToV3(v2, 2)
    expect(doc.objects.map(o => o.name)).toEqual(['画面', 'shore', 'dock', 'boy', '镜头'])
    expect(find(doc, '镜头/follow').components.volume).toBeUndefined()
    expect(find(doc, '镜头/wide').components.volume).toBeUndefined()
    expect(find(doc, 'boy').components.animator).toEqual({})
    expect(doc.defaults).toEqual({ camera: '镜头/wide', time: 0, size: [1944, 1104] })
    expect(doc.timeline?.tracks.map(t => (t as any).object + (('component' in t && t.component) ? '·' + t.component : '') + ((t as any).property ? '.' + (t as any).property : ''))).toEqual([
      '镜头/wide.position', '镜头/wide·camera.target', '镜头/follow.position', '镜头/follow·camera.target', '镜头/dock.position',
      'boy.position', 'boy.rotation', 'boy·animator', '画面·volume.resolution.height'
    ])
    expect((doc.timeline?.tracks.at(-1) as any).keys).toEqual([{ t: 0, value: null }, { t: 4.5, value: 276 }, { t: 12, value: null }])
    expect(doc.timeline?.shots.map(s => s.camera)).toEqual(['镜头/wide', '镜头/follow', '镜头/dock'])
    const { doc: back, notices } = parseOk(doc)
    expect(notices).toEqual([])
    expect(back.timeline?.shots).toHaveLength(3)
  })

  it('the stage sample scenes from fixtures/scripts/lib/stage.mjs (route v2, still v1, twins v2)', async () => {
    const path = '../../../../../../fixtures/scripts/lib/stage.mjs'
    const { stageFiles } = (await import(/* @vite-ignore */ new URL(path, import.meta.url).href)) as { stageFiles(): Map<string, Uint8Array> }
    const files = stageFiles()
    const read = (name: string): any => JSON.parse(new TextDecoder().decode(files.get(name)))
    for (const [name, version] of [['route', 2], ['still', 1], ['twin-a', 2], ['twin-b', 2]] as const) {
      const v2 = read(`stage/${name}.scene.json`)
      expect(v2.version).toBe(version)
      const { doc } = convertToV3(v2, version)
      expect(() => parseSceneV3(clone(doc), `${name}.scene.json`), name).not.toThrow()
    }
    const route = convertToV3(read('stage/route.scene.json'), 2).doc
    expect(find(route, '画面/sun')).toEqual({ name: 'sun', components: { light: { direction: [-0.4, -1, 0.3] } } })
    expect(find(route, '镜头/follow').components.volume).toBeUndefined()
    expect(route.timeline?.tracks.find(t => (t as any).property === 'resolution.height')).toMatchObject({ object: '画面', component: 'volume', interp: 'step' })
    expect(find(route, 'walker').tags).toEqual(['角色'])
    expect(route.timeline?.tracks.some(t => (t as any).object === '画面/sun' && (t as any).property === 'direction')).toBe(true)
    expect(route.defaults).toEqual({ camera: '镜头/wide', time: 0, range: [0, 6], size: [640, 360] })
  })
})

describe('describeUpgrade', () => {
  it('lists each change in Chinese', () => {
    const lines = describeUpgrade(shareLikeV2(), 2)
    expect(lines[0]).toBe('version 2 → 3')
    expect(lines).toContain('lookdev「sample-hd2.lookdev.json」→ 物体「画面」，挂 volume 组件（lookdev 写底子，set 的 1 项照搬）')
    expect(lines).toContain('分镜「跟拍」的 set「resolution.height」→ 物体「画面」上的 step 关键帧（分镜开始时设，结束时写 null：交回画面自己的值）')
    expect(lines).toContain('cameras「follow」→ 物体「镜头/follow」：position 成为物体位置，其余是 camera 组件')
    expect(lines).toContain('defaults.camera「wide」→「镜头/wide」')
    expect(lines.some(l => l.startsWith('items「boy」→ 物体「boy」') && l.includes('animator'))).toBe(true)
    expect(lines).toContain('分镜的画面改动在分镜播放时生效，不管用哪个镜头出图，和 version 2 一样')
    expect(lines.some(l => l.includes('转到自由镜头') || l.includes('上的 volume'))).toBe(false)
  })

  it('says when a name was changed and when a shot set becomes step keys', () => {
    const v2 = miniV2({
      lookdev: { base: 'b', set: { x: 1 } },
      items: [{ name: '画面', file: 'a.glb' }],
      timeline: { duration: 5, tracks: [], shots: [{ name: 's', camera: 'main', from: 1, to: 2, set: { x: 2 } }, { name: 't', camera: 'main', from: 2, to: 3 }] }
    })
    const lines = describeUpgrade(v2, 2)
    expect(lines).toContain('名字「画面」已被成员用掉，升级后的画面物体叫「画面2」')
    expect(lines).toContain('分镜「s」的 set「x」→ 物体「画面2」上的 step 关键帧（分镜开始时设，结束时写 null：交回画面自己的值）')
  })

  it('has a plain list for a version 1 file', () => {
    const lines = describeUpgrade({ bowerbird: 'scene', version: 1, items: [{ name: 'a', file: 'a.glb' }] }, 1)
    expect(lines).toEqual(['version 1 → 3', 'items「a」→ 物体「a」：变换、visible、tags 在物体上，file 是 model 组件'])
  })
})
