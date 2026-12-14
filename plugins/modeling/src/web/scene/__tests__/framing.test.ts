/**
 * Framing (V1): an orthographic view puts the box's extent on screen exactly as `viewExtent` (three-kit's turnaround
 * math) measures it, centred, filling the picture up to a tenth margin; the sheet's four views share one scale.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { VIEW_ORDER, viewBasis, viewExtent } from '@bowerbird/three-kit/web/lib/turnaround'
import { FILL, defaultOrbit, frameOf, orthoCamera, orthoScale, perspCamera, sharedScale, toPixel } from '../framing'

const MIN: [number, number, number] = [-0.4, 0, -0.25]
const MAX: [number, number, number] = [0.4, 1.2, 0.25]
const BOX = frameOf({ min: MIN, max: MAX })

function corners(): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  for (let k = 0; k < 8; k++) out.push(new THREE.Vector3(k & 1 ? MAX[0] : MIN[0], k & 2 ? MAX[1] : MIN[1], k & 4 ? MAX[2] : MIN[2]))
  return out
}

function screenRange(cam: THREE.Camera, w: number, h: number) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of corners()) {
    const q = toPixel(cam, p, w, h)
    x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y)
  }
  return { x0, x1, y0, y1 }
}

describe('orthographic views', () => {
  for (const key of VIEW_ORDER) {
    it(`${key}: the box covers the extent viewExtent gives, centred, with a tenth margin`, () => {
      const w = 600, h = 400
      const e = viewExtent(MIN, MAX, key)
      const ppm = orthoScale(BOX.bounds, key, w, h)
      const cam = orthoCamera(BOX, key, w, h)
      const r = screenRange(cam, w, h)
      expect(r.x1 - r.x0).toBeCloseTo((e.xx - e.nx) * ppm, 6)
      expect(r.y1 - r.y0).toBeCloseTo((e.xy - e.ny) * ppm, 6)
      expect((r.x0 + r.x1) / 2).toBeCloseTo(w / 2, 6)
      expect((r.y0 + r.y1) / 2).toBeCloseTo(h / 2, 6)
      expect(Math.max((r.x1 - r.x0) / w, (r.y1 - r.y0) / h)).toBeCloseTo(FILL, 6)
    })

    it(`${key}: each corner lands where the view's right and up axes put it`, () => {
      const w = 320, h = 320
      const { right, up } = viewBasis(key)
      const ppm = orthoScale(BOX.bounds, key, w, h)
      const cam = orthoCamera(BOX, key, w, h)
      const c = BOX.center
      const dot = (p: THREE.Vector3, v: [number, number, number]) => p.x * v[0] + p.y * v[1] + p.z * v[2]
      for (const p of corners()) {
        const q = toPixel(cam, p, w, h)
        expect(q.x).toBeCloseTo(w / 2 + (dot(p, right) - dot(c, right)) * ppm, 6)
        expect(q.y).toBeCloseTo(h / 2 - (dot(p, up) - dot(c, up)) * ppm, 6)
      }
    })
  }

  it('a scale given to the camera is the scale on screen', () => {
    const cam = orthoCamera(BOX, 'front', 500, 500, 100)
    const r = screenRange(cam, 500, 500)
    expect(r.x1 - r.x0).toBeCloseTo(80, 6)
    expect(r.y1 - r.y0).toBeCloseTo(120, 6)
  })

  it('the sheet\'s four views share the largest scale that fits every one of them', () => {
    const cells = VIEW_ORDER.map(key => ({ key, w: 512, h: 512 }))
    const ppm = sharedScale(BOX.bounds, cells)
    expect(ppm).toBeCloseTo(Math.min(...cells.map(c => orthoScale(BOX.bounds, c.key, c.w, c.h))), 9)
    for (const key of VIEW_ORDER) {
      const r = screenRange(orthoCamera(BOX, key, 512, 512, ppm), 512, 512)
      expect(r.x1 - r.x0).toBeLessThanOrEqual(512 * FILL + 1e-6)
      expect(r.y1 - r.y0).toBeLessThanOrEqual(512 * FILL + 1e-6)
    }
    // the tallest view (front: 1.2 m) sets it
    expect(ppm).toBeCloseTo((512 * FILL) / 1.2, 6)
  })
})

describe('the perspective view', () => {
  it('framed automatically, the whole box is in the picture', () => {
    const cam = perspCamera(BOX, 400, 800)
    const r = screenRange(cam, 400, 800)
    expect(r.x0).toBeGreaterThanOrEqual(0)
    expect(r.y0).toBeGreaterThanOrEqual(0)
    expect(r.x1).toBeLessThanOrEqual(400)
    expect(r.y1).toBeLessThanOrEqual(800)
  })

  it('an orbit sits at its distance from the box centre, looking at it; yaw 0 pitch 0 is the front', () => {
    const cam = perspCamera(BOX, 400, 400, { yaw: 0, pitch: 0, distance: 5 })
    expect(cam.position.distanceTo(BOX.center)).toBeCloseTo(5, 6)
    expect(cam.position.z - BOX.center.z).toBeCloseTo(5, 6)
    const q = toPixel(cam, BOX.center, 400, 400)
    expect(q.x).toBeCloseTo(200, 6)
    expect(q.y).toBeCloseTo(200, 6)
    const up = perspCamera(BOX, 400, 400, { yaw: 0, pitch: Math.PI / 2, distance: 3 })
    expect(up.position.y - BOX.center.y).toBeCloseTo(3, 3)
  })

  it('the default orbit keeps the whole box in view', () => {
    const o = defaultOrbit(BOX, 1)
    const r = screenRange(perspCamera(BOX, 300, 300, o), 300, 300)
    expect(r.x0).toBeGreaterThanOrEqual(0)
    expect(r.x1).toBeLessThanOrEqual(300)
    expect(r.y0).toBeGreaterThanOrEqual(0)
    expect(r.y1).toBeLessThanOrEqual(300)
  })
})
