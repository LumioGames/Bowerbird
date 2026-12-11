/**
 * The viewer opening a scene as its file says (scenes.md「打开即所见」「默认预览设定」): which camera draws a moment while
 * playing and after a camera is picked by hand, the temporary view in the page address and back, what「存为场景默认」
 * writes (only what changed, through `applyEdit`: version 2 stays 2, version 1 goes to 3), the folder row「设为默认」
 * changes, writing a found clip's file into the scene (versions 1–2 and 3), taking a camera out of a version 3 file,
 * the internal resolution and the frame. Pure parts only: no WebGL.
 */
import { describe, expect, it } from 'vitest'
import { parseScene, type CameraDef } from '../../shared/scene/format'
import { readScene } from '../../shared/read'
import { advance, cameraAt, loopRange } from '../../shared/v3/evaluate'
import { indexObjects } from '../../shared/v3/paths'
import { edits, serializeJson } from '../../shared/v3/write'
import { sceneBaseId } from '../lookdev/catalog'
import {
  baseRefFor, cameraFor, decodeFreeCamera, defaultsChange, editFile, encodeFreeCamera, fmtTime, frameRect, idToSetting, internalSize,
  isTemp, NO_TEMP, readTempView, relativePath, startTime, tempViewParams, withClipFile, withClipFileV3, withFolderLook, withLibraryLook,
  withoutCameraV3, type TempView
} from '../viewer/scene-view'

const ROUTE = {
  bowerbird: 'scene',
  version: 2,
  name: 'Route',
  coordinates: 'gltf',
  lookdev: { base: 'looks/dusk.lookdev.json', lights: [{ id: 'sun', direction: [-0.4, -1, 0.3] }], set: { 'post.steps.grade.saturation': 1.1 } },
  defaults: { camera: 'wide', time: 0, range: [0, 6], size: [640, 360] },
  items: [
    { name: 'walker', file: '/rig/puppet.glb', tags: ['hero'] },
    { name: 'crate-a', file: '/stage/props/crate.glb', position: [2, 0, -1.2], scale: 0.6 }
  ],
  cameras: {
    wide: { projection: 'persp', position: [3, 2.2, 7], target: [3, 0.8, 0], fov: 40 },
    follow: { projection: 'persp', position: [0, 1.4, 4], target: [0, 0.6, 0], fov: 30 },
    dock: { projection: 'ortho', position: [6, 1.5, 4], target: [6, 0.8, 0], height: 3 }
  },
  timeline: {
    duration: 6,
    fps: 12,
    tracks: [
      { item: 'walker', property: 'position', interp: 'smooth', keys: [{ t: 0, value: [0, 0, 0] }, { t: 3, value: [3, 0, 0.6] }, { t: 6, value: [6, 0, 0] }] },
      { camera: 'follow', property: 'position', keys: [{ t: 2, value: [1.8, 1.4, 4] }, { t: 4.5, value: [4.2, 1.4, 4] }] },
      { item: 'walker', actions: [{ clip: 'walk_off', from: 0, to: 6, loop: true, inPlace: true, sample: 12 }] }
    ],
    shots: [
      { name: 'open', camera: 'wide', from: 0, to: 2 },
      { name: 'chase', camera: 'follow', from: 2, to: 4.5, set: { 'resolution.height': 180 } },
      { name: 'dock', camera: 'dock', from: 4.5, to: 6 }
    ]
  }
}

const STILL = {
  bowerbird: 'scene',
  version: 1,
  name: 'Still',
  items: [{ name: 'walker', file: '/rig/puppet.glb', clip: 'wave' }, { name: 'crate', file: '/stage/props/crate.glb', position: [1.2, 0, 0] }],
  cameras: { main: { projection: 'persp', position: [2, 1.6, 4], target: [0.6, 0.6, 0], fov: 35 } }
}

