/**
 * Pictures as pixels in the browser (D2): a design sheet's file decoded once with the canvas, its RGBA kept with the
 * `ImageBitmap` it was decoded to (the comparison and the overlay read the same pixels the measuring did), and a
 * rendered PNG read back. Colours are taken as they are in the file: no colour-space conversion, no premultiplied
 * alpha, so a part-ID colour comes back as the number it was written as.
 */

export interface Picture { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }

const kept = new WeakMap<object, Picture>()

/** Keep `picture` as the pixels of `image` (what `pixelsOf` gives back for it). */
export function keepPixels(image: ImageBitmap, picture: Picture): void {
  kept.set(image, picture)
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** A 2D context of a `width × height` canvas to read pixels from; null where there is no canvas. */
function readable(width: number, height: number): Ctx2D | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
  }
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c.getContext('2d', { willReadFrequently: true })
}

/** The RGBA of a drawable `width × height` source, through a canvas. */
function readBack(source: CanvasImageSource, width: number, height: number): Picture {
  const ctx = readable(width, height)
  if (!ctx) throw new Error('2D canvas not available')
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(source, 0, 0)
  return { width, height, rgba: ctx.getImageData(0, 0, width, height).data }
}

/** The pixels of `image`: the ones kept with it, else read through a canvas (and kept). */
export function pixelsOf(image: ImageBitmap): Picture {
  const own = kept.get(image)
  if (own) return own
  const picture = readBack(image, image.width, image.height)
  kept.set(image, picture)
  return picture
}

/** A picture file's bytes, decoded: the bitmap to draw and its pixels (kept with it). */
export async function decodeImage(data: Blob): Promise<{ image: ImageBitmap; picture: Picture }> {
  const image = await createImageBitmap(data, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  const picture = readBack(image, image.width, image.height)
  kept.set(image, picture)
  return { image, picture }
}

/** A rendered PNG's pixels. */
export async function pngPixels(png: Blob): Promise<Picture & { rgba: Uint8ClampedArray }> {
  const image = await createImageBitmap(png, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  try {
    const p = readBack(image, image.width, image.height)
    return { width: p.width, height: p.height, rgba: p.rgba as Uint8ClampedArray }
  } finally {
    image.close()
  }
}
