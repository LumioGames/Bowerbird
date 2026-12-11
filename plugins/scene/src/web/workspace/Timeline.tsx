/**
 * The scene's timeline, docked under the picture (scene-plugin.md「查看器：层级、检查器、时间轴」, ADR-117; mockups A,
 * F and E's double-click): a play bar; a ruler whose ticks follow the zoom; a fixed first row of camera cuts (a
 * block per shot, the current one outlined, double-click zooms to it); then one group per object with a row per
 * bound property and its keys, foldable; a range bar under the lanes. Lanes and ruler are canvas, headers, shots,
 * clips and the playhead are DOM. Display and events only: the time, playing, selection, height and folding come
 * in as props and go out through callbacks; the zoom and which groups are folded are its own.
 *
 * Keyboard (while focus is inside): ← → a frame, Space play / pause, Home / End, F fits the whole timeline.
 * The root carries `data-scene-timeline` and `data-scene-time` (seconds, three decimals); rows `data-track`,
 * clips `data-clip`, shots `data-shot`.
 */
import * as React from 'react'
import { cn } from '@bowerbird/plugin-sdk/web'
import { useT } from '../i18n'
import { drawLanes, drawRuler, type LaneRow, type LaneTheme } from './draw'
import { WsIcon } from './icons'
import {
  clampView, dragRangeEdge, fitView, flagText, frameOf, panBy, rulerTicks, shotView, snapToFrame, timecode, viewAtLevel,
  wheelAction, zoomAt, zoomLevel, type TimeDisplay, type TimeView, type WheelMode
} from './time-view'
import { groupKeys, type TimelineGroup, type TimelineModel, type TimelineRow } from './timeline-model'
import {
  clipDetailCount, defaultTimelineHeight, headerWidth, PICTURE_MIN, PLAY_BAR_DROP, playBarShown, rowLabel, shotBlockParts, SHOT_GAP, SHOT_ICON, SHOT_PAD, textWidth
} from './fit'

export interface TimelineProps {
  model: TimelineModel
  /** Seconds. */
  time: number
  playing: boolean
  onSeek(t: number): void
  onPlay(): void
  onPause(): void
  /** One frame back (-1) or on (+1). */
  onStep(frames: 1 | -1): void
  selectedPath: string | null
  onSelect(path: string): void
  timeDisplay: TimeDisplay
  wheel: WheelMode
  /**
   * Height when unfolded, CSS px, as dragged (the divider asks for a new one through `onResize`); null: the default —
   * as tall as the rows need, up to half the viewer, more while the picture only gives up its black bars
   * (`defaultTimelineHeight`). Double-clicking the divider asks for the default again (`onResize(null)`).
   */
  height: number | null
  onResize(height: number | null): void
  /** The scene's frame (`defaults.size`, width over height) when the picture shows it; null or absent: the picture fills. */
  aspect?: number | null
  /** Folded: only the play bar. */
  folded: boolean
  onFold(folded: boolean): void
  /** Looping; the loop button shows only when `onLoop` is given. */
  loop?: boolean
  onLoop?(loop: boolean): void
  /**
   * A scene that moves without a timeline (an animator playing its own clip, on and on): only the play bar, with the
   * time and no end — no frame count, no fold, nothing to zoom.
   */
  clockOnly?: boolean
}

const BAR_H = 36
const RULER_H = 24
const SHOT_H = 28
const GROUP_H = 24
const ROW_H = 22
const CLIP_H = 28
const RANGE_H = 22
/** The timeline's height besides its rows: play bar, ruler, camera cuts, range bar, and their hairlines. */
const CHROME_H = BAR_H + RULER_H + SHOT_H + RANGE_H + 5
export const TIMELINE_MIN_HEIGHT = 140
const CLIP_COLOUR = '#8e6ad8'
/** What joins the parts of a clip's detail (timeline-model.ts `clipText`). */
const DETAIL_SEP = ' · '

type FlatRow =
  | { kind: 'group'; group: TimelineGroup; y: number; h: number }
  | { kind: 'row'; group: TimelineGroup; row: TimelineRow; y: number; h: number }

function layoutRows(groups: readonly TimelineGroup[], folded: ReadonlySet<string>): { rows: FlatRow[]; total: number } {
  const rows: FlatRow[] = []
  let y = 0
  for (const group of groups) {
    rows.push({ kind: 'group', group, y, h: GROUP_H })
    y += GROUP_H
    if (folded.has(group.path)) continue
    for (const row of group.rows) {
      const h = row.kind === 'clips' ? CLIP_H : ROW_H
      rows.push({ kind: 'row', group, row, y, h })
      y += h
    }
  }
  return { rows, total: y }
}

/** Follow a pointer drag through the window until it is let go. */
function follow(e: React.PointerEvent, move: (ev: { clientX: number; clientY: number }) => void): void {
  e.preventDefault()
  e.stopPropagation()
  try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId) } catch { /* synthetic events */ }
  const mv = (ev: PointerEvent) => move(ev)
  const up = () => {
    window.removeEventListener('pointermove', mv)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
  }
  window.addEventListener('pointermove', mv)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

const pct = (t: number, v: TimeView) => ((t - v.t0) / (v.t1 - v.t0)) * 100

