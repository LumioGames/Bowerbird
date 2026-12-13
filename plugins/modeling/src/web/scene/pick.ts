/**
 * Picking (V1), on the CPU with three.js rays — no pixels are read back. A pixel's ray hits a part's surface; the
 * triangle it hits gives the face through `triFace`, and the face its names and the step that made it. Edges are found
 * on screen: the named edge whose projection passes nearest the pixel, within a radius, and not hidden behind a
 * surface (unless the view sees through, as the wireframe does).
 */
import * as THREE from 'three'
import type { Vec3 } from '@bowerbird/modeling-kernel/contract'
import type { PartEntry } from './build'
import { toNdc } from './framing'

/** A part's surface under a pixel: the part's full name, the face (index into its mesh's `faces`), its names, the step that made it (−1: not known) and the point hit, in model space. */
export interface PickHit { part: string; face: number; faceNames: readonly string[]; step: number; point: Vec3 }
/** A named edge near a pixel: the part's full name, the edge (index into its mesh's `edgeNames`) and its names. */
export interface EdgeHit { part: string; edge: number; names: readonly string[] }

export interface PickerOptions {
  /** The radius of what is framed (metres): how close a surface in front of an edge may be and still not hide it. */
  radius: number
  /** Hidden edges count too (the wireframe shows them). */
  seeThrough?: boolean
}

/** The default `pickEdge` radius, in pixels. */
export const EDGE_RADIUS = 6

interface Candidate { part: PartEntry; edge: number; px: number; depth: number; point: THREE.Vector3 }

/**
 * Picks among `parts` (the ones shown) through `camera` in a `w × h` picture. Holds the objects, not a copy: build a
 * new one when the camera, the size or what is shown changes.
 */
export class Picker {
  private readonly raycaster = new THREE.Raycaster()
  private readonly objects: THREE.Object3D[]
  private readonly byObject = new Map<THREE.Object3D, PartEntry>()
  private readonly tolerance: number

  constructor(private readonly parts: readonly PartEntry[], private readonly camera: THREE.Camera, private readonly w: number, private readonly h: number, private readonly opts: PickerOptions) {
    this.objects = parts.map(p => p.object)
    for (const p of parts) this.byObject.set(p.object, p)
    this.tolerance = Math.max(1e-6, opts.radius * 2e-3)
    camera.updateMatrixWorld()
    this.raycaster.layers.enableAll()
  }

  /** The part's surface under pixel (x, y) (picture pixels from the top-left), or null. */
  pick(x: number, y: number): PickHit | null {
    if (!this.objects.length || !Number.isFinite(x) || !Number.isFinite(y)) return null
    this.raycaster.setFromCamera(toNdc(x, y, this.w, this.h), this.camera)
    const hit = this.raycaster.intersectObjects(this.objects, false)[0]
    if (!hit) return null
    const part = this.byObject.get(hit.object)!
    const tri = hit.faceIndex ?? -1
    const face = tri >= 0 && tri < part.mesh.triFace.length ? part.mesh.triFace[tri]! : -1
    const f = face >= 0 ? part.mesh.faces[face] : undefined
    return { part: part.path, face: f ? face : -1, faceNames: f?.names ?? [], step: f?.step ?? -1, point: [hit.point.x, hit.point.y, hit.point.z] }
  }

  /** The named edge nearest pixel (x, y) and at most `radius` pixels from it, or null. */
  pickEdge(x: number, y: number, radius = EDGE_RADIUS): EdgeHit | null {
    if (!this.parts.length || !Number.isFinite(x) || !Number.isFinite(y) || !(radius >= 0)) return null
    const cam = this.camera
    const persp = (cam as THREE.PerspectiveCamera).isPerspectiveCamera === true
    const near = persp ? Math.max(1e-6, (cam as THREE.PerspectiveCamera).near) : -Infinity
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    const a = new THREE.Vector3(), b = new THREE.Vector3()
    const ca = new THREE.Vector4(), cb = new THREE.Vector4()
    const found: Candidate[] = []
    for (const part of this.parts) {
      const e = part.mesh.edges
      if (e.length < 6) continue
      const m = part.holder.matrixWorld
      for (let i = 0; (i + 1) * 6 <= e.length; i++) {
        a.set(e[i * 6]!, e[i * 6 + 1]!, e[i * 6 + 2]!).applyMatrix4(m)
        b.set(e[i * 6 + 3]!, e[i * 6 + 4]!, e[i * 6 + 5]!).applyMatrix4(m)
        ca.set(a.x, a.y, a.z, 1).applyMatrix4(vp)
        cb.set(b.x, b.y, b.z, 1).applyMatrix4(vp)
        // keep the part in front of the camera (a perspective camera sees nothing behind its near plane)
        if (ca.w < near && cb.w < near) continue
        const A = a.clone(), B = b.clone()
        if (ca.w < near) { const t = (near - ca.w) / (cb.w - ca.w); A.lerp(b, t); ca.lerp(cb, t) }
        if (cb.w < near) { const t = (near - cb.w) / (ca.w - cb.w); B.lerp(a, t); cb.lerp(ca, t) }
        const ax = ((ca.x / ca.w + 1) / 2) * this.w, ay = ((1 - ca.y / ca.w) / 2) * this.h
        const bx = ((cb.x / cb.w + 1) / 2) * this.w, by = ((1 - cb.y / cb.w) / 2) * this.h
        const dx = bx - ax, dy = by - ay
        const len2 = dx * dx + dy * dy
        const s = len2 > 0 ? THREE.MathUtils.clamp(((x - ax) * dx + (y - ay) * dy) / len2, 0, 1) : 0
        const px = Math.hypot(ax + s * dx - x, ay + s * dy - y)
        if (px > radius) continue
        // the point on the edge drawn at that spot: screen-space s back to the segment (perspective-correct)
        const t = persp ? (s * ca.w) / ((1 - s) * cb.w + s * ca.w) : s
        const point = A.clone().lerp(B, Number.isFinite(t) ? t : s)
        found.push({ part, edge: i, px, depth: this.depthOf(point), point })
      }
    }
    found.sort((p, q) => (Math.abs(p.px - q.px) < 0.5 ? p.depth - q.depth : p.px - q.px))
    for (const c of found) {
      if (!this.opts.seeThrough && this.hidden(c)) continue
      return { part: c.part.path, edge: c.edge, names: c.part.mesh.edgeNames[c.edge] ?? [] }
    }
    return null
  }

  /** How far a point is in front of the camera, along its view direction. */
  private depthOf(p: THREE.Vector3): number {
    return -p.clone().applyMatrix4(this.camera.matrixWorldInverse).z
  }

  /** Whether a surface stands between the camera and the edge's point. */
  private hidden(c: Candidate): boolean {
    const cam = this.camera
    const persp = (cam as THREE.PerspectiveCamera).isPerspectiveCamera === true
    const from = new THREE.Vector3(), dir = new THREE.Vector3()
    let distance: number
    if (persp) {
      from.setFromMatrixPosition(cam.matrixWorld)
      dir.subVectors(c.point, from)
      distance = dir.length()
      if (distance <= 0) return false
      dir.divideScalar(distance)
    } else {
      cam.getWorldDirection(dir)
      distance = c.depth
      from.copy(c.point).addScaledVector(dir, -distance)
    }
    this.raycaster.set(from, dir)
    this.raycaster.near = 0
    this.raycaster.far = Infinity
    const first = this.raycaster.intersectObjects(this.objects, false)[0]
    return !!first && first.distance < distance - this.tolerance
  }
}
