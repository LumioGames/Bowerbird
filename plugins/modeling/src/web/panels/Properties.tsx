/**
 * The properties (modeling-plugin.md「编辑器」属性). The upper half is the selected part: its full name, material, size
 * (width, height, depth: along X, Y, Z of its bounds, in metres to three decimals), faces and triangles, and the line of
 * the source that made it (a click goes there). The lower half is the model's parameters, one row each: a slider and a
 * number. Moving them only tries the value (`onParam`); a changed one (`dirty`) shows「写回」, which makes it the
 * default in the source — disabled, with the reason, when `canWriteBack` says the default is not a plain number.
 * Display and events only. Part rows carry `data-prop="<what>"`, parameter rows `data-param="<name>"`.
 */
import * as React from 'react'
import { Button, cn, Slider } from '@bowerbird/plugin-sdk/web'
import type { ParamSpec, ParamsSpec, PartStats, SourceSite } from '@bowerbird/modeling-kernel/contract'
import { useT } from '../i18n'
import { fmtNum, PanelHeader } from './frame'
import { PanelIcon } from './icons'

export interface PropertiesProps {
  part: PartStats | null
  site: SourceSite | null
  paramsSpec: ParamsSpec
  values: Readonly<Record<string, number>>
  dirty: ReadonlySet<string>
  canWriteBack(name: string): boolean
  onParam(name: string, value: number): void
  onWriteBack(name: string): void
  onResetParams(): void
  onGoToSite(site: SourceSite): void
}

/** A length in metres, three decimals. */
const metres = (n: number) => { const s = n.toFixed(3); return s === '-0.000' ? '0.000' : s }

/** The slider's step: a power of ten near a hundredth of the range (0.3–0.6 → 0.001). */
export function paramStep(spec: ParamSpec): number {
  const range = spec.max - spec.min
  if (!(range > 0) || !Number.isFinite(range)) return 0.001
  return 10 ** Math.floor(Math.log10(range / 100))
}

const decimalsOf = (step: number) => Math.max(0, -Math.floor(Math.log10(step)))
const clamp = (v: number, spec: ParamSpec) => Math.min(spec.max, Math.max(spec.min, v))

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div data-prop={id} className="grid min-h-6 grid-cols-[72px_minmax(0,1fr)] items-center gap-x-2 px-3 py-[2px] text-xs">
      <span className="truncate text-ink-2">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5">{children}</span>
    </div>
  )
}

function PartFields({ part, site, onGoToSite }: Pick<PropertiesProps, 'part' | 'site' | 'onGoToSite'> & { part: PartStats }) {
  const tr = useT()
  const { min, max } = part.bounds
  const size = [['width', max[0] - min[0]], ['height', max[1] - min[1]], ['depth', max[2] - min[2]]] as const
  const file = site?.file.split('/').pop() ?? ''
  return (
    <div className="grid py-1.5">
      <Field id="name" label={tr('panels.props.name')}>
        <span className="min-w-0 truncate font-mono text-[12px] font-semibold" title={part.path}>{part.path}</span>
      </Field>
      <Field id="material" label={tr('panels.props.material')}>
        {part.material !== null
          ? <span className="min-w-0 truncate">{part.material}</span>
          : <span className="text-ink-3">{tr('panels.props.noMaterial')}</span>}
      </Field>
      {size.map(([id, n]) => (
        <Field key={id} id={id} label={tr(`panels.props.${id}`)}>
          <span className="font-mono text-[11.5px] tabular-nums">{tr('panels.props.meters', { n: metres(n) })}</span>
        </Field>
      ))}
      <Field id="faces" label={tr('panels.props.faces')}>
        <span className="font-mono text-[11.5px] tabular-nums">{part.faces}</span>
      </Field>
      <Field id="triangles" label={tr('panels.props.triangles')}>
        <span className="font-mono text-[11.5px] tabular-nums">{part.triangles}</span>
      </Field>
      <Field id="site" label={tr('panels.props.site')}>
        {site
          ? (
            <button type="button" onClick={() => onGoToSite(site)} title={tr('panels.props.siteGo', { file: site.file, line: site.line })}
              className="flex min-w-0 items-center gap-1 rounded-xs text-accent-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent-ring">
              <span className="shrink-0 tabular-nums">{tr('panels.props.siteLine', { line: site.line })}</span>
              <span className="min-w-0 truncate font-mono text-[10.5px] text-ink-3">{file}</span>
              <PanelIcon name="arrow-right" size={11} className="shrink-0" />
            </button>
          )
          : <span className="text-ink-3">{tr('panels.props.noSite')}</span>}
      </Field>
    </div>
  )
}

