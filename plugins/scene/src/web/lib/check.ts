/**
 * The scene plugin's words for what its server part wrote down (ADR-061): the grid badge「2 个模型」in any shell
 * language, rebuilt from the badge's count. The server keeps writing it in the source language; a badge that is not
 * what this expects is shown as written.
 */
import type { T } from '../i18n'

/** 「2 个模型」in a language (any other badge unchanged). */
export function sceneBadgeText(badge: string, tr: T): string {
  const m = /^(\d+)\s*个模型$/.exec(badge.trim())
  if (!m) return badge
  const n = m[1]!
  return tr(n === '1' ? 'badge.sceneOne' : 'badge.scene', { n })
}
