/**
 * Timeline evaluation (ADR-113, scenes.md「时间轴」): `evaluateScene(doc, t)` is a pure function of a version-2 scene
 * and a moment; these tests build documents by hand and check the three interpolations, key-level `interp`, the two
 * ends, colours, `visible`, shots, `set` priority, action segments, `sample`, `offset` / `speed` and version 1.
 */
import { describe, expect, it } from 'vitest'
import type { CameraDef, SceneDoc, SceneItem, Shot, Track } from '../shared/scene/format'
import { evaluateScene, itemPositionSamples } from '../shared/scene/timeline'

const CAM: CameraDef = { projection: 'persp', position: [0, 0, 5], target: [0, 0, 0], fov: 40 }

function item(name: string, over: Partial<SceneItem> = {}): SceneItem {
  return { name, explicitName: true, file: `${name}.glb`, position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, tags: [], ...over }
}

function doc(tracks: Track[] = [], over: { items?: SceneItem[]; shots?: Shot[]; set?: Record<string, never | number | boolean | number[] | string>; defaults?: Partial<SceneDoc['defaults']>; v1?: boolean } = {}): SceneDoc {
  return {
    bowerbird: 'scene',
    version: over.v1 ? 1 : 2,
    name: 't',
    coordinates: { up: 'y', front: 'z' } as SceneDoc['coordinates'],
    items: over.items ?? [item('a')],
    cameras: { main: CAM, side: { ...CAM, position: [5, 0, 0] } },
    lookdev: over.set ? { base: 'x', lights: [], set: over.set } : null,
    defaults: { camera: null, time: 0, range: null, size: null, ...over.defaults },
    timeline: over.v1 ? null : { duration: 10, fps: 30, tracks, shots: over.shots ?? [] },
  }
}

const num = (name: string, keys: Array<[number, number, ('step' | 'linear' | 'smooth')?]>, interp: 'step' | 'linear' | 'smooth'): Track => ({
  kind: 'lookdev', path: name, interp, keys: keys.map(([t, value, i]) => ({ t, value, ...(i ? { interp: i } : {}) })),
})
const posTrack = (keys: Array<[number, [number, number, number]]>, interp: 'step' | 'linear' | 'smooth' = 'linear', prop: 'position' | 'rotation' | 'scale' = 'position'): Track => ({
  kind: 'item', item: 'a', property: prop, interp, keys: keys.map(([t, value]) => ({ t, value })),
})
const setOf = (d: SceneDoc, t: number, p = 'x') => evaluateScene(d, t).set[p]

describe('interpolation', () => {
  it('step holds the key value until the next key', () => {
    const d = doc([num('x', [[0, 0], [1, 10]], 'step')])
    expect(setOf(d, 0.99)).toBe(0)
    expect(setOf(d, 1)).toBe(10)
  })
  it('linear is a straight line', () => {
    const d = doc([num('x', [[0, 0], [2, 10]], 'linear')])
    expect(setOf(d, 0.5)).toBeCloseTo(2.5)
  })
  it('smooth passes through keys and stays flat after a plateau', () => {
    const d = doc([num('x', [[0, 0], [1, 10], [2, 10]], 'smooth')])
    expect(setOf(d, 1)).toBe(10)
    expect(setOf(d, 1.5)).toBe(10)
    for (let t = 1; t <= 2; t += 0.05) expect(setOf(d, t) as number).toBeLessThanOrEqual(10 + 1e-9)
  })
  it('smooth does not overshoot a peak', () => {
    const d = doc([num('x', [[0, 0], [1, 10], [2, 0]], 'smooth')])
    const v = setOf(d, 0.5) as number
    expect(v).toBeGreaterThan(0)
    expect(v).toBeLessThan(10)
    for (let t = 0; t <= 2; t += 0.05) { const s = setOf(d, t) as number; expect(s).toBeGreaterThanOrEqual(-1e-9); expect(s).toBeLessThanOrEqual(10 + 1e-9) }
  })
  it('a key interp governs the segment after it', () => {
    const d = doc([num('x', [[0, 0, 'step'], [1, 10], [2, 20, 'step']], 'linear')])
    expect(setOf(d, 0.5)).toBe(0)
    expect(setOf(d, 1.5)).toBeCloseTo(15)
  })
  it('holds the first value before and the last after', () => {
    const d = doc([num('x', [[1, 4], [2, 8]], 'linear')])
    expect(setOf(d, -5)).toBe(4)
    expect(setOf(d, 99)).toBe(8)
  })
  it('number arrays interpolate per component', () => {
    const d = doc([{ kind: 'lookdev', path: 'x', interp: 'linear', keys: [{ t: 0, value: [0, 10] }, { t: 1, value: [10, 20] }] }])
    expect(setOf(d, 0.5)).toEqual([5, 15])
  })
})