function readTheme(el: HTMLElement | null): Omit<LaneTheme, 'hatch'> & { key: string; tick: string; label: string; rulerFont: string } {
  const cs = el && typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  const v = (name: string, fallback: string) => cs?.getPropertyValue(name).trim() || fallback
  const sans = v('--font-sans', 'system-ui, sans-serif')
  return {
    hairline: v('--line-hairline', 'rgba(127,127,127,0.12)'),
    band: v('--fill-rest', 'rgba(127,127,127,0.06)'),
    selected: v('--accent-soft', 'rgba(47,111,237,0.14)'),
    panel: v('--surface-raised', '#ffffff'),
    font: `600 10px ${sans}`,
    key: v('--ink-2', '#6b6b70'),
    tick: v('--ink-3', '#a1a1a6'),
    label: v('--ink-2', '#86868b'),
    rulerFont: `10px ${v('--font-mono', 'ui-monospace, monospace')}`
  }
}

/** The font families text is measured in: the timeline's own, and the theme's monospace. */
interface Fonts { sans: string; mono: string }
function fontsOf(el: HTMLElement | null): Fonts {
  const cs = el && typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  return { sans: cs?.fontFamily || 'system-ui, sans-serif', mono: cs?.getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace' }
}

function TransportButton({ icon, label, onClick, pressed, primary }: { icon: string; label: string; onClick(): void; pressed?: boolean; primary?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}
      className={cn('inline-grid h-6 shrink-0 place-items-center rounded-md transition-colors duration-fade',
        primary ? 'w-[30px] bg-accent-fill text-accent-on hover:opacity-90' : 'w-[26px] text-ink-2 hover:bg-fill-hover hover:text-ink-1',
        pressed && 'bg-accent-soft text-accent-ink')}>
      <WsIcon name={icon} size={13} />
    </button>
  )
}