/** A version 3 scene: a look, three cameras under one group, a waver with its own clip, a walker with a clip track. */
const V3 = {
  bowerbird: 'scene',
  version: 3,
  name: 'Yard',
  coordinates: 'gltf',
  defaults: { camera: 'cams/wide', time: 0 },
  objects: [
    { name: 'look', components: { volume: { lookdev: 'looks/day.lookdev.json' } } },
    { name: 'waver', components: { model: { file: '../rig/puppet.glb' }, animator: { clip: 'wave' } } },
    { name: 'walker', components: { model: { file: '../rig/puppet.glb' }, animator: {} } },
    { name: 'cams', children: [
      { name: 'wide', position: [0, 2, 8], components: { camera: { fov: 40, target: [0, 1, 0] } } },
      { name: 'spare', position: [4, 2, 4], components: { camera: { fov: 30 } } },
      { name: 'close', position: [1, 1.5, 2], components: { camera: { fov: 30, target: [0, 1, 0] } } }
    ] }
  ],
  timeline: {
    duration: 4, fps: 24,
    tracks: [{ object: 'walker', component: 'animator', clips: [{ clip: 'wave', from: 0, to: 2 }, { clip: 'nod', from: 2, to: 3 }, { clip: 'wave', from: 3, to: 4 }] }],
    shots: [{ name: 'near', camera: 'cams/close', from: 0, to: 4 }]
  }
}

const P = 'stage/route.scene.json'
const clone = <T>(v: T): T => structuredClone(v)
const docOf = (raw: unknown) => parseScene(JSON.stringify(raw))
const v3Of = (raw: unknown, file = P) => { const r = readScene(clone(raw), file); return { ...r, index: indexObjects(r.doc) } }
const route = v3Of(ROUTE)
const still = v3Of(STILL, 'stage/still.scene.json')
const legacyRoute = docOf(ROUTE)

/* ───────────── the camera of a moment ───────────── */

describe('which camera draws a moment', () => {
  const pathOf = (name: string) => [...route.origins!].find(([, o]) => o.kind === 'camera' && o.name === name)?.[0] ?? null
  const at = (t: number, choice: Parameters<typeof cameraFor>[1]) => cameraFor(cameraAt(route.doc, route.index, t), choice, pathOf)

  it('playing: each shot uses its own camera (a version 2 camera is the object 镜头/<name>)', () => {
    expect(at(1, null)).toEqual({ path: '镜头/wide', free: false, following: true })
    expect(at(3, null)).toEqual({ path: '镜头/follow', free: false, following: true })
    expect(at(5, null)).toEqual({ path: '镜头/dock', free: false, following: true })
  })
  it('a camera picked by hand (by the name its file gives it) stays through every shot', () => {
    const picked = { kind: 'named' as const, name: 'dock' }
    expect([1, 3, 5].map(t => at(t, picked).path)).toEqual(['镜头/dock', '镜头/dock', '镜头/dock'])
    expect(at(1, picked).following).toBe(false)
  })
  it('a free camera stays free through every shot', () => {
    const def: CameraDef = { projection: 'persp', position: [1, 2, 3], target: [0, 0, 0], fov: 50 }
    expect(at(3, { kind: 'free', def })).toEqual({ path: null, free: true, following: false })
  })
  it('after「回到场景默认」it follows the shots again', () => {
    expect(at(3, NO_TEMP.camera)).toEqual({ path: '镜头/follow', free: false, following: true })
  })
  it('a scene without shots or defaults.camera draws with the free camera', () => {
    expect(cameraFor(cameraAt(still.doc, still.index, 0), null, () => null)).toEqual({ path: null, free: false, following: true })
  })
})

/* ───────────── playing ───────────── */

