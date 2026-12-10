/**
 * The timeline's geometry (scene-plugin.md「查看器：层级、检查器、时间轴」, ADR-117 §3, mockup F): which stretch of
 * time the lanes show and how wheel, pinch, slider, 「适合」, the range bar and a double-clicked shot change it; how
 * keyframes are drawn at a zoom (`layoutKeys`); the ruler's ticks; and how a time is written. Pure.
 */

/** The stretch of the timeline the lanes show, seconds. */
export interface TimeView { t0: number; t1: number }
/** A view on a lane `width` CSS pixels wide. */
export interface KeyView extends TimeView { width: number }

export type TimeDisplay = 'seconds' | 'timecode' | 'frames'
export type WheelMode = 'scroll' | 'zoom'

/** Keys closer than this on screen are one group. */
export const MERGE_PX = 7
/** A group narrower than this is drawn as one diamond; wider, as a hatched run that says how many keys. */
export const CLUSTER_PX = 16
/** The furthest zoom: one frame this many pixels wide. */
export const MAX_PX_PER_FRAME = 10

export interface KeyMark {
  /** `key`: one key at `x`; `cluster`: several keys drawn as one diamond at `x` (their middle); `run`: from `x`, `w` wide. */
  kind: 'key' | 'cluster' | 'run'
  x: number
  w?: number
  count: number
}

/** First index in sorted `a` whose value is >= v. */
function lowerBound(a: ArrayLike<number>, v: number): number {
  let lo = 0, hi = a.length
  while (lo < hi) { const m = (lo + hi) >>> 1; if (a[m]! < v) lo = m + 1; else hi = m }
  return lo
}

/**
 * Keyframes at `times` (seconds, ascending) as drawn on a lane: walking left to right, a key closer than
 * `MERGE_PX` to the one before joins its group; a group of one is a `key`, a group narrower than `CLUSTER_PX` is a
 * `cluster` (one diamond), a wider one a `run`. Only keys within the view (and one merge distance either side) are
 * counted, so a run of keys every frame reads「逐帧 N 个」for what is on screen. x is in lane pixels from the left.
 */
export function layoutKeys(times: ArrayLike<number>, view: KeyView): KeyMark[] {
  const span = view.t1 - view.t0
  if (!(span > 0) || !(view.width > 0) || times.length === 0) return []
  const pps = view.width / span
  const pad = MERGE_PX / pps
  const lo = lowerBound(times, view.t0 - pad)
  const hi = lowerBound(times, view.t1 + pad + 1e-12)
  if (hi <= lo) return []
  const out: KeyMark[] = []
  const xAt = (i: number) => (times[i]! - view.t0) * pps
  const emit = (a: number, b: number, xa: number, xb: number) => {
    const count = b - a + 1
    if (count === 1) out.push({ kind: 'key', x: xa, count })
    else if (xb - xa < CLUSTER_PX) out.push({ kind: 'cluster', x: (xa + xb) / 2, count })
    else out.push({ kind: 'run', x: xa, w: xb - xa, count })
  }
  let start = lo
  let startX = xAt(lo)
  let prevX = startX
  for (let i = lo + 1; i < hi; i++) {
    const x = (times[i]! - view.t0) * pps
    if (x - prevX < MERGE_PX) { prevX = x; continue }
    emit(start, i - 1, startX, prevX)
    start = i
    startX = x
    prevX = x
  }
  emit(start, hi - 1, startX, prevX)
  return out
}

/* ───────────── zoom and pan ───────────── */

/** The shortest stretch a lane `width` px wide may show: one frame `MAX_PX_PER_FRAME` px. */
export function minSpan(width: number, fps: number): number {
  return Math.max(1e-6, (width > 0 ? width : 1000) / (MAX_PX_PER_FRAME * Math.max(1, fps)))
}

/** The view kept inside [0, duration] and between the furthest zoom and the whole timeline. */
export function clampView(v: TimeView, duration: number, width: number, fps: number): TimeView {
  const full = duration > 0 ? duration : 1
  const least = Math.min(minSpan(width, fps), full)
  const span = Math.min(full, Math.max(least, Number.isFinite(v.t1 - v.t0) ? v.t1 - v.t0 : full))
  const t0 = Math.min(full - span, Math.max(0, Number.isFinite(v.t0) ? v.t0 : 0))
  return { t0, t1: t0 + span }
}

