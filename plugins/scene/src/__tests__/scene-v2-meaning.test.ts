/**
 * A version 1 / 2 file read in place means exactly what it meant (closeout review findings 1, 3, 4; decision D1): a
 * shot's `set` applies while the shot plays, whichever camera draws — the shot's, another one asked for, or none
 * (`view`) — and nowhere else; a lookdev track on the same path wins over it at every moment. The reference is the
 * version 2 evaluator kept in shared/scene/timeline.ts (2020bf3's `evaluateScene`) with the version 2 composition
 * (`composeLookdev(base, lookdev, { extraSet: state.set })`); the version 3 side is `momentLook` on the file as read.
 * Also: an edit the old format cannot hold upgrades the file without dropping those changes (probe3).
 */
import { describe, expect, it } from 'vitest'
import { builtinJson } from '@bowerbird/three-kit/shared/lookdev/builtin'
import { composeLookdev, momentLook } from '../shared/scene/compose'
import { parseScene, type SceneDoc } from '../shared/scene/format'
import { evaluateScene } from '../shared/scene/timeline'
import { legacyPlaces, readScene } from '../shared/read'
import { cameraAt, evaluateSceneV3, lookSet } from '../shared/v3/evaluate'
import { indexObjects } from '../shared/v3/paths'
import { applyEdit, edits, serializeV3 } from '../shared/v3/write'
import type { SceneDocV3 } from '../shared/v3/types'

const FILE = 'scenes/x.scene.json'
const studio = { raw: builtinJson('studio', 'studio'), name: 'builtin:studio' }
type Json = Record<string, any>

/** probe2: cameras a and b, `defaults.camera` b, b's shot changes the blur (studio has 0.5). */
const probe2 = (lookdev: unknown = { base: 'builtin:studio', set: {} }): Json => ({
  bowerbird: 'scene', version: 2,
  ...(lookdev === undefined ? {} : { lookdev }),
  items: [{ name: 'box', file: 'box.glb' }],
  cameras: { a: { position: [0, 1, 5], target: [0, 0, 0], fov: 40 }, b: { position: [5, 1, 0], target: [0, 0, 0], fov: 40 } },
  defaults: { camera: 'b', time: 0 },
  timeline: { duration: 10, fps: 30, tracks: [], shots: [
    { name: 's1', camera: 'a', from: 2, to: 5 },
    { name: 's2', camera: 'b', from: 5, to: 10, set: { 'background.blur': 0.9 } }
  ] }
})

/** probe3: one camera's shots differ (a set on s1, none on s3), a shot of another camera between them. */
const probe3 = (): Json => ({
  bowerbird: 'scene', version: 2,
  lookdev: 'builtin:studio',
  items: [{ name: 'box', file: 'box.glb' }],
  cameras: { a: { position: [0, 1, 5], target: [0, 0, 0], fov: 40 }, b: { position: [5, 1, 0], target: [0, 0, 0], fov: 40 } },
  timeline: { duration: 10, fps: 30, tracks: [], shots: [
    { name: 's1', camera: 'a', from: 0, to: 3, set: { 'background.blur': 0.9 } },
    { name: 's2', camera: 'b', from: 3, to: 6 },
    { name: 's3', camera: 'a', from: 6, to: 10 }
  ] }
})

/** The look version 2 drew at `t` (the camera does not matter to it: `look.at(state)` of 2020bf3). */
function v2Look(old: SceneDoc, t: number): Record<string, unknown> {
  const state = evaluateScene(old, t)
  const look = old.lookdev ?? { base: studio.name, lights: [], set: {} }
  return composeLookdev(studio.raw, look, { sceneCoordinates: old.coordinates, scenePath: FILE, baseName: studio.name, extraSet: state.set })
}

/** The look version 3 draws at `t` through `camera` (`undefined`: the moment's own camera, as thumbnails and `bb render` by default). */
function v3Look(doc: SceneDocV3, t: number, camera: string | null | undefined): Record<string, unknown> {
  const index = indexObjects(doc)
  const path = camera === undefined ? cameraAt(doc, index, t) : camera
  return momentLook(doc, index, t, path, studio, { scenePath: FILE }).raw
}

const TIMES = [0, 1, 2, 3, 4.99, 5, 6, 9.99, 10]
const CAMERAS: Array<[string, string | null | undefined]> = [['the moment\'s camera', undefined], ['camera=a', '镜头/a'], ['camera=b', '镜头/b'], ['view (no camera)', null]]

