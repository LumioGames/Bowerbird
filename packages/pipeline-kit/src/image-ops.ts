/**
 * Sharp-based image operations for game asset generation pipelines:
 * 1. `compositeMaskedEdit`: mitigates GPT-Image 2.6 mask-bleed by compositing ONLY the feathered masked region
 *    from the edited result onto the original image so unmasked pixels stay bit-exact.
 * 2. `cropTurnaroundViews`: slices a turnaround sheet (`.bmeta.views` or default 2×2) into individual view PNGs
 *    for Tripo3D `multiview_to_model`.
 */
import sharp from 'sharp'
import type { ViewGrid, ViewName } from '@bowerbird/schema'

export async function normalizeImagePng(image: Uint8Array): Promise<Uint8Array> {
  return sharp(image, { limitInputPixels: 32_000_000 }).autoOrient().png().toBuffer()
}

/** The browser paints against the oriented first input. Validate its layer before submitting the edit. */
export async function validateEditLayer(original: Uint8Array | string, layer: Uint8Array) {
  const [base, mask] = await Promise.all([sharp(original).metadata(), sharp(layer).metadata()])
  const { width, height } = base.autoOrient
  if (mask.format !== 'png' || !mask.hasAlpha || mask.width !== width || mask.height !== height) {
    throw new Error('编辑图层必须是与原图同尺寸的透明 PNG')
  }
  return { width, height }
}

/**
 * Composite the edited image back onto the original using `maskPng` (where opaque / non-zero alpha marks the
 * editable region). Pixels outside the mask remain identical to `original`.
 */
export async function compositeMaskedEdit(
  original: Uint8Array,
  edited: Uint8Array,
  maskPng: Uint8Array,
  opts: { featherPx?: number; invertMaskAlpha?: boolean } = {}
): Promise<Uint8Array> {
  const { width, height } = await validateEditLayer(original, maskPng)
  const origRaw = await sharp(original).autoOrient().toColourspace('srgb').ensureAlpha().raw().toBuffer()
  const editRaw = await sharp(edited).autoOrient().resize(width, height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer()
  const mask = sharp(maskPng)
  const alpha = mask.extractChannel('alpha')
  const raw = await alpha.clone().raw().toBuffer()
  const feather = opts.featherPx ?? 4
  const soft = feather > 0 ? await alpha.blur(Math.max(0.3, feather / 2)).raw().toBuffer() : raw
  const out = Buffer.from(origRaw)
  for (let i = 0; i < raw.length; i++) {
    // Feather inward only. A Gaussian on its own would also change neighbours outside the selection.
    const weight = (opts.invertMaskAlpha ? 255 - Math.max(raw[i]!, soft[i]!) : Math.min(raw[i]!, soft[i]!)) / 255
    if (!weight) continue
    for (let channel = 0; channel < 4; channel++) {
      const j = 4 * i + channel
      out[j] = Math.round(origRaw[j]! + weight * (editRaw[j]! - origRaw[j]!))
    }
  }

  return new Uint8Array(await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer())
}

export interface CroppedView {
  view: ViewName
  bytes: Uint8Array
  width: number
  height: number
}

/** Create a solid RGBA PNG buffer of given dimensions (useful for masks, placeholders, and tests). */
export async function createSolidPng(width: number, height: number, color: { r: number; g: number; b: number; alpha?: number }): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: color.r, g: color.g, b: color.b, alpha: color.alpha ?? 1 } }
  }).png().toBuffer()
}

const DEFAULT_2X2: ViewGrid = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }

/** Slice a turnaround sheet into individual PNGs per view (default 2×2 front/side/back/top, optional inner margin trim). */
export async function cropTurnaroundViews(
  sheet: Uint8Array,
  grid: ViewGrid | null | undefined = DEFAULT_2X2,
  opts: { insetRatio?: number } = {}
): Promise<CroppedView[]> {
  const g = grid ?? DEFAULT_2X2
  const meta = await sharp(sheet).metadata()
  const W = meta.width
  const H = meta.height
  if (!W || !H) throw new Error('无法读取四视图尺寸')

  const cellW = Math.floor(W / g.cols)
  const cellH = Math.floor(H / g.rows)
  const insetX = Math.floor(cellW * (opts.insetRatio ?? 0.02))
  const insetY = Math.floor(cellH * (opts.insetRatio ?? 0.02))
  const out: CroppedView[] = []

  for (let idx = 0; idx < g.cells.length; idx++) {
    const view = g.cells[idx]
    if (!view) continue
    const row = Math.floor(idx / g.cols)
    const col = idx % g.cols
    const left = Math.min(W - 1, col * cellW + insetX)
    const top = Math.min(H - 1, row * cellH + insetY)
    const width = Math.max(1, Math.min(W - left, cellW - insetX * 2))
    const height = Math.max(1, Math.min(H - top, cellH - insetY * 2))
    const buf = await sharp(sheet).extract({ left, top, width, height }).png().toBuffer()
    out.push({ view, bytes: new Uint8Array(buf), width, height })
  }
  return out
}
