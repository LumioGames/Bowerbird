/**
 * The notes at the top of the scene viewer's picture (the temporary-switch pill, the scene's problem): inside the
 * picture, left of the options panel, never under the view gizmo, and nothing in the pill cut — one line when it all
 * fits, else wrapped with every line fitting, else an icon (overlay-layout.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  GIZMO_SIZE, OVERLAY_EDGE, PILL_GAP, PILL_ICON_W, PILL_LINE_PAD, PILL_WRAP_PAD, PROBLEM_MIN, gizmoTop, notesNeed, pillNeed, topNotesBox
} from '../viewer/overlay-layout'

interface Rect { x0: number; y0: number; x1: number; y1: number }
const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** The gizmo's box in a picture `width` wide with the panel `pw` wide (Viewer: `right: 8 + pw`). */
function gizmo(width: number, pw: number, split: boolean): Rect {
  const x1 = width - pw - OVERLAY_EDGE
  return { x0: x1 - GIZMO_SIZE, y0: gizmoTop(split), x1, y1: gizmoTop(split) + GIZMO_SIZE }
}

/** Lay `items` out as `flex-wrap` does, in lines at most `avail` wide: the lines' widths (an item wider than a line gets one alone). */
function flexLines(items: readonly number[], avail: number, gap: number): number[] {
  const lines: number[] = []
  for (const w of items) {
    const last = lines.length - 1
    if (last >= 0 && lines[last]! + gap + w <= avail) lines[last] = lines[last]! + gap + w
    else lines.push(w)
  }
  return lines
}

/**
 * The pill laid out in its box as the viewer draws it: the lines it takes and whether each fits. One line: text and
 * buttons side by side. Wrapped: the text (16 px a line) over the buttons (24 px a line, `flex-wrap`). Icon: 28 px.
 */
function pill(width: number, pw: number, split: boolean, text: number, buttons: number[]) {
  const box = topNotesBox(width, pw, split, notesNeed(pillNeed(text, buttons), false))
  const boxW = width - box.left - box.right
  if (box.mode === 'line') {
    const w = PILL_LINE_PAD + text + PILL_GAP + buttons.reduce((s, b) => s + b, 0) + PILL_GAP * (buttons.length - 1)
    return { box, boxW, fits: w <= boxW, height: 28, buttonLines: [w] }
  }
  if (box.mode === 'wrap') {
    const avail = boxW - PILL_WRAP_PAD
    const buttonLines = flexLines(buttons, avail, PILL_GAP)
    const textLines = Math.ceil(text / avail)
    return { box, boxW, fits: buttonLines.every(l => l <= avail), height: 8 + textLines * 16 + PILL_GAP + buttonLines.length * 24, buttonLines, textLines }
  }
  return { box, boxW, fits: PILL_ICON_W <= boxW, height: 28, buttonLines: [] }
}

// the pill's text and buttons as the browser measures them at 12 px: Chinese and English
const ZH = { text: 204, buttons: [88, 88] }
const EN = { text: 300, buttons: [150, 152] }

describe('topNotesBox and the pill in it', () => {
  // the W2 picture at 1440 with the info column open (556), at 1100 (217), wide screens, very narrow ones
  const widths = [1600, 935, 900, 556, 420, 300, 217, 180, 120, 96]

  it('keeps the notes inside the picture and off the gizmo, and every line of the pill fits, whatever the width, panel, split and language', () => {
    for (const width of widths) for (const pw of [0, 272]) for (const split of [false, true]) for (const lang of [ZH, EN]) {
      if (width - pw < 2 * OVERLAY_EDGE + PILL_ICON_W) continue
      const p = pill(width, pw, split, lang.text, lang.buttons)
      const at = `${width}/${pw}/${split}/${lang.text}: ${p.box.mode}`
      const r: Rect = { x0: p.box.left, y0: p.box.top, x1: width - p.box.right, y1: p.box.top + p.height }
      expect(r.x0, at).toBeGreaterThanOrEqual(OVERLAY_EDGE)
      expect(r.x1, at).toBeLessThanOrEqual(width - pw - OVERLAY_EDGE)
      expect(overlaps(r, gizmo(width, pw, split)), at).toBe(false)
      // nothing cut: every line is no wider than the box, in each mode
      expect(p.fits, at).toBe(true)
      // an icon only where not even the widest button fits on a line of its own
      if (p.box.mode === 'icon') expect(p.boxW, at).toBeLessThan(pillNeed(lang.text, lang.buttons).narrow)
    }
  })

  it('wrapped beside the gizmo: the buttons side by side and the text in two lines, no lower than the gizmo', () => {
    // 556 − 2 × 88 = 380 wide: too narrow for the Chinese text and buttons on one line (≈ 404), enough wrapped
    const zh = pill(556, 0, false, ZH.text, ZH.buttons)
    expect(zh.box).toEqual({ top: 8, left: 88, right: 88, mode: 'wrap' })
    expect(zh.buttonLines).toEqual([88 + PILL_GAP + 88])
    expect(zh.textLines).toBe(1)
    expect(zh.height).toBeLessThanOrEqual(GIZMO_SIZE)
    const en = pill(556, 0, false, EN.text, EN.buttons)
    expect(en.box.mode).toBe('wrap')
    expect(en.buttonLines).toHaveLength(1)
    expect(en.height).toBeLessThanOrEqual(GIZMO_SIZE)
  })

  it('on one line beside the gizmo when it all fits there, centred over the picture', () => {
    expect(topNotesBox(900, 0, false, pillNeed(ZH.text, ZH.buttons))).toEqual({ top: 8, left: 88, right: 88, mode: 'line' })
    // the options panel open: the same, left of it
    expect(topNotesBox(1200, 272, false, pillNeed(ZH.text, ZH.buttons))).toEqual({ top: 8, left: 88, right: 360, mode: 'line' })
    // the split views: under the channel chips, as the gizmo
    expect(topNotesBox(900, 0, true, pillNeed(ZH.text, ZH.buttons)).top).toBe(40)
  })

  it('a narrow picture (a 1100 px window: 217 px): under the gizmo, wrapped, the buttons each on a line when they must', () => {
    const zh = pill(217, 0, false, ZH.text, ZH.buttons)
    expect(zh.box).toEqual({ top: 88, left: 8, right: 8, mode: 'wrap' })
    expect(zh.buttonLines).toEqual([88 + PILL_GAP + 88])
    // English: 152 + 4 + 150 is more than the 185 px a line has — one button a line, both whole
    const en = pill(217, 0, false, EN.text, EN.buttons)
    expect(en.box.mode).toBe('wrap')
    expect(en.buttonLines).toEqual([150, 152])
    expect(en.fits).toBe(true)
  })

  it('narrower than the widest button: an icon (its tooltip the text, the two buttons as icons)', () => {
    expect(pill(160, 0, false, EN.text, EN.buttons).box.mode).toBe('icon')
    expect(pill(160, 0, false, ZH.text, ZH.buttons).box.mode).toBe('wrap')
    expect(pill(110, 0, false, ZH.text, ZH.buttons).box.mode).toBe('icon')
  })

  it('a problem alone needs its own minimum; with the pill, whichever needs more', () => {
    expect(notesNeed(null, true)).toEqual({ line: PROBLEM_MIN, stack: PROBLEM_MIN, narrow: PROBLEM_MIN })
    const both = notesNeed(pillNeed(ZH.text, ZH.buttons), true)
    expect(both.line).toBe(pillNeed(ZH.text, ZH.buttons).line)
    expect(both.narrow).toBe(PROBLEM_MIN)
  })
})
