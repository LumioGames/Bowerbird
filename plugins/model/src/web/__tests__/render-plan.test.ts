/**
 * `planFrames` (scenes.md「出图」): which moments `bb render` draws for a scene — one, a run of `frames` from `time`, a
 * `range` of the timeline, or named `shot`s one after another — every time worked out from the plan, never summed.
 */
import { describe, expect, it } from 'vitest'
import { parseScene, type SceneDoc } from '../../shared/scene/format'
import { FramePlanError, idleClips, isSequence, lookChanges, MAX_FRAMES, planFps, planFrames, shotRuns, type FramePlanParams } from '../render-plan'

const cameras = {
  wide: { projection: 'persp', position: [3, 2.2, 7], target: [3, 0.8, 0], fov: 40 },
  follow: { projection: 'persp', position: [0, 1.4, 4], target: [0, 0.6, 0], fov: 30 },
  dock: { projection: 'ortho', position: [6, 1.5, 4], target: [6, 0.8, 0], height: 3 }
}

/** The stage sample's route, without members: six seconds at 12 fps, three shots. */
function route(over: { defaults?: Record<string, unknown>; timeline?: Record<string, unknown> } = {}): SceneDoc {
  return parseScene(JSON.stringify({
    bowerbird: 'scene', version: 2, coordinates: 'gltf', items: [], cameras,
    defaults: { camera: 'wide', time: 0, ...over.defaults },
    timeline: {
      duration: 6, fps: 12,
      shots: [
        { name: '开场', camera: 'wide', from: 0, to: 2 },
        { name: '跟拍', camera: 'follow', from: 2, to: 4.5, set: { 'resolution.height': 180 } },
        { name: '码头', camera: 'dock', from: 4.5, to: 6 }
      ],
      ...over.timeline
    }
  }))
}

/** Version 1: no timeline, no defaults. */
const still: SceneDoc = parseScene(JSON.stringify({ bowerbird: 'scene', version: 1, items: [], cameras: { main: cameras.wide } }))

/** Version 2 with a timeline but no shots. */
const noShots: SceneDoc = parseScene(JSON.stringify({ bowerbird: 'scene', version: 2, items: [], cameras, defaults: { time: 1.5 }, timeline: { duration: 4 } }))

/** The key (and its values) planFrames refused with. */
function refusal(doc: SceneDoc, params: FramePlanParams): { key: string; params: Record<string, unknown> } {
  try {
    planFrames(doc, params)
  } catch (e) {
    expect(e).toBeInstanceOf(FramePlanError)
    const f = e as FramePlanError
    expect(f.message).toBeTruthy()
    return { key: f.key, params: f.params }
  }
  throw new Error(`planFrames accepted ${JSON.stringify(params)}`)
}

describe('planFrames: one picture', () => {
  it('nothing asked: one frame at defaults.time, with the shot playing then', () => {
    expect(planFrames(route(), {})).toEqual([{ time: 0, shot: '开场' }])
    expect(planFrames(route({ defaults: { time: 2.5 } }), {})).toEqual([{ time: 2.5, shot: '跟拍' }])
    expect(planFrames(still, {})).toEqual([{ time: 0, shot: null }])
    expect(planFrames(noShots, {})).toEqual([{ time: 1.5, shot: null }])
  })

  it('time given: that moment (a string from --param too)', () => {
    expect(planFrames(route(), { time: 2.5 })).toEqual([{ time: 2.5, shot: '跟拍' }])
    expect(planFrames(route(), { time: '5' })).toEqual([{ time: 5, shot: '码头' }])
    expect(planFrames(still, { time: '3.25' })).toEqual([{ time: 3.25, shot: null }])
  })

  it('a moment outside every shot has no shot', () => {
    const gap = route({ timeline: { shots: [{ name: 'a', camera: 'wide', from: 1, to: 2 }] } })
    expect(planFrames(gap, { time: 0.5 })).toEqual([{ time: 0.5, shot: null }])
    expect(planFrames(gap, { time: 2 })).toEqual([{ time: 2, shot: null }])
  })

  it('a time that is no number of seconds ≥ 0 is refused', () => {
    expect(refusal(route(), { time: -1 })).toMatchObject({ key: 'render.badParam', params: { name: 'time' } })
    expect(refusal(route(), { time: 'soon' })).toMatchObject({ key: 'render.badParam', params: { name: 'time' } })
  })

  it('is not a sequence; fps alone is refused, as for a model', () => {
    expect(isSequence({})).toBe(false)
    expect(isSequence({ time: 2 })).toBe(false)
    expect(isSequence({ frames: '' })).toBe(false)
    expect(isSequence({ frames: 3 })).toBe(true)
    expect(isSequence({ range: 'all' })).toBe(true)
    expect(isSequence({ shot: ['开场'] })).toBe(true)
    expect(refusal(route(), { fps: 24 })).toMatchObject({ key: 'render.badParam', params: { name: 'fps' } })
  })
})

