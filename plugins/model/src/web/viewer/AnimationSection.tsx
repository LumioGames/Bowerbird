/**
 * The「动作」section of the panel (ADR-088, ADR-089): for an animation, the model it is played on; the clip list —
 * the file's own clips and those of the animation assets that point at this model — with frames, loop and source;
 * speed; and the transition preview between two clips. A clip's display name is edited in place.
 */
import * as React from 'react'
import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@bowerbird/plugin-sdk/web'
import type { ViewState } from './engine'
import type { ClipSource } from '../anim/clips'
import { FADE_DEFAULT, FADE_MAX, FADE_MIN } from '../anim/clips'
import { Icon } from '../icons'
import { Row, Seg, SliderRow } from './ui'
import { useT } from '../i18n'

/** One clip as the viewer lists it. */
export interface ClipRow {
  index: number
  /** Its name in the file; null when it has none (it cannot be given a display name then). */
  name: string | null
  /** What is shown: the display name, else the file's name, else「动画 n」. */
  label: string
  /** The display name people gave it (.bmeta `fields`), if any. */
  title: string | null
  duration: number
  fps: number
  /** Frames 0 … `last`. */
  last: number
  loops: boolean
  source: ClipSource | null
  unbound: number
}

export const SPEEDS = [0.1, 0.25, 0.5, 1, 2]

/** The model an animation is shown on, and how to choose one. */
export interface PartnerInfo {
  /** Null: no model, the bones are drawn. */
  model: { id: string; name: string } | null
  /** The paired model that could not be shown (the bones are drawn in its place). */
  failed: { id: string; name: string } | null
  onOpen(id: string): void
  onPick(): void
}

function RenameField({ row, onDone }: { row: ClipRow; onDone(title: string | null): void }) {
  const tr = useT()
  const [v, setV] = React.useState(row.title ?? '')
  return (
    <input autoFocus value={v} aria-label={tr('renameOf', { name: row.name ?? row.label })} placeholder={row.name ?? ''}
      className="h-5 min-w-0 flex-1 rounded-xs bg-fill-rest px-1 text-xs text-ink-1 outline-none focus-visible:outline-2 focus-visible:outline-accent-ring"
      onClick={e => e.stopPropagation()}
      onChange={e => setV(e.target.value)}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Enter') onDone(v.trim())
        if (e.key === 'Escape') onDone(null)
      }}
      onBlur={() => onDone(v.trim())} />
  )
}

