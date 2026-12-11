/**
 * The detail panel's fields (scene-plugin.md「查看器」细节): which control a component field gets from its
 * declaration (`ComponentDecl.fields`, a JSON Schema subset) — a number, three numbers, a colour, a switch, a choice,
 * a file — and the controls themselves. A value the timeline drives has a blue ground; a look value the scene changed
 * has a blue line on its left. Phase 1 edits the transform only; every other control shows its value.
 */
import * as React from 'react'
import { cn, Switch } from '@bowerbird/plugin-sdk/web'
import type { FieldSchema, ValueKind } from '../../shared/v3/components'
import { useT } from '../i18n'
import { WsIcon } from './icons'
import { enumLabel } from './timeline-model'

export type FieldKind = 'number' | 'vec3' | 'color' | 'boolean' | 'enum' | 'file' | 'string' | 'json'

const COLOR_RE = /^#[0-9a-fA-F]{6}$/
/** String fields that name a file (the built-ins' `file`, `clipFile`, `lookdev`, a light's `hdr`). */
const FILE_FIELDS = new Set(['file', 'clipFile', 'lookdev', 'hdr'])
const fileLike = (v: unknown) => typeof v === 'string' && /^[^\s#]+\.[A-Za-z][A-Za-z0-9]{1,7}$/.test(v) && /[/.]/.test(v)

const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number')

/** The control for a value without a schema (or whose schema allows several shapes): from the value itself. */
export function valueKind(value: unknown, name: string): FieldKind {
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  if (isVec3(value)) return 'vec3'
  if (typeof value === 'string') return COLOR_RE.test(value) ? 'color' : FILE_FIELDS.has(name) || fileLike(value) ? 'file' : 'string'
  return 'json'
}

/** The control a field gets: from its schema, else from what the timeline may bind it as (`hint`), else from its value. */
export function fieldKind(schema: FieldSchema | undefined, value: unknown, name: string, hint?: ValueKind): FieldKind {
  if (schema?.enum) return 'enum'
  switch (schema?.type) {
    case 'number': case 'integer': return 'number'
    case 'boolean': return 'boolean'
    case 'array': {
      const it = schema.items?.type
      return (it === 'number' || it === 'integer') && schema.minItems === 3 && schema.maxItems === 3 ? 'vec3' : 'json'
    }
    case 'string':
      if (schema.pattern?.includes('#[0-9a-fA-F]{6}')) return 'color'
      return FILE_FIELDS.has(name) || fileLike(value) ? 'file' : 'string'
    case 'object': return 'json'
  }
  if (value === undefined && hint) return hint === 'string' ? (FILE_FIELDS.has(name) ? 'file' : 'string') : hint
  if (value !== undefined) return valueKind(value, name)
  return hint ?? 'string'
}

/** A number as a field shows it: at most three decimals, no `-0`. */
export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return String(v)
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

/** A value written short (the base value beside a changed one, a copied value). */
export function shortValue(v: unknown): string {
  if (typeof v === 'number') return fmtNum(v)
  if (Array.isArray(v) && v.every(n => typeof n === 'number')) return v.map(n => fmtNum(n as number)).join(' ')
  if (typeof v === 'string') return v
  if (typeof v === 'boolean') return String(v)
  return JSON.stringify(v) ?? ''
}

export interface Mark {
  /** The timeline drives this value now: blue ground. */
  driven?: boolean
  /** A look value the scene changed: a blue line on the left. */
  overridden?: boolean
}

export const boxClass = (m: Mark, extra?: string) => cn(
  'flex h-6 min-w-0 items-center gap-1 rounded-xs px-1.5 font-mono text-[11px] text-ink-1 tabular-nums',
  m.driven ? 'bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-ring)]' : 'bg-fill-rest shadow-[inset_0_0_0_1px_var(--line-control)]',
  m.overridden && (m.driven ? 'shadow-[inset_2px_0_0_var(--accent-fill),inset_0_0_0_1px_var(--accent-ring)]' : 'shadow-[inset_2px_0_0_var(--accent-fill),inset_0_0_0_1px_var(--line-control)]'),
  extra
)

/** A number to type in: shows the value, keeps what is typed while focused, commits each number that parses. */
export function NumInput({ value, label, step = 0.1, onCommit, mark, prefix, prefixColor }: {
  value: number; label: string; step?: number; onCommit(v: number): void; mark: Mark; prefix?: string; prefixColor?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const commit = (s: string) => { const n = Number(s); if (s.trim() !== '' && Number.isFinite(n)) onCommit(n) }
  return (
    <label className={boxClass(mark, 'focus-within:shadow-[inset_0_0_0_1px_var(--accent-ring)]')}>
      {prefix && <span className="shrink-0 text-[9.5px] font-bold" style={{ color: prefixColor }} aria-hidden>{prefix}</span>}
      <input type="text" inputMode="decimal" aria-label={label} value={text ?? fmtNum(value)}
        onFocus={e => { setText(fmtNum(value)); e.currentTarget.select() }}
        onChange={e => { setText(e.target.value); commit(e.target.value) }}
        onBlur={() => setText(null)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          else if (e.key === 'Escape') { setText(null); e.currentTarget.blur() }
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const next = Math.round((value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)) * 1e6) / 1e6
            setText(fmtNum(next))
            onCommit(next)
          }
        }}
        className="h-full w-full min-w-0 bg-transparent font-mono text-[11px] text-ink-1 tabular-nums outline-none" />
    </label>
  )
}