describe('planFrames: frames from time', () => {
  it('counts frames from time (default defaults.time) at the timeline fps', () => {
    const r = planFrames(route({ defaults: { time: 1 } }), { frames: 3 })
    expect(r).toEqual([{ time: 1, shot: '开场' }, { time: 1 + 1 / 12, shot: '开场' }, { time: 1 + 2 / 12, shot: '开场' }])
    expect(planFrames(route(), { frames: '2', time: '4.5' })).toEqual([{ time: 4.5, shot: '码头' }, { time: 4.5 + 1 / 12, shot: '码头' }])
  })

  it('without a timeline: 12 fps; fps given: that', () => {
    expect(planFps(still, { frames: 2 })).toBe(12)
    expect(planFrames(still, { frames: 2 })).toEqual([{ time: 0, shot: null }, { time: 1 / 12, shot: null }])
    expect(planFrames(still, { frames: 3, fps: 4, time: 1 })).toEqual([{ time: 1, shot: null }, { time: 1.25, shot: null }, { time: 1.5, shot: null }])
    expect(planFps(route(), { range: 'all' })).toBe(12)
    expect(planFps(route({ timeline: { fps: 30 } }), { range: 'all' })).toBe(30)
    expect(planFps(route(), { range: 'all', fps: '24' })).toBe(24)
  })

  it('frames must be a whole number ≥ 1; fps a number > 0', () => {
    for (const frames of [0, -2, 2.5, 'many']) expect(refusal(still, { frames })).toMatchObject({ key: 'render.badParam', params: { name: 'frames' } })
    for (const fps of [0, -1, 'fast']) expect(refusal(still, { frames: 2, fps })).toMatchObject({ key: 'render.badParam', params: { name: 'fps' } })
  })

  it('frames together with range or shot is refused', () => {
    expect(refusal(route(), { frames: 3, range: 'all' }).key).toBe('render.seqConflict')
    expect(refusal(route(), { frames: 3, shot: '开场' }).key).toBe('render.seqConflict')
  })
})