function sameAsV2(json: Json): void {
  const old = parseScene(JSON.stringify(json))
  const read = readScene(structuredClone(json), FILE)
  for (const t of TIMES) {
    const want = v2Look(old, t)
    for (const [label, cam] of CAMERAS) expect(v3Look(read.doc, t, cam), `t=${t}, ${label}`).toEqual(want)
  }
}

describe('a version 2 file read in place: the look of every moment through any camera is version 2\'s (probe2)', () => {
  it('the reviewer\'s table: blur 0.5 at t=0 (default camera b), 0.9 at t=6 asked through a, 0.5 at t=3 asked through b', () => {
    const read = readScene(probe2(), FILE)
    const blur = (t: number, cam: string | null | undefined) => (v3Look(read.doc, t, cam).background as Json).blur
    expect(blur(0, undefined)).toBe(0.5)
    expect(blur(6, '镜头/a')).toBe(0.9)
    expect(blur(3, '镜头/b')).toBe(0.5)
    expect(blur(6, null)).toBe(0.9)
    expect(blur(10, '镜头/b')).toBe(0.5)
  })

  it('with a look of its own: equal to the version 2 evaluator at every moment, through every camera and none', () => sameAsV2(probe2()))

  it('without a look of its own (on the preview look): the same', () => sameAsV2(probe2(undefined)))

  it('a camera whose shots differ (probe3): the same', () => sameAsV2(probe3()))

  it('a lookdev track and a shot set on one path: the track wins at every moment, as in version 2', () => {
    const json = probe3()
    json.timeline.tracks = [{ lookdev: 'background.blur', keys: [{ t: 0, value: 0.1 }, { t: 10, value: 0.3 }] }]
    json.timeline.shots[1].set = { 'background.strength': 0.25, 'lights.key.strength': 3 }
    sameAsV2(json)
    const read = readScene(json, FILE)
    expect((v3Look(read.doc, 1, null).background as Json).blur).toBeCloseTo(0.12)
  })

  it('the moment\'s keyed set has no value where a step key says null', () => {
    const read = readScene(probe3(), FILE)
    const index = indexObjects(read.doc)
    const set = (t: number) => lookSet(index, evaluateSceneV3(read.doc, index, t).look, null)
    expect(set(1)).toEqual({ 'background.blur': 0.9 })
    expect(set(3)).toEqual({})
    expect(set(8)).toEqual({})
  })
})

/**
 * Round-3 probe E (P2-1): a version 2 scene with no look of its own, whose shot s2 sets `lights.key.strength`, drawn
 * on a preview look without `key`. The file is not wrong (the preview look is a library setting); version 2 refused
 * only s2's moments. A light the file's own `lookdev.lights` does not patch stays a LookDev path of the timeline.
 */
describe('a shot set on a light the base drawn lacks: only that shot\'s moments are refused, as in version 2 (probe E)', () => {
  const json: Json = {
    bowerbird: 'scene', version: 2, items: [{ name: 'box', file: 'box.glb' }],
    cameras: { a: { position: [0, 1, 5], target: [0, 0, 0], fov: 40 }, b: { position: [5, 1, 0], target: [0, 0, 0], fov: 40 } },
    timeline: { duration: 10, fps: 30, tracks: [], shots: [
      { name: 's1', camera: 'a', from: 0, to: 4 },
      { name: 's2', camera: 'b', from: 4, to: 6, set: { 'lights.key.strength': 3 } },
      { name: 's3', camera: 'a', from: 6, to: 10 }
    ] }
  }
  const envOnly = { raw: { ...structuredClone(studio.raw), lights: (studio.raw.lights as Array<{ id: string }>).filter(l => l.id === 'env') }, name: 'builtin:studio' }
  const outcomes = (base: { raw: Json; name: string }) => {
    const old = parseScene(JSON.stringify(json))
    const read = readScene(structuredClone(json), FILE)
    const index = indexObjects(read.doc)
    return [0, 2, 5, 8].map(t => {
      let v2 = 'ok'
      try {
        composeLookdev(base.raw, { base: base.name, lights: [], set: {} }, { sceneCoordinates: old.coordinates, scenePath: FILE, baseName: base.name, extraSet: evaluateScene(old, t).set })
      } catch (e) { v2 = (e as { code: string }).code }
      let v3 = 'ok'
      try {
        momentLook(read.doc, index, t, cameraAt(read.doc, index, t), base, { scenePath: FILE, legacy: legacyPlaces(read) })
      } catch (e) { v3 = `${(e as { code: string }).code} @ ${(e as { field: string }).field}` }
      return `t=${t}: ${v2} | ${v3}`
    })
  }

  it('on studio (it has key): every moment draws', () => {
    expect(outcomes(studio)).toEqual(['t=0: ok | ok', 't=2: ok | ok', 't=5: ok | ok', 't=8: ok | ok'])
  })

  it('on a look without key: t = 0, 2 and 8 draw; t = 5 is refused, naming s2\'s own field', () => {
    expect(outcomes(envOnly)).toEqual([
      't=0: ok | ok', 't=2: ok | ok',
      't=5: noPath | noPath @ timeline.shots[1].set["lights.key.strength"]',
      't=8: ok | ok'
    ])
  })
})

