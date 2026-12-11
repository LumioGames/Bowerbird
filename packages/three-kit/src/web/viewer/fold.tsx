/**
 * A toolbar that folds to fit its width instead of squeezing what is in it (builtin-plugins.md「3D 模型」, scene-plugin.md
 * 「查看器」): level 0 shows everything; each further level folds one more thing, in the order the viewer gives — into
 * the「⋯」menu, or a label down to its icon with the words in its tooltip. Every part keeps its own width (`shrink-0`),
 * so no label breaks onto several lines or is cut; the row draws the first level whose parts fit.
 *
 * Each level's width is measured the first time it is drawn and kept, so a resize settles in one render; when what the
 * parts say changes (another camera, another channel, another language: `words`, or a width that differs from the one
 * kept) the widths are measured again.
 */
import * as React from 'react'
import {
  cn, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger
} from '@bowerbird/plugin-sdk/web'
import { Icon, type IconName } from '../icons'

/** The room the parts take: the last one's right edge, the row's end padding, less what the spacer stretched to. */
function needed(row: HTMLElement): number {
  const last = row.lastElementChild
  if (!last) return 0
  const grow = row.querySelector<HTMLElement>(':scope > [data-fold-grow]')
  const box = row.getBoundingClientRect()
  return last.getBoundingClientRect().right - box.left + (parseFloat(getComputedStyle(row).paddingRight) || 0) - (grow?.getBoundingClientRect().width ?? 0)
}

/** Redraws in a row without the width changing before the row gives up (a part whose width follows the row's). */
const MAX_REDRAWS = 24

/**
 * The row: `children(level)` draws it at a level, 0 to `levels`. Put a {@link FoldGrow} where the free room goes.
 * `data-fold` is the level drawn.
 */
export function FoldRow({ levels, words, className, children, label }: {
  levels: number
  /**
   * The words of the parts that fold (a camera's name, a channel's, the language): when they change, every level is
   * measured again — a part folded to its icon or into the menu does not show its words in the row's width.
   */
  words?: string
  className?: string
  /** The row's accessible name (a toolbar). */
  label?: string
  children(level: number): React.ReactNode
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(0)
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  /** What each level needs, as last drawn; a gap: not drawn since the parts last changed. */
  const need = React.useRef<number[]>([])
  const redraws = React.useRef(0)
  const said = React.useRef(words)
  if (said.current !== words) { said.current = words; need.current = [] }

  // the first level whose parts fit; a level not measured yet is drawn to find out
  let level = 0
  if (width > 0) while (level < levels && need.current[level] !== undefined && need.current[level]! > width + 0.5) level++

  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.clientWidth
    if (w !== width) { redraws.current = 0; setWidth(w); return }
    if (w === 0) return // not laid out (hidden): nothing to measure
    const n = needed(el)
    const known = need.current[level]
    const changed = known !== undefined && Math.abs(known - n) > 0.5
    if (changed) need.current = []
    need.current[level] = n
    const again = (n > w + 0.5 && level < levels) || (changed && level > 0)
    if (again && redraws.current < MAX_REDRAWS) { redraws.current++; redraw() } else if (!again) redraws.current = 0
  })
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { redraws.current = 0; setWidth(el.clientWidth) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <div ref={ref} role={label ? 'toolbar' : undefined} aria-label={label} data-fold={level} className={cn('overflow-hidden', className)}>
      {children(level)}
    </div>
  )
}

/** The free room in a {@link FoldRow} (between the left and right groups). */
export function FoldGrow() {
  return <span data-fold-grow aria-hidden className="min-w-0 flex-1" />
}

/** Which of a viewer's fold steps are folded at `level`: the first `level` of `order`. */
export function folded<S extends string>(order: readonly S[], level: number): (step: S) => boolean {
  return step => { const i = order.indexOf(step); return i >= 0 && i < level }
}

/** A segmented choice (`Seg`) as the「⋯」menu shows it: its name, then one item per choice. */
export interface MoreChoice {
  label: string
  value: string
  items: ReadonlyArray<{ value: string; title?: string; label?: React.ReactNode; icon?: IconName }>
  onChange(v: string): void
}
/** An on/off button (`IconButton` with `pressed`) as the「⋯」menu shows it. */
export interface MoreToggle { label: string; icon: IconName; on: boolean; onToggle(): void }
/** A button's own menu (出图) as the「⋯」menu shows it: its name, then its items. */
export interface MoreActions {
  label: string
  items: ReadonlyArray<{ label: string; icon: IconName; disabled?: boolean; onSelect(): void }>
}

/** The「⋯」menu with what the toolbar folded into it; nothing when nothing is folded. */
export function MoreMenu({ label, choices, toggles, actions = [] }: {
  label: string; choices: readonly MoreChoice[]; toggles: readonly MoreToggle[]; actions?: readonly MoreActions[]
}) {
  if (choices.length === 0 && toggles.length === 0 && actions.length === 0) return null
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} title={label} data-fold-more
          className="inline-grid size-7 shrink-0 place-items-center rounded-md text-ink-2 transition-colors duration-fade hover:bg-fill-hover hover:text-ink-1 data-[state=open]:bg-fill-press data-[state=open]:text-ink-1">
          <Icon name="ellipsis" size={16} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {choices.map((c, i) => (
          <React.Fragment key={c.label}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{c.label}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={c.value} onValueChange={c.onChange}>
              {c.items.map(it => (
                <DropdownMenuRadioItem key={it.value} value={it.value}>
                  {it.icon && <Icon name={it.icon} size={14} />}{it.title ?? it.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </React.Fragment>
        ))}
        {choices.length > 0 && toggles.length > 0 && <DropdownMenuSeparator />}
        {toggles.map(t => (
          <DropdownMenuCheckboxItem key={t.label} checked={t.on} onCheckedChange={() => t.onToggle()}>
            <Icon name={t.icon} size={14} />{t.label}
          </DropdownMenuCheckboxItem>
        ))}
        {actions.map((a, i) => (
          <React.Fragment key={a.label}>
            {(i > 0 || choices.length > 0 || toggles.length > 0) && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{a.label}</DropdownMenuLabel>
            {a.items.map(it => (
              <DropdownMenuItem key={it.label} disabled={it.disabled} onSelect={() => it.onSelect()}>
                <Icon name={it.icon} size={14} />{it.label}
              </DropdownMenuItem>
            ))}
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