describe('items', () => {
  it('a track overrides the static value; untracked properties keep it', () => {
    const d = doc([posTrack([[0, [0, 0, 0]], [2, [2, 4, 6]]])])
    const s = evaluateScene(d, 1).items[0]
    expect(s.position).toEqual([1, 2, 3])
    expect(s.rotation).toEqual([0, 0, 0])
    expect(s.index).toBe(0)
  })
  it('rotation interpolates per axis in plain degrees', () => {
    const d = doc([posTrack([[0, [350, 0, 0]], [1, [10, 0, 0]]], 'linear', 'rotation')])
    expect(evaluateScene(d, 0.5).items[0].rotation).toEqual([180, 0, 0])
  })
  it('visible always steps, whatever interp says', () => {
    const d = doc([{ kind: 'item', item: 'a', property: 'visible', interp: 'smooth', keys: [{ t: 0, value: true }, { t: 1, value: false }] }])
    expect(evaluateScene(d, 0.99).items[0].visible).toBe(true)
    expect(evaluateScene(d, 1).items[0].visible).toBe(false)
  })
  it('boolean lookdev tracks step', () => {
    const d = doc([{ kind: 'lookdev', path: 'x', interp: 'linear', keys: [{ t: 0, value: false }, { t: 1, value: true }] }])
    expect(setOf(d, 0.5)).toBe(false)
  })
})

describe('colours', () => {
  it('interpolates per sRGB channel, lowercase, rounded', () => {
    const d = doc([{ kind: 'lookdev', path: 'x', interp: 'linear', keys: [{ t: 0, value: '#000000' }, { t: 1, value: '#FF8001' }] }])
    expect(setOf(d, 0.5)).toBe('#804001')
    expect(setOf(d, 0)).toBe('#000000')
    expect(setOf(d, 1)).toBe('#ff8001')
  })
})

describe('cameras and shots', () => {
  const shots: Shot[] = [
    { name: 's1', camera: 'main', from: 1, to: 2, set: { x: 1, y: 1 } },
    { name: 's2', camera: 'side', from: 2, to: 3, set: { x: 2 } },
  ]
  it('camera keys change the named camera', () => {
    const d = doc([{ kind: 'camera', camera: 'main', property: 'fov', interp: 'linear', keys: [{ t: 0, value: 20 }, { t: 2, value: 60 }] }])
    expect((evaluateScene(d, 1).cameras.main as { fov: number }).fov).toBeCloseTo(40)
    expect(evaluateScene(d, 1).cameras.side).toEqual(d.cameras.side)
  })
  it('shot picks camera and name on [from, to), with gaps falling back to defaults', () => {
    const d = doc([], { shots, defaults: { camera: 'main' } })
    expect(evaluateScene(d, 0.5)).toMatchObject({ camera: 'main', shot: null })
    expect(evaluateScene(d, 1)).toMatchObject({ camera: 'main', shot: 's1' })
    expect(evaluateScene(d, 2)).toMatchObject({ camera: 'side', shot: 's2' })
    expect(evaluateScene(d, 3)).toMatchObject({ camera: 'main', shot: null })
    expect(evaluateScene(doc([], { shots }), 5).camera).toBeNull()
  })
  it('set priority: lookdev.set < shot.set < lookdev keys', () => {
    const d = doc([num('x', [[0, 9]], 'linear')], { shots, set: { x: 0, y: 0, z: 0 } })
    expect(evaluateScene(d, 1.5).set).toEqual({ x: 9, y: 1, z: 0 })
    expect(evaluateScene(doc([], { shots, set: { x: 0, y: 0 } }), 1.5).set).toEqual({ x: 1, y: 1 })
    expect(evaluateScene(doc([], { shots, set: { x: 0, y: 0 } }), 0.5).set).toEqual({ x: 0, y: 0 })
  })
})

