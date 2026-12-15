/**
 * The outliner (scene-plugin.md「查看器」大纲, mockup W2): the scene's object tree — fold and search it, each row
 * with its components' icons on the right and a key mark when the object has tracks. Lights of the look's base
 * that the scene file does not carry are listed under the global look object, marked「来自画面设定」. Display and
 * events only: selection comes in as `selected` and goes out through `onSelect`.
 */
import * as React from 'react'
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@bowerbird/plugin-sdk/web'
import type { ComponentDecl } from '../../shared/v3/components'
import { globalVolume } from '../../shared/v3/look'
import type { SceneIndex } from '../../shared/v3/paths'
import type { SceneDocV3 } from '../../shared/v3/types'
import { useT } from '../i18n'
import { COMPONENT_COLOURS, declIcon, WsIcon } from './icons'
import { componentLabel, declOf, objectIcon } from './timeline-model'

export interface OutlinerProps {
  add?: { models(): void; camera(): void }
  doc: SceneDocV3
  index: SceneIndex
  selected: string | null
  onSelect(path: string): void
  /** The pointer is over a row (its object's handle shows in the picture); null: it left the rows. */
  onHover?(path: string | null): void
  decls: ComponentDecl[]
  /** Objects that have tracks on the timeline. */
  animated: Set<string>
  /**
   * The lights of the look's base (the global look object's `lookdev`). `overridden`: the scene changes it (a child
   * object of the same name patches it). One the scene file has no object for is listed as a row of its own under the
   * global look object; selecting it selects `<look object path>/<name>`, which `index` does not have.
   */
  lookLights?: Array<{ name: string; overridden: boolean }>
}

interface Row {
  path: string
  name: string
  depth: number
  parent: string | null
  kids: string[]
  /** A base light the file has no object for. */
  virtual?: boolean
  fromLook?: boolean
  overridden?: boolean
}

const stem = (file: string) => { const b = file.split('/').pop() ?? file; const d = b.indexOf('.'); return d > 0 ? b.slice(0, d) : b }

function rowEl(tree: HTMLElement | null, path: string): HTMLElement | null {
  for (const el of tree?.querySelectorAll<HTMLElement>('[data-path]') ?? []) if (el.dataset.path === path) return el
  return null
}