describe('playing', () => {
  it('loops defaults.range, or one shot, or the whole timeline', () => {
    expect(loopRange(route.doc, null)).toEqual([0, 6])
    expect(loopRange(route.doc, 'chase')).toEqual([2, 4.5])
    expect(loopRange(v3Of({ ...clone(ROUTE), defaults: { camera: 'wide' } }).doc, null)).toEqual([0, 6])
    expect(loopRange(still.doc, null)).toBeNull()
  })
  it('starts at defaults.time, at the time in the address, or at the looped shot', () => {
    const at2 = v3Of({ ...clone(ROUTE), defaults: { ...ROUTE.defaults, time: 2 } }).doc
    expect(startTime(at2, NO_TEMP)).toBe(2)
    expect(startTime(at2, { ...NO_TEMP, time: 3 })).toBe(3)
    expect(startTime(at2, { ...NO_TEMP, shot: 'dock' })).toBe(4.5)
    expect(startTime(still.doc, NO_TEMP)).toBe(0)
  })
  it('wraps at the end of the range, never before', () => {
    expect(advance(1, 0.5, [0, 6])).toBe(1.5)
    expect(advance(5.9, 0.2, [0, 6])).toBeCloseTo(0.1, 9)
    expect(advance(4.4, 0.2, [2, 4.5])).toBeCloseTo(2.1, 9)
    expect(advance(1, 0.5, null)).toBe(1.5)
  })
})

/* ───────────── the address ───────────── */

describe('the temporary view in the page address', () => {
  const ctx = { cameras: legacyRoute.cameras, shots: legacyRoute.timeline!.shots.map(s => s.name), duration: 6, defaultLook: 'scene:stage/route.scene.json' }
  const from = (q: Record<string, string>) => readTempView(k => q[k] ?? null, ctx)

  it('no parameters: the scene default', () => {
    expect(from({})).toEqual(NO_TEMP)
    expect(isTemp(from({}))).toBe(false)
    expect(tempViewParams(NO_TEMP)).toEqual({ camera: null, t: null, look: null, shot: null })
  })
  it('reads camera, t, look and shot', () => {
    expect(from({ camera: 'follow', t: '3', look: 'builtin:night', shot: 'chase' })).toEqual({
      camera: { kind: 'named', name: 'follow' }, time: 3, look: 'builtin:night', shot: 'chase'
    })
  })
  it('writes them back the same', () => {
    const v: TempView = { camera: { kind: 'named', name: 'follow' }, time: 3, look: 'lib:stage/looks/dusk.lookdev.json', shot: null }
    expect(tempViewParams(v)).toEqual({ camera: 'follow', t: '3', look: 'lib:stage/looks/dusk.lookdev.json', shot: null })
    expect(from(Object.fromEntries(Object.entries(tempViewParams(v)).filter(([, x]) => x !== null)) as Record<string, string>)).toEqual(v)
  })
  it('a free camera goes into the address whole', () => {
    const def: CameraDef = { projection: 'ortho', position: [1.23456, -2, 3], target: [0, 0.5, 0], height: 3.5 }
    const s = encodeFreeCamera(def)
    expect(s.startsWith('@')).toBe(true)
    expect(decodeFreeCamera(s)).toEqual({ projection: 'ortho', position: [1.2346, -2, 3], target: [0, 0.5, 0], height: 3.5 })
    expect(decodeFreeCamera(encodeFreeCamera({ projection: 'persp', position: [0, 1, 2], target: [0, 0, 0], fov: 40 })))
      .toEqual({ projection: 'persp', position: [0, 1, 2], target: [0, 0, 0], fov: 40 })
    expect(from({ camera: s }).camera).toEqual({ kind: 'free', def: decodeFreeCamera(s) })
    expect(decodeFreeCamera('@1,2')).toBeNull()
    expect(decodeFreeCamera('@1,2,3,1,2,3,40')).toBeNull() // position and target the same point
  })
  it('a camera named like a free camera is the named one', () => {
    const cams = { ...legacyRoute.cameras, '@1,2,3,4,5,6,40': legacyRoute.cameras.wide! }
    expect(readTempView(k => (k === 'camera' ? '@1,2,3,4,5,6,40' : null), { ...ctx, cameras: cams }).camera).toEqual({ kind: 'named', name: '@1,2,3,4,5,6,40' })
  })
  it('what the scene does not have is left out; the default look is no change', () => {
    expect(from({ camera: 'nope', shot: 'nope', t: 'x', look: 'scene:stage/route.scene.json' })).toEqual(NO_TEMP)
    expect(from({ t: '-1' }).time).toBeNull()
    expect(from({ t: '9' }).time).toBe(6)
  })
  it('times keep three decimals at most', () => {
    expect(fmtTime(3)).toBe('3')
    expect(fmtTime(2.5)).toBe('2.5')
    expect(fmtTime(1 / 3)).toBe('0.333')
    expect(fmtTime(-0)).toBe('0')
  })
})