describe('actions', () => {
  const seg = (from: number, to: number, over: Record<string, unknown> = {}) => ({ clip: 'walk', from, to, offset: 0, speed: 1, loop: true, inPlace: false, ...over })
  const actions = (segs: ReturnType<typeof seg>[]): Track => ({ kind: 'actions', item: 'a', actions: segs as never })
  it('picks the segment, pose null in gaps, last segment includes its end', () => {
    const d = doc([actions([seg(0, 1, { clip: 'a' }), seg(2, 3, { clip: 'b', clipFile: 'b.glb' })])])
    expect(evaluateScene(d, 0.5).items[0].pose).toMatchObject({ clip: 'a', clipFile: null, time: 0.5, loop: true, inPlace: false })
    expect(evaluateScene(d, 1).items[0].pose).toBeNull()
    expect(evaluateScene(d, 1.5).items[0].pose).toBeNull()
    expect(evaluateScene(d, 3).items[0].pose).toMatchObject({ clip: 'b', clipFile: 'b.glb', time: 1 })
    expect(evaluateScene(d, 3.1).items[0].pose).toBeNull()
  })
  it('offset and speed', () => {
    const d = doc([actions([seg(2, 6, { offset: 1, speed: 2, loop: false, inPlace: true })])])
    expect(evaluateScene(d, 3).items[0].pose).toMatchObject({ time: 3, loop: false, inPlace: true })
  })
  it('sample quantises the time inside the segment', () => {
    const d = doc([actions([seg(1, 5, { sample: 10 })])])
    expect(evaluateScene(d, 1.37).items[0].pose!.time).toBeCloseTo(1.3 - 1 + 0, 9)
    expect(evaluateScene(d, 1.99).items[0].pose!.time).toBeCloseTo(0.9, 9)
  })
})

describe('version 1', () => {
  it('has no timeline: clip members play at t', () => {
    const d = doc([], { v1: true, items: [item('a', { clip: 'run', clipFile: 'r.glb' }), item('b')] })
    for (const t of [0, 1.25, 40]) {
      const s = evaluateScene(d, t)
      expect(s.items[0].pose).toEqual({ clip: 'run', clipFile: 'r.glb', time: t, loop: true, inPlace: false })
      expect(s.items[1].pose).toBeNull()
      expect(s.time).toBe(t)
    }
  })
})

describe('purity and samples', () => {
  it('two calls are deeply equal and do not mutate the input', () => {
    const d = doc([posTrack([[0, [0, 0, 0]], [1, [1, 1, 1]]], 'smooth')])
    const copy = JSON.parse(JSON.stringify(d))
    expect(evaluateScene(d, 0.3)).toEqual(evaluateScene(d, 0.3))
    expect(d).toEqual(copy)
  })
  it('itemPositionSamples: position at defaults.time then every key value', () => {
    const d = doc([posTrack([[0, [0, 0, 0]], [2, [2, 4, 6]]])], { items: [item('a'), item('b', { position: [7, 8, 9] })], defaults: { time: 1 } })
    expect(itemPositionSamples(d)).toEqual([[[1, 2, 3], [0, 0, 0], [2, 4, 6]], [[7, 8, 9]]])
    const d2 = doc([posTrack([[0, [0, 0, 0]], [2, [2, 4, 6]]])], { defaults: { time: 1 } })
    expect(itemPositionSamples(d2)[0][0]).toEqual([1, 2, 3]) // position track at t=1 is [1,2,3] by coincidence
  })
})
