/**
 * Where the notes that float at the top of the scene viewer's picture go (the temporary-switch pill, the scene's
 * problem, a missing member): inside the picture, left of the options panel, clear of the view gizmo's corner. Pure,
 * so the rule is tested without a layout engine.
 */

/** The view gizmo: `size-[72px]`, this far from the picture's top right (left of the options panel). */
export const GIZMO_SIZE = 72
export const OVERLAY_EDGE = 8
/** The gizmo's top: below the channel chips of the split views, else at the edge. */
export const gizmoTop = (split: boolean): number => (split ? 40 : OVERLAY_EDGE)

export interface TopNotesBox {
  /** Offsets inside the picture, in CSS pixels. */
  top: number
  left: number
  right: number
  /** Even across the whole width a note's buttons do not fit next to its text: they go on a line of their own. */
  wrap: boolean
}

/**
 * The box the top notes are stacked and centred in, for a picture `width` wide with the options panel `pw` wide at its
 * right. `need`: the narrowest a note can be with its buttons whole (and some of its text). Beside the gizmo when that
 * fits there — the same room kept on the left, so the notes stay centred over the picture — else under the gizmo,
 * across the width; `wrap` when even that is narrower than `need`.
 */
export function topNotesBox(width: number, pw: number, split: boolean, need: number): TopNotesBox {
  const side = GIZMO_SIZE + 2 * OVERLAY_EDGE
  const top = gizmoTop(split)
  if (width - pw - 2 * side >= need) return { top, left: side, right: side + pw, wrap: false }
  return { top: top + GIZMO_SIZE + OVERLAY_EDGE, left: OVERLAY_EDGE, right: OVERLAY_EDGE + pw, wrap: width - pw - 2 * OVERLAY_EDGE < need }
}

/** What a pill needs besides its buttons: its padding, the gaps, and room for a few characters of its text. */
export const PILL_TEXT_MIN = 64 + 12 + 4 + 8
/** The problem alert wraps its text; it needs its icon, a little text and the close button. */
export const PROBLEM_MIN = 160