describe('planFrames: range', () => {
  it('all: the whole timeline, [0, duration), one frame per 1/fps', () => {
    const r = planFrames(route(), { range: 'all' })
    expect(r).toHaveLength(72)
    expect(r[0]).toEqual({ time: 0, shot: '开场' })
    expect(r[23]).toEqual({ time: 23 / 12, shot: '开场' })
    expect(r[24]).toEqual({ time: 2, shot: '跟拍' })
    expect(r[30]).toEqual({ time: 2.5, shot: '跟拍' })
    expect(r[54]).toEqual({ time: 4.5, shot: '码头' })
    expect(r[71]).toEqual({ time: 71 / 12, shot: '码头' })
  })

  it('times are a + i / fps, never summed', () => {
    const r = planFrames(route(), { range: '0.1..5.9', fps: 10 })
    r.forEach((f, i) => expect(f.time).toBe(0.1 + i / 10))
  })

  it('default: defaults.range, or the whole timeline when it has none', () => {
    const r = planFrames(route({ defaults: { range: [1, 3], time: 1 } }), { range: 'default' })
    expect(r).toHaveLength(24)
    expect(r[0]!.time).toBe(1)
    expect(r.at(-1)!.time).toBe(1 + 23 / 12)
    expect(planFrames(route(), { range: 'default' })).toHaveLength(72)
    // a timeline without fps runs at 30
    expect(planFrames(noShots, { range: 'default' })).toHaveLength(4 * 30)
  })

  it('a..b: those seconds; an array of two numbers too', () => {
    const r = planFrames(route(), { range: '2..2.5' })
    expect(r.map(f => f.time)).toEqual([0, 1, 2, 3, 4, 5].map(i => 2 + i / 12))
    expect(r.every(f => f.shot === '跟拍')).toBe(true)
    expect(planFrames(route(), { range: ' 1.5 .. 2 ' })).toHaveLength(6)
    expect(planFrames(route(), { range: [4.5, 6] })).toHaveLength(18)
  })

  it('frame count = max(1, ceil((b − a) × fps − 1e-6))', () => {
    expect(planFrames(route(), { range: '0..1' })).toHaveLength(12)
    expect(planFrames(route(), { range: '0..1.05' })).toHaveLength(13)
    expect(planFrames(route(), { range: '0..0.01' })).toHaveLength(1)
    // (0.1 × 3) × 10 is 3.0000000000000004: still three frames
    expect(planFrames(route(), { range: `0..${0.1 * 3}`, fps: 10 })).toHaveLength(3)
  })

  it('written wrong: badRange; outside the timeline: rangeOut', () => {
    for (const range of ['soon', '1..', '..2', '3..1', '2..2', '1-2', '1..2..3', [1], [2, 'x'], 7]) {
      expect(refusal(route(), { range }).key, JSON.stringify(range)).toBe('render.badRange')
    }
    expect(refusal(route(), { range: '0..7' })).toEqual({ key: 'render.rangeOut', params: { duration: 6 } })
    expect(refusal(route(), { range: '-1..2' })).toEqual({ key: 'render.rangeOut', params: { duration: 6 } })
  })

  it('without a timeline: noTimeline', () => {
    expect(refusal(still, { range: 'all' })).toEqual({ key: 'render.noTimeline', params: { name: 'range' } })
  })
})

describe('planFrames: shots', () => {
  it('one shot: its [from, to)', () => {
    const r = planFrames(route(), { shot: '码头' })
    expect(r).toHaveLength(18)
    expect(r[0]).toEqual({ time: 4.5, shot: '码头' })
    expect(r.at(-1)).toEqual({ time: 4.5 + 17 / 12, shot: '码头' })
  })

  it('several: one after another in the order given', () => {
    const r = planFrames(route(), { shot: ['码头', '开场'] })
    expect(r).toHaveLength(18 + 24)
    expect(r.slice(0, 18).every(f => f.shot === '码头')).toBe(true)
    expect(r.slice(18).every(f => f.shot === '开场')).toBe(true)
    expect(r[18]).toEqual({ time: 0, shot: '开场' })
  })

  it('a shot that is not there: noShot listing the shots; a scene with none: noShots', () => {
    expect(refusal(route(), { shot: ['开场', '夜景'] })).toEqual({ key: 'render.noShot', params: { shot: '夜景', shots: '开场, 跟拍, 码头' } })
    expect(refusal(noShots, { shot: '开场' })).toEqual({ key: 'render.noShots', params: { shot: '开场' } })
    expect(refusal(still, { shot: '开场' })).toEqual({ key: 'render.noTimeline', params: { name: 'shot' } })
  })

  it('range and shot together are refused', () => {
    expect(refusal(route(), { shot: '开场', range: 'all' }).key).toBe('render.badParam')
  })
})

