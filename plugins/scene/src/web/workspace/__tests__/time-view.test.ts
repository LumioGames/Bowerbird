/**
 * The timeline's geometry (scene-plugin.md「查看器：层级、检查器、时间轴」, mockup F): how keys are drawn at a zoom,
 * how wheel, pinch, slider, range bar and a double-clicked shot move the view, the ruler, and the time as written.
 */
import { describe, expect, it } from 'vitest'
import {
  clampView, dragRangeEdge, fitView, flagText, layoutKeys, minSpan, panBy, rulerTicks, shotView, timecode, viewAtLevel,
  wheelAction, zoomAt, zoomLevel, CLUSTER_PX, MAX_PX_PER_FRAME, MERGE_PX
} from '../time-view'

/** A view where one second is `pps` pixels, starting at 0. */
const view = (pps: number, width = 1000, t0 = 0) => ({ t0, t1: t0 + width / pps, width })
const frames = (from: number, to: number, fps: number) => { const out: number[] = []; for (let f = Math.round(from * fps); f <= Math.round(to * fps); f++) out.push(f / fps); return out }

describe('layoutKeys: keys as drawn at a zoom (F)', () => {
  it('draws nothing for no keys, an empty view or a lane with no width', () => {
    expect(layoutKeys([], view(100))).toEqual([])
    expect(layoutKeys([1], { t0: 2, t1: 2, width: 100 })).toEqual([])
    expect(layoutKeys([1], { t0: 0, t1: 2, width: 0 })).toEqual([])
  })

  it('a key on its own is a diamond at its time', () => {
    expect(layoutKeys([2], view(100))).toEqual([{ kind: 'key', x: 200, count: 1 }])
  })

  it('keys 7 px or more apart stay single; closer ones join', () => {
    // 100 px a second: 0.07 s = 7 px (not merged), 0.069 s < 7 px (merged)
    expect(layoutKeys([1, 1.07], view(100)).map(m => m.kind)).toEqual(['key', 'key'])
    const close = layoutKeys([1, 1.069], view(100))
    expect(close).toHaveLength(1)
    expect(close[0]!.kind).toBe('cluster')
    expect(close[0]!.count).toBe(2)
    expect(close[0]!.x).toBeCloseTo(103.45, 6)
  })

  it('a group narrower than 16 px is one diamond in its middle; 16 px and wider is a run', () => {
    // one pixel a second: 3 keys 5 px apart, 10 px wide
    expect(layoutKeys([100, 105, 110], view(1))).toEqual([{ kind: 'cluster', x: 105, count: 3 }])
    // 4 keys 5 px apart: 15 px, still one diamond
    expect(layoutKeys([100, 105, 110, 115], view(1))).toEqual([{ kind: 'cluster', x: 107.5, count: 4 }])
    // 5 keys 4 px apart: exactly 16 px wide
    expect(layoutKeys([100, 104, 108, 112, 116], view(1))).toEqual([{ kind: 'run', x: 100, w: CLUSTER_PX, count: 5 }])
  })

  it('a chain of close keys stays one run however long (逐帧 N 个), with the keys of each side kept apart', () => {
    // a key every frame at 60 fps, 1.5 px apart at 90 px/s: from 0 to 10 s is one run of 601 keys
    const keys = [...frames(0, 10, 60), 15]
    const laid = layoutKeys(keys, view(90, 1800))
    expect(laid).toHaveLength(2)
    expect(laid[0]).toMatchObject({ kind: 'run', count: 601 })
    expect(laid[0]!.x).toBeCloseTo(0, 6)
    expect(laid[0]!.w).toBeCloseTo(900, 6)
    expect(laid[1]).toEqual({ kind: 'key', x: expect.closeTo(1350, 6), count: 1 })
  })

  it('zoomed in until frames are 10 px apart, every key is drawn on its own', () => {
    const keys = frames(9.85, 10.35, 60)
    const laid = layoutKeys(keys, { t0: 9.85, t1: 10.35, width: 0.5 * 60 * MAX_PX_PER_FRAME })
    expect(laid.every(m => m.kind === 'key')).toBe(true)
    expect(laid).toHaveLength(keys.length)
  })

  it('counts the keys on screen (and one merge distance either side), not the whole track', () => {
    const keys = frames(0, 18, 60) // 1081 keys
    // 8–12 s on 1600 px: 400 px/s, frames 6.7 px apart: all merge; on screen are 241 frames + those within 7 px outside
    const laid = layoutKeys(keys, { t0: 8, t1: 12, width: 1600 })
    expect(laid).toHaveLength(1)
    expect(laid[0]!.kind).toBe('run')
    const pad = MERGE_PX / 400
    const expected = keys.filter(t => t >= 8 - pad && t <= 12 + pad).length
    expect(laid[0]!.count).toBe(expected)
    expect(expected).toBeGreaterThanOrEqual(241)
  })

  it('leaves out keys far outside the view', () => {
    expect(layoutKeys([0, 100], view(100, 1000, 10))).toEqual([])
  })
})

