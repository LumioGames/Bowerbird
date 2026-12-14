/**
 * What is drawn over a rendered picture on a 2D canvas (V1): an orthographic view's rulers and overall size lines
 * (numbers in metres), a cross on a pixel, a cell's title. Light text and lines with a dark edge, readable on any
 * background a look draws.
 */
import type { Cell, RulerMarks } from './layout'
import { sizeLabel } from './layout'

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const INK = '#ffffff'
const EDGE = 'rgba(0, 0, 0, 0.78)'
const DIM = '#ffd34d'
const CROSS = '#ff2d55'
const PLATE = 'rgba(20, 21, 24, 0.85)'
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif'

/** The font size for a picture (or a cell) of this size: a fortieth of its short side, 10 to 22 px. */
export function fontPx(w: number, h: number): number {
  return Math.round(Math.min(22, Math.max(10, Math.min(w, h) / 40)))
}

function text(ctx: Ctx2D, s: string, x: number, y: number, align: CanvasTextAlign, base: CanvasTextBaseline, color = INK): void {
  ctx.textAlign = align
  ctx.textBaseline = base
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3
  ctx.strokeStyle = EDGE
  ctx.strokeText(s, x, y)
  ctx.fillStyle = color
  ctx.fillText(s, x, y)
}

/**
 * A size on its dimension line: on a dark plate that hides the line (and anything under it) behind the numbers,
 * turned upright for a vertical line, and moved back inside `cell` when the line runs near its edge.
 */
function plateText(ctx: Ctx2D, s: string, x: number, y: number, upright: boolean, f: number, cell: Cell): void {
  const pad = Math.max(2, Math.round(f * 0.25))
  const tw = ctx.measureText(s).width
  const along = tw / 2 + pad, across = f / 2 + pad
  const hx = upright ? across : along, hy = upright ? along : across
  const cx = Math.min(Math.max(x, cell.x + hx), cell.x + cell.w - hx)
  const cy = Math.min(Math.max(y, cell.y + hy), cell.y + cell.h - hy)
  ctx.save()
  ctx.translate(cx, cy)
  if (upright) ctx.rotate(-Math.PI / 2)
  ctx.fillStyle = PLATE
  ctx.fillRect(-along, -across, along * 2, across * 2)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = DIM
  ctx.fillText(s, 0, 0)
  ctx.restore()
}

function segment(ctx: Ctx2D, x0: number, y0: number, x1: number, y1: number, color: string, width = 1): void {
  for (const [c, wd] of [[EDGE, width + 2], [color, width]] as const) {
    ctx.strokeStyle = c
    ctx.lineWidth = wd
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
  }
}

/**
 * Rulers along the bottom and left edges of `cell` (marks from `rulerMarks` for a picture of the cell's size), the
 * model axis and unit at their ends, and the overall size lines below and right of the framed box, each with its size
 * on it.
 */