describe('planFrames: at most MAX_FRAMES', () => {
  it('more frames than that are refused with the count', () => {
    expect(MAX_FRAMES).toBe(10000)
    const long = route({ timeline: { duration: 1000, fps: 12 }, defaults: { range: [0, 6] } })
    expect(planFrames(long, { range: '0..833' })).toHaveLength(9996)
    expect(refusal(long, { range: 'all' })).toEqual({ key: 'render.tooManyFrames', params: { max: 10000, n: 12000 } })
    expect(refusal(still, { frames: 10001 })).toEqual({ key: 'render.tooManyFrames', params: { max: 10000, n: 10001 } })
    expect(planFrames(still, { frames: 10000 })).toHaveLength(10000)
  })
})

describe('what the summary says about a scene', () => {
  const look = (extra: Record<string, unknown> = {}) => parseScene(JSON.stringify({
    bowerbird: 'scene', version: 2, coordinates: 'gltf', cameras,
    items: [{ name: 'walker', file: 'a.glb' }, { name: 'crate', file: 'b.glb' }, { name: 'idle', file: 'c.glb' }],
    lookdev: { base: 'dusk.lookdev.json', lights: [{ id: 'sun', direction: [0, -1, 0] }, { id: 'lamp', type: 'point', color: '#ffffff', power: 10, position: [0, 1, 0] }], set: { 'post.steps.grade.saturation': 1.1 } },
    timeline: {
      duration: 6, fps: 12,
      tracks: [
        { lookdev: 'lights.sun.direction', keys: [{ t: 0, value: [0, -1, 0] }, { t: 6, value: [1, -1, 0] }] },
        { item: 'walker', actions: [{ clip: 'walk', from: 0, to: 6 }] }
      ],
      shots: [
        { name: '开场', camera: 'wide', from: 0, to: 2 },
        { name: '跟拍', camera: 'follow', from: 2, to: 4.5, set: { 'resolution.height': 180 } }
      ]
    },
    ...extra
  }))

  it('lookChanges lists every place the scene changes its look, and counts them', () => {
    expect(lookChanges(look())).toEqual({
      lights: ['sun', 'lamp'], set: ['post.steps.grade.saturation'], shots: { 跟拍: ['resolution.height'] }, tracks: ['lights.sun.direction'], count: 5
    })
    expect(lookChanges(still)).toEqual({ lights: [], set: [], shots: {}, tracks: [], count: 0 })
    expect(lookChanges(route())).toEqual({ lights: [], set: [], shots: { 跟拍: ['resolution.height'] }, tracks: [], count: 1 })
  })

  it('shotRuns: frames in a row with the same shot and camera are one run', () => {
    const r = shotRuns([
      { time: 0, shot: '开场', camera: 'wide' }, { time: 0.5, shot: '开场', camera: 'wide' },
      { time: 2, shot: '跟拍', camera: 'follow' }, { time: 6, shot: null, camera: null }, { time: 0, shot: '开场', camera: 'wide' }
    ])
    expect(r).toEqual([
      { shot: '开场', camera: 'wide', from: 0, to: 0.5, frames: 2 },
      { shot: '跟拍', camera: 'follow', from: 2, to: 2, frames: 1 },
      { shot: null, camera: null, from: 6, to: 6, frames: 1 },
      { shot: '开场', camera: 'wide', from: 0, to: 0, frames: 1 }
    ])
    expect(shotRuns([])).toEqual([])
  })

  it('idleClips: members with clips of their own that the scene never plays', () => {
    const doc = look()
    expect(idleClips(doc, [['walk', 'wave'], [], ['spin', 'hop']])).toEqual([{ item: 'idle', clips: ['spin', 'hop'] }])
    // a version 1 member's own clip plays it
    const v1 = parseScene(JSON.stringify({ bowerbird: 'scene', version: 1, items: [{ name: 'a', file: 'a.glb', clip: 'wave' }, { name: 'b', file: 'b.glb' }] }))
    expect(idleClips(v1, [['wave'], ['wave', 'bow']])).toEqual([{ item: 'b', clips: ['wave', 'bow'] }])
  })
})