/**
 * Round-3 P3-3: shots that give one path values of different shapes (a number in one, an array in another). Version 2
 * read the file and refused only the shot whose value the look does not take, at its moments; so does the file read
 * in place (its step track takes keys of any shape), naming that shot's own field.
 */
describe('shots that give one path values of different shapes: the file reads; only the wrong shot is refused (P3-3)', () => {
  const json: Json = {
    bowerbird: 'scene', version: 2, lookdev: 'builtin:studio', items: [{ name: 'box', file: 'box.glb' }],
    cameras: { a: { position: [0, 1, 5], target: [0, 0, 0], fov: 40 } },
    timeline: { duration: 10, fps: 30, tracks: [], shots: [
      { name: 's1', camera: 'a', from: 0, to: 4, set: { 'background.blur': 0.9 } },
      { name: 's2', camera: 'a', from: 4, to: 6, set: { 'background.blur': [1, 2] } },
      { name: 's3', camera: 'a', from: 6, to: 10 }
    ] }
  }

  it('as version 2 at every moment: s1 and s3 draw, s2 is refused, naming timeline.shots[1].set["background.blur"]', () => {
    const old = parseScene(JSON.stringify(json))
    const read = readScene(structuredClone(json), FILE)
    const index = indexObjects(read.doc)
    const lines = [1, 5, 8].map(t => {
      let v2: unknown
      try { v2 = (composeLookdev(studio.raw, old.lookdev!, { sceneCoordinates: old.coordinates, scenePath: FILE, baseName: studio.name, extraSet: evaluateScene(old, t).set }).background as Json).blur }
      catch (e) { v2 = (e as { code: string }).code }
      let v3: unknown
      try { v3 = (momentLook(read.doc, index, t, cameraAt(read.doc, index, t), studio, { scenePath: FILE, legacy: legacyPlaces(read) }).raw.background as Json).blur }
      catch (e) { v3 = `${(e as { code: string }).code} @ ${(e as { field: string }).field}` }
      return [t, v2, v3]
    })
    expect(lines).toEqual([
      [1, 0.9, 0.9],
      [5, 'valueType', 'valueType @ timeline.shots[1].set["background.blur"]'],
      [8, 0.5, 0.5]
    ])
  })
})

describe('an edit that version 2 cannot hold keeps the shot changes (probe3, finding 1)', () => {
  it('moving 画面 upgrades the file with the step keys in it, and it reads as it did', () => {
    const json = probe3()
    const read = readScene(json, FILE)
    const out = applyEdit({ json, version: 2, origins: read.origins }, edits.setTransform('画面', { position: [1, 0, 0] }))
    expect(out).toMatchObject({ upgraded: true, version: 3 })
    const tracks = (out.json as Json).timeline.tracks
    expect(tracks).toEqual([{ object: '画面', component: 'volume', property: 'background.blur', interp: 'step', keys: [{ t: 0, value: 0.9 }, { t: 3, value: null }] }])
    // the picture is the same as before the edit at every moment (the edit moved an object with no model)
    const after = readScene(out.json, FILE)
    for (const t of TIMES) for (const [, cam] of CAMERAS) expect(v3Look(after.doc, t, cam), `t=${t}`).toEqual(v3Look(read.doc, t, cam))
    // and what is written is what is read back
    expect(serializeV3(after.doc)).toBe(serializeV3(out.json as SceneDocV3))
  })

  it('a point light under 画面 or the 镜头 group moved: the same', () => {
    const json = probe3()
    json.lookdev = { base: 'builtin:studio', lights: [{ id: 'lamp', type: 'point', position: [0, 2, 0], power: 4 }] }
    const read = readScene(json, FILE)
    for (const path of ['画面/lamp', '镜头']) {
      const out = applyEdit({ json, version: 2, origins: read.origins }, edits.setTransform(path, { position: [0, 3, 0] }))
      expect(out.upgraded, path).toBe(true)
      expect((out.json as Json).timeline.tracks, path).toContainEqual({ object: '画面', component: 'volume', property: 'background.blur', interp: 'step', keys: [{ t: 0, value: 0.9 }, { t: 3, value: null }] })
    }
  })
})
