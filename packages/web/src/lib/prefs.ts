import * as React from 'react'

/**
 * Per-browser interface state (web-shell.md「前端状态」): layout, thumbnail size, panel widths, list columns.
 * Kept in localStorage; every read survives private mode (falls back to the default).
 */
export interface Prefs {
  layout: 'masonry' | 'grid' | 'list'
  cellSize: number
  sideWidth: number
  inspWidth: number
  sideClosed: boolean
  inspClosed: boolean
  listColumns: string[]
}

export const DEFAULT_PREFS: Prefs = {
  layout: 'grid',
  cellSize: 168,
  sideWidth: 232,
  inspWidth: 320,
  sideClosed: false,
  inspClosed: false,
  listColumns: ['name', 'format', 'stage', 'review', 'tags', 'size', 'modified', 'tech']
}

const KEY = 'bowerbird.prefs'
const listeners = new Set<() => void>()
let cache: Prefs | null = null

function read(): Prefs {
  if (cache) return cache
  try { cache = { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) } } catch { cache = { ...DEFAULT_PREFS } }
  return cache
}
// The toolbar can temporarily hide the inspector. Only explicit choices belong in storage.
let autoClosed: Prefs | null = null
export function getPrefs(): Prefs { return autoClosed ?? read() }
export function setInspectorAutoClosed(closed: boolean): void {
  if (closed === !!autoClosed || read().inspClosed) return
  autoClosed = closed ? { ...read(), inspClosed: true } : null
  listeners.forEach(l => l())
}
export function setPrefs(patch: Partial<Prefs>): void {
  cache = { ...read(), ...patch }
  if (autoClosed) autoClosed = patch.inspClosed === undefined ? { ...cache, inspClosed: true } : null
  try { localStorage.setItem(KEY, JSON.stringify(cache)) } catch { /* private mode */ }
  listeners.forEach(l => l())
}
export function usePrefs(): Prefs {
  return React.useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb) }, getPrefs, getPrefs)
}
/** Test helper: forget the cached copy. */
export function resetPrefsCache(): void { cache = null; autoClosed = null }
