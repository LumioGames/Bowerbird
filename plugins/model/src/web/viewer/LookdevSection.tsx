/**
 * The panel's「环境」section (ADR-075 §9): choose a LookDev preset — built-in, from the library, from a plugin —
 * and tune it. The first change makes「<name>（已修改）」, which wipe and strips can put beside the original;
 * 保存 writes a library preset back to its file, or saves a built-in or plugin preset as a new library file.
 */
import * as React from 'react'
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@bowerbird/plugin-sdk/web'
import type { CatalogEntry, Resolved } from '../lookdev/catalog'
import { controlsOf, getAt, hdrOf, setAt, setBackgroundType, type Control, type ControlGroup } from '../lookdev/tune'
import { azElFromDir, dirFromAzEl, fromThreeDir, normalize3, toThreeDir } from '../../shared/lookdev/space'
import type { Coordinates } from '../../shared/lookdev/format'
import { MODIFIED, baseOf } from '../lookdev/store'
import { Dial, EnvTile, type HdrAsset } from './Panel'
import { Row, Seg, SliderRow, SwitchField } from './ui'
import { Icon } from '../icons'
import { useT } from '../i18n'

/** A swatch per built-in preset (the tiles), roughly the colour of its HDR. */
const SWATCH: Record<string, [string, string]> = {
  'builtin:studio': ['#8a9099', '#2a2d33'], 'builtin:interior': ['#c9b79c', '#4a3f35'], 'builtin:outdoor': ['#8fc3f0', '#6f8a5a'],
  'builtin:overcast': ['#d5dbe2', '#6b7380'], 'builtin:sunset': ['#ffb27a', '#3a2340'], 'builtin:night': ['#22345a', '#05070d']
}

export interface LookdevSectionProps {
  current: string
  entries: CatalogEntry[] | null
  hdrs: HdrAsset[] | null
  loadLists(): void
  resolved: Resolved | null
  /** The sentence for a preset that did not load (null: none). */
  error: string | null
  onPick(id: string): void
  onEdit(raw: Record<string, unknown>): void
  onUseHdr(path: string): void
  onSave(): void
  onRevert(): void
  saving: boolean
  /** The look's name and where it comes from, with「设为默认」(LookSource). */
  source?: React.ReactNode
}

function fmt(c: Extract<Control, { kind: 'number' }>, v: number): string {
  if (c.format === 'ev') return (v >= 0 ? '+' : '') + v.toFixed(1) + ' EV'
  if (c.format === 'deg') return `${Math.round(v)}°`
  return c.step >= 1 ? String(Math.round(v)) : v.toFixed(2)
}

function NumberInput({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  const [text, setText] = React.useState(String(value))
  React.useEffect(() => setText(String(value)), [value])
  return (
    <input type="number" aria-label={label} value={text} step="any"
      onChange={e => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange(n) }}
      className="h-6 w-20 min-w-0 rounded-xs bg-fill-rest px-1.5 font-mono text-[11px] text-ink-1 tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-accent-ring" />
  )
}

