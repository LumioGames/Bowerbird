/**
 * Picking on the CPU with three.js rays (V1): a pixel gives the part, the face (through `triFace`), its names and
 * the step that made it; `pickEdge` the nearest named edge within a few pixels. No WebGL, no pixels read.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { buildScene, partsIn } from '../build'
import { orthoCamera, perspCamera, toPixel } from '../framing'
import { Picker } from '../pick'
import { nested, twoParts } from './fixtures'

const W = 400, H = 300

function front(paths: ReadonlySet<string> | null = null) {
  const scene = buildScene(twoParts())
  const cam = orthoCamera(scene.frame, 'front', W, H)
  return { scene, cam, picker: new Picker(partsIn(scene, paths), cam, W, H, { radius: scene.frame.radius }) }
}

describe('pick', () => {
  // front view: ppm = 0.8 · min(400 / 1.6, 300 / 0.6) = 200, the model centred at (200, 150)
  it('a pixel on each part gives that part, the face seen and the step that made it', () => {
    const { picker } = front()
    const a = picker.pick(100, 150)!
    expect(a.part).toBe('a')
    expect(a.face).toBe(0)
    expect(a.faceNames).toEqual(['front'])
    expect(a.step).toBe(0)
    expect(a.point[0]).toBeCloseTo(-0.5, 6)
    expect(a.point[1]).toBeCloseTo(0, 6)
    expect(a.point[2]).toBeCloseTo(0.3, 6)
    const b = picker.pick(300, 150)!
    expect(b.part).toBe('b')
    expect(b.faceNames).toEqual(['front'])
    expect(b.step).toBe(10)
  })

  it('a pixel between the parts or outside the model gives null', () => {
    const { picker } = front()
    expect(picker.pick(200, 150)).toBeNull()
    expect(picker.pick(5, 5)).toBeNull()
    expect(picker.pick(W - 1, H - 1)).toBeNull()
  })

  it('a hidden part is not picked', () => {
    const { picker } = front(new Set(['b']))
    expect(picker.pick(100, 150)).toBeNull()
    expect(picker.pick(300, 150)!.part).toBe('b')
  })

  it('in perspective the part under the pixel is found the same way, from above its top face', () => {
    const scene = buildScene(twoParts())
    const cam = perspCamera(scene.frame, W, H, { yaw: 0, pitch: 1.2, distance: 4 })
    const picker = new Picker(partsIn(scene), cam, W, H, { radius: scene.frame.radius })
    const p = toPixel(cam, new THREE.Vector3(0.5, 0.3, 0), W, H)
    const hit = picker.pick(p.x, p.y)!
    expect(hit.part).toBe('b')
    expect(hit.faceNames).toEqual(['top'])
    expect(hit.step).toBe(14)
  })

  it('nested parts answer with their full path; a group path shows every part under it', () => {
    const scene = buildScene(nested())
    expect(partsIn(scene).map(p => p.path)).toEqual(['base', 'lid.band'])
    expect(partsIn(scene, new Set(['lid'])).map(p => p.path)).toEqual(['lid.band'])
    expect(partsIn(scene, new Set(['base', 'nothing'])).map(p => p.path)).toEqual(['base'])
    const cam = orthoCamera(scene.frame, 'front', 300, 300)
    const picker = new Picker(partsIn(scene), cam, 300, 300, { radius: scene.frame.radius })
    const band = toPixel(cam, new THREE.Vector3(0, 0.25, 0.21), 300, 300)
    expect(picker.pick(band.x, band.y)!.part).toBe('lid.band')
  })
})

describe('pickEdge', () => {
  it('a pixel on an edge gives its name: the nearer of two edges that meet on screen', () => {
    const { picker } = front()
    // a's front top edge: y = 0.3 → 150 − 0.3 · 200 = 90; the back top edge lies behind it on screen
    const hit = picker.pickEdge(100, 92)!
    expect(hit).not.toBeNull()
    expect(hit.part).toBe('a')
    expect(hit.names).toEqual(['front|top'])
    expect(hit.edge).toBe(0)
    expect(picker.pickEdge(300, 210)!.names).toEqual(['front|bottom'])
    expect(picker.pickEdge(300, 210)!.part).toBe('b')
  })

  it('a pixel far from every edge gives null; the radius decides how far is far', () => {
    const { picker } = front()
    expect(picker.pickEdge(100, 150)).toBeNull()
    expect(picker.pickEdge(200, 20)).toBeNull()
    expect(picker.pickEdge(100, 99)).toBeNull()
    expect(picker.pickEdge(100, 99, 10)!.names).toEqual(['front|top'])
  })

  it('an edge hidden behind a face is passed over', () => {
    const scene = buildScene(twoParts())
    const cam = perspCamera(scene.frame, W, H, { yaw: 0.5, pitch: 0.5, distance: 4 })
    const picker = new Picker(partsIn(scene), cam, W, H, { radius: scene.frame.radius })
    // b's back bottom edge (x = 0.5, y = −0.3, z = −0.3) is behind b itself from up here
    const p = toPixel(cam, new THREE.Vector3(0.5, -0.3, -0.3), W, H)
    const hit = picker.pickEdge(p.x, p.y, 3)
    expect(hit?.names ?? null).not.toEqual(['back|bottom'])
    const seeThrough = new Picker(partsIn(scene), cam, W, H, { radius: scene.frame.radius, seeThrough: true })
    expect(seeThrough.pickEdge(p.x, p.y, 3)!.names).toEqual(['back|bottom'])
  })
})