export function Outliner({ add, doc, index, selected, onSelect, onHover, decls, animated, lookLights }: OutlinerProps) {
  const tr = useT()
  const [query, setQuery] = React.useState('')
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(() => new Set())
  const treeRef = React.useRef<HTMLDivElement>(null)

  /** Every row in tree order, base lights after the global look object's children. */
  const rows = React.useMemo(() => {
    const vol = globalVolume(index)
    const looks = new Map((lookLights ?? []).map(l => [l.name, l]))
    const out: Row[] = []
    const walk = (paths: string[]) => {
      for (const p of paths) {
        const e = index.get(p)
        if (!e) continue
        const kids = index.children(p)
        const isBaseLight = vol !== null && e.parent === vol.path && looks.has(e.name) && !!e.object.components?.light
        out.push({ path: p, name: e.name, depth: e.depth, parent: e.parent, kids, ...(isBaseLight ? { fromLook: true, overridden: looks.get(e.name)!.overridden } : {}) })
        walk(kids)
        if (vol && p === vol.path) {
          const own = new Set(kids.map(k => index.get(k)!.name))
          for (const l of lookLights ?? []) {
            if (own.has(l.name)) continue
            const path = `${p}/${l.name}`
            out.push({ path, name: l.name, depth: e.depth + 1, parent: p, kids: [], virtual: true, fromLook: true, overridden: l.overridden })
          }
        }
      }
    }
    walk(index.children(''))
    // a base light row makes its look object a parent
    for (const r of out) if (r.virtual && r.parent) { const parent = out.find(x => x.path === r.parent); if (parent && !parent.kids.includes(r.path)) parent.kids = [...parent.kids, r.path] }
    return out
  }, [index, lookLights, doc])

  const byPath = React.useMemo(() => new Map(rows.map(r => [r.path, r])), [rows])

  /** With a search: the rows that match, and their ancestors so the tree still reads. */
  const q = query.trim().toLowerCase()
  const visible = React.useMemo(() => {
    if (q) {
      const keep = new Set<string>()
      for (const r of rows) {
        const comps = r.virtual ? ['light'] : Object.keys(index.get(r.path)?.object.components ?? {})
        const hay = [r.name, r.path, ...comps, ...comps.map(c => componentLabel(c, decls, tr))].join('\n').toLowerCase()
        if (!hay.includes(q)) continue
        for (let at: string | null = r.path; at !== null; at = byPath.get(at)?.parent ?? null) keep.add(at)
      }
      return rows.filter(r => keep.has(r.path))
    }
    const out: Row[] = []
    const hiddenUnder = (r: Row) => { for (let at = r.parent; at !== null; at = byPath.get(at)?.parent ?? null) if (folded.has(at)) return true; return false }
    for (const r of rows) if (!hiddenUnder(r)) out.push(r)
    return out
  }, [rows, q, folded, byPath, index, decls, tr])

  // something selected elsewhere (the picture, the timeline) inside a folded branch: open the branch
  React.useEffect(() => {
    if (!selected) return
    const r = byPath.get(selected)
    if (!r) return
    const open: string[] = []
    for (let at = r.parent; at !== null; at = byPath.get(at)?.parent ?? null) if (folded.has(at)) open.push(at)
    if (open.length) setFolded(prev => { const next = new Set(prev); for (const p of open) next.delete(p); return next })
    rowEl(treeRef.current, selected)?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, byPath]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (path: string, open?: boolean) => setFolded(prev => {
    const next = new Set(prev)
    const willOpen = open ?? next.has(path)
    if (willOpen) next.delete(path); else next.add(path)
    return next
  })

  const select = (path: string) => {
    onSelect(path)
    rowEl(treeRef.current, path)?.focus()
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (!visible.length) return
    const at = Math.max(0, visible.findIndex(r => r.path === selected))
    const cur = visible[at]!
    if (e.key === 'ArrowDown') { e.preventDefault(); select(visible[Math.min(visible.length - 1, selected ? at + 1 : 0)]!.path) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(visible[Math.max(0, at - 1)]!.path) }
    else if (e.key === 'ArrowRight' && cur.kids.length) {
      e.preventDefault()
      if (folded.has(cur.path) && !q) toggle(cur.path, true)
      else select(cur.kids[0]!)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (cur.kids.length && !folded.has(cur.path) && !q) toggle(cur.path, false)
      else if (cur.parent) select(cur.parent)
    }
  }

  const vol = React.useMemo(() => globalVolume(index), [index])

  return (
    <section data-scene-outliner className="flex min-h-0 flex-col text-ink-1">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line-hairline px-3">
        <h3 className="text-xs font-semibold">{tr('ws.outliner')}</h3>
        <span className="flex-1" />
        <span className="truncate text-[11px] text-ink-3">{tr('ws.outlinerHint')}</span>
        {add && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild><Button size="xs" variant="secondary">{tr('ws.add')}</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={add.models}>{tr('ws.addModel')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={add.camera}>{tr('ws.c.camera')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      <div className="shrink-0 px-2 pt-1.5 pb-1">
        <label className="flex h-7 items-center gap-1.5 rounded-sm border border-line-control bg-fill-rest px-2 text-ink-3 focus-within:border-accent-ring">
          <WsIcon name="search" size={12} />
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('ws.search')} aria-label={tr('ws.search')}
            onKeyDown={e => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') } }}
            className="h-full min-w-0 flex-1 bg-transparent text-xs text-ink-1 outline-none placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden" />
          {query && (
            <button type="button" aria-label={tr('ws.clearSearch')} title={tr('ws.clearSearch')} onClick={() => setQuery('')}
              className="grid size-4 place-items-center rounded-xs text-ink-2 hover:text-ink-1"><WsIcon name="x" size={11} /></button>
          )}
        </label>
      </div>
      <div ref={treeRef} role="tree" aria-label={tr('ws.outliner')} onKeyDown={onKey} onPointerLeave={() => onHover?.(null)}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-1 [scrollbar-width:thin]">
        {rows.length === 0 && <p className="px-3 py-2 text-xs text-ink-3">{tr('ws.noObjects')}</p>}
        {rows.length > 0 && visible.length === 0 && <p className="px-3 py-2 text-xs text-ink-3">{tr('ws.noMatch', { q: query.trim() })}</p>}
        {visible.map(r => {
          const e = index.get(r.path)
          const object = e?.object
          const sel = r.path === selected
          const open = r.kids.length > 0 && (!!q || !folded.has(r.path))
          const comps = Object.keys(object?.components ?? {})
          const hidden = object?.visible === false
          const icon = r.virtual ? declIcon('sun') : object ? objectIcon(object, decls) : 'circle-dashed'
          const vlook = r.path === vol?.path ? object?.components?.volume?.lookdev : undefined
          return (
            <div key={r.path} role="treeitem" aria-level={r.depth + 1} aria-selected={sel} aria-expanded={r.kids.length ? open : undefined}
              data-path={r.path} data-virtual={r.virtual || undefined} tabIndex={sel || (!selected && r === visible[0]) ? 0 : -1}
              onClick={() => onSelect(r.path)}
              onPointerEnter={() => onHover?.(r.path)}
              className={cn('group flex h-6 cursor-default items-center gap-1 pr-2 text-xs whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent-ring focus-visible:ring-inset',
                sel ? 'bg-accent-fill text-accent-on' : 'hover:bg-fill-hover')}>
              <span className="shrink-0" style={{ width: 6 + r.depth * 14 }} />
              <span className="grid w-3 shrink-0 place-items-center">
                {r.kids.length > 0 && !q && (
                  <button type="button" tabIndex={-1} aria-label={tr(open ? 'ws.collapse' : 'ws.expand', { name: r.name })}
                    onClick={ev => { ev.stopPropagation(); toggle(r.path) }}
                    className={cn('grid size-3 place-items-center rounded-xs', sel ? 'text-accent-on' : 'text-ink-3 hover:text-ink-1')}>
                    <WsIcon name={open ? 'chevron-down' : 'chevron-right'} size={10} />
                  </button>
                )}
              </span>
              <WsIcon name={icon} size={13} className={cn('shrink-0', sel ? 'text-accent-on' : 'text-ink-2')} />
              <span className={cn('min-w-0 truncate', hidden && !sel && 'text-ink-3 line-through', r.fromLook && !sel && 'text-[#2f8f7a]')}>{r.name}</span>
              {vlook && <span className={cn('shrink-0 truncate text-[10px]', sel ? 'text-accent-on/80' : 'text-ink-3')}>{stem(vlook)}</span>}
              {r.fromLook && <span className={cn('shrink-0 truncate text-[10px]', sel ? 'text-accent-on/80' : 'text-ink-3')}>{tr('ws.fromLook')}</span>}
              {r.overridden && <i data-overridden title={tr('ws.changedInScene')} aria-label={tr('ws.changedInScene')} className={cn('size-1.5 shrink-0 rounded-full', sel ? 'bg-accent-on' : 'bg-accent-fill')} />}
              {r.kids.length > 0 && !open && <span className={cn('shrink-0 text-[10px] tabular-nums', sel ? 'text-accent-on/80' : 'text-ink-3')}>{tr('ws.childCount', { n: r.kids.length })}</span>}
              <span className="min-w-1 flex-1" />
              <span className="flex shrink-0 items-center gap-0.5" data-components={comps.join(' ')}>
                {(r.virtual ? ['light'] : comps).map(c => {
                  const label = componentLabel(c, decls, tr)
                  return (
                    <span key={c} title={label} aria-label={label} role="img" className="grid place-items-center"
                      style={sel ? undefined : { color: COMPONENT_COLOURS[c] }}>
                      <WsIcon name={declIcon(declOf(decls, c)?.icon ?? 'puzzle')} size={12} />
                    </span>
                  )
                })}
              </span>
              {animated.has(r.path) && (
                <span data-animated title={tr('ws.hasTracks')} aria-label={tr('ws.hasTracks')} role="img" className={cn('grid shrink-0 place-items-center', sel ? 'text-accent-on' : 'text-accent-fill')}>
                  <WsIcon name="key" size={10} />
                </span>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
