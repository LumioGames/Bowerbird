/**
 * Zero-dependency PNG inspector ported from an in-house game project:
 * - Reads actual output width/height (third-party gateways or omitted size may differ from requested size)
 * - Measures alpha distribution using calibrated SOLID_ALPHA = 250 (GPT-Image solid pixels often sit at 253–254)
 * - Computes seamless texture edge seam ratios (x = left/right wrap, y = top/bottom wrap; ~1.0 = seamless, >2.0 = visible seam)
 */
import zlib from 'node:zlib'
import sharp from 'sharp'
import { GenerationError } from './openai-images.js'

/** Alpha >= 250 counts as opaque solid (verified on gpt-image-2.6 where solid objects often have alpha 253–254). */
export const SOLID_ALPHA = 250

export interface PngInspection {
  width: number
  height: number
  alpha?: {
    clear: number
    partial: number
    solid: number
  }
  seam: {
    x: number
    y: number
  }
  warnings: string[]
}

/** Analyze an 8-bit non-interlaced PNG buffer; returns null for non-PNG or unsupported bit depth/interlacing. */
export function analyzePng(input: Uint8Array, opts: { expectTransparent?: boolean; expectSeamless?: boolean } = {}): PngInspection | null {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const depth = buf[24]
  const colorType = buf[25]!
  const interlace = buf[28]
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colorType]
  if (depth !== 8 || interlace !== 0 || !channels || width <= 0 || height <= 0) return null

  if (width * height > 32_000_000) throw new GenerationError('PNG 超过体检尺寸上限', 'The PNG is too large to inspect.')
  const idat: Buffer[] = []
  for (let p = 8; p + 12 <= buf.length;) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('latin1', p + 4, p + 8)
    if (type === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len))
    p += 12 + len
  }
  if (!idat.length) return null

  const stride = width * channels
  const length = (stride + 1) * height
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: length })
  if (raw.length !== length) throw new GenerationError('PNG 像素数据不完整', 'The PNG pixel data is incomplete.')
  const px = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    if (f === undefined || f > 4) throw new GenerationError('PNG 像素滤波无效', 'The PNG uses an invalid pixel filter.')
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? px[dst + x - channels]! : 0
      const up = y ? px[dst - stride + x]! : 0
      const upLeft = y && x >= channels ? px[dst - stride + x - channels]! : 0
      let v = raw[src + x]!
      if (f === 1) v += left
      else if (f === 2) v += up
      else if (f === 3) v += (left + up) >> 1
      else if (f === 4) {
        const pa = Math.abs(up - upLeft)
        const pb = Math.abs(left - upLeft)
        const pc = Math.abs(left + up - 2 * upLeft)
        v += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      px[dst + x] = v & 255
    }
  }

  const warnings: string[] = []
  let alpha: PngInspection['alpha']
  if (channels === 2 || channels === 4) {
    let clear = 0, partial = 0, solid = 0
    for (let i = channels - 1; i < px.length; i += channels) {
      const al = px[i]!
      if (al === 0) clear++
      else if (al >= SOLID_ALPHA) solid++
      else partial++
    }
    const n = width * height
    alpha = { clear: clear / n, partial: partial / n, solid: solid / n }
    if (opts.expectTransparent && clear === 0) {
      warnings.push('已请求透明背景，但未检测到全透明像素')
    }
  } else if (opts.expectTransparent) {
    warnings.push('已请求透明背景，但返回 PNG 不包含 Alpha 透明通道')
  }

  const col = channels >= 3 ? 3 : 1
  const diff = (i: number, j: number) => {
    let s = 0
    for (let c = 0; c < col; c++) s += Math.abs(px[i + c]! - px[j + c]!)
    return s / col
  }
  let wrapX = 0, wrapY = 0, nearX = 0, nearY = 0
  for (let y = 0; y < height; y++) wrapX += diff(y * stride, y * stride + (width - 1) * channels)
  for (let x = 0; x < width; x++) wrapY += diff(x * channels, (height - 1) * stride + x * channels)
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width - 1; x++) nearX += diff(y * stride + x * channels, y * stride + (x + 1) * channels)
  }
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width; x += 4) nearY += diff(y * stride + x * channels, (y + 1) * stride + x * channels)
  }
  const baseX = width > 1 ? nearX / (Math.ceil(height / 4) * (width - 1)) || 1e-9 : 1
  const baseY = height > 1 ? nearY / ((height - 1) * Math.ceil(width / 4)) || 1e-9 : 1
  const seam = {
    x: Number((wrapX / height / baseX).toFixed(2)),
    y: Number((wrapY / width / baseY).toFixed(2))
  }
  if (opts.expectSeamless && (seam.x > 2 || seam.y > 2)) {
    warnings.push(`接缝比偏高（左右 ${seam.x} / 上下 ${seam.y}），建议在 3×3 平铺下复核`)
  }
  return { width, height, ...(alpha ? { alpha } : {}), seam, warnings }
}

/** Normalize indexed, interlaced and higher-depth PNGs for measurement, preserving the original output file. */
export async function inspectGeneratedPng(bytes: Uint8Array, opts: { expectTransparent?: boolean; expectSeamless?: boolean }) {
  const direct = analyzePng(bytes, opts)
  if (direct) return direct
  const decoded = sharp(bytes, { limitInputPixels: 32_000_000 })
  if ((await decoded.metadata()).format !== 'png') throw new GenerationError('网关返回的文件并非 PNG', 'The gateway returned a file in a format other than PNG.')
  const normalized = await decoded.toColourspace('srgb').png({ palette: false, progressive: false }).toBuffer()
  const result = analyzePng(normalized, opts)
  if (!result) throw new GenerationError('无法读取 PNG 像素', 'Could not read the PNG pixels.')
  return result
}
