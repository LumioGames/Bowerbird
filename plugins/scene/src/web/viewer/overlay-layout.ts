/**
 * Where the notes that float at the top of the scene viewer's picture go (the temporary-switch pill, the scene's
 * problem, a missing member), and how the pill is laid out: inside the picture, left of the options panel, clear of the
 * view gizmo's corner, never over more than a small part of the picture, and nothing in it cut — its text is whole on
 * one line, or wraps onto two lines with its buttons under it, or the pill is an icon whose tooltip is the text, with
 * the two buttons as icons, in a top corner. Pure, so the rule is tested without a layout engine.
 */

/** The view gizmo: `size-[72px]`, this far from the picture's top right (left of the options panel). */
export const GIZMO_SIZE = 72
export const OVERLAY_EDGE = 8
/** The gizmo's top: below the channel chips of the split views, else at the edge. */
export const gizmoTop = (split: boolean): number => (split ? 40 : OVERLAY_EDGE)

/**
 * How the pill is laid out:
 *  - `line`: its text and its two buttons on one line;
 *  - `wrap`: the text on its own line(s), the buttons under it — side by side, or each on its own line;
 *  - `icon`: an icon with the text as its tooltip, and the two buttons as icons.
 */
export type PillMode = 'line' | 'wrap' | 'icon'

/** What the notes need across, in CSS px, padding included. */
export interface NotesNeed {
  /** Everything on one line (the pill's whole text and its buttons; a problem's minimum). */
  line: number
  /** Wrapped, beside the gizmo: the text in at most two lines and the buttons side by side under it. */
  stack: number
}

export interface TopNotesBox {
  /** Offsets inside the picture, in CSS pixels. */
  top: number
  left: number
  right: number
  mode: PillMode
  /** The notes centred in the box, or at its start (the pill as an icon in the picture's corner). */
  align: 'center' | 'start'
}

/** The most of the picture the pill may cover, as a share of its area. */
export const PILL_MAX_SHARE = 0.2
/** The pill's height on one line (`min-h-7`); wrapped beside the gizmo it is no taller than the gizmo. */
export const PILL_LINE_H = 28

/**
 * The box the top notes are stacked in, for a picture `width` × `height` with the options panel `pw` wide at its right,
 * and how the pill is laid out in it. `others`: a note besides the pill (the scene's problem, a missing member). In this
 * order, the first that fits:
 *  1. beside the gizmo on one line — the same room kept on the left, so the notes stay centred over the picture;
 *  2. beside the gizmo, wrapped onto two lines (no lower than the gizmo itself takes);
 *     — either only while the pill covers at most {@link PILL_MAX_SHARE} of the picture;
 *  3. otherwise the pill is an icon: in the top left corner beside the gizmo, or under the gizmo when it is not
 *     wide enough for that; with other notes, under the gizmo across the width, centred (they wrap there).
 */
export function topNotesBox(width: number, height: number, pw: number, split: boolean, need: NotesNeed, others = false): TopNotesBox {
  const side = GIZMO_SIZE + 2 * OVERLAY_EDGE
  const top = gizmoTop(split)
  const beside = width - pw - 2 * side
  const small = (w: number, h: number) => w * h <= PILL_MAX_SHARE * Math.max(0, width - pw) * height
  const besideBox = { top, left: side, right: side + pw, align: 'center' as const }
  const under = top + GIZMO_SIZE + OVERLAY_EDGE
  if (beside >= need.line && small(need.line, PILL_LINE_H)) return { ...besideBox, mode: 'line' }
  if (beside >= need.stack && small(beside, GIZMO_SIZE)) return { ...besideBox, mode: 'wrap' }
  if (others) return { top: under, left: OVERLAY_EDGE, right: OVERLAY_EDGE + pw, mode: 'icon', align: 'center' }
  if (width - pw - side - OVERLAY_EDGE >= PILL_ICON_W) return { top, left: OVERLAY_EDGE, right: side + pw, mode: 'icon', align: 'start' }
  return { top: under, left: OVERLAY_EDGE, right: OVERLAY_EDGE + pw, mode: 'icon', align: 'start' }
}

/** The pill's padding: `pl-3 pr-1` on one line, `px-2` wrapped; and the gap between its parts (`gap-1`). */
export const PILL_LINE_PAD = 12 + 4
export const PILL_WRAP_PAD = 2 * 8
export const PILL_GAP = 4
/** A little room so a measured width that rounds the other way still fits. */
export const PILL_SLACK = 4
/** Wrapped, the text still gets this much of a line. */
export const PILL_TEXT_MIN = 48
/** The problem alert wraps its text; it needs its icon, a little text and the close button. */
export const PROBLEM_MIN = 160
/** The pill as an icon: three 24 px icons, their gaps and the padding. */
export const PILL_ICON_W = 3 * 24 + 2 * PILL_GAP + PILL_WRAP_PAD

/**
 * What the temporary-switch pill needs, from its text's width on one line and its buttons' widths (each whole).
 * Unknown widths (0) count as nothing.
 */
export function pillNeed(text: number, buttons: readonly number[]): NotesNeed {
  const sum = buttons.reduce((s, b) => s + b, 0) + PILL_GAP * Math.max(0, buttons.length - 1)
  return {
    line: PILL_LINE_PAD + text + PILL_GAP + sum + PILL_SLACK,
    stack: PILL_WRAP_PAD + Math.max(Math.ceil(text / 2) + 2 * PILL_TEXT_MIN / 3, sum) + PILL_SLACK
  }
}

/** The notes' need: the pill's (when there is one) and the problem alert's (when there is one), whichever is more. */
export function notesNeed(pill: NotesNeed | null, problem: boolean): NotesNeed {
  const p = problem ? PROBLEM_MIN : 0
  if (!pill) return { line: p, stack: p }
  return { line: Math.max(pill.line, p), stack: Math.max(pill.stack, p) }
}
