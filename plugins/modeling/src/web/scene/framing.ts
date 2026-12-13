/**
 * Where the camera stands (V1). The orthographic views look along three-kit's `VIEW_DIR` with its up vectors, the
 * same views the model viewer's turnaround compare and the summary sheet use; they are framed on a box with a tenth
 * of the picture left free on every side, or at a given scale (the sheet's four views share one). The perspective
 * view is three-kit's automatic three-quarter framing (`frame`, as thumbnails and `bb render` use it), or an orbit
 * around the box centre. Pure three.js: no renderer.
 */
import * as THREE from 'three'
import type { Box3 } from '@bowerbird/modeling-kernel/contract'
import { VIEW_DIR, viewExtent } from '@bowerbird/three-kit/web/lib/turnaround'
import { frame } from '@bowerbird/three-kit/web/thumbnail'
import { HOME } from '@bowerbird/three-kit/web/three/orbit'
import { framed, type Framed } from '@bowerbird/three-kit/web/three/bounds'

export type ViewKey = 'front' | 'side' | 'back' | 'top' | 'persp'
export type OrthoKey = Exclude<ViewKey, 'persp'>
/**
 * An orbit around the centre of what is framed: `yaw` the azimuth about +Y in radians (0 looks from +Z, the front;
 * π/2 from +X, the side), `pitch` the elevation above the horizon in radians (π/2 straight down), `distance` metres.
 */
export interface Orbit { yaw: number; pitch: number; distance: number }

/** The free border on each side of an orthographic view, as a part of the picture. */
export const MARGIN = 0.1
/** How much of the picture the framed box may fill. */
export const FILL = 1 - 2 * MARGIN
/** Vertical field of view of the perspective camera, degrees (three-kit's thumbnails and renders use the same). */
export const FOV = 30

const tuple = (v: THREE.Vector3): [number, number, number] => [v.x, v.y, v.z]

/** A contract box (or a three.js one) as what framing needs; an empty or missing box becomes a one-metre cube. */
export function frameOf(box: Box3 | THREE.Box3 | null | undefined): Framed {
  if (!box) return framed(new THREE.Box3())
  const b = box instanceof THREE.Box3 ? box.clone() : new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max))
  const finite = [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].every(Number.isFinite)
  return framed(finite ? b : new THREE.Box3())
}

/** The box's extent on screen in a view: horizontal and vertical min / max in metres (three-kit's `viewExtent`). */
export function extentOf(box: THREE.Box3, key: OrthoKey): { nx: number; xx: number; ny: number; xy: number } {
  return viewExtent(tuple(box.min), tuple(box.max), key)
}

/** Pixels per metre at which the box fills a `w × h` picture in `key` up to the margin. */
export function orthoScale(box: THREE.Box3, key: OrthoKey, w: number, h: number): number {
  const e = extentOf(box, key)
  const ew = Math.max(e.xx - e.nx, 1e-6), eh = Math.max(e.xy - e.ny, 1e-6)
  return FILL * Math.min(Math.max(1, w) / ew, Math.max(1, h) / eh)
}

/** One scale for several views (the sheet): the largest at which every one of them fits its cell. */
export function sharedScale(box: THREE.Box3, cells: ReadonlyArray<{ key: OrthoKey; w: number; h: number }>): number {
  return Math.min(...cells.map(c => orthoScale(box, c.key, c.w, c.h)))
}

/**
 * The orthographic camera of `key`: centred on the box, `ppm` pixels a metre (default: the box fills the picture up
 * to the margin) for a `w × h` picture.
 */
export function orthoCamera(f: Framed, key: OrthoKey, w: number, h: number, ppm = orthoScale(f.bounds, key, w, h)): THREE.OrthographicCamera {
  const hw = Math.max(1, w) / 2 / ppm, hh = Math.max(1, h) / 2 / ppm
  const dist = f.radius * 4
  const cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, dist - f.radius * 2, dist + f.radius * 2)
  const { dir, up } = VIEW_DIR[key]
  cam.position.set(f.center.x + dir[0] * dist, f.center.y + dir[1] * dist, f.center.z + dir[2] * dist)
  cam.up.set(...up)
  cam.lookAt(f.center)
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld(true)
  return cam
}

/** Clamp a pitch short of the poles (looking straight up or down leaves no up vector). */
const clampPitch = (p: number) => THREE.MathUtils.clamp(p, -Math.PI / 2 + 1e-4, Math.PI / 2 - 1e-4)

/**
 * The perspective camera: with an orbit, at `distance` from the box centre in that direction, looking at it;
 * without one, three-kit's three-quarter view (azimuth and polar angle of its `HOME`) framed so the box fills the
 * picture up to the margin.
 */
export function perspCamera(f: Framed, w: number, h: number, orbit?: Orbit | null): THREE.PerspectiveCamera {
  const aspect = Math.max(1, w) / Math.max(1, h)
  if (!orbit) {
    const cam = frame(f, HOME.th, HOME.ph, aspect, FILL).camera
    cam.updateMatrixWorld(true)
    return cam
  }
  const d = Math.max(1e-4, Number.isFinite(orbit.distance) ? orbit.distance : f.radius * 3)
  const yaw = Number.isFinite(orbit.yaw) ? orbit.yaw : 0
  const pitch = clampPitch(Number.isFinite(orbit.pitch) ? orbit.pitch : 0)
  const cam = new THREE.PerspectiveCamera(FOV, aspect, Math.max(1e-5, d * 0.01), (d + f.radius) * 10)
  const c = f.center
  cam.position.set(c.x + d * Math.cos(pitch) * Math.sin(yaw), c.y + d * Math.sin(pitch), c.z + d * Math.cos(pitch) * Math.cos(yaw))
  cam.up.set(0, 1, 0)
  cam.lookAt(c)
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld(true)
  return cam
}

/**
 * Where an orbit starts: three-kit's three-quarter direction, far enough that the sphere around the box fits the
 * narrower side of a picture of `aspect` (w / h) up to the margin.
 */
export function defaultOrbit(f: Framed, aspect: number): Orbit {
  const halfV = (FOV * Math.PI) / 360
  const halfH = Math.atan(Math.tan(halfV) * Math.max(1e-3, aspect))
  const half = Math.atan(Math.tan(Math.min(halfV, halfH)) * FILL)
  return { yaw: HOME.th, pitch: Math.PI / 2 - HOME.ph, distance: f.radius / Math.sin(half) }
}

/**
 * Pixels a metre in an orthographic view at a zoom: an orbit's distance against the default orbit's, so the same
 * wheel that brings the perspective camera closer enlarges the orthographic views by as much.
 */
export function zoomedScale(f: Framed, key: OrthoKey, w: number, h: number, orbit?: Orbit | null): number {
  const base = orthoScale(f.bounds, key, w, h)
  if (!orbit || !(orbit.distance > 0)) return base
  return base * (defaultOrbit(f, Math.max(1, w) / Math.max(1, h)).distance / orbit.distance)
}

/** Where a point in model space lands in a `w × h` picture: pixels from the top-left, and its depth in clip space. */
export function toPixel(camera: THREE.Camera, p: THREE.Vector3, w: number, h: number): { x: number; y: number; z: number } {
  const q = p.clone().project(camera)
  return { x: ((q.x + 1) / 2) * w, y: ((1 - q.y) / 2) * h, z: q.z }
}

/** The normalised device coordinates of a pixel (top-left origin). */
export function toNdc(x: number, y: number, w: number, h: number): THREE.Vector2 {
  return new THREE.Vector2((x / Math.max(1, w)) * 2 - 1, 1 - (y / Math.max(1, h)) * 2)
}