/* ───────────── 存为场景默认 ───────────── */

describe('「存为场景默认」writes only what changed, through applyEdit', () => {
  const routeBase = sceneBaseId(P, 'looks/dusk.lookdev.json')
  const wanted = (want: Parameters<typeof defaultsChange>[4]) => defaultsChange(route.doc, route.index, P, routeBase, want)
  const write = (raw: unknown, version: 1 | 2 | 3, patch: ReturnType<typeof wanted>['patch']) => editFile({ json: clone(raw), version }, [edits.setDefaults(patch)])

  it('the camera alone: a version 2 file keeps its version and names the camera as it does', () => {
    const { patch, changed } = wanted({ camera: '镜头/follow' })
    expect(changed).toEqual(['defaults.camera'])
    const out = write(ROUTE, 2, patch)
    expect(out.upgraded).toBe(false)
    expect(out.json).toEqual({ ...clone(ROUTE), defaults: { ...ROUTE.defaults, camera: 'follow' } })
    expect(out.text).toBe(`${JSON.stringify(out.json, null, 2)}\n`)
  })
  it('the time alone, three decimals', () => {
    const { patch, changed } = wanted({ time: 2.50001 })
    expect(changed).toEqual(['defaults.time'])
    expect((write(ROUTE, 2, patch).json as { defaults: { time: number } }).defaults.time).toBe(2.5)
  })
  it('the look as the base, relative to the scene; the scene\'s lights and set stay', () => {
    const { patch, changed } = wanted({ look: 'lib:stage/looks/night.lookdev.json' })
    expect(changed).toEqual(['lookdev'])
    expect((write(ROUTE, 2, patch).json as { lookdev: unknown }).lookdev).toEqual({ ...ROUTE.lookdev, base: 'looks/night.lookdev.json' })
    expect((write(ROUTE, 2, wanted({ look: 'builtin:night' }).patch).json as { lookdev: unknown }).lookdev).toEqual({ ...ROUTE.lookdev, base: 'builtin:night' })
  })
  it('what is the same already is not written', () => {
    expect(wanted({ camera: '镜头/wide', time: 0, look: 'lib:stage/looks/dusk.lookdev.json' })).toEqual({ patch: {}, changed: [] })
  })
  it('a look written as the short form stays the short form', () => {
    const short = { ...clone(ROUTE), lookdev: 'looks/dusk.lookdev.json' }
    expect((write(short, 2, { lookdev: 'builtin:sunset' }).json as { lookdev: unknown }).lookdev).toBe('builtin:sunset')
  })
  it('version 1 taking defaults becomes version 2 (ADR-113 §4), written as plain JSON with only what changed', () => {
    const { patch, changed } = defaultsChange(still.doc, still.index, 'stage/still.scene.json', null, { camera: '镜头/main', time: 0 })
    expect(changed).toEqual(['defaults.camera'])
    const out = write(STILL, 1, patch)
    expect(out.upgraded).toBe(false)
    expect(out.version).toBe(2)
    const json = out.json as any
    expect(json.version).toBe(2)
    expect(json.defaults).toEqual({ camera: 'main' })
    expect(out.text).toBe(serializeJson(json))
    const read = readScene(out.json, 'stage/still.scene.json')
    expect(read.sourceVersion).toBe(2)
    expect(read.doc.defaults?.camera).toBe('镜头/main')
    // the rest of the file is as it was
    const { version: _v, defaults: _d, ...rest } = json
    const { version: _v1, ...was } = STILL as any
    expect(rest).toEqual(was)
  })
  it('a version 3 file: the camera by its path, the look on the global volume', () => {
    const yard = v3Of(V3, 'stage/yard.scene.json')
    const { patch, changed } = defaultsChange(yard.doc, yard.index, 'stage/yard.scene.json', sceneBaseId('stage/yard.scene.json', 'looks/day.lookdev.json'), {
      camera: 'cams/close', look: 'builtin:night'
    })
    expect(changed).toEqual(['lookdev', 'defaults.camera'])
    const out = editFile({ json: clone(V3), version: 3 }, [edits.setDefaults(patch)])
    expect(out.upgraded).toBe(false)
    const doc = readScene(out.json, 'stage/yard.scene.json').doc
    expect(doc.defaults?.camera).toBe('cams/close')
    expect(doc.objects[0]!.components?.volume?.lookdev).toBe('builtin:night')
  })
  it('the base a look id names, from the scene', () => {
    expect(baseRefFor(P, 'lib:stage/looks/a.lookdev.json')).toBe('looks/a.lookdev.json')
    expect(baseRefFor(P, 'lib:other/b.lookdev.json')).toBe('../other/b.lookdev.json')
    expect(baseRefFor('top.scene.json', 'lib:c.lookdev.json')).toBe('c.lookdev.json')
    expect(baseRefFor(P, 'builtin:studio')).toBe('builtin:studio')
    expect(baseRefFor(P, 'my.plugin:warm')).toBe('my.plugin:warm')
    expect(baseRefFor(P, 'scene:stage/twin.scene.json')).toBeNull()
    expect(baseRefFor(P, 'builtin:studio~')).toBeNull()
  })
  it('relative paths', () => {
    expect(relativePath('a/b/s.scene.json', 'a/b/x.glb')).toBe('x.glb')
    expect(relativePath('a/b/s.scene.json', 'a/c/x.glb')).toBe('../c/x.glb')
    expect(relativePath('s.scene.json', 'a/x.glb')).toBe('a/x.glb')
    expect(relativePath('a/s.scene.json', 'x.glb')).toBe('../x.glb')
  })
})