export function drawRuler(ctx: Ctx2D, marks: RulerMarks, cell: Cell): void {
  const { x: ox, y: oy, w, h } = cell
  const f = fontPx(w, h)
  const major = Math.max(6, Math.round(f * 0.6)), minor = Math.max(3, Math.round(major / 2))
  ctx.save()
  ctx.beginPath()
  ctx.rect(ox, oy, w, h)
  ctx.clip()
  const crisp = (v: number) => Math.round(v) + 0.5
  const d = marks.dims
  /* the width's numbers sit on its line, which may run over the bottom labels: those under them are left out */
  ctx.font = `600 ${f}px ${MONO}`
  const sizeAt = ox + (d.x0 + d.x1) / 2, sizeHalf = ctx.measureText(sizeLabel(d.width)).width / 2 + Math.max(2, Math.round(f * 0.25))
  /* bottom edge */
  ctx.font = `${f}px ${MONO}`
  const corner = f * 3
  for (const m of marks.x) {
    const x = crisp(ox + m.px)
    if (x < ox + 1 || x > ox + w - 1) continue
    segment(ctx, x, oy + h, x, oy + h - (m.label !== null ? major : minor), INK)
    if (m.label === null || x <= ox + corner || x >= ox + w - corner) continue
    if (Math.abs(x - sizeAt) < sizeHalf + ctx.measureText(m.label).width / 2 + 4) continue
    text(ctx, m.label, x, oy + h - major - 2, 'center', 'bottom')
  }
  text(ctx, `${marks.axisX} / m`, ox + w - 4, oy + h - major - 2, 'right', 'bottom')
  /* left edge */
  for (const m of marks.y) {
    const y = crisp(oy + m.px)
    if (y < oy + 1 || y > oy + h - 1) continue
    segment(ctx, ox, y, ox + (m.label !== null ? major : minor), y, INK)
    if (m.label !== null && y > oy + corner && y < oy + h - corner) text(ctx, m.label, ox + major + 3, y, 'left', 'middle')
  }
  text(ctx, `${marks.axisY} / m`, ox + major + 3, oy + 4, 'left', 'top')
  /* overall size: below the box (width) and right of it (height) */
  const gap = Math.max(8, Math.round(Math.min(w, h) * 0.03))
  const tick = Math.round(gap * 0.6)
  ctx.font = `600 ${f}px ${MONO}`
  const yb = crisp(oy + d.y1 + gap), xr = crisp(ox + d.x1 + gap)
  segment(ctx, ox + d.x0, yb, ox + d.x1, yb, DIM, 1.5)
  segment(ctx, crisp(ox + d.x0), yb - tick, crisp(ox + d.x0), yb + tick, DIM, 1.5)
  segment(ctx, crisp(ox + d.x1), yb - tick, crisp(ox + d.x1), yb + tick, DIM, 1.5)
  plateText(ctx, sizeLabel(d.width), ox + (d.x0 + d.x1) / 2, yb, false, f, cell)
  segment(ctx, xr, oy + d.y0, xr, oy + d.y1, DIM, 1.5)
  segment(ctx, xr - tick, crisp(oy + d.y0), xr + tick, crisp(oy + d.y0), DIM, 1.5)
  segment(ctx, xr - tick, crisp(oy + d.y1), xr + tick, crisp(oy + d.y1), DIM, 1.5)
  plateText(ctx, sizeLabel(d.height), xr, oy + (d.y0 + d.y1) / 2, true, f, cell)
  ctx.restore()
}

/** A cross on pixel (x, y) of a `w × h` picture: four arms around a small gap, so the pixel itself stays visible. */
export function drawCross(ctx: Ctx2D, x: number, y: number, w: number, h: number): void {
  const arm = Math.max(10, Math.round(Math.min(w, h) * 0.03)), gap = 3
  const cx = Math.round(x) + 0.5, cy = Math.round(y) + 0.5
  ctx.save()
  ctx.lineCap = 'butt'
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    segment(ctx, cx + dx * gap, cy + dy * gap, cx + dx * (gap + arm), cy + dy * (gap + arm), CROSS, 2)
  }
  ctx.restore()
}

/** A cell's title in its top-right corner (the top-left one is the ruler's), on a dark plate. */
export function drawTitle(ctx: Ctx2D, title: string, cell: Cell): void {
  const f = fontPx(cell.w, cell.h)
  ctx.save()
  ctx.font = `600 ${f}px ${SANS}`
  const pad = Math.round(f * 0.4)
  const tw = ctx.measureText(title).width
  const x = cell.x + cell.w - pad - (tw + pad * 2), y = cell.y + pad
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
  ctx.fillRect(x, y, tw + pad * 2, f + pad * 2)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = INK
  ctx.fillText(title, x + pad, y + pad)
  ctx.restore()
}

/** Thin lines between the sheet's cells. */
export function drawGrid(ctx: Ctx2D, cells: readonly Cell[]): void {
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'
  ctx.lineWidth = 1
  for (const c of cells) ctx.strokeRect(c.x + 0.5, c.y + 0.5, c.w - 1, c.h - 1)
  ctx.restore()
}
