/**
 * The bounding box of what is on screen (ADR-085). `Box3.setFromObject` measures a skinned mesh once, in the pose
 * it has at that moment, and keeps the result — a model that is then posed by a clip no longer sits in that box.
 * `posedBounds` measures the pose the scene has now: skinned meshes and meshes with morph targets vertex by vertex
 * (bones and morph weights applied), rigid meshes by their geometry's box — instanced and batched meshes by their
 * own box, which holds every instance — and a scene without anything drawn by where its nodes are.
 */
import * as THREE from 'three'

const v = new THREE.Vector3()
const base = new THREE.Vector3()
const post = new THREE.Matrix4()
const box = new THREE.Box3()

/** Vertices visited per mesh while something is moving (`posedBounds(root, PLAYING_BUDGET)`); exact when at rest. */
export const PLAYING_BUDGET = 20000

/**
 * The local box of a mesh that does not deform: the object's own when it keeps one (InstancedMesh and BatchedMesh
 * measure all their instances, as `Box3.setFromObject` does), else its geometry's.
 */
function ownBox(m: THREE.Mesh): THREE.Box3 {
  const o = m as THREE.Mesh & { boundingBox?: THREE.Box3 | null; computeBoundingBox?: () => void; isSkinnedMesh?: boolean }
  if (o.boundingBox !== undefined && !o.isSkinnedMesh && typeof o.computeBoundingBox === 'function') {
    if (o.boundingBox === null) o.computeBoundingBox()
    if (o.boundingBox) return o.boundingBox
  }
  if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
  return m.geometry.boundingBox!
}

function morphs(m: THREE.Mesh): boolean {
  const morph = m.geometry.morphAttributes?.position
  return !!morph?.length && !!m.morphTargetInfluences?.some(w => w !== 0)
}

function deforms(m: THREE.Mesh): boolean { return (m as THREE.SkinnedMesh).isSkinnedMesh === true || morphs(m) }

/**
 * A skinned mesh's vertices in the world, every `step`-th one, into `out` — the sum three's shader computes
 * (bindMatrixInverse · Σ wᵢ · boneMatrixᵢ · bindMatrix · v), with the bone matrices taken once from the skeleton
 * instead of multiplied out again for every vertex (`SkinnedMesh.getVertexPosition` does the latter: four matrix
 * products a vertex, too slow to run every frame of a playing clip).
 */
function skinnedInto(m: THREE.SkinnedMesh, step: number, out: THREE.Box3): void {
  const g = m.geometry
  const position = g.getAttribute('position'), index = g.getAttribute('skinIndex'), weight = g.getAttribute('skinWeight')
  m.skeleton.update()
  const bm = m.skeleton.boneMatrices as Float32Array
  post.multiplyMatrices(m.matrixWorld, m.bindMatrixInverse)
  for (let i = 0; i < position.count; i += step) {
    base.fromBufferAttribute(position, i).applyMatrix4(m.bindMatrix)
    const x = base.x, y = base.y, z = base.z
    let ax = 0, ay = 0, az = 0
    for (let k = 0; k < 4; k++) {
      const w = weight.getComponent(i, k)
      if (w === 0) continue
      const o = index.getComponent(i, k) * 16
      // a joint the skeleton does not have (a broken file): that influence is left out rather than poisoning the box
      if (!(o >= 0 && o + 15 < bm.length)) continue
      ax += w * (bm[o]! * x + bm[o + 4]! * y + bm[o + 8]! * z + bm[o + 12]!)
      ay += w * (bm[o + 1]! * x + bm[o + 5]! * y + bm[o + 9]! * z + bm[o + 13]!)
      az += w * (bm[o + 2]! * x + bm[o + 6]! * y + bm[o + 10]! * z + bm[o + 14]!)
    }
    out.expandByPoint(v.set(ax, ay, az).applyMatrix4(post))
  }
}

/**
 * World-space bounds of `root` in its current pose. `budget`: at most about this many vertices are read from a
 * deforming mesh (every n-th one) — an estimate for frames in motion; omit it for the exact box.
 */
export function posedBounds(root: THREE.Object3D, budget = Infinity): THREE.Box3 {
  root.updateMatrixWorld(true)
  const out = new THREE.Box3()
  let meshes = 0
  root.traverse(o => {
    // anything drawn: meshes, and the lines and points `Box3.setFromObject` counts too
    const m = o as THREE.Mesh
    const position = m.geometry?.getAttribute?.('position')
    if (!position) return
    meshes++
    if (m.isMesh && deforms(m)) {
      const step = Math.max(1, Math.ceil(position.count / budget))
      const s = m as unknown as THREE.SkinnedMesh
      if (s.isSkinnedMesh && s.skeleton?.boneMatrices && s.geometry.getAttribute('skinIndex') && s.geometry.getAttribute('skinWeight') && !morphs(m)) { skinnedInto(s, step, out); return }
      for (let i = 0; i < position.count; i += step) {
        m.getVertexPosition(i, v)
        out.expandByPoint(v.applyMatrix4(m.matrixWorld))
      }
    } else {
      out.union(box.copy(ownBox(m)).applyMatrix4(m.matrixWorld))
    }
  })
  if (!meshes) root.traverse(o => { if (o !== root) out.expandByPoint(v.setFromMatrixPosition(o.matrixWorld)) })
  return out
}

/** Whether `o` is something drawn — a mesh, a line or points with positions — as opposed to a bare transform node. */
export function isDrawn(o: THREE.Object3D): boolean {
  return !!(o as THREE.Mesh).geometry?.getAttribute?.('position')
}

/** What framing needs from a box: the box, its centre and the radius of the sphere around it. */
export interface Framed { bounds: THREE.Box3; center: THREE.Vector3; radius: number; size: THREE.Vector3 }

/** A box nothing can be framed by (no mesh, no node) becomes a one-metre cube on the ground. */
export function framed(bounds: THREE.Box3): Framed {
  const b = bounds.clone()
  if (b.isEmpty()) b.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5))
  const size = b.getSize(new THREE.Vector3())
  return { bounds: b, center: b.getCenter(new THREE.Vector3()), radius: Math.max(1e-3, size.length() / 2), size }
}
