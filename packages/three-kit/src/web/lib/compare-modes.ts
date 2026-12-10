/**
 * Which pairs a plugin compares and how (pages.md「对比页」, ADR-019): model · model side by side or wiped;
 * model · turnaround sheet with a grid side by side, wiped (default) or overlaid; model · image without a grid
 * side by side only. Other pairs are not ours (the shell shows two viewers). Which formats count as 3D is the
 * plugin's (`is3D`: a model, or for a plugin drawing more on the same stage, those too). Unavailable modes carry the
 * sentence the shell shows in a toast when clicked. Pure.
 */
import type { CompareModeSupport, ViewGrid } from '@bowerbird/schema'
import { t as pageT, type T } from '../i18n'

export const MODEL_FORMAT = 'model'
export const IMAGE_FORMAT = 'image'

/** Which formats a plugin's compare view shows in 3D. */
export type Is3D = (format: string) => boolean
export const isModelFormat: Is3D = format => format === MODEL_FORMAT

interface Side { format: string; views?: ViewGrid | null }

export function hasViewCells(views: ViewGrid | null | undefined): boolean {
  return !!views && views.cells.some(c => c !== null)
}

export type Pairing = 'models' | 'sheet' | 'picture' | null

export function pairing(left: Side, right: Side, is3D: Is3D = isModelFormat): Pairing {
  const lm = is3D(left.format), rm = is3D(right.format)
  if (lm && rm) return 'models'
  if (lm && right.format === IMAGE_FORMAT) return hasViewCells(right.views) ? 'sheet' : 'picture'
  if (rm && left.format === IMAGE_FORMAT) return hasViewCells(left.views) ? 'sheet' : 'picture'
  return null
}

/** Reasons are in the page language (the shell calls this outside React); `tr` overrides it in tests. */
export function compareModes(left: Side, right: Side, tr: T = pageT, is3D: Is3D = isModelFormat): CompareModeSupport[] | null {
  const WHY_MODEL = tr('whyModel'), WHY_NO_GRID = tr('whyNoGrid'), WHY_NO_DIFF = tr('whyNoDiff')
  switch (pairing(left, right, is3D)) {
    case 'models':
      return [
        { mode: 'side', available: true, default: true },
        { mode: 'wipe', available: true },
        { mode: 'overlay', available: false, reason: WHY_MODEL },
        { mode: 'diff', available: false, reason: WHY_MODEL }
      ]
    case 'sheet':
      return [
        { mode: 'side', available: true },
        { mode: 'wipe', available: true, default: true },
        { mode: 'overlay', available: true },
        { mode: 'diff', available: false, reason: WHY_NO_DIFF }
      ]
    case 'picture':
      return [
        { mode: 'side', available: true, default: true },
        { mode: 'wipe', available: false, reason: WHY_NO_GRID },
        { mode: 'overlay', available: false, reason: WHY_NO_GRID },
        { mode: 'diff', available: false, reason: WHY_NO_GRID }
      ]
    default:
      return null
  }
}
