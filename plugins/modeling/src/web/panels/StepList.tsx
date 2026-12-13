/**
 * The step list (modeling-plugin.md「编辑器」步骤): the run's steps grouped by the part each one makes or changes first
 * (`parts[0]`; the groups in the order their part first comes, the steps in each in running order). A row is the step's
 * number (counted from 1), its label and its line in the source. The current step (the replay is up to it) is outlined
 * and the steps after it are dim; the failed step is red with the error's sentence under it — an error of no step in the
 * list is said below the steps.「回到最后」empties `current`. Display and events only. Rows carry
 * `data-step="<StepRecord.index>"`, the number `onStep` is given.
 */
import * as React from 'react'
import { Button, cn } from '@bowerbird/plugin-sdk/web'
import type { ModelError, StepRecord } from '@bowerbird/modeling-kernel/contract'
import { useT } from '../i18n'
import { PanelHeader } from './frame'
import { PanelIcon } from './icons'

export interface StepListProps {
  steps: readonly StepRecord[]
  current: number | null
  error: ModelError | null
  onStep(index: number | null): void
}

export interface StepGroup {
  /** The full name of the part (`parts[0]`); '' for steps of no part. */
  part: string
  steps: StepRecord[]
}

/** The steps by their first part, the groups in the order their part first comes. */
export function groupSteps(steps: readonly StepRecord[]): StepGroup[] {
  const groups = new Map<string, StepGroup>()
  for (const s of steps) {
    const part = s.parts[0] ?? ''
    let g = groups.get(part)
    if (!g) groups.set(part, g = { part, steps: [] })
    g.steps.push(s)
  }
  return [...groups.values()]
}

export function StepList({ steps, current, error, onStep }: StepListProps) {
  const tr = useT()
  const listRef = React.useRef<HTMLDivElement>(null)
  const groups = React.useMemo(() => groupSteps(steps), [steps])
  const failed = error?.step ?? null
  const errorInList = failed !== null && steps.some(s => s.index === failed)

  // the current step, or the failed one, is kept in view
  const focusStep = current ?? (errorInList ? failed : null)
  React.useEffect(() => {
    if (focusStep === null) return
    listRef.current?.querySelector(`[data-step="${focusStep}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [focusStep, steps])

  /** Up and down step through the rows as shown, going to each. */
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-step] > button') ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    const next = buttons[e.key === 'ArrowDown' ? at + 1 : at - 1]
    if (!next) return
    e.preventDefault()
    next.focus()
    onStep(Number(next.parentElement!.dataset.step))
  }

  const status = error
    ? (failed !== null ? tr('panels.steps.failedAt', { n: failed + 1 }) : tr('panels.steps.failed'))
    : current !== null ? tr('panels.steps.at', { n: current + 1 }) : tr('panels.steps.count', { n: steps.length })

  return (
    <section data-model-steps className="flex min-h-0 min-w-0 flex-col bg-surface-panel text-ink-1">
      <PanelHeader title={tr('panels.steps')}>
        <span title={status} className={cn('min-w-0 truncate text-[11px] tabular-nums', error ? 'text-danger-ink' : 'text-ink-3')}>{status}</span>
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" disabled={current === null} title={tr('panels.steps.toEndHint')} onClick={() => onStep(null)}>
          <PanelIcon name="skip-forward" size={11} />{tr('panels.steps.toEnd')}
        </Button>
      </PanelHeader>
      <div ref={listRef} onKeyDown={onKey} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-1 [scrollbar-width:thin]">
        {steps.length === 0 && !error && <p className="px-3 py-2 text-xs text-ink-3">{tr('panels.steps.empty')}</p>}
        {groups.map(g => (
          <div key={g.part} role="group" aria-label={g.part || tr('panels.steps.noPart')} data-step-group={g.part}>
            <div className="sticky top-0 z-[1] flex h-6 items-center gap-1.5 bg-surface-panel px-3 text-[11px] font-semibold text-ink-2">
              <PanelIcon name="box" size={11} className="shrink-0 text-ink-3" />
              <span className={cn('min-w-0 truncate', g.part ? 'font-mono' : 'font-normal text-ink-3')}>{g.part || tr('panels.steps.noPart')}</span>
              <span className="shrink-0 font-normal text-ink-3 tabular-nums">{g.steps.length}</span>
            </div>
            <ol className="grid grid-cols-[minmax(0,1fr)] gap-px px-1.5">
              {g.steps.map(s => {
                const isCurrent = s.index === current
                const later = current !== null && s.index > current
                const isError = errorInList && s.index === failed
                return (
                  <li key={s.index} data-step={s.index} data-current={isCurrent || undefined} data-later={later || undefined} data-error={isError || undefined}>
                    <button type="button" aria-current={isCurrent ? 'step' : undefined} onClick={() => onStep(s.index)}
                      title={s.label}
                      className={cn('block w-full rounded-xs px-1.5 py-[3px] text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
                        isError ? 'bg-danger-soft text-danger-ink' : 'hover:bg-fill-hover',
                        isCurrent && (isError ? 'shadow-[inset_0_0_0_1px_var(--danger-ink)]' : 'shadow-[inset_0_0_0_1px_var(--accent-ring)]'),
                        later && !isError && 'opacity-50')}>
                      <span className="flex items-center gap-2">
                        <span data-step-number className={cn('w-6 shrink-0 text-right text-[10.5px] tabular-nums', isError ? 'text-danger-ink' : 'text-ink-3')}>{s.index + 1}</span>
                        <span data-step-label className="min-w-0 flex-1 truncate font-mono text-[11px]">{s.label}</span>
                        {s.site && (
                          <span data-step-line aria-label={tr('panels.steps.line', { line: s.site.line })} title={tr('panels.steps.line', { line: s.site.line })}
                            className={cn('shrink-0 text-[10.5px] tabular-nums', isError ? 'text-danger-ink' : 'text-ink-3')}>{s.site.line}</span>
                        )}
                      </span>
                      {isError && error && (
                        <span data-step-error className="mt-0.5 flex items-start gap-1 pl-8 text-[11px] leading-4 whitespace-normal">
                          <PanelIcon name="circle-alert" size={11} className="mt-[2px] shrink-0" />
                          <span className="min-w-0 break-words">{error.message}</span>
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ol>
          </div>
        ))}
        {error && !errorInList && (
          <div data-step-error role="alert" className="mx-1.5 mt-1 flex items-start gap-1.5 rounded-xs bg-danger-soft px-2 py-1.5 text-[11px] leading-4 text-danger-ink">
            <PanelIcon name="circle-alert" size={12} className="mt-[1px] shrink-0" />
            <span className="min-w-0 break-words">{error.message}</span>
          </div>
        )}
      </div>
    </section>
  )
}