export function fitView(duration: number): TimeView { return { t0: 0, t1: duration > 0 ? duration : 1 } }

/**
 * Zoom by `factor` (> 1 closer, < 1 further) keeping the time under `frac` of the lane (0 left edge, 1 right edge)
 * where it is: the pointer for the wheel and a pinch, the middle for the buttons and the slider.
 */
export function zoomAt(v: TimeView, factor: number, frac: number, duration: number, width: number, fps: number): TimeView {
  const span = v.t1 - v.t0
  const f = Math.min(1, Math.max(0, Number.isFinite(frac) ? frac : 0.5))
  const anchor = v.t0 + f * span
  const want = clampView({ t0: 0, t1: span / factor }, duration, width, fps)
  const next = want.t1 - want.t0
  return clampView({ t0: anchor - f * next, t1: anchor - f * next + next }, duration, width, fps)
}

/** Move the view by `dt` seconds (positive: later). */
export function panBy(v: TimeView, dt: number, duration: number, width: number, fps: number): TimeView {
  return clampView({ t0: v.t0 + dt, t1: v.t1 + dt }, duration, width, fps)
}

/** The view a double-clicked shot zooms to: exactly the shot (kept within the furthest zoom). */
export function shotView(shot: { from: number; to: number }, duration: number, width: number, fps: number): TimeView {
  const v = clampView({ t0: shot.from, t1: shot.to }, duration, width, fps)
  // a shot shorter than the furthest zoom: centre it
  if (v.t1 - v.t0 > shot.to - shot.from + 1e-9) {
    const mid = (shot.from + shot.to) / 2, half = (v.t1 - v.t0) / 2
    return clampView({ t0: mid - half, t1: mid + half }, duration, width, fps)
  }
  return v
}

/** Where the view is between the whole timeline (0) and the furthest zoom (1), on a log scale: the slider. */
export function zoomLevel(v: TimeView, duration: number, width: number, fps: number): number {
  const full = duration > 0 ? duration : 1
  const least = Math.min(minSpan(width, fps), full)
  if (full <= least) return 0
  const l = Math.log(full / (v.t1 - v.t0)) / Math.log(full / least)
  return Math.min(1, Math.max(0, l))
}

/** The view at slider `level` (0..1), keeping the middle of `v` where it is. */
export function viewAtLevel(level: number, v: TimeView, duration: number, width: number, fps: number): TimeView {
  const full = duration > 0 ? duration : 1
  const least = Math.min(minSpan(width, fps), full)
  const span = full * Math.pow(least / full, Math.min(1, Math.max(0, level)))
  const mid = (v.t0 + v.t1) / 2
  return clampView({ t0: mid - span / 2, t1: mid + span / 2 }, duration, width, fps)
}

/** The range bar under the lanes shows the whole timeline; its thumb is the view. Dragging an end zooms. */
export function dragRangeEdge(v: TimeView, edge: 'start' | 'end', t: number, duration: number, width: number, fps: number): TimeView {
  const least = Math.min(minSpan(width, fps), duration > 0 ? duration : 1)
  if (edge === 'start') {
    const t0 = Math.min(v.t1 - least, Math.max(0, t))
    return clampView({ t0, t1: v.t1 }, duration, width, fps)
  }
  const t1 = Math.max(v.t0 + least, Math.min(duration > 0 ? duration : 1, t))
  return clampView({ t0: v.t0, t1 }, duration, width, fps)
}

export type WheelAction = { kind: 'zoom'; factor: number } | { kind: 'pan'; dt: number } | { kind: 'scroll' }

export interface WheelInput { deltaX: number; deltaY: number; deltaMode?: number; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }

/**
 * What a wheel event over the lanes does (scene-plugin.md「场景插件的设置」`wheel`): with `scroll`, the wheel scrolls
 * the tracks up and down and moves left and right with a sideways swipe, ⌘/Ctrl＋wheel (and a pinch, which browsers
 * send as Ctrl＋wheel) zooms; with `zoom`, the wheel zooms and Shift＋wheel moves left and right. `span` and `width`
 * turn pixels of scrolling into seconds.
 */
