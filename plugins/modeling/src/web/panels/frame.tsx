/**
 * What the four panels share: the header strip (as the scene plugin's workspace panels draw it) and how numbers are
 * written.
 */
import * as React from 'react'

/** A panel's header: its title on the left, anything else after it. */
export function PanelHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line-hairline px-3">
      <h3 className="shrink-0 text-xs font-semibold">{title}</h3>
      {children}
    </header>
  )
}

/** A number with at most `decimals` decimals, no trailing zeros, no `-0`. */
export function fmtNum(v: number, decimals = 3): string {
  if (!Number.isFinite(v)) return String(v)
  const r = Number(v.toFixed(decimals))
  return Object.is(r, -0) ? '0' : String(r)
}
