/**
 * Sharp-based image operations for game asset generation pipelines:
 * 1. `compositeMaskedEdit`: mitigates GPT-Image 2.6 mask-bleed by compositing ONLY the feathered masked region
 *    from the edited result onto the original image so unmasked pixels stay bit-exact.
 *    With `outside` it also keeps a ring around the selection, for models that redraw a little past a hard mask
 *    (Nano Banana 3, ADR-110).
 * 2. `alphaMaskToBinaryMask`: the canvas's alpha cut-out mask as the black-and-white mask some APIs want;
 *    `countTransparentPixels`: whether a picture is fully opaque, for APIs that refuse a base picture that is not.
 * 3. `cropTurnaroundViews`: slices a turnaround sheet (`.bmeta.views` or default 2×2) into individual view PNGs
 *    for Tripo3D `multiview_to_model`.
 */
import sharp from 'sharp'
import type { ViewGrid, ViewName } from '@bowerbird/schema'
import { GenerationError } from './openai-images.js'

export async function normalizeImagePng(image: Uint8Array): Promise<Uint8Array> {
  return sharp(image, { limitInputPixels: 32_000_000 }).autoOrient().png().toBuffer()
}

/** The browser paints against the oriented first input. Validate its layer before submitting the edit. */
export async function validateEditLayer(original: Uint8Array | string, layer: Uint8Array) {
  const [base, mask] = await Promise.all([sharp(original).metadata(), sharp(layer).metadata()])
  const { width, height } = base.autoOrient
  if (mask.format !== 'png' || !mask.hasAlpha || mask.width !== width || mask.height !== height) {
    throw new GenerationError('编辑图层必须是与原图同尺寸的透明 PNG', 'Use a transparent PNG the same size as the original image for the edit layer.')
  }
  return { width, height }
}

/**
 * Turn an alpha cut-out mask (the canvas / OpenAI convention: alpha 0 where the picture is to be redrawn) into a
 * black-and-white PNG of the same size: white where it is to be redrawn, black where it is kept. `selected` counts
 * the white pixels, so a caller can refuse a mask nothing was painted on.
 */
export async function alphaMaskToBinaryMask(maskPng: Uint8Array): Promise<{ png: Uint8Array; width: number; height: number; selected: number }> {
  const { data, info } = await sharp(maskPng).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true })
  const out = Buffer.alloc(data.length)
  let selected = 0
  for (let i = 0; i < data.length; i++) {
    if (data[i]! < 128) { out[i] = 255; selected++ }
  }
  const png = await sharp(out, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer()
  return { png: new Uint8Array(png), width: info.width, height: info.height, selected }
}

/**
 * How much of a picture is not fully opaque: `nonOpaque` counts the pixels with alpha below 255, `clear` those with
 * alpha 0. Both are 0 for a picture without an alpha channel, and for one whose alpha channel is 255 throughout.
 */
export async function countTransparentPixels(image: Uint8Array | string): Promise<{ total: number; nonOpaque: number; clear: number }> {
  const meta = await sharp(image).metadata()
  const total = (meta.width ?? 0) * (meta.height ?? 0)
  if (!meta.hasAlpha) return { total, nonOpaque: 0, clear: 0 }
  const alpha = await sharp(image).extractChannel('alpha').raw().toBuffer()
  let nonOpaque = 0
  let clear = 0
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] === 255) continue
    nonOpaque++
    if (alpha[i] === 0) clear++
  }
  return { total, nonOpaque, clear }
}

/**
 * Squared distance from every pixel to the nearest selected one (0 on the selection), exact up to `limit` pixels;
 * anything farther comes back larger than `limit²`. Two passes: down the columns, then the lower envelope of
 * parabolas along the rows (Felzenszwalb & Huttenlocher).
 */
function squaredDistanceToSelection(selected: Uint8Array, width: number, height: number, limit: number): Float32Array {
  const cap = Math.ceil(limit) + 1
  const out = new Float32Array(width * height)
  for (let x = 0; x < width; x++) {
    let d = cap
    for (let y = 0; y < height; y++) {
      const i = y * width + x
      d = selected[i] ? 0 : Math.min(cap, d + 1)
      out[i] = d
    }
    d = cap
    for (let y = height - 1; y >= 0; y--) {
      const i = y * width + x
      d = selected[i] ? 0 : Math.min(cap, d + 1)
      if (d < out[i]!) out[i] = d
    }
  }
  const f = new Float64Array(width)
  const v = new Int32Array(width)
  const z = new Float64Array(width + 1)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) f[x] = out[row + x]! ** 2
    let k = 0
    v[0] = 0
    z[0] = -Infinity
    z[1] = Infinity
    for (let q = 1; q < width; q++) {
      let s: number
      for (;;) {
        const p = v[k]!
        s = (f[q]! + q * q - f[p]! - p * p) / (2 * (q - p))
        if (s > z[k]!) break
        k--
      }
      k++
      v[k] = q
      z[k] = s
      z[k + 1] = Infinity
    }
    k = 0
    for (let q = 0; q < width; q++) {
      while (z[k + 1]! < q) k++
      const p = v[k]!
      out[row + q] = (q - p) ** 2 + f[p]!
    }
  }
  return out
}

