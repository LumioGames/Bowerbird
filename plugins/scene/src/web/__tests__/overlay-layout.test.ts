/**
 * The notes at the top of the scene viewer's picture (the temporary-switch pill, the scene's problem): inside the
 * picture, left of the options panel, never under the view gizmo, and their buttons never cut (overlay-layout.ts).
 */
import { describe, expect, it } from 'vitest'
import { GIZMO_SIZE, OVERLAY_EDGE, PILL_TEXT_MIN, gizmoTop, topNotesBox } from '../viewer/overlay-layout'

interface Rect { x0: number; y0: number; x1: number; y1: number }
const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** The gizmo's box in a picture `width` wide with the panel `pw` wide (Viewer: `right: 8 + pw`). */
function gizmo(width: number, pw: number, split: boolean): Rect {
  const x1 = width - pw - OVERLAY_EDGE
  return { x0: x1 - GIZMO_SIZE, y0: gizmoTop(split), x1, y1: gizmoTop(split) + GIZMO_SIZE }
}

/** The notes' box with one row of the height of a pill (28 px). */
function notes(width: number, pw: number, split: boolean, need: number): Rect & { wrap: boolean } {
  const b = topNotesBox(width, pw, split, need)
  return { x0: b.left, y0: b.top, x1: width - b.right, y1: b.top + (b.wrap ? 64 : 28), wrap: b.wrap }
}

describe('topNotesBox', () => {
  // the pill's buttons in Chinese (回到场景默认 / 存为场景默认) are about 180 px; English ones about 270 px
  const needs = [180 + PILL_TEXT_MIN, 270 + PILL_TEXT_MIN]
  // the W2 layout's picture at the e2e viewport (1440: ~557 px), at 1100 wide (~217 px), wide screens, a tiny one
  const widths = [1600, 900, 557, 420, 300, 217, 120]

  it('keeps the notes inside the picture and off the gizmo, whatever the width, panel and split mode', () => {
    for (const width of widths) for (const pw of [0, 272]) for (const split of [false, true]) for (const need of needs) {
      if (width - pw < 2 * OVERLAY_EDGE + 1) continue
      const n = notes(width, pw, split, need)
      const at = `${width}/${pw}/${split}/${need}`
      expect(n.x0, at).toBeGreaterThanOrEqual(OVERLAY_EDGE)
      expect(n.x1, at).toBeLessThanOrEqual(width - pw - OVERLAY_EDGE)
      expect(overlaps(n, gizmo(width, pw, split)), at).toBe(false)
      // the buttons are whole: the box is as wide as they need, or they go on their own line
      expect(n.x1 - n.x0 >= need || n.wrap, at).toBe(true)
    }
  })

  it('beside the gizmo and centred over the picture when the pill fits there', () => {
    const b = topNotesBox(900, 0, false, 180 + PILL_TEXT_MIN)
    expect(b).toEqual({ top: 8, left: 88, right: 88, wrap: false })
    // the options panel open: the same, left of it
    expect(topNotesBox(1200, 272, false, 180 + PILL_TEXT_MIN)).toEqual({ top: 8, left: 88, right: 360, wrap: false })
    // the split views: under the channel chips, as the gizmo
    expect(topNotesBox(900, 0, true, 180 + PILL_TEXT_MIN).top).toBe(40)
  })

  it('the e2e viewport (a 557 px picture beside the outliner) keeps the pill beside the gizmo; a narrower one puts it under', () => {
    // 557 − 2 × 88 = 381: room for the Chinese and the English buttons with some text
    expect(topNotesBox(557, 0, false, 180 + PILL_TEXT_MIN)).toEqual({ top: 8, left: 88, right: 88, wrap: false })
    expect(topNotesBox(557, 0, false, 270 + PILL_TEXT_MIN)).toEqual({ top: 8, left: 88, right: 88, wrap: false })
    // 420 − 176 = 244 is too little: under the gizmo, across the width (404 px)
    expect(topNotesBox(420, 0, false, 180 + PILL_TEXT_MIN)).toEqual({ top: 8 + 72 + 8, left: 8, right: 8, wrap: false })
  })

  it('a picture too narrow for text and buttons on one line: the buttons go on a line of their own', () => {
    expect(topNotesBox(217, 0, false, 180 + PILL_TEXT_MIN)).toEqual({ top: 88, left: 8, right: 8, wrap: true })
  })
})