/* ───────────── edits in a row ───────────── */

describe('edits written one after the other', () => {
  it('an edit a version 2 file holds stays version 2; the next that it does not hold takes the file to version 3', () => {
    const origins = route.origins!
    const moved = editFile({ json: clone(ROUTE), version: 2, origins }, [edits.setTransform('walker', { position: [1, 0, 0] })])
    expect(moved.version).toBe(2)
    expect((moved.json as typeof ROUTE).items[0]).toEqual({ ...ROUTE.items[0], position: [1, 0, 0] })
    // a version 2 camera has no rotation of its own
    const turned = editFile({ json: moved.json, version: 2, origins }, [edits.setTransform('镜头/follow', { rotation: [0, 30, 0] })])
    expect(turned.upgraded).toBe(true)
    expect(turned.version).toBe(3)
    const doc = readScene(turned.json, P).doc
    const index = indexObjects(doc)
    expect(index.get('镜头/follow')!.object.rotation).toEqual([0, 30, 0])
    expect(index.get('walker')!.object.position).toEqual([1, 0, 0])
  })
})

/* ───────────── a clip found in a paired file ───────────── */

describe('writing the file of a clip found in a paired animation file', () => {
  it('into the member\'s clip (version 1 becomes 2)', () => {
    const { raw, changed } = withClipFile(clone(STILL), docOf(STILL), 'stage/still.scene.json', { item: 0, clip: 'wave', file: 'rig/puppet@wave.glb' })
    expect(changed).toEqual(['items[0].clipFile'])
    expect(raw.version).toBe(2)
    expect((raw.items as Array<Record<string, unknown>>)[0]).toEqual({ ...STILL.items[0], clipFile: '../rig/puppet@wave.glb' })
    expect(docOf(raw).items[0]!.clipFile).toBe('../rig/puppet@wave.glb')
  })
  it('into every segment of the member\'s action track with that clip and no clipFile', () => {
    const two = clone(ROUTE)
    two.timeline.tracks[2] = { item: 'walker', actions: [
      { clip: 'walk_off', from: 0, to: 2, loop: true, inPlace: true, sample: 12 },
      { clip: 'wave', from: 2, to: 3 } as never,
      { clip: 'walk_off', from: 3, to: 6, loop: true, inPlace: true, sample: 12 }
    ] }
    const { raw, changed } = withClipFile(two, docOf(two), 'stage/route.scene.json', { item: 0, clip: 'walk_off', file: 'rig/puppet.glb' })
    expect(changed).toEqual(['timeline.tracks[2].actions[0].clipFile', 'timeline.tracks[2].actions[2].clipFile'])
    const acts = ((raw.timeline as { tracks: Array<{ actions?: Array<Record<string, unknown>> }> }).tracks[2]!.actions)!
    expect(acts.map(a => a.clipFile)).toEqual(['../rig/puppet.glb', undefined, '../rig/puppet.glb'])
    expect(raw.version).toBe(2)
  })
  it('version 3: into the object\'s animator that plays the clip', () => {
    const yard = v3Of(V3, 'stage/yard.scene.json')
    const { json, changed } = withClipFileV3(clone(V3), yard.index, 'stage/yard.scene.json', 'waver', 'wave', 'rig/puppet@wave.glb')
    expect(changed).toEqual(['waver animator.clipFile'])
    expect(readScene(json, 'stage/yard.scene.json').doc.objects[1]!.components?.animator?.clipFile).toBe('../rig/puppet@wave.glb')
  })
  it('version 3: into every segment of the object\'s clip track that plays the clip and names no file', () => {
    const yard = v3Of(V3, 'stage/yard.scene.json')
    const { json, changed } = withClipFileV3(clone(V3), yard.index, 'stage/yard.scene.json', 'walker', 'wave', 'rig/puppet@wave.glb')
    expect(changed).toEqual(['timeline.tracks[0].clips[0].clipFile', 'timeline.tracks[0].clips[2].clipFile'])
    const doc = readScene(json, 'stage/yard.scene.json').doc
    const clips = (doc.timeline!.tracks[0] as { clips: Array<{ clipFile?: string }> }).clips
    expect(clips.map(c => c.clipFile)).toEqual(['../rig/puppet@wave.glb', undefined, '../rig/puppet@wave.glb'])
    expect(doc.objects[2]!.components?.animator?.clipFile).toBeUndefined()
  })
})

