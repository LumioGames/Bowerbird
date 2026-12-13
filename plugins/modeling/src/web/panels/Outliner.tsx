/**
 * The outliner (modeling-plugin.md「编辑器」大纲): the model's part tree, drawn from `nodes` by their parents — the root's
 * children at the top, each branch foldable. Every kind of node has its own icon; on the right of each row the part's
 * material, show / hide, and view alone. Display and events only: what is selected, hidden and viewed alone comes in
 * as props and goes out through the callbacks. Rows carry `data-part="<full name>"`.
 */
import * as React from 'react'
import { cn } from '@bowerbird/plugin-sdk/web'
import type { BuiltModel, BuiltNode } from '@bowerbird/modeling-kernel/contract'
import { useT } from '../i18n'
import { PanelHeader } from './frame'
import { KIND_ICON, PanelIcon } from './icons'

export interface OutlinerProps {
  model: BuiltModel | null
  selected: string | null
  hidden: ReadonlySet<string>
  solo: string | null
  onSelect(path: string | null): void
  onToggleHidden(path: string): void
  onSolo(path: string | null): void
}

interface Row {
  /** Its index in `nodes`. */
  index: number
  node: BuiltNode
  depth: number
  /** The rows' nodes above this one, the top first (indices into `nodes`). */
  ancestors: number[]
  /** The children's indices into `nodes`. */
  kids: number[]
}

/** Every node but the root, depth-first in `nodes` order; a node whose parent is the root (or missing) is at the top. */
export function outlineRows(model: BuiltModel | null): Row[] {
  if (!model) return []
  const nodes = model.nodes
  const kids = nodes.map(() => [] as number[])
  const top: number[] = []
  nodes.forEach((n, i) => {
    if (i === 0) return
    // parents come first (contract); anything else is put at the top rather than lost
    if (n.parent !== null && n.parent > 0 && n.parent < i) kids[n.parent]!.push(i)
    else top.push(i)
  })
  const rows: Row[] = []
  const walk = (list: number[], depth: number, ancestors: number[]) => {
    for (const i of list) {
      rows.push({ index: i, node: nodes[i]!, depth, ancestors, kids: kids[i]! })
      walk(kids[i]!, depth + 1, [...ancestors, i])
    }
  }
  walk(top, 0, [])
  return rows
}

function rowEl(tree: HTMLElement | null, path: string): HTMLElement | null {
  for (const el of tree?.querySelectorAll<HTMLElement>('[data-part]') ?? []) if (el.dataset.part === path) return el
  return null
}

