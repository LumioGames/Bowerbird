import * as React from 'react'
import type { FolderNode, SmartView } from '@bowerbird/schema'
import type { Loc } from './query'

/**
 * What this browser remembers per library (web-shell.md「前端状态」, ADR-080, ADR-081): where the browse page last
 * was — a folder, a built-in view or a smart folder, never the search words or filters — and whether「只看成品」is on.
 * Kept in localStorage under one key, `{ [library id]: … }`; every read survives private mode and a damaged value.
 */
export interface LibraryPlace {
  loc?: Loc
  finishedOnly?: boolean
}

const KEY = 'bowerbird.places'
const listeners = new Set<() => void>()
let cache: Record<string, LibraryPlace> | null = null
const NONE: LibraryPlace = Object.freeze({})

/** A location as it was stored, or null when it is not one. */
export function validLoc(v: unknown): Loc | null {
  const l = v as { type?: unknown; id?: unknown; path?: unknown; name?: unknown } | null
  if (!l || typeof l !== 'object') return null
  if (l.type === 'all') return { type: 'all' }
  if (l.type === 'view' && (l.id === 'untagged' || l.id === 'pending' || l.id === 'discarded')) return { type: 'view', id: l.id }
  if (l.type === 'folder' && typeof l.path === 'string') return { type: 'folder', path: l.path }
  if (l.type === 'smart' && typeof l.name === 'string' && l.name) return { type: 'smart', name: l.name }
  return null
}

/** What is stored now. */
function load(): Record<string, LibraryPlace> {
  const out: Record<string, LibraryPlace> = {}
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, { loc?: unknown; finishedOnly?: unknown }> | null
    for (const [lib, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      const loc = validLoc(v?.loc)
      out[lib] = { ...(loc ? { loc } : {}), ...(v?.finishedOnly === true ? { finishedOnly: true } : {}) }
    }
  } catch { /* private mode, damaged value: nothing remembered */ }
  return out
}
function read(): Record<string, LibraryPlace> { return (cache ??= load()) }

export function getPlace(lib: string): LibraryPlace { return read()[lib] ?? NONE }

export function setPlace(lib: string, patch: LibraryPlace): void {
  // on top of what is stored now, not of what this tab read earlier: another tab (another library, or this one) may
  // have written since, and its entries must survive this write
  const all = { ...read(), ...load() }
  const cur = all[lib] ?? NONE
  const next: LibraryPlace = { ...cur, ...patch }
  if (!next.finishedOnly) delete next.finishedOnly
  const same = JSON.stringify(next) === JSON.stringify(cur)
  cache = same ? all : { ...all, [lib]: next }
  if (same) return
  try { localStorage.setItem(KEY, JSON.stringify(cache)) } catch { /* private mode */ }
  listeners.forEach(l => l())
}

// another tab of this browser wrote (a location, the switch): what this tab shows follows
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== null && e.key !== KEY) return
    cache = null
    listeners.forEach(l => l())
  })
}

export function usePlace(lib: string): LibraryPlace {
  const get = React.useCallback(() => getPlace(lib), [lib])
  return React.useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb) }, get, get)
}

/** Test helper: forget the cached copy. */
export function resetPlaceCache(): void { cache = null }

/** The address part of a location (`?folder=…`, `?view=…`, `?smart=…`;「全部」is the bare library address). */
export function locSearch(loc: Loc): string {
  const sp = new URLSearchParams()
  if (loc.type === 'folder') sp.set('folder', loc.path)
  else if (loc.type === 'view') sp.set('view', loc.id)
  else if (loc.type === 'smart') sp.set('smart', loc.name)
  const s = sp.toString()
  return s ? '?' + s : ''
}

function hasFolder(root: FolderNode | undefined, path: string): boolean {
  if (!root) return false
  if (root.path === path) return true
  return root.children.some(c => hasFolder(c, path))
}

/**
 * Where arriving at a library's home leads: the remembered location while it still exists, else「全部」(null).
 * `undefined` = cannot tell yet (the folder tree or the smart folders are still loading).
 */
export function homeTarget(saved: Loc | undefined, known: { folders?: FolderNode; views?: SmartView[] }): Loc | null | undefined {
  if (!saved || saved.type === 'all') return null
  if (saved.type === 'view') return saved
  if (saved.type === 'folder') {
    if (saved.path === '') return saved
    if (!known.folders) return undefined
    return hasFolder(known.folders, saved.path) ? saved : null
  }
  if (!known.views) return undefined
  return known.views.some(v => v.name === saved.name) ? saved : null
}

/* ── arriving at a library's home ── */

/**
 * A bare library address (`/libraries/<id>`, no parameters) means two things: someone arrives at the library — from
 * the root address, a bookmark, the library switcher — or someone inside the app clicks「全部」. Only an arrival goes
 * back to the remembered location (ADR-080). An arrival is: the address this document was opened at, or a navigation
 * announced with `expectArrival` (the root address, the switcher). browse/Home.tsx answers it.
 */
let arrival: string | null = typeof location !== 'undefined' && location.search === '' ? location.pathname.replace(/\/+$/, '') : null

/** The next visit of this path (a library's home) is an arrival. */
export function expectArrival(path: string): void { arrival = path.replace(/\/+$/, '') }
/** Whether the bare library address `path` is being arrived at. */
export function isArrival(path: string): boolean { return arrival !== null && arrival === path.replace(/\/+$/, '') }
/** The announcement is over (the history entry it landed on has taken it): later bare addresses are「全部」. */
export function endArrival(): void { arrival = null }