export function wheelAction(e: WheelInput, mode: WheelMode, span: number, width: number): WheelAction {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
  const dx = e.deltaX * unit, dy = e.deltaY * unit
  const perPx = width > 0 ? span / width : 0
  const zoom = (d: number): WheelAction => ({ kind: 'zoom', factor: Math.exp(-Math.max(-200, Math.min(200, d)) * 0.0025) })
  if (e.ctrlKey || e.metaKey) return zoom(dy)
  if (mode === 'zoom') {
    if (e.shiftKey) return { kind: 'pan', dt: (dy || dx) * perPx }
    if (Math.abs(dx) > Math.abs(dy)) return { kind: 'pan', dt: dx * perPx }
    return zoom(dy)
  }
  if (e.shiftKey) return { kind: 'pan', dt: (dy || dx) * perPx }
  if (Math.abs(dx) > Math.abs(dy)) return { kind: 'pan', dt: dx * perPx }
  return { kind: 'scroll' }
}

/* ───────────── ruler ───────────── */

export interface Tick { t: number; x: number; major: boolean; label?: string }

/** Round to a whole frame. */
export function frameOf(t: number, fps: number): number { return Math.round(t * fps + 1e-9) }
export function snapToFrame(t: number, fps: number): number { return fps > 0 ? frameOf(t, fps) / fps : t }

/** `HH:MM:SS:FF`. */
export function timecode(t: number, fps: number): string {
  const per = Math.max(1, Math.round(fps))
  const f = frameOf(Math.max(0, t), per)
  const ff = f % per, s = Math.floor(f / per)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(ff)}`
}

/** Trim a seconds value for a tick label: 2, 2.5, 8.25. */
const secs = (t: number) => String(Math.round(t * 100) / 100)

/**
 * The ruler's ticks: labelled (`major`) ticks at the finest step at least `gap` px apart — whole frames when zoomed
 * in close, then half seconds, seconds and longer — and finer unlabelled ones between when they are 6 px or more
 * apart. Labels follow the time display; in seconds a step of frames is labelled with frame numbers.
 */
export function rulerTicks(view: KeyView, fps: number, display: TimeDisplay, gap = 64): { major: number; minor: number; frames: boolean; ticks: Tick[] } {
  const span = view.t1 - view.t0
  if (!(span > 0) || !(view.width > 0)) return { major: 0, minor: 0, frames: false, ticks: [] }
  const pps = view.width / span
  const rate = fps > 0 ? fps : 30
  const frameSteps = [1, 2, 5, 10].map(f => f / rate).filter(s => s < 0.5 - 1e-9)
  const steps = [...frameSteps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]
  const major = steps.find(s => s * pps >= gap) ?? steps[steps.length - 1]!
  const frames = frameSteps.includes(major)
  let minor = 0
  for (const k of [10, 5, 4, 2]) {
    const m = major / k
    if (m * pps < 6) continue
    if (frames && Math.abs(m * rate - Math.round(m * rate)) > 1e-6) continue
    minor = m
    break
  }
  const step = minor || major
  const per = Math.round(major / step)
  const first = Math.ceil((view.t0 - 1e-9) / step)
  const last = Math.floor((view.t1 + 1e-9) / step)
  const ticks: Tick[] = []
  for (let i = first; i <= last && ticks.length < 4000; i++) {
    const t = Math.round(i * step * 1e9) / 1e9
    const isMajor = ((i % per) + per) % per === 0
    const tick: Tick = { t, x: (t - view.t0) * pps, major: isMajor }
    if (isMajor) {
      tick.label = display === 'frames' || (display === 'seconds' && frames) ? String(frameOf(t, rate))
        : display === 'timecode' ? timecode(t, rate).slice(3)
        : `${secs(t)}s`
    }
    ticks.push(tick)
  }
  return { major, minor, frames, ticks }
}

/** The playhead's flag: 「10.07 s · 604」, a timecode, or the frame. */
export function flagText(t: number, fps: number, display: TimeDisplay): string {
  if (display === 'timecode') return timecode(t, fps)
  if (display === 'frames') return String(frameOf(t, fps))
  return `${t.toFixed(2)} s · ${frameOf(t, fps)}`
}
