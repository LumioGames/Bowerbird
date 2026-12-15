import { toast as sonner } from 'sonner'
import { createElement, type ReactNode } from 'react'
import type { ToastOptions } from '@bowerbird/plugin-sdk/web'
import { pushUndo, runUndo, type UndoEntry } from '../lib/undo'
import { t, useLocale } from '../lib/i18n'
import { errorText } from '../lib/api'

/**
 * General toast (ADR-021): bottom-right, stacked (≤ 4), stays while hovered; with「撤销」it stays longer and the
 * undo is also pushed to the session undo stack (⌘Z works after the toast is gone; using ⌘Z hides the toast).
 * A custom action (「查看」「挑选…」「切回」) is an action, not an undo.
 * Owner: line web-1 (visual polish of the Toaster lives in plugin-sdk/src/web/ui/sonner.tsx).
 */
export const TOAST_MS = 4000
export const UNDO_TOAST_MS = 8000

// A toast may outlive a locale change. Keep the original job in the callback and read it while rendering.
type ShellToast = ToastOptions | (Omit<ToastOptions, 'title' | 'action'> & {
  title: () => string
  action?: { label: () => string; onClick: () => void }
  undo?: never
})

function ToastText({ read }: { read: () => string }) {
  useLocale()
  return read()
}

function toastText(text: string | (() => string)): ReactNode {
  return typeof text === 'function' ? createElement(ToastText, { read: text }) : text
}

export interface ToastPlan {
  duration: number
  action?: { label: ReactNode; onClick: () => void }
  undo?: UndoEntry
}

/** Pure part, for tests: how long the toast stays and what its button does. */
export function planToast(opts: ShellToast, dismiss: () => void): ToastPlan {
  const duration = opts.durationMs ?? (opts.undo ? UNDO_TOAST_MS : TOAST_MS)
  if (opts.undo) {
    let done = false
    const entry: UndoEntry = {
      label: opts.title,
      undo: async () => { if (done) return; done = true; try { await opts.undo!() } catch (e) { done = false; throw e } },
      dismiss
    }
    return { duration, undo: entry, action: { label: t('common.undo'), onClick: () => { runUndo(entry).catch(e => toastError(e)) } } }
  }
  return opts.action ? { duration, action: { label: toastText(opts.action.label), onClick: opts.action.onClick } } : { duration }
}

let seq = 0
export function toast(opts: ShellToast): void {
  const id = `bb-${++seq}`
  const plan = planToast(opts, () => sonner.dismiss(id))
  if (plan.undo) pushUndo(plan.undo)
  const fn = opts.kind === 'error' ? sonner.error : opts.kind === 'warning' ? sonner.warning : opts.kind === 'success' ? sonner.success : sonner
  fn(toastText(opts.title), { id, description: opts.description, duration: plan.duration, action: plan.action })
}

/** Shorthand for an error from a failed request. */
export function toastError(e: unknown): void {
  if ((e as Error)?.name === 'AbortError') return
  toast({ title: t('err.generic', { message: errorText(e) }), kind: 'error' })
}