export function AnimationSection({ st, set, rows, partner, onRename, onLoop, onOpenSource }: {
  st: ViewState
  set(p: Partial<ViewState>): void
  rows: ClipRow[]
  /** Only for an animation asset. */
  partner: PartnerInfo | null
  onRename(row: ClipRow, title: string): void
  onLoop(row: ClipRow, loops: boolean): void
  onOpenSource(id: string): void
}) {
  const tr = useT()
  const [editing, setEditing] = React.useState<number | null>(null)
  const current = rows[st.clip]
  const others = rows.filter(r => r.index !== st.clip)
  const pick = (i: number) => set({ clip: i, blend: null, ...(rows[i] ? { loop: rows[i]!.loops } : {}) })
  const cell = 'px-1 text-right text-[11px] tabular-nums text-ink-2'
  return (
    <>
      {partner && (
        <Row label={tr('animModel')}>
          {partner.model
            ? <button type="button" title={tr('openSource', { name: partner.model.name })} onClick={() => partner.onOpen(partner.model!.id)}
                className="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-left text-ink-1 hover:underline"><Icon name="box" size={12} className="shrink-0 text-ink-2" /><span className="min-w-0 truncate">{partner.model.name}</span></button>
            : partner.failed
              ? <button type="button" title={tr('openSource', { name: partner.failed.name })} onClick={() => partner.onOpen(partner.failed!.id)}
                  className="min-w-0 flex-1 text-left text-danger-ink hover:underline">{tr('modelFailed', { name: partner.failed.name })}</button>
              : <span className="min-w-0 flex-1 text-ink-2">{tr('noModel')}</span>}
          <button type="button" onClick={partner.onPick} className="shrink-0 rounded-md px-1.5 py-0.5 text-ink-1 hover:bg-fill-hover">{tr(partner.model || partner.failed ? 'changeModel' : 'pairModel')}</button>
        </Row>
      )}
      <div role="table" aria-label={tr('secAnimation')} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-y-px text-xs">
        <div role="row" className="contents text-[11px] text-ink-3">
          <span role="columnheader" className="px-1 pb-0.5">{tr('colClip')}</span>
          <span role="columnheader" className="px-1 pb-0.5 text-right">{tr('colFrames')}</span>
          <span role="columnheader" className="px-1 pb-0.5 text-center">{tr('colLoop')}</span>
          <span role="columnheader" className="px-1 pb-0.5">{tr('colSource')}</span>
        </div>
        <div role="row" data-clip-row="rest" aria-selected={st.clip < 0} onClick={() => set({ clip: -1, blend: null, play: false })}
          className={cn('col-span-4 -mx-1 flex min-h-[26px] cursor-default items-center gap-1.5 rounded-sm px-2 hover:bg-fill-rest', st.clip < 0 && 'bg-accent-soft')}>
          <Icon name="square" size={12} className="text-ink-2" /><span role="cell">{tr('restPose')}</span>
        </div>
        {rows.map(r => {
          const on = r.index === st.clip
          return (
            <div key={r.index} role="row" data-clip-row={r.name ?? r.index} aria-selected={on} onClick={() => pick(r.index)}
              className={cn('group/clip col-span-4 -mx-1 grid min-h-[26px] cursor-default grid-cols-subgrid items-center rounded-sm px-1 hover:bg-fill-rest', on && 'bg-accent-soft')}>
              <span role="cell" className="flex min-w-0 items-center gap-1.5 px-1">
                <Icon name="play" size={12} className="shrink-0 text-ink-2" />
                {editing === r.index
                  ? <RenameField row={r} onDone={title => { setEditing(null); if (title !== null && title !== (r.title ?? '')) onRename(r, title) }} />
                  : (
                    <>
                      <span className="min-w-0 truncate" title={r.title && r.name ? `${r.title} · ${r.name}` : r.label}>
                        {r.label}{r.title && r.name && <small className="ml-1 font-mono text-[11px] text-ink-3">{r.name}</small>}
                      </span>
                      {r.unbound > 0 && <span title={tr('unboundTitle', { n: r.unbound })} className="shrink-0 text-warning-ink"><Icon name="triangle-alert" size={12} /><span className="sr-only">{tr('unbound', { n: r.unbound })}</span></span>}
                      {r.name !== null && (
                        <button type="button" aria-label={tr('renameOf', { name: r.name })} title={tr('rename')} onClick={e => { e.stopPropagation(); setEditing(r.index) }}
                          className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-2 opacity-0 hover:bg-fill-hover hover:text-ink-1 focus-visible:opacity-100 group-hover/clip:opacity-100">
                          <Icon name="pencil" size={12} />
                        </button>
                      )}
                    </>
                  )}
              </span>
              <span role="cell" className={cell} title={`${r.duration.toFixed(2)} · ${Math.round(r.fps * 100) / 100}`}>{r.last + 1}</span>
              <span role="cell" className="px-1 text-center">
                <button type="button" role="switch" aria-checked={r.loops} aria-label={tr('loopOf', { name: r.label })} title={tr('colLoop')} disabled={r.name === null}
                  onClick={e => { e.stopPropagation(); onLoop(r, !r.loops) }}
                  className={cn('grid size-5 place-items-center rounded-xs hover:bg-fill-hover disabled:hover:bg-transparent', r.loops ? 'text-accent-ink' : 'text-ink-3')}>
                  <Icon name={r.loops ? 'repeat' : 'minus'} size={12} />
                </button>
              </span>
              <span role="cell" className="max-w-[72px] min-w-0 px-1 text-[11px] text-ink-2">
                {r.source
                  ? <button type="button" title={tr('openSource', { name: r.source.name })} onClick={e => { e.stopPropagation(); onOpenSource(r.source!.id) }} className="block max-w-full truncate hover:text-ink-1 hover:underline">{r.source.name}</button>
                  : <span className="text-ink-3">{tr('ownClip')}</span>}
              </span>
            </div>
          )
        })}
      </div>
      <Row label={tr('speed')}>
        <Seg size="sm" label={tr('speed')} value={String(st.speed)} onChange={v => set({ speed: Number(v) })}
          items={SPEEDS.map(v => ({ value: String(v), label: `${v}×` }))} />
      </Row>
      {current && others.length > 0 && (
        <>
          <Row label={tr('blendTo')}>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={tr('transition')} className="inline-flex min-w-0 flex-1 items-center gap-1 rounded-md bg-fill-rest px-2 py-0.5 text-left text-ink-1 hover:bg-fill-hover">
                  <span className="min-w-0 flex-1 truncate">{st.blend && rows[st.blend.to] ? rows[st.blend.to]!.label : tr('blendNone')}</span>
                  <Icon name="chevron-down" size={12} className="shrink-0 text-ink-2" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => set({ blend: null })}>
                  <span className="inline-grid w-4 place-items-center">{!st.blend && <Icon name="check" size={14} />}</span>{tr('blendNone')}
                </DropdownMenuItem>
                {others.map(r => (
                  <DropdownMenuItem key={r.index} onSelect={() => set({ blend: { to: r.index, fade: st.blend?.fade ?? FADE_DEFAULT }, loop: true })}>
                    <span className="inline-grid w-4 place-items-center">{st.blend?.to === r.index && <Icon name="check" size={14} />}</span>{r.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </Row>
          {st.blend && (
            <SliderRow label={tr('fade')} name={`${tr('transition')} · ${tr('fade')}`} value={st.blend.fade} min={FADE_MIN} max={FADE_MAX} step={0.05}
              format={v => tr('seconds', { s: v.toFixed(2) })} onChange={v => set({ blend: { to: st.blend!.to, fade: Math.round(v * 100) / 100 } })} />
          )}
        </>
      )}
    </>
  )
}
