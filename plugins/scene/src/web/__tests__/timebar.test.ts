/**
 * The scene's time bar (scenes.md「打开即所见」「底部时间条」): where its ruler ticks, shot blocks and the keys of every
 * track sit along it, and how a place on it maps to a frame of the timeline. Geometry only; the drawing is e2e.
 */
import { describe, expect, it } from 'vitest'
import { parseScene } from '../../shared/scene/format'
import { frameOf, keyRows, rulerTicks, shotSegments, timeOfFrame } from '../viewer/timebar-geometry'

const doc = parseScene(JSON.stringify({
  bowerbird: 'scene', version: 2, coordinates: 'gltf',
  items: [{ name: 'walker', file: '/rig/puppet.glb' }],
  cameras: {
    wide: { projection: 'persp', position: [3, 2, 7], target: [3, 1, 0], fov: 40 },
    follow: { projection: 'persp', position: [0, 1, 4], target: [0, 1, 0], fov: 30 }
  },
  lookdev: { base: 'builtin:studio' },
  timeline: {
    duration: 6, fps: 12,
    tracks: [
      { item: 'walker', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 3, value: [3, 0, 0] }, { t: 6, value: [6, 0, 0] }] },
      { camera: 'follow', property: 'position', keys: [{ t: 2, value: [1, 1, 4] }, { t: 4.5, value: [4, 1, 4] }] },
      { lookdev: 'lights.key.strength', keys: [{ t: 1.5, value: 1 }] },
      { item: 'walker', actions: [{ clip: 'walk', from: 0, to: 4 }, { clip: 'wave', from: 4.5, to: 6 }] }
    ],
    shots: [
      { name: 'open', camera: 'wide', from: 0, to: 2 },
      { name: 'chase', camera: 'follow', from: 2, to: 4.5 }
    ]
  }
}))
const tl = doc.timeline!

describe('time bar geometry', () => {
  it('shot blocks: where each shot starts and ends along the bar', () => {
    expect(shotSegments(tl)).toEqual([
      { index: 0, name: 'open', camera: 'wide', from: 0, to: 2, x0: 0, x1: 2 / 6 },
      { index: 1, name: 'chase', camera: 'follow', from: 2, to: 4.5, x0: 2 / 6, x1: 0.75 }
    ])
  })
  it('one row per track, its keys along the bar, an action track\'s segments as spans', () => {
    expect(keyRows(tl)).toEqual([
      { track: 0, kind: 'item', target: 'walker', property: 'position', keys: [0, 0.5, 1], spans: [] },
      { track: 1, kind: 'camera', target: 'follow', property: 'position', keys: [2 / 6, 0.75], spans: [] },
      { track: 2, kind: 'lookdev', target: 'lights.key.strength', property: null, keys: [0.25], spans: [] },
      { track: 3, kind: 'actions', target: 'walker', property: null, keys: [], spans: [{ x0: 0, x1: 4 / 6, clip: 'walk' }, { x0: 0.75, x1: 1, clip: 'wave' }] }
    ])
  })
  it('ruler: numbered ticks at least ~64 px apart, finer ticks between', () => {
    const r = rulerTicks(6, 600)
    expect(r.major).toBe(1)
    expect(r.ticks.filter(t => t.major).map(t => t.t)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(r.ticks.filter(t => !t.major).length).toBe(24)
    expect(rulerTicks(6, 150).major).toBe(5)
    expect(rulerTicks(18.53, 560).major).toBe(5)
    expect(rulerTicks(0.8, 560).major).toBe(0.1)
    expect(rulerTicks(6, 0).ticks).toEqual([])
  })
  it('frames: a place on the bar is a whole frame of the timeline', () => {
    expect(frameOf(3, 12)).toBe(36)
    expect(timeOfFrame(36, 12)).toBe(3)
    expect(frameOf(2.999, 12)).toBe(36)
    expect(timeOfFrame(frameOf(1 / 3, 60), 60)).toBeCloseTo(1 / 3, 9)
  })
})