function ControlRow({ c, coords, edit }: { c: Control; coords: Coordinates; edit(path: Array<string | number>, v: unknown): void }) {
  const tr = useT()
  switch (c.kind) {
    case 'number':
      return <SliderRow label={c.label} name={c.label} value={c.value} min={c.min} max={c.max} step={c.step} format={v => fmt(c, v)} onChange={v => edit(c.path, Math.round(v / c.step) * c.step)} />
    case 'text-number':
      return <Row label={<span className="font-mono text-[11px]">{c.label}</span>}><NumberInput label={c.label} value={c.value} onChange={v => edit(c.path, v)} /></Row>
    case 'bool':
      return <Row label={c.label}><SwitchField name={c.label} checked={c.value} onChange={v => edit(c.path, v)} /></Row>
    case 'color':
      return (
        <Row label={c.label}>
          <label className="relative inline-grid size-[18px] place-items-center rounded-full shadow-[inset_0_0_0_1px_var(--line-control)]" style={{ background: c.value }} title={c.label}>
            <input type="color" value={c.value.toLowerCase()} aria-label={c.aria ?? c.label} onChange={e => edit(c.path, e.target.value.toUpperCase())} className="absolute inset-0 size-full cursor-pointer opacity-0" />
          </label>
          <span className="font-mono text-[11px]">{c.value}</span>
        </Row>
      )
    case 'enum':
      return c.options.length <= 5
        ? <Row label={c.label}><Seg size="sm" label={c.label} value={c.value} onChange={v => edit(c.path, /^\d+$/.test(v) && c.path.at(-1) === 'samples' ? Number(v) : v)} items={c.options} /></Row>
        : (
          <Row label={c.label}>
            <select aria-label={c.label} value={c.value} onChange={e => edit(c.path, e.target.value)} className="h-6 rounded-xs bg-fill-rest px-1 text-[11px] text-ink-1">
              {c.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Row>
        )
    case 'dir': {
      const three = normalize3(toThreeDir(c.value, coords))
      const { az, el } = azElFromDir(three)
      return (
        <div className="flex min-h-[76px] items-center gap-3 text-xs text-ink-2">
          <Dial az={az} el={el} disabled={false} onChange={(a, e) => edit(c.path, fromThreeDir(dirFromAzEl(a, e), coords).map(v => Math.round(v * 1e4) / 1e4))} />
          <span className="bbm-num text-[11px]">{tr('lightDirValue', { az: Math.round(az), el: Math.round(el) })}</span>
        </div>
      )
    }
    case 'vec':
      return (
        <Row label={<span className="font-mono text-[11px]">{c.label}</span>}>
          {c.value.map((v, i) => <NumberInput key={i} label={`${c.label}[${i}]`} value={v} onChange={n => edit([...c.path, i], n)} />)}
        </Row>
      )
    case 'info':
      return <Row label={c.label}><span className="min-w-0 truncate font-mono text-[11px]" title={c.value}>{c.value}</span></Row>
  }
}

function Group({ g, coords, edit }: { g: ControlGroup; coords: Coordinates; edit(path: Array<string | number>, v: unknown): void }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 border-t border-line-hairline pt-1.5">
      <Row label={<span className="font-medium text-ink-1">{g.title}</span>}>
        {g.enabled && <><span className="flex-1" /><SwitchField name={g.title} checked={g.enabled.value} onChange={v => edit(g.enabled!.path, v)} /></>}
      </Row>
      {(!g.enabled || g.enabled.value) && g.controls.map((c, i) => <ControlRow key={i} c={c} coords={coords} edit={edit} />)}
    </div>
  )
}

