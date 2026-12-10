/**
 * What fits in the scene viewer's narrow places (fit.ts): a part is shown whole or left out, the less important first —
 * a shot's length, then its camera, its name last; the play bar's frame rate, shot camera, zoom slider, total frames,
 * zoom buttons; an action's detail from its end. And the timeline's default height: its rows, up to half the viewer,
 * more while the picture only gives up its black bars.
 */
import { describe, expect, it } from 'vitest'
import {
  clipDetailCount, defaultTimelineHeight, dropToFit, estimateWidth, HEADER_MIN, HEADER_W, headerWidth, PICTURE_MIN, PLAY_BAR_DROP, playBarShown, rowLabel,
  shotBlockParts, SHOT_GAP, SHOT_ICON, SHOT_PAD
} from '../fit'

describe('dropToFit', () => {
  const parts = [{ id: 'a', width: 50 }, { id: 'b', width: 30 }, { id: 'c', width: 20 }]
  it('shows everything that fits, else leaves parts out in the order given until the rest fits', () => {
    expect([...dropToFit(100, parts, ['c', 'b'])]).toEqual(['a', 'b', 'c'])
    expect([...dropToFit(99, parts, ['c', 'b'])]).toEqual(['a', 'b'])
    expect([...dropToFit(79, parts, ['c', 'b'])]).toEqual(['a'])
    // a part not in the order is never left out, even when the rest does not fit
    expect([...dropToFit(10, parts, ['c', 'b'])]).toEqual(['a'])
  })
})

describe('a shot block in「镜头切换」', () => {
  const w = { name: 30, camera: 70, duration: 40 }
  const pad = SHOT_PAD + SHOT_ICON
  const all = pad + (SHOT_GAP + 30) + (SHOT_GAP + 70) + (2 * SHOT_GAP + 40)
  it('the length goes first, then the camera; the name last', () => {
    expect(shotBlockParts(400, w)).toEqual({ name: true, camera: true, duration: true })
    expect(shotBlockParts(all, w)).toEqual({ name: true, camera: true, duration: true })
    expect(shotBlockParts(all - 1, w)).toEqual({ name: true, camera: true, duration: false })
    expect(shotBlockParts(pad + SHOT_GAP + 30 + SHOT_GAP + 70 - 1, w)).toEqual({ name: true, camera: false, duration: false })
    expect(shotBlockParts(pad + SHOT_GAP + 30 - 1, w)).toEqual({ name: false, camera: false, duration: false })
  })
  it('never a part without the ones more important than it', () => {
    for (let px = 0; px <= 260; px++) {
      const p = shotBlockParts(px, w)
      if (p.duration) expect(p.camera && p.name, `${px}`).toBe(true)
      if (p.camera) expect(p.name, `${px}`).toBe(true)
    }
  })
})

describe('an action block', () => {
  it('its name, then the detail\'s parts from the first, each whole', () => {
    const name = 30, details = [60, 80, 50], sep = 10
    const base = SHOT_PAD + SHOT_ICON + SHOT_GAP + name
    expect(clipDetailCount(1000, name, details, sep)).toBe(3)
    expect(clipDetailCount(base + SHOT_GAP + 60 + sep + 80, name, details, sep)).toBe(2)
    expect(clipDetailCount(base + SHOT_GAP + 59, name, details, sep)).toBe(0)
  })
})

describe('the play bar', () => {
  it('leaves out the frame rate, the shot\'s camera, the zoom slider, the total frames, then the zoom buttons — never the frame or the shot', () => {
    expect(PLAY_BAR_DROP).toEqual(['fps', 'shotCamera', 'zoomSlider', 'total', 'zoomButtons'])
    expect([...playBarShown(0)]).toEqual(['fps', 'shotCamera', 'zoomSlider', 'total', 'zoomButtons'])
    expect([...playBarShown(1)]).toEqual(['shotCamera', 'zoomSlider', 'total', 'zoomButtons'])
    expect([...playBarShown(3)]).toEqual(['total', 'zoomButtons'])
    expect([...playBarShown(9)]).toEqual([])
  })
})

describe('estimateWidth (no text measure: jsdom)', () => {
  it('a CJK character as wide as the font, Latin about 0.6 of it', () => {
    expect(estimateWidth('跟拍', 11)).toBe(22)
    expect(estimateWidth('follow', 10)).toBeGreaterThan(30)
    expect(estimateWidth('follow', 10)).toBeLessThan(45)
  })
})

describe('defaultTimelineHeight', () => {
  const MIN = 140
  it('as tall as the rows need when that is no more than half the viewer', () => {
    expect(defaultTimelineHeight(300, 800, 600, null, MIN)).toBe(300)
    expect(defaultTimelineHeight(100, 800, 600, null, MIN)).toBe(MIN)
  })
  it('more rows than half the viewer: half, unless the picture only gives up the black bars around the scene\'s frame', () => {
    // a picture that fills: half
    expect(defaultTimelineHeight(460, 790, 556, null, MIN)).toBe(395)
    // the 1440 × 900 window with the info column open: a 556 px picture of a 16 : 9 frame (313 px tall) — the
    // timeline takes all its 460 px and the frame keeps its size
    expect(defaultTimelineHeight(460, 790, 556, 16 / 9, MIN)).toBe(460)
    // the frame would have to shrink: up to where it starts to
    expect(defaultTimelineHeight(700, 790, 556, 16 / 9, MIN)).toBe(Math.round(790 - 556 / (16 / 9)))
  })
  it('the picture always keeps some room; an unknown viewer gets the rows up to 360', () => {
    expect(defaultTimelineHeight(2000, 500, 2000, 100, MIN)).toBe(500 - PICTURE_MIN)
    expect(defaultTimelineHeight(2000, 0, 0, null, MIN)).toBe(360)
    expect(defaultTimelineHeight(200, 0, 0, null, MIN)).toBe(200)
  })
})

describe('the track headers', () => {
  it('240 px, or half a timeline narrower than 480, never under 132', () => {
    expect(headerWidth(0)).toBe(HEADER_W)
    expect(headerWidth(1000)).toBe(240)
    expect(headerWidth(480)).toBe(240)
    expect(headerWidth(400)).toBe(200)
    expect(headerWidth(216)).toBe(HEADER_MIN)
  })
  it('a label whole, else without its leading parts, each whole', () => {
    const m = (s: string) => s.length * 10
    expect(rowLabel('变换 · 位置', 100, m)).toBe('变换 · 位置')
    expect(rowLabel('变换 · 位置', 60, m)).toBe('位置')
    expect(rowLabel('画面 · 分辨率 · 高', 70, m)).toBe('分辨率 · 高')
    expect(rowLabel('画面 · 分辨率 · 高', 60, m)).toBe('高')
    expect(rowLabel('Look · Resolution · Height', 100, m)).toBe('Height')
    expect(rowLabel('Look · Resolution · Height', 200, m)).toBe('Resolution · Height')
    expect(rowLabel('动作', 10, m)).toBe('动作')
  })
})
