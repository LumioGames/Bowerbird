/**
 * The grid's hover preview of a scene follows its timeline (P2-12, scenes.md「各处是否一致」): it starts from the
 * thumbnail's shot — `defaults.time`, that moment's camera, the thumbnail's aspect — and plays on as the viewer does,
 * each moment through its own camera, the look asked for that moment's values one at a time. The thumbnail and the
 * hover take a moment's camera as the viewer and `bb render` do: the shot playing, else `defaults.camera`.
 * Pure parts only: the members are not loaded (no WebGL).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { parseScene } from '../../shared/scene/format'
import { evaluateScene } from '../../shared/scene/timeline'
import type { SceneState } from '../../shared/scene/state'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import type { ThumbnailChoice } from '@bowerbird/three-kit/web/thumbnail'
import { thumbnailView, type Prepared, type SceneShot } from '../thumbnail'
import { SceneHoverPlay, sceneHoverKind } from '../scene-hover'
import type { SceneLook } from '../lookdev/scene-look'

const ROUTE = {
  bowerbird: 'scene',
  version: 2,
  name: 'Route',
  coordinates: 'gltf',
  lookdev: { base: 'looks/dusk.lookdev.json', set: { 'post.steps.grade.saturation': 1.1 } },
  defaults: { camera: 'wide', time: 0, range: [0, 6], size: [640, 360] },
  items: [{ name: 'walker', file: '/rig/puppet.glb' }],
  cameras: {
    wide: { projection: 'persp', position: [3, 2.2, 7], target: [3, 0.8, 0], fov: 40 },
    follow: { projection: 'persp', position: [0, 1.4, 4], target: [0, 0.6, 0], fov: 30 },
    dock: { projection: 'ortho', position: [6, 1.5, 4], target: [6, 0.8, 0], height: 3 }
  },
  timeline: {
    duration: 6,
    fps: 12,
    tracks: [
      { item: 'walker', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 6, value: [6, 0, 0] }] },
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
const docOf = (raw: unknown) => parseScene(JSON.stringify(raw))
const route = docOf(ROUTE)
const still = (cameras: boolean) => docOf({
  bowerbird: 'scene', version: 2, name: 'Still', items: [{ name: 'crate', file: '/stage/props/crate.glb' }],
  ...(cameras ? { cameras: { main: ROUTE.cameras.wide }, defaults: { camera: 'main' } } : {})
})

/** A prepared scene without members: what the hover and the thumbnail's view read. */
function prepared(doc = route): Prepared {
  const shot = framed(new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(7, 2, 1)))
  return { stage: {} as never, info: { radius: shot.radius } as never, look: null, shot, scene: { doc, items: [], label: doc.name } as never }
}

/** A scene look whose `at` waits until the test lets it go; it records what it was asked. */
function fakeLook() {
  const asked: SceneState[] = []
  const pending: Array<{ ok: () => void; fail: (e: unknown) => void }> = []
  const current = { doc: {} } as never
  const look = {
    look: current,
    at(state: SceneState) {
      asked.push(state)
      return new Promise((ok, fail) => pending.push({ ok: () => ok(current), fail }))
    }
  } as unknown as SceneLook
  return { look, asked, pending }
}

const own: ThumbnailChoice = { id: 'scene:stage/route.scene.json', own: true, mode: 'studio' }
const shotOf = (doc: typeof route, sceneLook: SceneLook | null): SceneShot => {
  const state = evaluateScene(doc, doc.defaults.time)
  return { choice: own, shot: { state, time: doc.defaults.time, sceneLook } }
}
const flush = () => new Promise(r => setTimeout(r, 0))

describe('what resting the pointer on a scene does', () => {
  it('a scene that moves plays; a still one turns without a camera and stays its thumbnail with one', () => {
    expect(sceneHoverKind(route)).toBe('play')
    expect(sceneHoverKind(docOf({ bowerbird: 'scene', version: 1, name: 'v1', items: [{ name: 'w', file: '/rig/puppet.glb', clip: 'wave' }] }))).toBe('play')
    expect(sceneHoverKind(still(false))).toBe('turn')
    expect(sceneHoverKind(still(true))).toBe('still')
  })
})

describe('the hover plays the timeline from the thumbnail\'s moment (P2-12)', () => {
  it('its first frame is the thumbnail\'s view: defaults.time, that moment\'s camera, the aspect of defaults.size', () => {
    const p = prepared()
    const s = shotOf(route, null)
    const play = new SceneHoverPlay(p, s, () => {})
    expect(play.start).toBe(0)
    const first = play.moment(play.start, 512)
    const thumb = thumbnailView(p, s.shot.state, s.choice)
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

  it('plays on the real clock within defaults.range and comes round; a long pause does not jump far', () => {
    const play = new SceneHoverPlay(prepared(), shotOf(route, null), () => {})
    expect(play.after(1, 0.1)).toBeCloseTo(1.1)
    expect(play.after(5.9, 0.2)).toBeCloseTo(0.1)
    expect(play.after(1, 30)).toBeCloseTo(1.25)
    const ranged = docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, time: 2, range: [2, 4] } })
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
    expect(f.asked[1]!.set['lights.sun.strength']).toBeCloseTo(2)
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
  it('inside a shot the shot\'s camera, not defaults.camera', () => {
    const doc = docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, camera: 'wide', time: 3 } })
    const p = prepared(doc)
    const state = evaluateScene(doc, 3)
    expect(state.camera).toBe('follow')
    expect(thumbnailView(p, state, own).camera.position.toArray().map(v => Math.round(v * 1000) / 1000)).toEqual([2.76, 1.4, 4])
    // outside every shot: defaults.camera
    const noShots = docOf({ ...ROUTE, defaults: { ...ROUTE.defaults, camera: 'dock', time: 1 }, timeline: { ...ROUTE.timeline, shots: [] } })
    expect(thumbnailView(prepared(noShots), evaluateScene(noShots, 1), own).camera).toBeInstanceOf(THREE.OrthographicCamera)
  })
})