/* ───────────── a camera taken out ───────────── */

describe('taking a camera out of a version 3 file', () => {
  const yard = v3Of(V3, 'stage/yard.scene.json')
  it('one nothing names goes; its group stays', () => {
    const next = withoutCameraV3(clone(V3), yard.index, 'cams/spare')!
    const doc = readScene(next, 'stage/yard.scene.json').doc
    expect(indexObjects(doc).order).toEqual(['look', 'waver', 'walker', 'cams', 'cams/wide', 'cams/close'])
  })
  it('one a shot, a track or defaults.camera names stays (null)', () => {
    expect(withoutCameraV3(clone(V3), yard.index, 'cams/close')).toBeNull()
    expect(withoutCameraV3(clone(V3), yard.index, 'cams/wide')).toBeNull()
  })
  it('an object that is more than a camera, or no camera, stays (null)', () => {
    expect(withoutCameraV3(clone(V3), yard.index, 'walker')).toBeNull()
    expect(withoutCameraV3(clone(V3), yard.index, 'cams')).toBeNull()
  })
})

/* ───────────── 设为默认 (settings) ───────────── */

describe('「设为默认」in the library settings', () => {
  it('a folder with a row: that row changes, nothing else', () => {
    const values = { lookdev: 'builtin:studio', thumbnails: 'full', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }, { folder: 'stage', lookdev: 'builtin:night' }] }
    expect(withFolderLook(values, 'stage', 'stage/looks/dusk.lookdev.json')).toEqual({
      ...values, lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }, { folder: 'stage', lookdev: 'stage/looks/dusk.lookdev.json' }]
    })
    expect(values.lookdevByFolder[1]!.lookdev).toBe('builtin:night')
  })
  it('a row written with slashes is the same folder', () => {
    const values = { lookdevByFolder: [{ folder: '/stage/', lookdev: 'builtin:night' }] }
    expect(withFolderLook(values, 'stage', 'builtin:sunset').lookdevByFolder).toEqual([{ folder: '/stage/', lookdev: 'builtin:sunset' }])
  })
  it('a folder without a row: one is added at the end', () => {
    expect(withFolderLook({ lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }] }, 'stage', 'builtin:night').lookdevByFolder)
      .toEqual([{ folder: 'rig', lookdev: 'builtin:sunset' }, { folder: 'stage', lookdev: 'builtin:night' }])
    expect(withFolderLook({}, '', 'builtin:night')).toEqual({ lookdevByFolder: [{ folder: '', lookdev: 'builtin:night' }] })
  })
  it('the library default', () => {
    expect(withLibraryLook({ thumbnails: 'preview', lookdev: 'builtin:studio' }, 'builtin:night')).toEqual({ thumbnails: 'preview', lookdev: 'builtin:night' })
  })
  it('an old library: thumbnailLookdev becomes thumbnails (true → preview), defaultEnvironment becomes lookdev; both dropped (ADR-114 §2)', () => {
    // what the kernel refuses to keep (undeclared keys) is never written back
    expect(withLibraryLook({ thumbnailLookdev: true }, 'builtin:night')).toEqual({ thumbnails: 'preview', lookdev: 'builtin:night' })
    expect(withLibraryLook({ thumbnailLookdev: false }, 'builtin:night')).toEqual({ lookdev: 'builtin:night' })
    expect(withFolderLook({ thumbnailLookdev: true, lookdev: 'looks/day.lookdev.json' }, 'rig', 'builtin:sunset')).toEqual({
      thumbnails: 'preview', lookdev: 'looks/day.lookdev.json', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }]
    })
    // an explicit thumbnails wins over the old switch
    expect(withLibraryLook({ thumbnails: 'studio', thumbnailLookdev: true }, 'builtin:night')).toEqual({ thumbnails: 'studio', lookdev: 'builtin:night' })
    // the older defaultEnvironment: the built-in preset of the same name, unless lookdev is written
    expect(withFolderLook({ defaultEnvironment: 'night' }, 'rig', 'builtin:sunset')).toEqual({
      lookdev: 'builtin:night', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }]
    })
    expect(withLibraryLook({ defaultEnvironment: 'night' }, 'builtin:sunset')).toEqual({ lookdev: 'builtin:sunset' })
  })
  it('what a look id is in the settings', () => {
    expect(idToSetting('lib:stage/looks/dusk.lookdev.json')).toBe('stage/looks/dusk.lookdev.json')
    expect(idToSetting('builtin:sunset')).toBe('builtin:sunset')
    expect(idToSetting('my.plugin:warm')).toBe('my.plugin:warm')
    expect(idToSetting('scene:stage/route.scene.json')).toBeNull()
    expect(idToSetting('lib:a.lookdev.json~')).toBeNull()
  })
})