export function Outliner({ model, selected, hidden, solo, onSelect, onToggleHidden, onSolo }: OutlinerProps) {
  const tr = useT()
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(() => new Set())
  const treeRef = React.useRef<HTMLDivElement>(null)

  const rows = React.useMemo(() => outlineRows(model), [model])
  const pathOf = React.useCallback((i: number) => model?.nodes[i]?.path ?? '', [model])
  const byPath = React.useMemo(() => new Map(rows.map(r => [r.node.path, r])), [rows])

  const visible = React.useMemo(() => rows.filter(r => !r.ancestors.some(a => folded.has(pathOf(a)))), [rows, folded, pathOf])

  /** Viewed alone: that row, what is under it and the way up to it. */
  const soloRow = solo !== null ? byPath.get(solo) : undefined
  const soloUp = React.useMemo(() => new Set(soloRow?.ancestors.map(pathOf) ?? []), [soloRow, pathOf])
  const inSolo = (r: Row) => !soloRow || r.node.path === solo || soloUp.has(r.node.path) || r.ancestors.some(a => pathOf(a) === solo)

  // something selected elsewhere (the viewport, a step) inside a folded branch: open the branch
  React.useEffect(() => {
    if (selected === null) return
    const r = byPath.get(selected)
    if (!r) return
    const open = r.ancestors.map(pathOf).filter(p => folded.has(p))
    if (open.length) setFolded(prev => { const next = new Set(prev); for (const p of open) next.delete(p); return next })
    rowEl(treeRef.current, selected)?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, byPath]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (path: string, open?: boolean) => setFolded(prev => {
    const next = new Set(prev)
    if (open ?? next.has(path)) next.delete(path); else next.add(path)
    return next
  })

  const select = (path: string) => {
    onSelect(path)
    rowEl(treeRef.current, path)?.focus()
  }

  /** The row Tab lands on: the selected one, else the first. */
  const focusPath = visible.some(r => r.node.path === selected) ? selected : visible[0]?.node.path ?? null

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { if (selected !== null) { e.preventDefault(); onSelect(null) } return }
    if (!visible.length) return
    const at = visible.findIndex(r => r.node.path === selected)
    const cur = visible[Math.max(0, at)]!
    if (e.key === 'ArrowDown') { e.preventDefault(); select(visible[at < 0 ? 0 : Math.min(visible.length - 1, at + 1)]!.node.path) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(visible[Math.max(0, at - 1)]!.node.path) }
    else if (e.key === 'ArrowRight' && cur.kids.length) {
      e.preventDefault()
      if (folded.has(cur.node.path)) toggle(cur.node.path, true)
      else select(pathOf(cur.kids[0]!))
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (cur.kids.length && !folded.has(cur.node.path)) toggle(cur.node.path, false)
      else if (cur.ancestors.length) select(pathOf(cur.ancestors[cur.ancestors.length - 1]!))
    }
  }

  return (
    <section data-model-outliner className="flex min-h-0 min-w-0 flex-col text-ink-1">
      <PanelHeader title={tr('panels.outliner')}>
        <span className="flex-1" />
        {model && <span className="min-w-0 truncate font-mono text-[11px] text-ink-3">{model.name}</span>}
      </PanelHeader>
      <div ref={treeRef} role="tree" aria-label={tr('panels.outliner')} onKeyDown={onKey}
        onClick={e => { if (e.target === e.currentTarget) onSelect(null) }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1 [scrollbar-width:thin]">
        {!model && <p className="px-3 py-2 text-xs text-ink-3">{tr('panels.outliner.empty')}</p>}
        {model && rows.length === 0 && <p className="px-3 py-2 text-xs text-ink-3">{tr('panels.outliner.noParts')}</p>}
        {visible.map(r => {
          const { node } = r
          const path = node.path
          const sel = path === selected
          const open = r.kids.length > 0 && !folded.has(path)
          const own = hidden.has(path)
          const dim = own || r.ancestors.some(a => hidden.has(pathOf(a))) || !inSolo(r)
          const isSolo = solo !== null && path === solo
          const material = node.kind === 'part' && node.material !== null ? model?.materials[node.material] : undefined
          const kind = tr(`panels.kind.${node.kind}`)
          return (
            <div key={r.index} role="treeitem" aria-level={r.depth + 1} aria-selected={sel} aria-expanded={r.kids.length ? open : undefined}
              data-part={path} data-kind={node.kind} data-hidden={own || undefined} data-dim={dim || undefined}
              tabIndex={path === focusPath ? 0 : -1}
              onClick={() => onSelect(path)}
              className={cn('group flex h-6 cursor-default items-center gap-1 pr-1.5 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent-ring focus-visible:ring-inset',
                sel ? 'bg-accent-fill text-accent-on' : 'hover:bg-fill-hover')}>
              <span className="shrink-0" style={{ width: 6 + r.depth * 14 }} />
              <span className="grid w-3 shrink-0 place-items-center">
                {r.kids.length > 0 && (
                  <button type="button" tabIndex={-1} aria-label={tr(open ? 'panels.collapse' : 'panels.expand', { name: node.name })}
                    onClick={ev => { ev.stopPropagation(); toggle(path) }}
                    className={cn('grid size-3 place-items-center rounded-xs', sel ? 'text-accent-on' : 'text-ink-3 hover:text-ink-1')}>
                    <PanelIcon name={open ? 'chevron-down' : 'chevron-right'} size={10} />
                  </button>
                )}
              </span>
              <span data-kind-icon role="img" aria-label={kind} title={kind} className={cn('grid shrink-0 place-items-center', sel ? 'text-accent-on' : 'text-ink-2')}>
                <PanelIcon name={KIND_ICON[node.kind]} size={13} />
              </span>
              <span className={cn('min-w-0 truncate', dim && !sel && 'text-ink-3')}>{node.name}</span>
              {r.kids.length > 0 && !open && (
                <span className={cn('shrink-0 text-[10px] tabular-nums', sel ? 'text-accent-on/80' : 'text-ink-3')}>{tr('panels.childCount', { n: r.kids.length })}</span>
              )}
              <span className="min-w-1 flex-1" />
              {material && (
                <span data-material title={material.defined ? material.name : tr('panels.materialUndefined', { name: material.name })}
                  className={cn('max-w-[40%] shrink-0 truncate text-[10.5px]', sel ? 'text-accent-on/80' : 'text-ink-3', !material.defined && 'italic')}>{material.name}</span>
              )}
              <button type="button" aria-label={tr(own ? 'panels.show' : 'panels.hide', { name: node.name })} title={tr(own ? 'panels.show' : 'panels.hide', { name: node.name })}
                onClick={ev => { ev.stopPropagation(); onToggleHidden(path) }}
                className={cn('grid size-5 shrink-0 place-items-center rounded-xs', sel ? 'text-accent-on' : own ? 'text-ink-2 hover:text-ink-1' : 'text-ink-3 hover:text-ink-1')}>
                <PanelIcon name={own ? 'eye-off' : 'eye'} size={12} />
              </button>
              <button type="button" aria-pressed={isSolo} aria-label={isSolo ? tr('panels.unsolo') : tr('panels.solo', { name: node.name })}
                title={isSolo ? tr('panels.unsolo') : tr('panels.solo', { name: node.name })}
                onClick={ev => { ev.stopPropagation(); onSolo(isSolo ? null : path) }}
                className={cn('grid size-5 shrink-0 place-items-center rounded-xs',
                  isSolo ? (sel ? 'text-accent-on' : 'bg-accent-soft text-accent-ink') : cn('opacity-0 group-hover:opacity-100 focus-visible:opacity-100', sel ? 'text-accent-on' : 'text-ink-3 hover:text-ink-1'))}>
                <PanelIcon name="focus" size={12} />
              </button>
            </div>
          )
        })}
      </div>
    </section>
  )
}
