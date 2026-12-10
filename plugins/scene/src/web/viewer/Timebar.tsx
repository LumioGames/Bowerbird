/**
 * A scene's time bar (scenes.md「打开即所见」「底部时间条」): play and pause, the ruler, a block per shot (a click
 * loops only that shot, again the whole timeline), each track's keys (read only: editing is the「网页里编辑」of a
 * later phase), and where the time is. The time is written without React every frame (`setMoment`); the root
 * carries it as `data-scene-time` (seconds, three decimals). A scene that moves without a timeline (members playing
 * their clips) gets the play button and the time only.
 */
import * as React from 'react'
import { cn } from '@bowerbird/plugin-sdk/web'
import type { Timeline } from '../../shared/scene/format'
import { Icon } from '@bowerbird/three-kit/web/icons'
import { useT, type T } from '../i18n'
import { frameOf, keyRows, rulerTicks, shotSegments, timeOfFrame, type KeyRow } from './timebar-geometry'

export interface TimebarHandle { setMoment(t: number): void }

const SHOT_COLOURS = ['#5b8def', '#e0a03a', '#4fb59a', '#c46bd1', '#e06464', '#8a9a5b']

function rowLabel(r: KeyRow, tr: T): string {
  switch (r.kind) {
    case 'item': return `${r.target} · ${r.property}`
    case 'camera': return `${tr('sv.trackCamera', { name: r.target })} · ${r.property}`
    case 'lookdev': return tr('sv.trackLook', { path: r.target })
    case 'actions': return tr('sv.trackActions', { name: r.target })
  }
}

export const Timebar = React.forwardRef<TimebarHandle, {
  pw: number
  timeline: Timeline | null
  playing: boolean
  /** The shot looped (null: the scene's range). */
  loopShot: string | null
  /** The shot at the current time. */
  shot: string | null
  onPlay(): void
  onSeek(t: number): void
  onShot(name: string | null): void
}>(function Timebar({ pw, timeline, playing, loopShot, shot, onPlay, onSeek, onShot }, ref) {
  const tr = useT()
  const root = React.useRef<HTMLDivElement>(null)
  const slider = React.useRef<HTMLInputElement>(null)
  const seconds = React.useRef<HTMLSpanElement>(null)
  const head = React.useRef<HTMLDivElement>(null)
  const track = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(0)
  const duration = timeline?.duration ?? 0
  const fps = timeline?.fps ?? 30
  const last = frameOf(duration, fps)
  const write = React.useCallback((t: number) => {
    root.current?.setAttribute('data-scene-time', t.toFixed(3))
    if (slider.current && document.activeElement !== slider.current) slider.current.value = String(Math.min(last, frameOf(t, fps)))
    if (seconds.current) seconds.current.textContent = timeline ? `${t.toFixed(2)} / ${duration.toFixed(2)}` : `${t.toFixed(2)} s`
    if (head.current) head.current.style.left = `${duration > 0 ? Math.min(100, (t / duration) * 100) : 0}%`
  }, [last, fps, duration, timeline])
  React.useImperativeHandle(ref, () => ({ setMoment: write }), [write])
  React.useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    setWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [timeline])
  const shots = timeline ? shotSegments(timeline) : []
  const rows = timeline ? keyRows(timeline) : []
  const ruler = rulerTicks(duration, width)
  return (
    <div ref={root} data-scene-timebar data-scene-time="0.000"
      className="pointer-events-auto absolute bottom-3 grid -translate-x-1/2 gap-1 rounded-xl bg-material-popover px-2 pt-1 pb-1.5 text-ink-1 shadow-popover backdrop-popover"
      style={{ left: `calc(50% - ${pw / 2}px)`, width: timeline ? `min(640px, calc(100% - ${pw}px - 32px))` : 'auto' }}>
      <div className="flex min-w-0 items-center gap-1">
        <button type="button" aria-label={playing ? tr('pause') : tr('play')} title={tr('playKey')} onClick={onPlay}
          className="grid size-7 shrink-0 place-items-center rounded-full text-ink-1 hover:bg-fill-hover">
          <Icon name={playing ? 'pause' : 'play'} size={14} />
        </button>
        {timeline && <span className="min-w-0 truncate text-xs" data-scene-shot={shot ?? ''}>{shot ?? ''}</span>}
        <span className="flex-1" />
        <span ref={seconds} className="shrink-0 whitespace-nowrap px-1 text-right font-mono text-[11px] tabular-nums text-ink-2">
          {timeline ? `0.00 / ${duration.toFixed(2)}` : '0.00 s'}
        </span>
      </div>
      {timeline && (
        <div ref={track} className="relative grid min-w-0 gap-0.5">
          {shots.length > 0 && (
            <div className="relative h-4" role="group" aria-label={tr('sv.shotAll')}>
              {shots.map(s => {
                const on = loopShot === s.name
                return (
                  <button key={s.index} type="button" data-shot={s.name} aria-pressed={on}
                    title={on ? tr('sv.shotAll') : tr('sv.shotLoop', { shot: s.name })}
                    onClick={() => onShot(on ? null : s.name)}
                    className={cn('absolute top-0 h-4 truncate rounded-sm px-1 text-left text-[10px] leading-4 text-white/95',
                      on ? 'outline-2 outline-offset-1 outline-accent-ring' : 'opacity-80 hover:opacity-100', shot === s.name && 'font-medium')}
                    style={{ left: `${s.x0 * 100}%`, width: `${Math.max(0.5, (s.x1 - s.x0) * 100)}%`, background: SHOT_COLOURS[s.index % SHOT_COLOURS.length] }}>
                    {s.name}
                  </button>
                )
              })}
            </div>
          )}
          <input ref={slider} type="range" min={0} max={Math.max(1, last)} step={1} defaultValue={0} aria-label={tr('timeline')}
            className="h-3 w-full min-w-0 cursor-pointer accent-[var(--accent-fill)]"
            onInput={e => onSeek(timeOfFrame(Number((e.target as HTMLInputElement).value), fps))} />
          {rows.length > 0 && (
            <div className="grid gap-px" aria-hidden>
              {rows.map(r => (
                <div key={r.track} data-track={r.track} className="relative h-1.5 rounded-sm bg-fill-rest" title={rowLabel(r, tr)}>
                  {r.spans.map((sp, i) => (
                    <i key={i} className="absolute top-0 h-1.5 rounded-sm bg-ink-3/60" style={{ left: `${sp.x0 * 100}%`, width: `${(sp.x1 - sp.x0) * 100}%` }} />
                  ))}
                  {r.keys.map((x, i) => (
                    <i key={i} data-key className="absolute top-0 size-1.5 -translate-x-1/2 rotate-45 bg-ink-1" style={{ left: `${x * 100}%` }} />
                  ))}
                </div>
              ))}
            </div>
          )}
          <div className="relative h-2.5" aria-hidden>
            {ruler.ticks.map((k, i) => (
              <i key={i} className={cn('absolute top-0 w-px bg-ink-3', k.major ? 'h-1.5' : 'h-1 opacity-60')} style={{ left: `${duration > 0 ? (k.t / duration) * 100 : 0}%` }} />
            ))}
          </div>
          <div ref={head} className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-accent-fill" style={{ left: '0%' }} aria-hidden />
        </div>
      )}
    </div>
  )
})