describe('zoom and pan', () => {
  const D = 18.53333, FPS = 60, W = 1000

  it('the furthest zoom is one frame 10 px wide', () => {
    expect(minSpan(W, FPS)).toBeCloseTo(W / (MAX_PX_PER_FRAME * FPS), 9)
    const v = zoomAt(fitView(D), 1e6, 0.5, D, W, FPS)
    expect(((v.t1 - v.t0) / W) * FPS).toBeCloseTo(1 / MAX_PX_PER_FRAME, 9)
  })

  it('zooming keeps the time under the pointer where it is', () => {
    const v0 = { t0: 2, t1: 12 }
    const frac = 0.3 // the pointer 300 px in: 5 s
    const v = zoomAt(v0, 2, frac, D, W, FPS)
    expect(v.t1 - v.t0).toBeCloseTo(5, 9)
    expect(v.t0 + frac * (v.t1 - v.t0)).toBeCloseTo(5, 9)
    // and back out
    const back = zoomAt(v, 0.5, frac, D, W, FPS)
    expect(back.t0).toBeCloseTo(2, 9)
    expect(back.t1).toBeCloseTo(12, 9)
  })

  it('never shows more than the whole timeline nor goes past its ends', () => {
    expect(zoomAt({ t0: 2, t1: 12 }, 0.01, 0.5, D, W, FPS)).toEqual({ t0: 0, t1: D })
    expect(panBy({ t0: 2, t1: 12 }, -5, D, W, FPS)).toEqual({ t0: 0, t1: 10 })
    const late = panBy({ t0: 2, t1: 12 }, 50, D, W, FPS)
    expect(late.t1).toBeCloseTo(D, 9)
    expect(late.t1 - late.t0).toBeCloseTo(10, 9)
    expect(clampView({ t0: -3, t1: 40 }, D, W, FPS)).toEqual({ t0: 0, t1: D })
  })

  it('pans by the seconds a scroll of pixels covers', () => {
    const a = wheelAction({ deltaX: 100, deltaY: 0 }, 'scroll', 10, 1000)
    expect(a).toEqual({ kind: 'pan', dt: 1 })
    expect(panBy({ t0: 2, t1: 12 }, 1, D, W, FPS)).toEqual({ t0: 3, t1: 13 })
  })

  it('the slider runs on a log scale from the whole timeline to the furthest zoom, around the middle', () => {
    expect(zoomLevel(fitView(D), D, W, FPS)).toBe(0)
    const most = zoomAt(fitView(D), 1e6, 0.5, D, W, FPS)
    expect(zoomLevel(most, D, W, FPS)).toBeCloseTo(1, 9)
    const v = viewAtLevel(0.5, { t0: 8, t1: 12 }, D, W, FPS)
    expect((v.t0 + v.t1) / 2).toBeCloseTo(10, 9)
    expect(zoomLevel(v, D, W, FPS)).toBeCloseTo(0.5, 9)
  })

  it('the range bar: dragging an end zooms on that side, the other end stays', () => {
    expect(dragRangeEdge({ t0: 2, t1: 12 }, 'start', 6, D, W, FPS)).toEqual({ t0: 6, t1: 12 })
    const toEnd = dragRangeEdge({ t0: 2, t1: 12 }, 'end', 30, D, W, FPS)
    expect(toEnd.t0).toBe(2)
    expect(toEnd.t1).toBeCloseTo(D, 9)
    // not past the other end nor closer than the furthest zoom
    const v = dragRangeEdge({ t0: 2, t1: 12 }, 'start', 20, D, W, FPS)
    expect(v.t1).toBe(12)
    expect(v.t1 - v.t0).toBeCloseTo(minSpan(W, FPS), 9)
  })

  it('a double-clicked shot fills the lanes exactly', () => {
    expect(shotView({ from: 4.5, to: 12 }, D, W, FPS)).toEqual({ t0: 4.5, t1: 12 })
    // a shot shorter than the furthest zoom is centred in it
    const tiny = shotView({ from: 5, to: 5.01 }, D, W, FPS)
    expect((tiny.t0 + tiny.t1) / 2).toBeCloseTo(5.005, 9)
    expect(tiny.t1 - tiny.t0).toBeCloseTo(minSpan(W, FPS), 9)
  })
})

