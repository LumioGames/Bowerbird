/**
 * What fits where in the scene viewer's narrow places (scene-plugin.md「查看器：层级、检查器、时间轴」): text is never cut
 * in the middle of a word — a part that does not fit is left out whole, the less important first, and what was left out
 * stays in the tooltip. Pure, so the order is tested without a layout engine; the widths come from `textWidth`
 * (the browser's own text measure) or from the element's layout.
 */

/* ───────────── text width ───────────── */

let measurer: { measureText(text: string): { width: number }; font: string } | null | undefined

/** The 2D context text is measured with: an OffscreenCanvas's (browsers); none in jsdom. */
function context() {
  if (measurer === undefined) {
    try {
      const Off = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => { getContext(kind: '2d'): unknown } }).OffscreenCanvas
      measurer = Off ? (new Off(1, 1).getContext('2d') as typeof measurer) ?? null : null
    } catch { measurer = null }
  }
  return measurer
}

/**
 * A guess at a line's width without a text measure (jsdom): a CJK or full-width character is as wide as the font size,
 * a digit or Latin letter a bit over half of it, a space or narrow punctuation a third. A little wide rather than narrow.
 */
export function estimateWidth(text: string, px: number): number {
  let w = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    if (c >= 0x2e80 || (c >= 0x1100 && c <= 0x11ff) || (c >= 0xff00 && c <= 0xffef)) w += px
    else if (ch === ' ' || ch === '.' || ch === ',' || ch === ':' || ch === '·' || ch === '|' || ch === 'i' || ch === 'l') w += px * 0.34
    else w += px * 0.62
  }
  return Math.ceil(w)
}

const widths = new Map<string, number>()

/** `text` in `font` (a CSS font: `600 11px system-ui`), in CSS px; the font size in it is the fallback guess's size. */
export function textWidth(text: string, font: string): number {
  if (!text) return 0
  const key = `${font}\u0000${text}`
  const known = widths.get(key)
  if (known !== undefined) return known
  const ctx = context()
  let w: number
  if (ctx) {
    ctx.font = font
    w = Math.ceil(ctx.measureText(text).width)
  } else w = estimateWidth(text, Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12))
  if (widths.size > 2000) widths.clear()
  widths.set(key, w)
  return w
}

/* ───────────── leaving parts out ───────────── */

/**
 * Which parts to show in `avail` px: all of them when they fit, else leave them out in `order` (the least important
 * first) until the rest fits. A part not in `order` is always shown. Returns the ids shown.
 */
export function dropToFit(avail: number, parts: ReadonlyArray<{ id: string; width: number }>, order: readonly string[]): Set<string> {
  const shown = new Set(parts.map(p => p.id))
  let used = parts.reduce((s, p) => s + p.width, 0)
  for (const id of order) {
    if (used <= avail) break
    const p = parts.find(x => x.id === id)
    if (!p || !shown.has(id)) continue
    shown.delete(id)
    used -= p.width
  }
  return shown
}

/* ───────────── a shot's block in「镜头切换」 ───────────── */

/** The block's padding (px-2 each side), its camera icon, and the gap between its parts (gap-1.5). */
export const SHOT_PAD = 16
export const SHOT_ICON = 12
export const SHOT_GAP = 6

export interface ShotParts { name: boolean; camera: boolean; duration: boolean }

/**
 * What a shot's block shows in `blockWidth` px: its name, its camera, its length — when narrow the length goes first,
 * then the camera; the name last (then only the colour and the icon, or the colour alone). Widths of the three texts.
 */
export function shotBlockParts(blockWidth: number, w: { name: number; camera: number; duration: number }): ShotParts {
  const avail = blockWidth - SHOT_PAD - SHOT_ICON
  // each part costs its width and the gap before it; the length also the gap of the spacer before it
  const shown = dropToFit(avail, [
    { id: 'name', width: SHOT_GAP + w.name },
    { id: 'camera', width: SHOT_GAP + w.camera },
    { id: 'duration', width: 2 * SHOT_GAP + w.duration }
  ], ['duration', 'camera', 'name'])
  return { name: shown.has('name'), camera: shown.has('camera'), duration: shown.has('duration') }
}

/**
 * An action block (walk · 循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关): its name always, then as many of its detail
 * parts as fit, from the first; a part is whole or not there. Returns how many detail parts are shown.
 */
export function clipDetailCount(blockWidth: number, name: number, details: readonly number[], sep: number): number {
  let used = SHOT_PAD + SHOT_ICON + SHOT_GAP + name
  let n = 0
  for (const d of details) {
    const cost = (n === 0 ? SHOT_GAP : sep) + d
    if (used + cost > blockWidth) break
    used += cost
    n++
  }
  return n
}

/* ───────────── the track headers ───────────── */

/** The track headers' column: this wide, or half a timeline narrower than twice that, but never under `HEADER_MIN`. */
export const HEADER_W = 240
export const HEADER_MIN = 132

/** The track headers' width in a timeline `width` px wide (0: not measured yet). */
export function headerWidth(width: number): number {
  if (!(width > 0) || width >= 2 * HEADER_W) return HEADER_W
  return Math.max(HEADER_MIN, Math.min(HEADER_W, Math.round(width / 2)))
}

/**
 * A row header's label, whole: all of it when it fits in `room`, else without its leading parts, one at a time
 * (「Look · Resolution · Height」→「Resolution · Height」→「Height」), each left whole; the last part stays even when it
 * does not fit. The full label is the row's tooltip.
 */
export function rowLabel(label: string, room: number, measure: (s: string) => number, sep = ' · '): string {
  let out = label
  for (;;) {
    if (measure(out) <= room) return out
    const at = out.indexOf(sep)
    if (at <= 0) return out
    out = out.slice(at + sep.length)
  }
}

/* ───────────── the play bar ───────────── */

/**
 * What the play bar leaves out when it is narrow, first to last. The time, the frame number and the current shot's
 * name are never left out (nor the play controls and the fold button).
 */
export const PLAY_BAR_DROP = ['fps', 'shotCamera', 'zoomSlider', 'total', 'zoomButtons'] as const
export type PlayBarPart = (typeof PLAY_BAR_DROP)[number]

/** The parts shown with the first `level` of `PLAY_BAR_DROP` left out. */
export function playBarShown(level: number): Set<PlayBarPart> {
  return new Set(PLAY_BAR_DROP.slice(Math.max(0, level)))
}

/* ───────────── the timeline's height ───────────── */

/** The picture keeps at least this much when the timeline takes its default height. */
export const PICTURE_MIN = 160

/**
 * The timeline's height when nobody has dragged it (scene-plugin.md「查看器」时间轴): as tall as its rows need, up to
 * half the viewer — or more, as long as the picture only gives up the black bars around the scene's frame: the frame
 * keeps the size it has at the picture's full width. Never less than `min`.
 *  - `content`: the timeline's own height with every row shown;
 *  - `column`: the height of the picture and the timeline together, and `width`, the picture's width (0: not known);
 *  - `aspect`: the scene's frame (`defaults.size`, width over height) when the picture shows it; null: it fills.
 */
export function defaultTimelineHeight(content: number, column: number, width: number, aspect: number | null, min: number): number {
  if (!(column > 0)) return Math.max(min, Math.min(content, 360))
  let cap = column / 2
  if (aspect && aspect > 0 && width > 0) cap = Math.max(cap, column - width / aspect)
  cap = Math.min(cap, column - PICTURE_MIN)
  return Math.round(Math.max(min, Math.min(content, cap)))
}
