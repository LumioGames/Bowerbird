/**
 * What the timeline shows of a scene (scene-plugin.md「查看器：层级、检查器、时间轴」): a reduced copy of the share
 * scene, upgraded to version 3 — 3 shots, the boy's 3 tracks, follow's 2, walk looping 7.9 times.
 */
import { describe, expect, it } from 'vitest'
import { BUILTIN_COMPONENTS } from '../../../shared/v3/components'
import { convertToV3 } from '../../../shared/v3/convert'
import { indexObjects } from '../../../shared/v3/paths'
import { parseOk, sampleV3, shareLikeV2 } from '../../../shared/v3/__tests__/helpers'
import { en, zh } from '../../i18n'
import { buildTimelineModel, groupKeys, SHOT_COLOURS, trackId } from '../timeline-model'

const WALK = 2.3333

const byPath = (m: { groups: Array<{ path: string }> }, path: string): any => m.groups.find(g => g.path === path)!

function share() {
  const { doc } = convertToV3(shareLikeV2(), 2)
  return { doc, index: indexObjects(doc) }
}

describe('buildTimelineModel: the reduced share scene', () => {
  const { doc, index } = share()
  const calls: string[] = []
  const model = buildTimelineModel(doc, index, BUILTIN_COMPONENTS, {
    t: zh,
    valueAt: (path, component, property, t) => { calls.push(`${path}|${component ?? ''}|${property}|${t}`); return `${property}@${t}` },
    clipDetail: (path, clip) => (path === 'boy' && clip === 'walk' ? { duration: WALK } : {})
  })

  it('length, frame rate, and the three shots with their cameras and colours', () => {
    expect(model.duration).toBe(18.53333)
    expect(model.fps).toBe(60)
    expect(model.shots).toEqual([
      { name: '全景', camera: '镜头/wide', from: 0, to: 4.5, color: SHOT_COLOURS[0] },
      { name: '跟拍', camera: '镜头/follow', from: 4.5, to: 12, color: SHOT_COLOURS[1] },
      { name: '码头', camera: '镜头/dock', from: 12, to: 18.53333, color: SHOT_COLOURS[2] }
    ])
  })

  it('a group per object with tracks, in tree order; the boy has 3 rows, follow 2', () => {
    expect(model.groups.map(g => [g.path, g.rows.length])).toEqual([
      ['画面', 1], ['boy', 3], ['镜头/wide', 2], ['镜头/follow', 2], ['镜头/dock', 1]
    ])
    // 跟拍's set: step keys on the look, at the shot's start and (null) at its end
    expect(byPath(model, '画面').rows.map((r: any) => [r.id, r.keys])).toEqual([['画面/volume.resolution.height', [0, 4.5, 12]]])
    const boy = byPath(model, 'boy')
    expect(boy.rows.map(r => [r.id, r.label, r.kind])).toEqual([
      ['boy/.position', '变换 · 位置', 'keys'],
      ['boy/.rotation', '变换 · 旋转', 'keys'],
      ['boy/animator.clip', '动作', 'clips']
    ])
    expect(boy.icon).toBe('person-standing')
    expect(boy.color).toBeUndefined()
    const follow = byPath(model, '镜头/follow')
    expect(follow.rows.map(r => [r.id, r.label, r.component, r.property])).toEqual([
      ['镜头/follow/.position', '变换 · 位置', undefined, 'position'],
      ['镜头/follow/camera.target', '镜头 · 看向', 'camera', 'target']
    ])
    expect(follow.rows[0]!.keys).toEqual([0, 4.5])
    expect(follow.icon).toBe('video')
    // a camera's keys take its shot's colour
    expect(follow.color).toBe(SHOT_COLOURS[1])
  })

  it('walk: a named block that loops 7.9 times at 12 poses a second, not in place, a line per loop', () => {
    const clips = byPath(model, 'boy').rows[2]!.clips!
    expect(clips).toHaveLength(1)
    expect(clips[0]).toEqual({ name: 'walk', from: 0, to: 18.53333, cycle: WALK, detail: '循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关' })
  })

  it('a row writes the value at a moment through `valueAt`', () => {
    const pos = byPath(model, 'boy').rows[0]!
    expect(pos.valueAt!(10)).toBe('position@10')
    const walk = byPath(model, 'boy').rows[2]!
    expect(walk.valueAt!(3)).toBe('clip@3')
    expect(calls).toEqual(['boy||position|10', 'boy|animator|clip|3'])
  })

  it('a group\'s own row has every key of its rows once', () => {
    expect(groupKeys(byPath(model, '镜头/follow'))).toEqual([0, 4.5])
    expect(groupKeys(byPath(model, 'boy'))).toEqual([0, 10])
  })

  it('ids follow `<path>/<component>.<property>`', () => {
    expect(trackId('镜头/follow', 'camera', 'target')).toBe('镜头/follow/camera.target')
    expect(trackId('boy', undefined, 'position')).toBe('boy/.position')
  })
})

