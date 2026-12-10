/**
 * Painting the timeline's lanes on a canvas (ADR-117 §4): per row its band and hairline, then its keys as
 * `layoutKeys` lays them out — a diamond per key or close group, a hatched run that says「逐帧 N 个」for keys every
 * frame. Shots, clips and the playhead are DOM on top (they carry `data-shot`, `data-clip`). Only the rows in the
 * scrolled viewport are drawn; diamonds of a row go in one path. No DOM, so it can be timed without a browser.
 */
import { layoutKeys, type KeyView } from './time-view'

export interface LaneRow {
  /** Top of the row in the scrolled content, CSS px. */
  y: number
  h: number
  /** `group`: an object's own row (all its keys, plain bars, no labels); `keys`: a property; `clips`: drawn as DOM. */
  kind: 'group' | 'keys' | 'clips'
  times?: ArrayLike<number>
  /** The keys' colour. */
  color: string
  selected?: boolean
}

export interface LaneTheme {
  hairline: string
  /** An object's row. */
  band: string
  /** The selected object's rows. */
  selected: string
  /** Behind a run's label. */
  panel: string
  font: string
  /** A fill of thin vertical lines in `color` (a canvas pattern); absent: runs are drawn flat. */
  hatch?(color: string): CanvasPattern | string | null
}

export interface LaneFrame {
  view: KeyView
  /** The content's scroll offset and the visible height, CSS px. */
  top: number
  height: number
  dpr: number
}

/** The 2D context calls `drawLanes` makes (a real canvas context has them all). */
export type Ctx2D = Pick<CanvasRenderingContext2D,
  'setTransform' | 'clearRect' | 'fillRect' | 'strokeRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'fill' |
  'fillText' | 'measureText'> & {
  fillStyle: CanvasRenderingContext2D['fillStyle']
  strokeStyle: CanvasRenderingContext2D['strokeStyle']
  globalAlpha: number
  lineWidth: number
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
}

const KEY_R = 4.5
const CLUSTER_R = 5.5

function diamond(ctx: Ctx2D, x: number, y: number, r: number): void {
  ctx.moveTo(x, y - r)
  ctx.lineTo(x + r, y)
  ctx.lineTo(x, y + r)
  ctx.lineTo(x - r, y)
  ctx.closePath()
}

/**
 * Draw `rows` for `frame` (clears the canvas first). `runLabel(n, w)` is the text of a run of `n` keys `w` px wide
 * (empty: none). Returns how many marks it drew.
 */
export function drawLanes(ctx: Ctx2D, rows: readonly LaneRow[], frame: LaneFrame, theme: LaneTheme, runLabel: (n: number, w: number) => string): number {
  const { view, top, height, dpr } = frame
  const width = view.width
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  let marks = 0
  for (const row of rows) {
    if (row.y + row.h <= top || row.y >= top + height) continue
    const y0 = row.y - top
    const mid = y0 + row.h / 2
    if (row.selected || row.kind === 'group') {
      ctx.globalAlpha = 1
      ctx.fillStyle = row.selected ? theme.selected : theme.band
      ctx.fillRect(0, y0, width, row.h)
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = theme.hairline
    ctx.fillRect(0, y0 + row.h - 1, width, 1)
    if (row.kind === 'clips' || !row.times || row.times.length === 0) continue

    const laid = layoutKeys(row.times, view)
    marks += laid.length
    const group = row.kind === 'group'
    // runs first, diamonds over them
    const barH = group ? 8 : 10
    for (const m of laid) {
      if (m.kind !== 'run') continue
      const x = Math.max(-2, m.x - 1)
      const w = Math.min(width + 2, m.x + m.w! + 1) - x
      if (w <= 0) continue
      const by = mid - barH / 2
      ctx.fillStyle = row.color
      ctx.globalAlpha = group ? 0.28 : 0.14
      ctx.fillRect(x, by, w, barH)
      const pat = group ? null : theme.hatch?.(row.color)
      if (pat) {
        ctx.globalAlpha = 0.5
        ctx.fillStyle = pat
        ctx.fillRect(x, by, w, barH)
      }
      ctx.globalAlpha = 0.55
      ctx.strokeStyle = row.color
      ctx.lineWidth = 1
      ctx.strokeRect(x + 0.5, by + 0.5, Math.max(0, w - 1), barH - 1)
      if (group) continue
      const text = runLabel(m.count, w)
      if (!text) continue
      ctx.font = theme.font
      const tw = ctx.measureText(text).width
      if (tw + 10 > w) continue
      const cx = Math.min(Math.max(x + w / 2, tw / 2 + 6), width - tw / 2 - 6)
      ctx.globalAlpha = 0.92
      ctx.fillStyle = theme.panel
      ctx.fillRect(cx - tw / 2 - 4, by - 1, tw + 8, barH + 2)
      ctx.globalAlpha = 1
      ctx.fillStyle = row.color
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, cx, mid + 0.5)
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = row.color
    ctx.beginPath()
    let any = false
    for (const m of laid) {
      if (m.kind === 'run') continue
      if (m.x < -CLUSTER_R || m.x > width + CLUSTER_R) continue
      diamond(ctx, m.x, mid, m.kind === 'cluster' ? CLUSTER_R : group ? KEY_R - 0.5 : KEY_R)
      any = true
    }
    if (any) ctx.fill()
  }
  ctx.globalAlpha = 1
  return marks
}

/** Ticks of the ruler (CSS px of its own canvas): a line per tick, a label right of each labelled one. */
export function drawRuler(ctx: Ctx2D, ticks: ReadonlyArray<{ x: number; major: boolean; label?: string }>, width: number, height: number, dpr: number,
  theme: { tick: string; label: string; font: string }): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.globalAlpha = 1
  ctx.fillStyle = theme.tick
  for (const k of ticks) {
    const h = k.major ? 8 : 4
    ctx.fillRect(Math.round(k.x), height - h, 1, h)
  }
  ctx.font = theme.font
  ctx.fillStyle = theme.label
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  for (const k of ticks) if (k.label) ctx.fillText(k.label, Math.round(k.x) + 3, 3)
}