const AXES = [['X', '#e5484d'], ['Y', '#30a46c'], ['Z', '#2f6fed']] as const

/** One number's box beside its value: the padding, the axis letter, the gap after it, and a pixel or two of room. */
const VEC_BOX_EXTRA = 24
/** The vector's gaps: three boxes, two gaps (`gap-[3px]`). */
const VEC_GAPS = 2 * 3

/**
 * The columns of three numbers: three side by side while the longest value fits a third of the room, else one under
 * another — a value is never cut (`-1.091`, not `-1.0…`). Pure CSS so it follows the room's width: the middle term of
 * the clamp is far below a third when three fit, and far above the whole room when they do not.
 */
export function vecColumns(longest: number): string {
  const box = `(${longest}ch + ${VEC_BOX_EXTRA}px)`
  return `repeat(auto-fill, minmax(clamp((100% - ${VEC_GAPS}px) / 3 - 0.5px, (3 * ${box} + ${VEC_GAPS}px - 100%) * 1000, 100%), 1fr))`
}

/** What three numbers side by side need, `longest` characters each, `ch` pixels a character. */
export const vecNeed = (longest: number, ch: number): number => 3 * (longest * ch + VEC_BOX_EXTRA) + VEC_GAPS

/**
 * The characters a vector's number is given room for when placing it (`-78.344`): fixed, not the values shown, which
 * change every frame while the timeline plays, is scrubbed or the gizmo drags — the place must not follow them.
 */
export const VEC_BUDGET = 7

/**
 * Where a vector goes in its {@link FieldRow} `row` pixels wide: beside its label while three numbers of
 * {@link VEC_BUDGET} characters fit there; else under it, across the row (one short line more, instead of three when
 * the numbers stack). Only the row's width decides, never the values. Unknown widths (0): beside.
 */
export function vecPlace(ch: number, row: number): 'beside' | 'under' {
  if (!(row > 0 && ch > 0)) return 'beside'
  return vecNeed(VEC_BUDGET, ch) <= row - ROW_PAD - ROW_LABEL - ROW_KEY - 2 * ROW_GAP ? 'beside' : 'under'
}

/** One character of the numbers' font (monospace), measured on `el`; 0 where nothing is laid out. */
function charWidth(el: HTMLElement): number {
  const probe = document.createElement('span')
  probe.textContent = '0000000000'
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'
  el.appendChild(probe)
  const w = probe.getBoundingClientRect().width / 10
  probe.remove()
  return w
}

