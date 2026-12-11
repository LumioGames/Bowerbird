/**
 * How big a thumbnail is drawn (ADR-114 §5, scenes.md「默认预览设定」): with a low-resolution look (`resolution` with
 * `filter: nearest`) the picture is a whole multiple of the internal resolution, so every pixel block is the same
 * size — the long edge at most `maxEdge`, but never under one times; otherwise the long edge is 512. A scene with a
 * look of its own takes its aspect from `defaults.size`, held to 1:2 … 2:1.
 */
import { describe, expect, it } from 'vitest'
import { thumbnailPixels, thumbnailSize } from '@bowerbird/three-kit/web/thumbnail'
import { sceneAspect } from '../thumbnail'

describe('thumbnailSize', () => {
  it('a 427 × 240 internal picture doubles to 854 × 480 when the edge allows two times', () => {
    expect(thumbnailSize({ width: 427, height: 240 }, 1024)).toEqual({ width: 854, height: 480 })
    expect(thumbnailSize({ width: 427, height: 240 }, 854)).toEqual({ width: 854, height: 480 })
  })

  it('the long edge stays within maxEdge: 427 × 240 under 512 is drawn once', () => {
    expect(thumbnailSize({ width: 427, height: 240 }, 512)).toEqual({ width: 427, height: 240 })
    expect(thumbnailSize({ width: 427, height: 240 }, 853)).toEqual({ width: 427, height: 240 })
  })

  it('an internal picture larger than maxEdge stays at one times (1000 × 600)', () => {
    expect(thumbnailSize({ width: 1000, height: 600 }, 512)).toEqual({ width: 1000, height: 600 })
  })

  it('a long edge of exactly 512: once at 512, twice from 256', () => {
    expect(thumbnailSize({ width: 512, height: 288 }, 512)).toEqual({ width: 512, height: 288 })
    expect(thumbnailSize({ width: 256, height: 144 }, 512)).toEqual({ width: 512, height: 288 })
    expect(thumbnailSize({ width: 144, height: 256 }, 512)).toEqual({ width: 288, height: 512 })
  })

  it('the largest whole multiple that fits, for wide and tall pictures', () => {
    expect(thumbnailSize({ width: 200, height: 120 }, 512)).toEqual({ width: 400, height: 240 })
    expect(thumbnailSize({ width: 135, height: 240 }, 512)).toEqual({ width: 270, height: 480 })
    expect(thumbnailSize({ width: 64, height: 64 }, 512)).toEqual({ width: 512, height: 512 })
  })
})

describe('thumbnailPixels', () => {
  it('without a nearest resolution the long edge is 512', () => {
    expect(thumbnailPixels(undefined, 16 / 9)).toEqual({ width: 512, height: 288 })
    expect(thumbnailPixels(undefined, 0.5)).toEqual({ width: 256, height: 512 })
    expect(thumbnailPixels({ enabled: true, height: 240, filter: 'linear' }, 16 / 9)).toEqual({ width: 512, height: 288 })
    expect(thumbnailPixels({ enabled: false, height: 240, filter: 'nearest' }, 16 / 9)).toEqual({ width: 512, height: 288 })
  })

  it('a fixed internal height with nearest: whole multiples of the internal picture at that aspect', () => {
    // 240 high at 16:9 is 427 × 240 inside; twice would pass 512
    expect(thumbnailPixels({ enabled: true, height: 240, filter: 'nearest' }, 640 / 360)).toEqual({ width: 427, height: 240 })
    // a tall model: 144 × 240 inside, twice is 288 × 480
    expect(thumbnailPixels({ enabled: true, height: 240, filter: 'nearest' }, 0.6)).toEqual({ width: 288, height: 480 })
    expect(thumbnailPixels({ enabled: true, height: 120, filter: 'nearest' }, 1)).toEqual({ width: 480, height: 480 })
    // larger than 512 inside: once
    expect(thumbnailPixels({ enabled: true, height: 600, filter: 'nearest' }, 1)).toEqual({ width: 600, height: 600 })
  })

  it('a scale with nearest: the internal picture of the 512 thumbnail, in whole multiples', () => {
    expect(thumbnailPixels({ enabled: true, scale: 0.5, filter: 'nearest' }, 16 / 9)).toEqual({ width: 512, height: 288 })
    expect(thumbnailPixels({ enabled: true, scale: 0.25, filter: 'nearest' }, 1)).toEqual({ width: 512, height: 512 })
  })

  it('the output always divides into the internal picture the runtime draws at that size', () => {
    for (const aspect of [0.5, 0.6, 1, 4 / 3, 16 / 9, 2]) {
      for (const height of [90, 180, 240, 320]) {
        const out = thumbnailPixels({ enabled: true, height, filter: 'nearest' }, aspect)
        // LookdevScene.render: ih = height, iw = round(ih × w / h)
        const iw = Math.round(height * (out.width / out.height))
        expect(out.height % height, `${aspect} ${height}`).toBe(0)
        expect(out.width % iw, `${aspect} ${height}`).toBe(0)
        expect(out.width / iw).toBe(out.height / height)
      }
    }
  })
})

describe('sceneAspect', () => {
  it('defaults.size gives the aspect, held to 1:2 … 2:1; none gives null', () => {
    expect(sceneAspect([640, 360])).toBeCloseTo(16 / 9, 10)
    expect(sceneAspect([1000, 100])).toBe(2)
    expect(sceneAspect([100, 1000])).toBe(0.5)
    expect(sceneAspect([512, 512])).toBe(1)
    expect(sceneAspect(null)).toBeNull()
  })
})
