/**
 * The timeline keeps up with a drag or a zoom over 10,000 keys (scene-plugin.md「查看器：层级、检查器、时间轴」: under
 * 4 ms a frame). What a frame costs here is the part the timeline does itself: the new view, laying the keys out at
 * that zoom and every canvas call for the lanes, into a 2D context that only counts (jsdom and node have no canvas,
 * so the browser's own rasterising is not in it). Runs with the other timing tests (vitest.config.ts BENCH).
 */
import { describe, expect, it } from 'vitest'
import { drawLanes, type Ctx2D, type LaneRow, type LaneTheme } from '../draw'
import { fitView, layoutKeys, panBy, zoomAt, type TimeView } from '../time-view'

const FPS = 60
const N = 10_000
const DURATION = N / FPS
const WIDTH = 1600

function countingContext(): Ctx2D & { calls: number } {
  let calls = 0
  const f = () => { calls++ }
  return {
    get calls() { return calls },
    setTransform: f, clearRect: f, fillRect: f, strokeRect: f, beginPath: f, moveTo: f, lineTo: f, closePath: f, fill: f, fillText: f,
    measureText: (s: string) => ({ width: s.length * 6 }) as TextMetrics,
    fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic'
  } as Ctx2D & { calls: number }
}

const theme: LaneTheme = { hairline: '#eee', band: '#f6f6f6', selected: '#e8f0fe', panel: '#fff', font: '600 10px sans-serif', hatch: () => '#888' }

describe('timeline frame time over 10,000 keys', () => {
  // a key every frame on one property, the same keys on its object's row, and three sparse rows beside them
  const every = Float64Array.from({ length: N }, (_, i) => i / FPS)
  const sparse = Array.from({ length: 200 }, (_, i) => (i * DURATION) / 200)
  const rows: LaneRow[] = [
    { y: 0, h: 24, kind: 'group', times: every, color: '#5b8def' },
    { y: 24, h: 22, kind: 'keys', times: every, color: '#5b8def', selected: true },
    { y: 46, h: 22, kind: 'keys', times: sparse, color: '#5b8def' },
    { y: 68, h: 22, kind: 'keys', times: sparse, color: '#e0a03a' },
    { y: 90, h: 28, kind: 'clips', color: '#8e6ad8' }
  ]

  /** One frame: move the view as the gesture says, then paint every lane. */
  const frame = (ctx: Ctx2D, step: (v: TimeView) => TimeView, v: TimeView) => {
    const next = step(v)
    drawLanes(ctx, rows, { view: { ...next, width: WIDTH }, top: 0, height: 240, dpr: 2 }, theme, n => `${n}`)
    return next
  }

  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]! }

  function measure(step: (v: TimeView) => TimeView, start: TimeView): { median: number; calls: number } {
    const ctx = countingContext()
    // warm up the JIT the way a few frames of a real gesture would
    let v = start
    for (let i = 0; i < 10; i++) v = frame(ctx, step, v)
    const times: number[] = []
    v = start
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now()
      v = frame(ctx, step, v)
      times.push(performance.now() - t0)
    }
    return { median: median(times), calls: ctx.calls }
  }

  it('zooming in from the whole timeline to frames, step by step', () => {
    const r = measure(v => zoomAt(v, 1.45, 0.37, DURATION, WIDTH, FPS), fitView(DURATION))
    console.info(`[timeline] zoom over ${N} keys: median ${r.median.toFixed(3)} ms a frame`)
    expect(r.median).toBeLessThan(4)
  })

  it('dragging through the timeline half zoomed', () => {
    const r = measure(v => panBy(v, 1.3, DURATION, WIDTH, FPS), { t0: 0, t1: 40 })
    console.info(`[timeline] pan over ${N} keys: median ${r.median.toFixed(3)} ms a frame`)
    expect(r.median).toBeLessThan(4)
  })

  it('a fully zoomed out lane of 10,000 keys is a handful of marks, not 10,000', () => {
    expect(layoutKeys(every, { ...fitView(DURATION), width: WIDTH })).toHaveLength(1)
    const marks = layoutKeys(every, { t0: 100, t1: 100 + WIDTH / (10 * FPS), width: WIDTH })
    expect(marks.every(m => m.kind === 'key')).toBe(true)
    expect(marks.length).toBeLessThanOrEqual(Math.ceil(WIDTH / 10) + 3)
  })
})