export function Timeline(props: TimelineProps) {
  const { model, time, playing, onSeek, onPlay, onPause, onStep, selectedPath, onSelect, timeDisplay, wheel, onResize, onFold, loop, onLoop, clockOnly } = props
  const folded = props.folded || !!clockOnly
  const tr = useT()
  const { duration, fps } = model
  const rootRef = React.useRef<HTMLDivElement>(null)
  const barRef = React.useRef<HTMLDivElement>(null)
  const rulerRef = React.useRef<HTMLDivElement>(null)
  const rulerCanvas = React.useRef<HTMLCanvasElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const laneCanvas = React.useRef<HTMLCanvasElement>(null)
  const rangeRef = React.useRef<HTMLDivElement>(null)
  const hatches = React.useRef(new Map<string, CanvasPattern | null>())

  const [width, setWidth] = React.useState(0)
  const [viewportH, setViewportH] = React.useState(0)
  const [scrollTop, setScrollTop] = React.useState(0)
  const [groupsFolded, setGroupsFolded] = React.useState<ReadonlySet<string>>(() => new Set())
  const [view, setViewState] = React.useState<TimeView>(() => fitView(duration))

  const dims = React.useRef({ duration, width, fps })
  dims.current = { duration, width, fps }
  const setView = React.useCallback((next: TimeView | ((v: TimeView) => TimeView)) => {
    setViewState(prev => {
      const { duration: d, width: w, fps: f } = dims.current
      return clampView(typeof next === 'function' ? next(prev) : next, d, w, f)
    })
  }, [])

  // a different timeline (or length): show all of it
  React.useEffect(() => { setView(fitView(duration)) }, [duration, setView])
  // the lane got its width: the view may need clamping to the furthest zoom
  React.useEffect(() => { setView(v => v) }, [width, setView])

  /* sizes */
  React.useLayoutEffect(() => {
    if (folded) return
    const ruler = rulerRef.current, scroll = scrollRef.current
    if (!ruler || !scroll) return
    const read = () => { setWidth(ruler.clientWidth); setViewportH(scroll.clientHeight) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(ruler)
    ro.observe(scroll)
    return () => ro.disconnect()
  }, [folded])

  /* the play bar's width, and the column the timeline shares with the picture (for its default height) */
  const [barW, setBarW] = React.useState(0)
  /** The play bar's height: more than one line when it wraps (0: not measured). */
  const [barH, setBarH] = React.useState(0)
  const [column, setColumn] = React.useState({ w: 0, h: 0 })
  const [fonts, setFonts] = React.useState<Fonts>(() => fontsOf(null))
  React.useLayoutEffect(() => {
    const bar = barRef.current, col = rootRef.current?.parentElement ?? null
    setFonts(f => { const n = fontsOf(rootRef.current); return n.sans === f.sans && n.mono === f.mono ? f : n })
    const read = () => {
      if (bar) { setBarW(bar.clientWidth); setBarH(bar.offsetHeight) }
      if (col) setColumn(c => (c.w === col.clientWidth && c.h === col.clientHeight ? c : { w: col.clientWidth, h: col.clientHeight }))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    if (bar) ro.observe(bar)
    if (col) ro.observe(col)
    return () => ro.disconnect()
  }, [])

  const layout = React.useMemo(() => layoutRows(model.groups, groupsFolded), [model.groups, groupsFolded])
  /* the height: as dragged, else the default from the rows (fit.ts `defaultTimelineHeight`) */
  const content = CHROME_H + Math.max(0, barH - BAR_H) + (model.groups.length ? layout.total : 32) + 2
  const autoHeight = defaultTimelineHeight(content, column.h, column.w, props.aspect ?? null, TIMELINE_MIN_HEIGHT)
  const maxHeight = column.h > 0 ? Math.max(TIMELINE_MIN_HEIGHT, column.h - PICTURE_MIN) : typeof window !== 'undefined' ? Math.max(TIMELINE_MIN_HEIGHT, window.innerHeight - 120) : 2000
  const clampHeight = (h: number) => Math.round(Math.min(maxHeight, Math.max(TIMELINE_MIN_HEIGHT, h)))
  /* a remembered height is drawn within today's bounds too: a height dragged in a taller window never squeezes the picture away */
  const height = props.height != null ? clampHeight(props.height) : autoHeight
  /* the track headers' column: narrower in a narrow timeline, so some of the lanes still show (fit.ts `headerWidth`) */
  const hdw = headerWidth(column.w)
  const sansW = (s: string, size: number, weight = 400) => textWidth(s, `${weight} ${size}px ${fonts.sans}`)
  const keysOfGroup = React.useMemo(() => new Map(model.groups.map(g => [g.path, groupKeys(g)])), [model.groups])
  const span = view.t1 - view.t0
  const start = model.range ? model.range[0] : 0
  const end = model.range ? model.range[1] : duration

  /* the selected object scrolled into sight */
  React.useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || !selectedPath) return
    const row = layout.rows.find(r => r.kind === 'group' && r.group.path === selectedPath)
    if (!row) return
    const h = scroll.clientHeight
    if (row.y < scroll.scrollTop) scroll.scrollTop = row.y
    else if (h > 0 && row.y + row.h > scroll.scrollTop + h) scroll.scrollTop = row.y + row.h - h
  }, [selectedPath, layout])

  /* the lanes canvas */
  const laneRows = React.useMemo<LaneRow[]>(() => layout.rows.map(r => r.kind === 'group'
    ? { y: r.y, h: r.h, kind: 'group', times: keysOfGroup.get(r.group.path) ?? [], color: r.group.color ?? '', selected: r.group.path === selectedPath }
    : { y: r.y, h: r.h, kind: r.row.kind === 'clips' ? 'clips' : 'keys', times: r.row.keys ?? [], color: r.group.color ?? '', selected: r.group.path === selectedPath }
  ), [layout, keysOfGroup, selectedPath])

  React.useLayoutEffect(() => {
    const canvas = laneCanvas.current
    if (folded || !canvas || width <= 0) return
    const h = Math.max(0, Math.min(viewportH || layout.total, layout.total))
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
    const w = Math.round(width * dpr), hh = Math.round(h * dpr)
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== hh) canvas.height = hh
    canvas.style.width = `${width}px`
    canvas.style.height = `${h}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const theme = readTheme(rootRef.current)
    const hatch = (color: string) => {
      const cached = hatches.current.get(color)
      if (cached !== undefined) return cached
      let pattern: CanvasPattern | null = null
      try {
        const tile = document.createElement('canvas')
        tile.width = 3
        tile.height = 1
        const t = tile.getContext('2d')
        if (t) { t.fillStyle = color; t.fillRect(0, 0, 1, 1); pattern = ctx.createPattern(tile, 'repeat') }
      } catch { pattern = null }
      hatches.current.set(color, pattern)
      return pattern
    }
    const rows = laneRows.map(r => (r.color ? r : { ...r, color: theme.key }))
    drawLanes(ctx, rows, { view: { ...view, width }, top: scrollTop, height: h, dpr }, { ...theme, hatch },
      (n, w2) => (w2 > 86 ? tr('ws.run', { n }) : w2 > 40 ? String(n) : ''))
  }, [folded, laneRows, view, width, viewportH, scrollTop, layout.total, tr])

  /* the ruler canvas */
  const ticks = React.useMemo(() => rulerTicks({ ...view, width }, fps, timeDisplay), [view, width, fps, timeDisplay])
  React.useLayoutEffect(() => {
    const canvas = rulerCanvas.current
    if (folded || !canvas || width <= 0) return
    const h = 24
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(h * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${h}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const theme = readTheme(rootRef.current)
    drawRuler(ctx, ticks.ticks, width, h, dpr, { tick: theme.tick, label: theme.label, font: theme.rulerFont })
  }, [folded, ticks, width])

  /* wheel and pinch (a native listener: React's wheel listener is passive and cannot stop the page zooming) */
  const wheelState = React.useRef({ wheel, span, width })
  wheelState.current = { wheel, span, width }
  React.useEffect(() => {
    const root = rootRef.current
    if (!root || folded) return
    const onWheel = (e: WheelEvent) => {
      const ruler = rulerRef.current
      if (!ruler) return
      const rect = ruler.getBoundingClientRect()
      const { wheel: mode, span: s, width: w } = wheelState.current
      const laneW = rect.width || w
      const overHeaders = e.clientX < rect.left
      if (overHeaders && !e.ctrlKey && !e.metaKey) return
      const a = wheelAction(e, mode, s, laneW)
      if (a.kind === 'scroll') return
      e.preventDefault()
      if (a.kind === 'zoom') {
        const frac = laneW > 0 ? (e.clientX - rect.left) / laneW : 0.5
        setView(v => zoomAt(v, a.factor, frac, dims.current.duration, dims.current.width, dims.current.fps))
      } else setView(v => panBy(v, a.dt, dims.current.duration, dims.current.width, dims.current.fps))
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [folded, setView])

  /* pointer → time */
  const timeAtX = (clientX: number) => {
    const rect = rulerRef.current?.getBoundingClientRect()
    const w = rect?.width || width
    const frac = w > 0 ? (clientX - (rect?.left ?? 0)) / w : 0
    return Math.min(duration, Math.max(0, snapToFrame(view.t0 + frac * span, fps)))
  }
  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const at = (x: number) => onSeek(timeAtX(x))
    at(e.clientX)
    follow(e, ev => at(ev.clientX))
    // the pointer's default (focus) is prevented while dragging: keep the keys working
    rootRef.current?.focus({ preventScroll: true })
  }

  /* keyboard, while focus is inside */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tgt = e.target as HTMLElement
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (tgt.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"]')) return
    switch (e.key) {
      case 'ArrowLeft': e.preventDefault(); onStep(-1); break
      case 'ArrowRight': e.preventDefault(); onStep(1); break
      case ' ': case 'Spacebar': e.preventDefault(); if (playing) onPause(); else onPlay(); break
      case 'Home': e.preventDefault(); onSeek(start); break
      case 'End': e.preventDefault(); if (!clockOnly) onSeek(end); break
      case 'f': case 'F': e.preventDefault(); setView(fitView(duration)); break
    }
  }
  // a focused button would also take Space on key-up as a click
  const onKeyUp = (e: React.KeyboardEvent) => { if (e.key === ' ' && (e.target as HTMLElement).closest('button')) e.preventDefault() }

  /* zoom controls */
  const level = zoomLevel(view, duration, width, fps)
  const zoomBy = (factor: number) => setView(v => zoomAt(v, factor, 0.5, duration, width, fps))

  /* resize: drag the divider (remembered by the caller), double-click it for the default again */
  const resizeFrom = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const y0 = e.clientY, h0 = height
    follow(e, ev => onResize(clampHeight(h0 + (y0 - ev.clientY))))
  }

  /* range bar */
  const rangeTime = (clientX: number) => {
    const rect = rangeRef.current?.getBoundingClientRect()
    const w = rect?.width || width
    return w > 0 ? ((clientX - (rect?.left ?? 0)) / w) * duration : 0
  }
  const dragEdge = (edge: 'start' | 'end') => (e: React.PointerEvent) => {
    follow(e, ev => setView(v => dragRangeEdge(v, edge, rangeTime(ev.clientX), duration, width, fps)))
  }
  const dragThumb = (e: React.PointerEvent) => {
    const t0 = rangeTime(e.clientX)
    const v0 = view
    follow(e, ev => setView(panBy(v0, rangeTime(ev.clientX) - t0, duration, width, fps)))
  }
  const jumpRange = (e: React.PointerEvent) => {
    if (e.target !== e.currentTarget) return
    const t = rangeTime(e.clientX)
    setView(v => { const half = (v.t1 - v.t0) / 2; return { t0: t - half, t1: t + half } })
  }

  /* the time as read out */
  const frame = frameOf(time, fps)
  const frames = frameOf(duration, fps)
  const shotIndex = model.shots.findIndex((s, i) => time >= s.from && (time < s.to || (i === model.shots.length - 1 && time <= s.to)))
  const currentShot = shotIndex >= 0 ? model.shots[shotIndex]! : null

  /*
   * The play bar never cuts its text: the time, the frame number and the current shot's name stay whole; when the bar
   * is too narrow, parts are left out in `PLAY_BAR_DROP`'s order (fit.ts) — the frame rate, the shot's camera, the
   * zoom slider, the total frames, the zoom buttons — and at last the readout gets a line of its own. Measured after
   * layout: one more part left out while the bar overflows; all back when its width or the texts' lengths change.
   */
  const [dropLevel, setDropLevel] = React.useState(0)
  const bar = playBarShown(dropLevel)
  const barWraps = dropLevel > PLAY_BAR_DROP.length
  const primary = timeDisplay === 'timecode' ? timecode(time, fps) : timeDisplay === 'frames' ? String(frame) : `${time.toFixed(2)} s`
  const secondary = timeDisplay === 'timecode' ? (bar.has('total') ? `/ ${timecode(duration, fps)}` : '')
    : timeDisplay === 'frames' ? (bar.has('total') ? `/ ${frames}` : '')
      : bar.has('total') ? tr('ws.frameOf', { f: frame, n: frames }) : tr('ws.frame', { f: frame })
  const fitKey = [barW, folded, clockOnly, primary.length, String(frame).length, String(frames).length, fps, timeDisplay, currentShot?.name, currentShot?.camera, tr('ws.frame', { f: 0 })].join('|')
  const fitSeen = React.useRef('')
  React.useLayoutEffect(() => {
    // something the bar's room or texts depend on changed: start again from everything shown (before paint)
    if (fitSeen.current !== fitKey) {
      fitSeen.current = fitKey
      if (dropLevel !== 0) { setDropLevel(0); return }
    }
    const el = barRef.current
    if (el && el.scrollWidth > el.clientWidth + 1 && dropLevel <= PLAY_BAR_DROP.length) setDropLevel(dropLevel + 1)
  })
  const headIn = time >= view.t0 - 1e-9 && time <= view.t1 + 1e-9
  const headPct = pct(time, view)

  const toggleGroup = React.useCallback((path: string) => setGroupsFolded(prev => { const n = new Set(prev); if (n.has(path)) n.delete(path); else n.add(path); return n }), [])

  /* out of `range`: pale */
  const shades = (() => {
    if (!model.range) return null
    const out: Array<{ a: number; b: number }> = []
    if (model.range[0] > view.t0) out.push({ a: view.t0, b: Math.min(view.t1, model.range[0]) })
    if (model.range[1] < view.t1) out.push({ a: Math.max(view.t0, model.range[1]), b: view.t1 })
    return out.filter(s => s.b > s.a).map((s, i) => (
      <i key={i} data-out-of-range aria-hidden className="pointer-events-none absolute top-0 bottom-0 z-[1] bg-ink-3/15"
        style={{ left: `${pct(s.a, view)}%`, width: `${pct(s.b, view) - pct(s.a, view)}%` }} />
    ))
  })()
  const headLine = headIn && <i aria-hidden className="pointer-events-none absolute top-0 bottom-0 z-[3] w-[1.5px] -translate-x-1/2 bg-accent-fill" style={{ left: `${headPct}%` }} />

  const hasRows = model.groups.length > 0 || model.shots.length > 0

  return (
    <div ref={rootRef} data-scene-timeline data-scene-time={time.toFixed(3)} data-view-start={view.t0.toFixed(3)} data-view-end={view.t1.toFixed(3)}
      data-folded={folded || undefined} tabIndex={0} role="group" aria-label={tr('ws.timeline')}
      onKeyDown={onKeyDown} onKeyUp={onKeyUp}
      className="relative flex min-h-0 flex-col overflow-hidden border-t border-line-hairline bg-surface-panel text-ink-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-accent-ring focus-visible:ring-inset"
      style={folded ? undefined : { height }}>
      {!folded && (
        // the divider between the picture and the timeline: drag it, or ↑ ↓; double-click it for the default height
        <div role="separator" aria-orientation="horizontal" aria-label={tr('ws.resize')} title={tr('ws.resize')} tabIndex={0}
          data-timeline-divider data-default={props.height === null || undefined}
          aria-valuenow={height} aria-valuemin={TIMELINE_MIN_HEIGHT} aria-valuemax={maxHeight}
          onPointerDown={resizeFrom}
          onDoubleClick={e => { e.preventDefault(); onResize(null) }}
          onKeyDown={e => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onResize(clampHeight(height + (e.key === 'ArrowUp' ? 20 : -20))) }
          }}
          className="group/div absolute inset-x-0 top-0 z-10 grid h-2 cursor-row-resize place-items-center outline-none hover:bg-accent-fill/25 focus-visible:bg-accent-fill/40">
          <i aria-hidden className="pointer-events-none block h-[3px] w-9 rounded-full bg-ink-3/70 transition-colors group-hover/div:bg-accent-fill" />
        </div>
      )}

      {/* play bar */}
      <div ref={barRef} data-play-bar data-drop={dropLevel || undefined}
        className={cn('flex shrink-0 items-center gap-0.5 overflow-hidden border-b border-line-hairline px-2.5', barWraps ? 'min-h-9 flex-wrap py-1' : 'h-9')}>
        <TransportButton icon="skip-back" label={tr('ws.toStart')} onClick={() => onSeek(start)} />
        <TransportButton icon="step-back" label={tr('ws.prevFrame')} onClick={() => onStep(-1)} />
        <TransportButton icon={playing ? 'pause' : 'play'} label={tr(playing ? 'ws.pause' : 'ws.play')} onClick={() => (playing ? onPause() : onPlay())} primary />
        <TransportButton icon="step-forward" label={tr('ws.nextFrame')} onClick={() => onStep(1)} />
        {!clockOnly && <TransportButton icon="skip-forward" label={tr('ws.toEnd')} onClick={() => onSeek(end)} />}
        {onLoop && <TransportButton icon="repeat" label={tr('ws.loop')} pressed={!!loop} onClick={() => onLoop(!loop)} />}
        {!barWraps && <span className="mx-1.5 h-[18px] w-px shrink-0 bg-line-hairline" />}
        <span className={cn('flex shrink-0 flex-wrap items-baseline gap-x-2 whitespace-nowrap', barWraps && 'order-last basis-full pl-1')}>
          <span data-readout className="flex shrink-0 items-baseline gap-2">
            <b className="font-mono text-[15px] font-semibold tabular-nums">{primary}</b>
            {!clockOnly && (secondary || bar.has('fps')) && (
              <span className="text-xs text-ink-2 tabular-nums">
                {secondary && <span data-part="frame">{secondary}</span>}
                {bar.has('fps') && <span data-part="fps" className="text-ink-3">{secondary ? ' · ' : ''}{fps} fps</span>}
              </span>
            )}
          </span>
          {currentShot && (
            <span data-current-shot={currentShot.name} title={`${currentShot.name} · ${currentShot.camera}`}
              className="shrink-0 self-center rounded-full px-2 text-[10.5px] leading-4 text-white" style={{ background: currentShot.color }}>
              {currentShot.name}{bar.has('shotCamera') && <span data-part="shotCamera"> · {currentShot.camera}</span>}
            </span>
          )}
        </span>
        <span className="min-w-2 flex-1" />
        {!folded && (
          <>
            {bar.has('zoomButtons') && <span data-part="zoomButtons" className="contents"><TransportButton icon="zoom-out" label={tr('ws.zoomOut')} onClick={() => zoomBy(1 / 1.5)} /></span>}
            {bar.has('zoomSlider') && (
              <input data-part="zoomSlider" type="range" min={0} max={1000} step={1} value={Math.round(level * 1000)} aria-label={tr('ws.zoom')} title={tr('ws.zoom')}
                onChange={e => setView(v => viewAtLevel(Number(e.target.value) / 1000, v, duration, width, fps))}
                className="h-3 w-24 shrink-0 cursor-pointer accent-[var(--accent-fill)]" />
            )}
            {bar.has('zoomButtons') && (
              <span className="contents">
                <TransportButton icon="zoom-in" label={tr('ws.zoomIn')} onClick={() => zoomBy(1.5)} />
                <TransportButton icon="scan" label={tr('ws.fit')} onClick={() => setView(fitView(duration))} />
                <span className="mx-1 h-[18px] w-px shrink-0 bg-line-hairline" />
              </span>
            )}
          </>
        )}
        {!clockOnly && <TransportButton icon={folded ? 'panel-bottom-open' : 'panel-bottom-close'} label={tr(folded ? 'ws.unfold' : 'ws.fold')} onClick={() => onFold(!folded)} />}
      </div>

      {!folded && (
        <>
          {/* ruler */}
          <div className="grid h-6 shrink-0 grid-cols-[var(--hdw)_minmax(0,1fr)] overflow-hidden border-b border-line-hairline bg-fill-rest/50 [scrollbar-gutter:stable]"
            style={{ '--hdw': `${hdw}px` } as React.CSSProperties}>
            {(() => {
              // the wheel's hint only when it fits whole beside「轨道」; else in the tooltip
              const hint = tr(wheel === 'zoom' ? 'ws.hintZoom' : 'ws.hintScroll')
              const fits = sansW(tr('ws.tracks'), 11) + 8 + sansW(hint, 10.5) <= hdw - 21
              return (
                <div title={hint} className="flex min-w-0 items-center gap-2 border-r border-line-hairline px-2.5 text-[11px] text-ink-2">
                  <span className="shrink-0">{tr('ws.tracks')}</span>
                  {fits && <span data-hint className="min-w-0 flex-1 text-right text-[10.5px] whitespace-nowrap text-ink-3">{hint}</span>}
                </div>
              )
            })()}
            <div ref={rulerRef} data-ruler aria-label={tr('ws.ruler')} title={tr('ws.ruler')}
              onPointerDown={scrub} className="relative min-w-0 cursor-ew-resize">
              <canvas ref={rulerCanvas} aria-hidden className="absolute inset-0 block" />
              {shades}
              {headIn && (
                <>
                  <span data-playhead className="pointer-events-none absolute top-[3px] z-[4] -translate-x-1/2 rounded-[4px] bg-accent-fill px-1.5 font-mono text-[10px] leading-4 whitespace-nowrap text-accent-on tabular-nums"
                    style={{ left: `${headPct}%` }}>{flagText(time, fps, timeDisplay)}</span>
                  {headLine}
                </>
              )}
            </div>
          </div>

          {/* camera cuts */}
          <div className="grid shrink-0 grid-cols-[var(--hdw)_minmax(0,1fr)] overflow-hidden border-b border-line-hairline [scrollbar-gutter:stable]"
            style={{ '--hdw': `${hdw}px`, height: SHOT_H } as React.CSSProperties}>
            <div className="flex min-w-0 items-center gap-1.5 border-r border-line-hairline px-2.5 text-xs font-semibold">
              <WsIcon name="film" size={13} className="shrink-0 text-ink-2" />
              <span className="truncate">{tr('ws.shotsRow')}</span>
              <span className="flex-1" />
              {sansW(tr('ws.shotsRow'), 12, 600) + 12 + sansW(tr('ws.shotCount', { n: model.shots.length }), 10) <= hdw - 52 && (
                <span data-count className="shrink-0 rounded-full bg-fill-rest px-1.5 text-[10px] leading-4 font-normal text-ink-2 tabular-nums">{tr('ws.shotCount', { n: model.shots.length })}</span>
              )}
            </div>
            <div className="relative min-w-0">
              {model.shots.map((s, i) => {
                const a = Math.max(s.from, view.t0), b = Math.min(s.to, view.t1)
                if (b <= a) return null
                const current = i === shotIndex
                const length = `${(s.to - s.from).toFixed(2)} s`
                // narrow: the length goes first, then the camera, the name last — each whole (fit.ts); all of it in the tooltip
                const px = ((pct(b, view) - pct(a, view)) / 100) * width - 2
                const parts = width > 0
                  ? shotBlockParts(px, { name: textWidth(s.name, `600 11px ${fonts.sans}`), camera: textWidth(`· ${s.camera}`, `400 11px ${fonts.sans}`), duration: textWidth(length, `400 11px ${fonts.mono}`) })
                  : { name: true, camera: true, duration: true }
                return (
                  <button key={`${i}:${s.name}`} type="button" data-shot={s.name} data-current={current || undefined}
                    data-parts={[parts.name && 'name', parts.camera && 'camera', parts.duration && 'duration'].filter(Boolean).join(' ')}
                    title={tr('ws.shotTitle', { name: s.name, camera: s.camera, length })}
                    onClick={() => onSelect(s.camera)}
                    onDoubleClick={() => setView(shotView(s, duration, width, fps))}
                    className={cn('absolute top-[3px] bottom-[3px] flex items-center gap-1.5 overflow-hidden rounded-[5px] px-2 text-left text-[11px] font-semibold whitespace-nowrap text-white',
                      current && 'shadow-[inset_0_0_0_2px_var(--ink-1)]')}
                    style={{ left: `calc(${pct(a, view)}% + 1px)`, width: `calc(${pct(b, view) - pct(a, view)}% - 2px)`, background: s.color }}>
                    {(width <= 0 || px >= SHOT_PAD + SHOT_ICON) && <WsIcon name="video" size={12} className="shrink-0" />}
                    {parts.name && <span className="shrink-0">{s.name}</span>}
                    {parts.camera && <span className="shrink-0 font-normal opacity-90">· {s.camera}</span>}
                    {parts.duration && <span className="flex-1" />}
                    {parts.duration && <span className="shrink-0 font-mono font-normal opacity-85">{length}</span>}
                  </button>
                )
              })}
              {shades}
              {headLine}
            </div>
          </div>

          {/* tracks */}
          <div ref={scrollRef} onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
            className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:thin]">
            {!hasRows || model.groups.length === 0 ? (
              <p className="px-3 py-2 text-xs text-ink-3">{tr('ws.noTracks')}</p>
            ) : (
              <div className="relative grid grid-cols-[var(--hdw)_minmax(0,1fr)]" style={{ '--hdw': `${hdw}px`, height: layout.total } as React.CSSProperties}>
                <div className="relative border-r border-line-hairline" role="rowgroup">
                  {layout.rows.map(r => r.kind === 'group'
                    ? <GroupHeader key={`g:${r.group.path}`} group={r.group} y={r.y} h={r.h} open={!groupsFolded.has(r.group.path)} selected={r.group.path === selectedPath}
                        onSelect={onSelect} onToggle={toggleGroup} fonts={fonts} hdw={hdw} />
                    : <RowHeader key={r.row.id} row={r.row} group={r.group} y={r.y} h={r.h} time={time} selected={r.group.path === selectedPath} onSelect={onSelect} fonts={fonts} hdw={hdw} />)}
                </div>
                <div className="relative min-w-0" data-lanes>
                  <canvas ref={laneCanvas} aria-hidden className="sticky top-0 block" />
                  {layout.rows.map(r => r.kind === 'row' && r.row.kind === 'clips' && r.row.clips
                    ? r.row.clips.map((c, i) => <ClipBlock key={`${r.row.id}:${i}`} clip={c} y={r.y} h={r.h} view={view} width={width} track={r.row.id} fonts={fonts} />)
                    : null)}
                  {shades}
                  {headLine}
                </div>
              </div>
            )}
          </div>

          {/* range bar */}
          <div className="grid h-[22px] shrink-0 grid-cols-[var(--hdw)_minmax(0,1fr)] items-center overflow-hidden border-t border-line-hairline [scrollbar-gutter:stable]"
            style={{ '--hdw': `${hdw}px` } as React.CSSProperties}>
            <span title={tr('ws.rangeHint')} className="min-w-0 px-2.5 text-[10.5px] whitespace-nowrap text-ink-3">{sansW(tr('ws.rangeHint'), 10.5) <= hdw - 21 ? tr('ws.rangeHint') : ''}</span>
            <div ref={rangeRef} data-range-bar aria-label={tr('ws.rangeBar')} onPointerDown={jumpRange}
              className="relative mx-0.5 h-3 min-w-0 rounded-full bg-fill-rest">
              <div data-range-thumb onPointerDown={dragThumb}
                className="absolute top-0.5 bottom-0.5 cursor-grab rounded-[4px] bg-ink-3/40 active:cursor-grabbing"
                style={{ left: `${duration > 0 ? (view.t0 / duration) * 100 : 0}%`, width: `${duration > 0 ? (span / duration) * 100 : 100}%` }}>
                <i data-range-start onPointerDown={dragEdge('start')} className="absolute -top-0.5 -bottom-0.5 -left-1 w-2 cursor-ew-resize rounded-[4px] bg-ink-3" />
                <i data-range-end onPointerDown={dragEdge('end')} className="absolute -top-0.5 -right-1 -bottom-0.5 w-2 cursor-ew-resize rounded-[4px] bg-ink-3" />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

const GroupHeader = React.memo(function GroupHeader({ group, y, h, open, selected, onSelect, onToggle, fonts, hdw }: {
  group: TimelineGroup; y: number; h: number; open: boolean; selected: boolean; onSelect(path: string): void; onToggle(path: string): void; fonts: Fonts; hdw: number
}) {
  const tr = useT()
  const count = tr('ws.rowCount', { n: group.rows.length })
  // the count only beside the whole name (the header less its padding, chevron, icon and gaps)
  const showCount = textWidth(group.label, `600 12px ${fonts.sans}`) + 12 + textWidth(count, `400 10px ${fonts.sans}`) <= hdw - 60
  return (
    <div data-object={group.path} aria-selected={selected} aria-expanded={open} role="row" onClick={() => onSelect(group.path)}
      className={cn('absolute inset-x-0 flex items-center gap-1 border-b border-line-hairline pr-2 pl-1.5 text-xs font-semibold',
        selected ? 'bg-accent-soft' : 'bg-fill-rest/60 hover:bg-fill-hover')}
      style={{ top: y, height: h }}>
      <button type="button" aria-label={tr(open ? 'ws.collapse' : 'ws.expand', { name: group.label })} aria-expanded={open}
        onClick={e => { e.stopPropagation(); onToggle(group.path) }}
        className="grid size-4 shrink-0 place-items-center rounded-xs text-ink-3 hover:text-ink-1">
        <WsIcon name={open ? 'chevron-down' : 'chevron-right'} size={10} />
      </button>
      <WsIcon name={group.icon} size={13} className="shrink-0 text-ink-2" style={group.color ? { color: group.color } : undefined} />
      <span className="min-w-0 truncate" title={group.label}>{group.label}</span>
      <span className="flex-1" />
      {showCount && <span data-count className="shrink-0 rounded-full bg-fill-rest px-1.5 text-[10px] leading-4 font-normal text-ink-2 tabular-nums">{count}</span>}
    </div>
  )
})

function RowHeader({ row, group, y, h, time, selected, onSelect, fonts, hdw }: {
  row: TimelineRow; group: TimelineGroup; y: number; h: number; time: number; selected: boolean; onSelect(path: string): void; fonts: Fonts; hdw: number
}) {
  const value = row.valueAt?.(time) ?? ''
  // the label (what Details calls it) stays whole — in a narrow header without its component; the value goes when
  // both do not fit; all of it is in the tooltip. Room: the header less its indent, padding, border and gaps.
  const room = hdw - 30 - 8 - 1 - 2 * 6 - (row.kind === 'clips' ? 12 + 6 : 0)
  const labelFont = `400 12px ${fonts.sans}`
  const label = rowLabel(row.label, room, s => textWidth(s, labelFont))
  const showValue = !!value && textWidth(label, labelFont) + 6 + textWidth(value, `400 10px ${fonts.mono}`) <= room
  return (
    <div data-track={row.id} role="row" onClick={() => onSelect(group.path)} title={value ? `${row.label}  ${value}` : row.label}
      className={cn('absolute inset-x-0 flex items-center gap-1.5 border-b border-line-hairline pr-2 pl-[30px] text-xs', selected ? 'bg-accent-soft/60' : 'hover:bg-fill-hover')}
      style={{ top: y, height: h }}>
      {row.kind === 'clips' && <WsIcon name="person-standing" size={12} className="shrink-0" style={{ color: CLIP_COLOUR }} />}
      <span data-label className="min-w-0 truncate">{label}</span>
      <span className="flex-1" />
      {showValue && <span data-value className="shrink-0 font-mono text-[10px] text-ink-2 tabular-nums">{value}</span>}
    </div>
  )
}

function ClipBlock({ clip, y, h, view, width, track, fonts }: {
  clip: { name: string; from: number; to: number; cycle?: number; phase?: number; detail: string }; y: number; h: number; view: TimeView; width: number; track: string; fonts: Fonts
}) {
  const a = Math.max(clip.from, view.t0), b = Math.min(clip.to, view.t1)
  if (b <= a) return null
  // the name, then as many parts of the detail as fit, each whole (fit.ts); all of it in the tooltip
  const details = clip.detail ? clip.detail.split(DETAIL_SEP) : []
  const px = width > 0 ? ((b - a) / (view.t1 - view.t0)) * width - 2 : Infinity
  const nameW = textWidth(clip.name, `600 11px ${fonts.sans}`)
  const nameFits = px >= SHOT_PAD + SHOT_ICON + SHOT_GAP + nameW
  const shown = nameFits ? clipDetailCount(px, nameW, details.map(d => textWidth(d, `400 11px ${fonts.sans}`)), textWidth(DETAIL_SEP, `400 11px ${fonts.sans}`)) : 0
  const seams: number[] = []
  const pps = width > 0 ? width / (view.t1 - view.t0) : 0
  if (clip.cycle && clip.cycle > 0 && (pps === 0 || clip.cycle * pps >= 3)) {
    const first = clip.from - (clip.phase ?? 0) + clip.cycle
    const k0 = Math.max(0, Math.ceil((a - first) / clip.cycle - 1e-9))
    for (let k = k0; seams.length < 400; k++) {
      const t = first + k * clip.cycle
      if (t >= clip.to - 1e-9 || t > b) break
      if (t > a) seams.push(t)
    }
  }
  return (
    <div data-clip={clip.name} data-clip-track={track} title={`${clip.name} · ${clip.detail}`}
      className="absolute z-[2] flex items-center gap-1.5 overflow-hidden rounded-[5px] px-2 text-[11px] font-semibold whitespace-nowrap text-white"
      style={{ top: y + 3, height: h - 6, left: `calc(${pct(a, view)}% + 1px)`, width: `calc(${pct(b, view) - pct(a, view)}% - 2px)`, background: CLIP_COLOUR }}>
      {seams.map(t => <i key={t} data-seam aria-hidden className="absolute top-0 bottom-0 border-l border-dashed border-white/75" style={{ left: `${((t - a) / (b - a)) * 100}%` }} />)}
      {px >= SHOT_PAD + SHOT_ICON && <WsIcon name="person-standing" size={12} className="relative shrink-0" />}
      {nameFits && <span className="relative shrink-0">{clip.name}</span>}
      {shown > 0 && <span data-clip-detail className="relative shrink-0 font-normal opacity-90">{details.slice(0, shown).join(DETAIL_SEP)}</span>}
    </div>
  )
}