describe('wheel: scroll or zoom (the `wheel` setting)', () => {
  it('scroll: the wheel scrolls the tracks, ⌘/Ctrl (and a pinch) zooms at the pointer, Shift or a sideways swipe pans', () => {
    expect(wheelAction({ deltaX: 0, deltaY: 40 }, 'scroll', 10, 1000)).toEqual({ kind: 'scroll' })
    const zin = wheelAction({ deltaX: 0, deltaY: -100, ctrlKey: true }, 'scroll', 10, 1000)
    expect(zin.kind).toBe('zoom')
    expect((zin as { factor: number }).factor).toBeGreaterThan(1)
    const zout = wheelAction({ deltaX: 0, deltaY: 100, metaKey: true }, 'scroll', 10, 1000)
    expect((zout as { factor: number }).factor).toBeLessThan(1)
    expect(wheelAction({ deltaX: 0, deltaY: 50, shiftKey: true }, 'scroll', 10, 1000)).toEqual({ kind: 'pan', dt: 0.5 })
  })

  it('zoom: the wheel zooms, Shift＋wheel pans; lines and pages count as pixels', () => {
    const z = wheelAction({ deltaX: 0, deltaY: 100 }, 'zoom', 10, 1000)
    expect(z.kind).toBe('zoom')
    expect(wheelAction({ deltaX: 0, deltaY: 30, shiftKey: true }, 'zoom', 10, 1000)).toEqual({ kind: 'pan', dt: 0.3 })
    expect(wheelAction({ deltaX: 0, deltaY: 3, deltaMode: 1, shiftKey: true }, 'zoom', 10, 1000)).toEqual({ kind: 'pan', dt: 0.48 })
  })
})

describe('ruler and time text', () => {
  it('ticks follow the zoom: seconds, then frames labelled with frame numbers', () => {
    const whole = rulerTicks({ t0: 0, t1: 18.53333, width: 1600 }, 60, 'seconds')
    expect(whole.major).toBe(1)
    expect(whole.frames).toBe(false)
    expect(whole.ticks.filter(k => k.label).slice(0, 3).map(k => k.label)).toEqual(['0s', '1s', '2s'])
    expect(whole.ticks.find(k => k.label === '2s')!.x).toBeCloseTo((2 / 18.53333) * 1600, 6)

    const half = rulerTicks({ t0: 0, t1: 8, width: 800 }, 60, 'seconds')
    expect(half.major).toBe(1)
    const halfSec = rulerTicks({ t0: 0, t1: 4, width: 600 }, 60, 'seconds')
    expect(halfSec.major).toBe(0.5)
    expect(halfSec.ticks.filter(k => k.label).slice(0, 3).map(k => k.label)).toEqual(['0s', '0.5s', '1s'])

    const close = rulerTicks({ t0: 9.85, t1: 10.35, width: 1600 }, 60, 'seconds')
    expect(close.frames).toBe(true)
    expect(close.major).toBeCloseTo(2 / 60, 9)
    expect(close.minor).toBeCloseTo(1 / 60, 9)
    expect(close.ticks.filter(k => k.label).slice(0, 2).map(k => k.label)).toEqual(['592', '594'])
  })

  it('labels in frames or timecode when the setting says so', () => {
    const f = rulerTicks({ t0: 0, t1: 18.53333, width: 1600 }, 60, 'frames')
    expect(f.ticks.filter(k => k.label).slice(0, 2).map(k => k.label)).toEqual(['0', '60'])
    const tc = rulerTicks({ t0: 0, t1: 18.53333, width: 1600 }, 60, 'timecode')
    expect(tc.ticks.filter(k => k.label)[10]!.label).toBe('00:10:00')
  })

  it('the playhead flag: 「10.07 s · 604」, a timecode or the frame', () => {
    const t = 604 / 60
    expect(flagText(t, 60, 'seconds')).toBe('10.07 s · 604')
    expect(flagText(t, 60, 'timecode')).toBe('00:00:10:04')
    expect(flagText(t, 60, 'frames')).toBe('604')
    expect(timecode(3725.5, 30)).toBe('01:02:05:15')
  })
})