/* ───────────── drawing ───────────── */

describe('internal resolution', () => {
  it('a fixed height, the aspect of the picture', () => {
    expect(internalSize({ enabled: true, height: 240, filter: 'nearest' }, 1280, 720)).toEqual({ width: 427, height: 240 })
    expect(internalSize({ enabled: true, height: 180, filter: 'nearest' }, 640, 360)).toEqual({ width: 320, height: 180 })
  })
  it('a scale of the picture', () => {
    expect(internalSize({ enabled: true, scale: 0.5, filter: 'linear' }, 1280, 720)).toEqual({ width: 640, height: 360 })
  })
  it('off or none: the picture itself', () => {
    expect(internalSize({ enabled: false, height: 240, filter: 'nearest' }, 1280, 720)).toEqual({ width: 1280, height: 720 })
    expect(internalSize(undefined, 1280, 720)).toEqual({ width: 1280, height: 720 })
  })
})

describe('the frame of defaults.size', () => {
  it('fits the aspect in the middle, bars on two sides', () => {
    expect(frameRect(1000, 1000, [640, 360])).toEqual({ x: 0, y: 219, w: 1000, h: 563 })
    expect(frameRect(1600, 600, [640, 360])).toEqual({ x: 267, y: 0, w: 1067, h: 600 })
  })
  it('none: the whole stage', () => {
    expect(frameRect(800, 600, null)).toEqual({ x: 0, y: 0, w: 800, h: 600 })
  })
})