/** Three numbers (X Y Z); typed in when `onCommit` is given. */
export function Vec3Field({ value, label, step, onCommit, mark }: {
  value: readonly number[]; label: string; step?: number; onCommit?(v: [number, number, number]): void; mark: Mark
}) {
  const longest = Math.max(1, ...AXES.map((_, i) => (value[i] === undefined ? 0 : fmtNum(value[i]!).length)))
  const ref = React.useRef<HTMLSpanElement>(null)
  /** The row this vector is in, and a character of its numbers, as laid out. */
  const [room, setRoom] = React.useState({ row: 0, ch: 0 })
  React.useLayoutEffect(() => {
    const el = ref.current
    const row = el?.closest<HTMLElement>('[data-field]')
    if (!el || !row) return
    const measure = () => {
      const next = { row: row.clientWidth, ch: charWidth(el) }
      setRoom(r => (r.row === next.row && r.ch === next.ch ? r : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(row)
    return () => ro.disconnect()
  }, [])
  const place = vecPlace(room.ch, room.row)
  return (
    // the font of the numbers, so `ch` in the columns is one of their characters; under the label: the label's
    // column and the control's, on the row's next line (the key mark follows it there). The columns give each number
    // the budget's room, more only for a value longer than it, so values that move within it never change the layout.
    <span ref={ref} data-vec3={place} className={cn('grid min-w-0 gap-[3px] font-mono text-[11px]', place === 'under' && 'col-start-1 col-end-3 mt-0.5')}
      style={{ gridTemplateColumns: vecColumns(Math.max(VEC_BUDGET, longest)) }}>
      {AXES.map(([ax, color], i) => onCommit ? (
        <NumInput key={ax} value={value[i] ?? 0} label={`${label} ${ax}`} step={step} mark={mark} prefix={ax} prefixColor={color}
          onCommit={n => { const next: [number, number, number] = [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0]; next[i] = n; onCommit(next) }} />
      ) : (
        <span key={ax} className={boxClass(mark)} aria-label={`${label} ${ax}`}>
          <span className="shrink-0 text-[9.5px] font-bold" style={{ color }} aria-hidden>{ax}</span>
          <span className="whitespace-nowrap">{value[i] === undefined ? '' : fmtNum(value[i]!)}</span>
        </span>
      ))}
    </span>
  )
}

/** A read-only value in the control its kind gets. */
export function ValueView({ kind, value, schema, label, mark }: { kind: FieldKind; value: unknown; schema?: FieldSchema; label: string; mark: Mark }) {
  const tr = useT()
  if (value === undefined) return <span className={boxClass(mark, 'font-sans text-ink-3')}>{tr('ws.notSet')}</span>
  switch (kind) {
    case 'number':
      return <span className={boxClass(mark)} aria-label={label}>{typeof value === 'number' ? fmtNum(value) : shortValue(value)}</span>
    case 'vec3':
      return isVec3(value) ? <Vec3Field value={value} label={label} mark={mark} /> : <span className={boxClass(mark)}>{shortValue(value)}</span>
    case 'color':
      return (
        <span className={boxClass(mark)} aria-label={label}>
          <i className="size-3.5 shrink-0 rounded-[3px] shadow-[inset_0_0_0_1px_var(--line-control)]" style={{ background: String(value) }} />
          <span className="truncate uppercase">{String(value)}</span>
        </span>
      )
    case 'boolean':
      return <span className={cn('flex h-6 items-center', mark.driven && 'rounded-xs bg-accent-soft px-1')}><Switch size="sm" checked={value === true} disabled aria-label={label} /></span>
    case 'enum': {
      const options = schema?.enum ?? []
      if (options.length > 0 && options.length <= 3) {
        return (
          <span role="radiogroup" aria-label={label} aria-disabled className={cn('inline-flex h-6 w-fit items-center gap-px rounded-md p-0.5 text-[11px]', mark.driven ? 'bg-accent-soft' : 'bg-fill-rest')}>
            {options.map(o => (
              <span key={String(o)} role="radio" aria-checked={o === value}
                className={cn('rounded-[5px] px-2 leading-5', o === value ? 'bg-fill-thumb text-ink-1 shadow-raise' : 'text-ink-2')}>{enumLabel(o, tr)}</span>
            ))}
          </span>
        )
      }
      return <span className={boxClass(mark, 'font-sans')} aria-label={label}>{enumLabel(value, tr)}</span>
    }
    case 'file':
      return (
        <span className={boxClass(mark, 'font-sans')} title={String(value)} aria-label={label}>
          <WsIcon name="file" size={12} className="shrink-0 text-ink-2" />
          <span className="truncate" dir="rtl"><bdi>{String(value)}</bdi></span>
        </span>
      )
    case 'string':
      return <span className={boxClass(mark, 'font-sans')} aria-label={label}><span className="truncate">{String(value)}</span></span>
    case 'json':
      return <pre className={cn('min-w-0 overflow-x-auto rounded-xs px-1.5 py-1 font-mono text-[10.5px] leading-4 text-ink-1', mark.driven ? 'bg-accent-soft' : 'bg-fill-rest')}>{JSON.stringify(value, null, 2)}</pre>
  }
}

/** The keyframe mark right of an animatable field: filled when a key sits at this moment. */
export function KeyMark({ animatable, on }: { animatable: boolean; on: boolean }) {
  const tr = useT()
  if (!animatable) return <span />
  return (
    <span data-key={on ? 'on' : 'off'} role="img" aria-label={tr(on ? 'ws.keyHere' : 'ws.keyNone')} title={tr(on ? 'ws.keyHere' : 'ws.keyNone')}
      className={cn('grid place-items-center', on ? 'text-accent-fill' : 'text-ink-3')}>
      <WsIcon name={on ? 'key' : 'key-hollow'} size={11} />
    </span>
  )
}

/** A {@link FieldRow}'s geometry (`px-3`, `grid-cols-[78px_minmax(0,1fr)_14px]`, `gap-x-1.5`), for {@link vecPlace}. */
const ROW_PAD = 2 * 12
const ROW_LABEL = 78
const ROW_KEY = 14
const ROW_GAP = 6

/** One field: its label, its control, its key mark; `data-field` is `<component>.<field>`. */
export function FieldRow({ id, label, mark, children, keyMark, note }: {
  id: string; label: string; mark: Mark; children: React.ReactNode; keyMark?: React.ReactNode; note?: React.ReactNode
}) {
  const tr = useT()
  return (
    <div data-field={id} data-driven={mark.driven || undefined} data-overridden={mark.overridden || undefined}
      className="grid min-h-[26px] grid-cols-[78px_minmax(0,1fr)_14px] items-center gap-x-1.5 px-3 py-[2px] text-xs">
      {/* the label whole (it wraps rather than cut: 「分辨率 · 高」, 'Resolution · Height') */}
      <span data-label className="break-words text-ink-2 leading-[14px]" title={mark.driven ? `${label} · ${tr('ws.driven')}` : label}>{label}</span>
      {children}
      {keyMark ?? <span />}
      {note && <span className="col-start-2 col-end-4 truncate text-[10.5px] text-ink-3">{note}</span>}
    </div>
  )
}