describe('buildTimelineModel without helpers, other languages, other shapes', () => {
  it('without helpers: no value text, a clip says its time span only', () => {
    const { doc, index } = share()
    const model = buildTimelineModel(doc, index, BUILTIN_COMPONENTS, { t: zh })
    const rows = model.groups.flatMap(g => g.rows)
    expect(rows.every(r => r.valueAt === undefined)).toBe(true)
    expect(rows.find(r => r.kind === 'clips')!.clips![0]).toEqual({ name: 'walk', from: 0, to: 18.53333, detail: '0.00–18.53 s' })
  })

  it('with the clip known but no valueAt, the action row says where in its clip it is', () => {
    const { doc, index } = share()
    const model = buildTimelineModel(doc, index, BUILTIN_COMPONENTS, { t: zh, clipDetail: () => ({ duration: 2, posesPerSecond: 30, inPlace: true }) })
    const walk = byPath(model, 'boy').rows[2]!
    expect(walk.valueAt!(5.5)).toBe('walk 1.50 s')
    // the segment's own `sample` (12) wins over the clip's rate; inPlace from the clip
    expect(walk.clips![0]!.detail).toBe('循环 9.3 圈 · 每秒 12 个姿势 · 原地走 开')
  })

  it('speed, offset and a clip played once', () => {
    const json = shareLikeV2()
    json.timeline.tracks[7].actions = [
      { clip: 'walk', from: 0, to: 6, speed: 2, offset: 1, loop: true },
      { clip: 'wave', from: 6, to: 9, loop: false }
    ]
    const { doc } = convertToV3(json, 2)
    const model = buildTimelineModel(doc, indexObjects(doc), BUILTIN_COMPONENTS, { t: zh, clipDetail: () => ({ duration: 4 }) })
    const [walk, wave] = byPath(model, 'boy').rows[2]!.clips!
    expect(walk).toEqual({ name: 'walk', from: 0, to: 6, cycle: 2, phase: 0.5, detail: '循环 3.0 圈 · 速度 ×2 · 原地走 关' })
    expect(wave).toEqual({ name: 'wave', from: 6, to: 9, detail: '放一遍 · 原地走 关' })
  })

  it('in English', () => {
    const { doc, index } = share()
    const model = buildTimelineModel(doc, index, BUILTIN_COMPONENTS, { t: en, clipDetail: () => ({ duration: WALK }) })
    expect(byPath(model, '镜头/follow').rows.map(r => r.label)).toEqual(['Transform · Position', 'Camera · Look at'])
    expect(byPath(model, 'boy').rows[2]!.clips![0]!.detail).toBe('loops 7.9 times · 12 poses per second · in place off')
  })

  it('the design doc\'s version 3 sample: a light track and a camera track, the range', () => {
    const json = sampleV3()
    json.defaults.range = [1, 17]
    json.defaults.time = 2
    const { doc } = parseOk(json)
    const model = buildTimelineModel(doc, indexObjects(doc), BUILTIN_COMPONENTS, { t: zh })
    expect(model.range).toEqual([1, 17])
    expect(model.groups.map(g => g.path)).toEqual(['画面/sun', 'boy', '镜头/follow'])
    expect(model.groups[0]!.rows.map(r => [r.id, r.label])).toEqual([['画面/sun/light.direction', '灯 · 方向']])
    expect(model.groups[0]!.icon).toBe('sun')
    expect(model.shots).toEqual([{ name: '跟拍', camera: '镜头/follow', from: 4.5, to: 12, color: SHOT_COLOURS[0] }])
  })

  it('a scene without a timeline has nothing to draw', () => {
    const json = sampleV3()
    delete json.timeline
    const { doc } = parseOk(json)
    expect(buildTimelineModel(doc, indexObjects(doc), BUILTIN_COMPONENTS, { t: zh })).toEqual({ duration: 0, fps: 30, shots: [], groups: [] })
  })
})
