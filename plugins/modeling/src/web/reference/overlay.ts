/**
 * A design sheet's cell laid over a picture of the model in the same orthographic view (modeling-plugin.md「编辑器 ·
 * 参考图」, `bb render --param overlay=reference`): the cell's paper knocked out, the figure see-through at the
 * opacity asked for, lined up as align.ts says — the target size, bottom edges and centres — on the camera the 3D
 * view used (centred on what it framed, at its pixels a metre: scene/framing.ts). `layReference` does it on a
 * rendered PNG (the agent's overlay); `drawReference` on a canvas laid over the editor's viewport, with the view's
 * rulers (the editor draws none of its own).
 */
import type { Box3, BuiltModel } from '@bowerbird/modeling-kernel/contract'
import { partStats } from '@bowerbird/modeling-kernel/analyze/parts'
import { FIGURE_TOLERANCE } from '../../shared/sheet-measure'
import type { Rect, SheetViewKey } from '../../shared/views'
import { frameOf, zoomedScale, type Orbit } from '../scene/framing'
import { rulerMarks } from '../scene/layout'
import { drawRuler, type Ctx2D } from '../scene/overlay'
import { encodePng } from '../scene/stage'
import { boxOnPicture, boxSpan, partsNamed, placeSheet, sheetCell, sheetOnPicture, type Target } from './align'
import type { Sheet } from './load'
import { pixelsOf } from './pixels'

export interface OverlayPlace {
  model: BuiltModel
  view: SheetViewKey
  /** The picture's size in pixels. */
  width: number
  height: number
  /** The part (or group) the 3D view framed alone, as its `only`. */
  only?: string
  /** The editor's zoom (null: the default framing). */
  orbit?: Orbit | null
  sheet: Sheet
  target: Target | null
  /** 0 (not seen) to 1. */
  opacity: number
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas

function canvasOf(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}

const cells = new WeakMap<object, Map<SheetViewKey, AnyCanvas>>()

/** The cell's pixels with the paper knocked out (transparent where within FIGURE_TOLERANCE of its corners' colour). */
function cutOut(sheet: Sheet, view: SheetViewKey, cell: Rect): AnyCanvas {
  let byView = cells.get(sheet.image)
  if (!byView) { byView = new Map(); cells.set(sheet.image, byView) }
  const known = byView.get(view)
  if (known) return known
  const pic = pixelsOf(sheet.image)
  const w = Math.max(1, Math.round(cell.w)), h = Math.max(1, Math.round(cell.h))
  const x0 = Math.round(cell.x), y0 = Math.round(cell.y)
  const out = new ImageData(w, h)
  const at = (x: number, y: number) => ((y0 + y) * pic.width + x0 + x) * 4
  const ix = Math.min(2, Math.floor((w - 1) / 4)), iy = Math.min(2, Math.floor((h - 1) / 4))
  const corners = [at(ix, iy), at(w - 1 - ix, iy), at(ix, h - 1 - iy), at(w - 1 - ix, h - 1 - iy)]
  const d = pic.rgba
  const diff = (p: number, q: number) => Math.max(Math.abs(d[p]! - d[q]!), Math.abs(d[p + 1]! - d[q + 1]!), Math.abs(d[p + 2]! - d[q + 2]!), Math.abs(d[p + 3]! - d[q + 3]!))
  let bg = corners[0]!, best = -1
  for (const c of corners) {
    const n = corners.filter(o => diff(c, o) <= FIGURE_TOLERANCE).length
    if (n > best) { best = n; bg = c }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = at(x, y), q = (y * w + x) * 4
      if (x0 + x >= pic.width || y0 + y >= pic.height) continue
      out.data[q] = d[p]!
      out.data[q + 1] = d[p + 1]!
      out.data[q + 2] = d[p + 2]!
      out.data[q + 3] = diff(p, bg) <= FIGURE_TOLERANCE ? 0 : d[p + 3]!
    }
  }
  const c = canvasOf(w, h)
  ;(c.getContext('2d') as Ctx2D).putImageData(out, 0, 0)
  byView.set(view, c)
  return c
}

/** The box the 3D view framed: the parts `only` names, else the model's. */
function framedBox(model: BuiltModel, only: string | undefined): Box3 {
  if (only === undefined) return model.bounds
  const names = partsNamed(model.nodes, only)
  const boxes = partStats(model).filter(p => names.has(p.path)).map(p => p.bounds)
  if (!boxes.length) return model.bounds
  return {
    min: [0, 1, 2].map(i => Math.min(...boxes.map(b => b.min[i]!))) as [number, number, number],
    max: [0, 1, 2].map(i => Math.max(...boxes.map(b => b.max[i]!))) as [number, number, number]
  }
}

/** Where the model's box lies on the picture and its pixels a metre, as the 3D view drew it. */
function modelPlace(o: Pick<OverlayPlace, 'model' | 'view' | 'width' | 'height' | 'only' | 'orbit'>): { rect: Rect; ppm: number; framed: ReturnType<typeof frameOf> } {
  const framed = frameOf(framedBox(o.model, o.only))
  const ppm = zoomedScale(framed, o.view, o.width, o.height, o.orbit ?? null)
  const c = framed.center
  return { rect: boxOnPicture(o.model.bounds, [c.x, c.y, c.z], o.view, o.width, o.height, ppm), ppm, framed }
}

/** Lay the cell over what `ctx` holds; false when it cannot be placed (no cell, no figure, nothing to scale by). */
function lay(ctx: Ctx2D, o: OverlayPlace, at: { rect: Rect; ppm: number }): boolean {
  const cell = sheetCell(o.sheet, o.view)
  if (!cell) return false
  const placed = placeSheet(o.view, cell.figure, o.target, boxSpan(o.view, o.model.bounds))
  if (!placed) return false
  const { x0, y0, kx, ky } = sheetOnPicture(placed, at.rect, at.ppm)
  const img = cutOut(o.sheet, o.view, cell.cell)
  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, o.opacity))
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(img, x0 + Math.round(cell.cell.x) * kx, y0 + Math.round(cell.cell.y) * ky, img.width * kx, img.height * ky)
  ctx.restore()
  return true
}

/** A rendered view (`png`) with the sheet's cell laid over it, as a new PNG. */
export async function layReference(png: Blob, o: OverlayPlace): Promise<Blob> {
  const bitmap = await createImageBitmap(png)
  try {
    const width = bitmap.width, height = bitmap.height
    const canvas = canvasOf(width, height)
    const ctx = canvas.getContext('2d') as Ctx2D
    ctx.drawImage(bitmap, 0, 0)
    lay(ctx, o, modelPlace({ ...o, width, height }))
    return await encodePng(canvas)
  } finally {
    bitmap.close()
  }
}

/** Clear the editor's overlay canvas. */
export function clearReference(canvas: HTMLCanvasElement): void {
  canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
}

/** Draw the editor's overlay: the cell, and the view's rulers when `ruler`. The canvas takes the picture's size. */
export function drawReference(canvas: HTMLCanvasElement, o: OverlayPlace & { ruler: boolean }): void {
  if (canvas.width !== o.width) canvas.width = o.width
  if (canvas.height !== o.height) canvas.height = o.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, o.width, o.height)
  const at = modelPlace(o)
  lay(ctx, o, at)
  if (o.ruler) drawRuler(ctx, rulerMarks(at.framed.bounds, o.view, o.width, o.height, at.ppm), { x: 0, y: 0, w: o.width, h: o.height })
}
