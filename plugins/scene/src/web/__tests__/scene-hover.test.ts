/**
 * The grid's hover preview of a scene follows its timeline (P2-12, scenes.md「各处是否一致」): it starts from the
 * thumbnail's shot — `defaults.time`, that moment's camera, the thumbnail's aspect — and plays on as the viewer does,
 * each moment through its own camera, the look asked for that moment's values one at a time. The thumbnail and the
 * hover take a moment's camera as the viewer and `bb render` do: the shot playing, else `defaults.camera`.
 * The scene is on its runtime (version 2 read as version 3), without members (no models to load, no WebGL).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import type { ThumbnailChoice } from '@bowerbird/three-kit/web/thumbnail'
import { thumbnailView, type Prepared, type SceneShot } from '../thumbnail'
import { SceneHoverPlay, sceneHoverKind } from '../scene-hover'
import { createSceneRuntime, type SceneRuntime } from '../runtime/index'
import type { RuntimeLook } from '../runtime/look'
import { sceneMoves } from '../../shared/v3/evaluate'
import { parseSceneV3 } from '../../shared/v3/parse'
import { indexObjects } from '../../shared/v3/paths'

const ROUTE = {
  bowerbird: 'scene',
  version: 2,
  name: 'Route',
  coordinates: 'gltf',
  lookdev: { base: 'looks/dusk.lookdev.json', set: { 'post.steps.grade.saturation': 1.1 } },
  defaults: { camera: 'wide', time: 0, range: [0, 6], size: [640, 360] },
  items: [] as unknown[],
  cameras: {
    wide: { projection: 'persp', position: [3, 2.2, 7], target: [3, 0.8, 0], fov: 40 },
    follow: { projection: 'persp', position: [0, 1.4, 4], target: [0, 0.6, 0], fov: 30 },
    dock: { projection: 'ortho', position: [6, 1.5, 4], target: [6, 0.8, 0], height: 3 }
  },
  timeline: {
    duration: 6,
    fps: 12,
    tracks: [
      { camera: 'follow', property: 'position', keys: [{ t: 2, value: [1.8, 1.4, 4] }, { t: 4.5, value: [4.2, 1.4, 4] }] },
      { lookdev: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 6, value: 3 }] }
    ],
    shots: [
      { name: 'open', camera: 'wide', from: 0, to: 2 },
      { name: 'chase', camera: 'follow', from: 2, to: 4.5 },
      { name: 'dock', camera: 'dock', from: 4.5, to: 6 }
    ]
  }
}
const docOf = (raw: unknown): Promise<SceneRuntime> => createSceneRuntime({ json: structuredClone(raw), file: 'stage/route.scene.json' }, { shell: null })
const route = await docOf(ROUTE)
const still = (cameras: boolean) => docOf({
  bowerbird: 'scene', version: 2, name: 'Still', items: [],
  ...(cameras ? { cameras: { main: ROUTE.cameras.wide }, defaults: { camera: 'main' } } : {})
})

/** A prepared scene without members: what the hover and the thumbnail's view read. */
function prepared(rt = route): Prepared {
  const shot = framed(new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(7, 2, 1)))
  return { stage: {} as never, info: { radius: shot.radius } as never, look: null, shot, scene: rt }
}

/** A scene look whose `at` waits until the test lets it go; it records the moments it was asked for. */
function fakeLook(rt = route) {
  const asked: Array<{ time: number; camera: string | null }> = []
  const pending: Array<{ ok: () => void; fail: (e: unknown) => void }> = []
  const current = { doc: {} } as never
  const look = {
    look: current,
    keyAt: (time: number, camera: string | null) => rt.lookKey(time, camera),
    at(time: number, camera: string | null) {
      asked.push({ time, camera })
      return new Promise((ok, fail) => pending.push({ ok: () => ok(current), fail }))
    }
  } as unknown as RuntimeLook
  return { look, asked, pending }
}

const own: ThumbnailChoice = { id: 'scene:stage/route.scene.json', own: true, mode: 'studio' }
const shotOf = (rt: SceneRuntime, sceneLook: RuntimeLook | null): SceneShot => {
  const time = rt.doc.defaults?.time ?? 0
  return { choice: own, shot: { moment: time, time, sceneLook } }
}
const flush = () => new Promise(r => setTimeout(r, 0))

describe('what resting the pointer on a scene does', () => {
  it('a scene that moves plays; a still one turns without a camera and stays its thumbnail with one', async () => {
    expect(sceneHoverKind(route)).toBe('play')
    // an animator playing its own clip moves (its member needs a shell to load: the rule is evaluate's)
    const v3 = parseSceneV3({ bowerbird: 'scene', version: 3, coordinates: 'gltf', objects: [{ name: 'w', components: { model: { file: 'w.glb' }, animator: { clip: 'wave' } } }] }, 'w.scene.json').doc
    expect(sceneMoves(v3, indexObjects(v3))).toBe(true)
    expect(sceneHoverKind(await still(false))).toBe('turn')
    expect(sceneHoverKind(await still(true))).toBe('still')
  })
})