export interface MaskedEditOptions {
  /** Width of the inward feather at the edge of the selection (default 4). Not used with `outside`. */
  featherPx?: number
  /** The selection is where the mask is transparent (alpha cut-out mask), not where it is opaque (markup). */
  invertMaskAlpha?: boolean
  /**
   * Also keep the edit around the selection: at full strength up to `solidPx` outside it, then fading to nothing
   * over the next `fadePx`. Farther out the original stays bit-exact. For models that keep to a hard mask but redraw
   * a thin ring around it so the new part joins up; the selection itself is taken whole, with no inward feather.
   */
  outside?: { solidPx: number; fadePx: number }
}

/**
 * Composite the edited image back onto the original using `maskPng` (where opaque / non-zero alpha marks the
 * editable region). Pixels outside the mask remain identical to `original`; with `outside`, pixels farther than
 * `solidPx + fadePx` from it do.
 */
export async function compositeMaskedEdit(
  original: Uint8Array,
  edited: Uint8Array,
  maskPng: Uint8Array,
  opts: MaskedEditOptions = {}
): Promise<Uint8Array> {
  const { width, height } = await validateEditLayer(original, maskPng)
  const origRaw = await sharp(original).autoOrient().toColourspace('srgb').ensureAlpha().raw().toBuffer()
  const editRaw = await sharp(edited).autoOrient().resize(width, height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer()
  const mask = sharp(maskPng)
  const alpha = mask.extractChannel('alpha')
  const raw = await alpha.clone().raw().toBuffer()
  let weightAt: (i: number) => number
  if (opts.outside) {
    const solid = Math.max(0, opts.outside.solidPx)
    const fade = Math.max(0, opts.outside.fadePx)
    const reach = solid + fade
    const selected = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) selected[i] = (opts.invertMaskAlpha ? raw[i]! < 128 : raw[i]! >= 128) ? 1 : 0
    const dist2 = squaredDistanceToSelection(selected, width, height, reach)
    weightAt = i => {
      if (selected[i]) return 1
      const d = Math.sqrt(dist2[i]!)
      if (d <= solid) return 1
      if (d >= reach) return 0
      const t = (reach - d) / fade
      return t * t * (3 - 2 * t)
    }
  } else {
    const feather = opts.featherPx ?? 4
    const soft = feather > 0 ? await alpha.blur(Math.max(0.3, feather / 2)).raw().toBuffer() : raw
    // Feather inward only. A Gaussian on its own would also change neighbours outside the selection.
    weightAt = i => (opts.invertMaskAlpha ? 255 - Math.max(raw[i]!, soft[i]!) : Math.min(raw[i]!, soft[i]!)) / 255
  }
  const out = Buffer.from(origRaw)
  for (let i = 0; i < raw.length; i++) {
    const weight = weightAt(i)
    if (!weight) continue
    for (let channel = 0; channel < 4; channel++) {
      const j = 4 * i + channel
      out[j] = Math.round(origRaw[j]! + weight * (editRaw[j]! - origRaw[j]!))
    }
  }

  return new Uint8Array(await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer())
}

/**
 * Decode a picture into 8-bit RGBA pixels, rows top to bottom, turned the way a browser shows it (its EXIF
 * orientation applied): grey becomes RGB, 16-bit becomes 8-bit, a picture without alpha gets alpha 255. For measuring
 * pixels on the server (the modeling plugin's turnaround checks). Up to 32 megapixels, like `normalizeImagePng`.
 */
export async function decodeRgba(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const { data, info } = await sharp(bytes, { limitInputPixels: 32_000_000 })
    .autoOrient().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.channels !== 4) throw new GenerationError(`解码出 ${info.channels} 个通道，应当是 RGBA 4 个`, `RGBA requires 4 channels. The decoder returned ${info.channels}.`)
  return { width: info.width, height: info.height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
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
  if (!W || !H) throw new GenerationError('无法读取四视图尺寸', 'Could not read the turnaround sheet dimensions.')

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