export function LookdevSection(p: LookdevSectionProps) {
  const tr = useT()
  const builtins = (p.entries ?? []).filter(e => e.origin === 'builtin' && !e.id.endsWith(MODIFIED))
  const others = (p.entries ?? []).filter(e => e.origin !== 'builtin' && !e.id.endsWith(MODIFIED))
  const modifiedOf = (id: string) => (p.entries ?? []).find(e => e.id === id + MODIFIED)
  const base = baseOf(p.current)
  const hdr = p.resolved ? hdrOf(p.resolved.doc) : null
  const libHdr = hdr?.startsWith('/') ? p.hdrs?.find(h => '/' + h.path === hdr) ?? null : null
  const otherCurrent = others.find(e => e.id === base) ?? null
  const pickedOther = !!otherCurrent || !!libHdr
  const otherLabel = libHdr ? libHdr.name.replace(/\.hdr$/i, '') : otherCurrent ? otherCurrent.title : tr('library')
  const raw = p.resolved?.raw ?? null
  const edit = (path: Array<string | number>, v: unknown) => {
    if (!raw) return
    if (path.length === 2 && path[0] === 'background' && path[1] === 'type') { p.onEdit(setBackgroundType(raw, String(v))); return }
    if (getAt(raw, path) === v) return
    p.onEdit(setAt(raw, path, v))
  }
  const groups = p.resolved ? controlsOf(p.resolved.doc, tr) : []
  const modified = p.current.endsWith(MODIFIED)
  return (
    <>
      {p.source}
      <div className="grid grid-cols-4 gap-1.5">
        {builtins.map(e => {
          const sw = SWATCH[e.id] ?? ['#888', '#222']
          const on = base === e.id && !libHdr
          return (
            <EnvTile key={e.id} on={on} label={e.title} title={modifiedOf(e.id) && on && modified ? e.title + tr('ld.modified') : e.title}
              onClick={() => p.onPick(modifiedOf(e.id) && base !== e.id ? e.id + MODIFIED : e.id)}>
              <span className="size-full rounded-sm" style={{ background: `linear-gradient(${sw[0]}, ${sw[1]})` }} />
            </EnvTile>
          )
        })}
        <DropdownMenu modal={false} onOpenChange={o => { if (o) p.loadLists() }}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-pressed={pickedOther} title={libHdr ? libHdr.name : otherLabel}
              className={cn('col-span-2 grid min-w-0 justify-items-center gap-1 text-[11px] leading-[14px]', pickedOther ? 'text-ink-1' : 'text-ink-2')}>
              <i className={cn('grid h-8 w-full place-items-center rounded-sm bg-fill-rest text-ink-1 shadow-[inset_0_0_0_1px_var(--line-hairline)]', pickedOther && 'outline-2 outline-offset-2 outline-accent-ring')}>
                <Icon name={pickedOther ? 'check' : 'folder-search'} size={12} />
              </i>
              <span className="max-w-full truncate">{otherLabel}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 min-w-56 overflow-y-auto">
            {p.entries === null && <DropdownMenuItem disabled>…</DropdownMenuItem>}
            {others.length > 0 && <DropdownMenuLabel>{tr('ld.presets')}</DropdownMenuLabel>}
            {others.map(e => (
              <DropdownMenuItem key={e.id} onSelect={() => p.onPick(e.id)}>
                <Icon name={e.origin === 'plugin' ? 'layers' : 'sliders-horizontal'} size={14} />
                <span className="min-w-0 truncate">{e.title}</span>
                {e.origin === 'plugin' && <small className="ml-1 text-ink-3">{e.plugin}</small>}
                {base === e.id && <Icon name="check" size={14} className="ml-auto" />}
              </DropdownMenuItem>
            ))}
            {others.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{tr('ld.hdrs')}</DropdownMenuLabel>
            {p.hdrs === null && <DropdownMenuItem disabled>…</DropdownMenuItem>}
            {p.hdrs?.length === 0 && <DropdownMenuItem disabled>{tr('noHdr')}</DropdownMenuItem>}
            {p.hdrs?.map(h => (
              <DropdownMenuItem key={h.id} onSelect={() => p.onUseHdr(h.path)}>
                <Icon name="globe" size={14} />{h.name}{libHdr?.id === h.id && <Icon name="check" size={14} className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {p.error && <p role="alert" className="text-[11px] text-pretty text-danger-ink">{p.error}</p>}
      {p.resolved && (
        <>
          <Row>
            <span className="min-w-0 flex-1 truncate text-ink-1" title={p.resolved.title}>{p.resolved.title}</span>
            {modified && (
              <>
                <Button size="xs" variant="ghost" onClick={p.onRevert}>{tr('ld.revert')}</Button>
                <Button size="xs" variant="secondary" disabled={p.saving} onClick={p.onSave}>{tr(p.resolved.origin === 'library' ? 'ld.save' : 'ld.saveAs')}</Button>
              </>
            )}
          </Row>
          {groups.map(g => <Group key={g.id} g={g} coords={p.resolved!.doc.coordinates} edit={edit} />)}
        </>
      )}
    </>
  )
}