describe('the hover plays the timeline from the thumbnail\'s moment (P2-12)', () => {
  it('its first frame is the thumbnail\'s view: defaults.time, that moment\'s camera, the aspect of defaults.size', () => {
    const p = prepared()
    const s = shotOf(route, null)
    const play = new SceneHoverPlay(p, s, () => {})
    expect(play.start).toBe(0)
    const first = play.moment(play.start, 512)
    const thumb = thumbnailView(p, s.shot.moment, s.choice)
    expect(first.time).toBe(0)
    expect([first.width, first.height]).toEqual([thumb.width, thumb.height])
    expect(first.width / first.height).toBeCloseTo(640 / 360, 2)
    expect(first.camera.position.toArray()).toEqual(thumb.camera.position.toArray())
    expect(first.camera.position.toArray()).toEqual([3, 2.2, 7])
  })

  it('each moment is seen through its shot\'s camera, with its keys; the long edge is the cell\'s', () => {
    const play = new SceneHoverPlay(prepared(), shotOf(route, null), () => {})
    const chase = play.moment(3.25, 200)
    expect(chase.camera.position.toArray().map(v => Math.round(v * 1000) / 1000)).toEqual([3, 1.4, 4])
    expect(Math.max(chase.width, chase.height)).toBe(200)
    expect(play.moment(5, 200).camera).toBeInstanceOf(THREE.OrthographicCamera)
  })

  it('plays on the real clock within defaults.range and comes round; a long pause does not jump far', async () => {
    const play = new SceneHoverPlay(prepared(), shotOf(route, null), () => {})
    expect(play.after(1, 0.1)).toBeCloseTo(1.1)
    expect(play.after(5.9, 0.2)).toBeCloseTo(0.1)
    expect(play.after(1, 30)).toBeCloseTo(1.25)
    const ranged = await docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, time: 2, range: [2, 4] } })
    const r = new SceneHoverPlay(prepared(ranged), shotOf(ranged, null), () => {})
    expect(r.start).toBe(2)
    expect(r.after(3.9, 0.2)).toBeCloseTo(2.1)
  })

  it('the look is asked for each moment\'s values one at a time; the latest moment wins', async () => {
    const f = fakeLook()
    const play = new SceneHoverPlay(prepared(), shotOf(route, f.look), () => {})
    play.moment(0, 256) // the thumbnail's moment: its values are on the look already
    expect(f.asked).toHaveLength(0)
    play.moment(1, 256)
    play.moment(2, 256) // waits
    play.moment(3, 256) // replaces the one waiting
    expect(f.asked.map(s => s.time)).toEqual([1])
    f.pending[0]!.ok()
    await flush()
    expect(f.asked.map(s => s.time)).toEqual([1, 3])
    expect(f.asked[1]!.camera).toBe('镜头/follow')
    expect(route.moment(3).set['lights.sun.strength']).toBeCloseTo(2)
  })

  it('a look that cannot take a moment stops the hover (onFail); rewind takes the thumbnail\'s moment again', async () => {
    const f = fakeLook()
    const failed: unknown[] = []
    const play = new SceneHoverPlay(prepared(), shotOf(route, f.look), e => failed.push(e))
    play.moment(4, 256)
    f.pending[0]!.fail(new Error('broken base'))
    await flush()
    expect(failed).toHaveLength(1)
    const back = play.rewind()
    expect(f.asked.at(-1)!.time).toBe(0)
    f.pending.at(-1)!.ok()
    await back
  })
})

describe('a scene\'s thumbnail takes the camera of its moment as the viewer and bb render do', () => {
  it('inside a shot the shot\'s camera, not defaults.camera', async () => {
    const rt = await docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, camera: 'wide', time: 3 } })
    const p = prepared(rt)
    expect(rt.cameraAt(3)).toBe('镜头/follow')
    rt.setTime(3)
    expect(thumbnailView(p, 3, own).camera.position.toArray().map(v => Math.round(v * 1000) / 1000)).toEqual([2.76, 1.4, 4])
    // outside every shot: defaults.camera
    const noShots = await docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, camera: 'dock', time: 1 }, timeline: { ...ROUTE.timeline, shots: [] } })
    expect(thumbnailView(prepared(noShots), 1, own).camera).toBeInstanceOf(THREE.OrthographicCamera)
  })
})