/** The number beside the slider: keeps what is typed while focused, tries each number in range, holds the last to the range when left. */
function NumberBox({ value, spec, label, onCommit }: { value: number; spec: ParamSpec; label: string; onCommit(v: number): void }) {
  const step = paramStep(spec)
  const decimals = Math.max(3, decimalsOf(step))
  const [text, setText] = React.useState<string | null>(null)
  const skip = React.useRef(false)
  const parse = (s: string) => { const n = Number(s); return s.trim() !== '' && Number.isFinite(n) ? n : null }
  return (
    <input type="text" inputMode="decimal" aria-label={label} value={text ?? fmtNum(value, decimals)}
      onFocus={e => { setText(fmtNum(value, decimals)); e.currentTarget.select() }}
      onChange={e => {
        setText(e.target.value)
        const n = parse(e.target.value)
        if (n !== null && n >= spec.min && n <= spec.max && n !== value) onCommit(n)
      }}
      onBlur={() => {
        const n = text === null || skip.current ? null : parse(text)
        skip.current = false
        setText(null)
        if (n !== null && clamp(n, spec) !== value) onCommit(clamp(n, spec))
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') { skip.current = true; e.currentTarget.blur() }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          const next = clamp(Number((value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)).toFixed(decimals)), spec)
          setText(fmtNum(next, decimals))
          if (next !== value) onCommit(next)
        }
      }}
      className="h-6 w-[68px] shrink-0 rounded-xs bg-fill-rest px-1.5 font-mono text-[11px] text-ink-1 tabular-nums shadow-[inset_0_0_0_1px_var(--line-control)] outline-none focus:shadow-[inset_0_0_0_1px_var(--accent-ring)]" />
  )
}

function ParamRow({ name, spec, value, dirty, canWrite, onParam, onWriteBack }: {
  name: string; spec: ParamSpec; value: number; dirty: boolean; canWrite: boolean; onParam(v: number): void; onWriteBack(): void
}) {
  const tr = useT()
  const reasonId = React.useId()
  const step = paramStep(spec)
  const decimals = Math.max(3, decimalsOf(step))
  return (
    <div data-param={name} data-dirty={dirty || undefined} className="grid gap-1 px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <span className="min-w-0 truncate font-mono text-[11.5px] text-ink-1">{name}</span>
        {dirty && <i title={tr('panels.params.changed')} aria-label={tr('panels.params.changed')} role="img" className="size-1.5 shrink-0 rounded-full bg-accent-fill" />}
        <span className="flex-1" />
        <span className="shrink-0 text-[10.5px] text-ink-3 tabular-nums">{tr('panels.params.range', { min: fmtNum(spec.min, decimals), max: fmtNum(spec.max, decimals) })}</span>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <Slider className="min-w-0 flex-1" min={spec.min} max={spec.max} step={step} value={[clamp(value, spec)]} aria-label={name}
          onValueChange={([v]) => { if (v !== undefined && v !== value) onParam(v) }} />
        <NumberBox value={value} spec={spec} label={name} onCommit={onParam} />
        {dirty && (
          <Button type="button" size="sm" data-write-back disabled={!canWrite} onClick={onWriteBack}
            {...(canWrite ? { title: tr('panels.params.writeBackHint', { name, value: fmtNum(value, decimals) }) } : { 'aria-describedby': reasonId })}>
            {tr('panels.params.writeBack')}
          </Button>
        )}
      </div>
      {dirty && !canWrite && <p id={reasonId} className="text-[10.5px] leading-4 text-ink-3">{tr('panels.params.cannotWriteBack')}</p>}
    </div>
  )
}

export function Properties({ part, site, paramsSpec, values, dirty, canWriteBack, onParam, onWriteBack, onResetParams, onGoToSite }: PropertiesProps) {
  const tr = useT()
  const params = Object.entries(paramsSpec)
  return (
    <section data-model-properties className="flex min-h-0 min-w-0 flex-col text-ink-1">
      <PanelHeader title={tr('panels.props')} />
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
        <div data-part-props={part?.path} className="border-b border-line-hairline">
          {part
            ? <PartFields part={part} site={site} onGoToSite={onGoToSite} />
            : <p className="px-3 py-3 text-xs text-ink-3">{tr('panels.props.pick')}</p>}
        </div>
        <div data-params>
          <div className="flex h-8 items-center gap-2 px-3">
            <h4 className="text-xs font-semibold">{tr('panels.params')}</h4>
            <span className="flex-1" />
            {params.length > 0 && (
              <Button type="button" variant="ghost" size="sm" disabled={dirty.size === 0} title={tr('panels.params.resetHint')} onClick={onResetParams}>
                <PanelIcon name="rotate-ccw" size={11} />{tr('panels.params.reset')}
              </Button>
            )}
          </div>
          {params.length === 0 && <p className="px-3 pb-3 text-xs text-ink-3">{tr('panels.params.none')}</p>}
          <div className={cn('grid', params.length > 0 && 'pb-2')}>
            {params.map(([name, spec]) => (
              <ParamRow key={name} name={name} spec={spec} value={values[name] ?? spec.default} dirty={dirty.has(name)} canWrite={canWriteBack(name)}
                onParam={v => onParam(name, v)} onWriteBack={() => onWriteBack(name)} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
