/**
 * A skeleton to look at (ADR-087): a file with no mesh — animation only — is shown as its bones. Every node gets a
 * small octahedron, every parent → child link a long one, all in one skinned mesh whose vertices follow their own
 * node, so posing and playing a clip moves it like any model. It is real geometry: lit and shadowed by the LookDev,
 * framed by its bounding box, drawn in thumbnails, turntables and compare views without any of them knowing.
 * It is not part of the file: `userData.bbArmature` keeps it out of the counts and the structure lists.
 */
import * as THREE from 'three'

export const ARMATURE_FLAG = 'bbArmature'

export function isArmature(o: THREE.Object3D): boolean { return o.userData?.[ARMATURE_FLAG] === true }

/** An octahedron from `a` to `b` (or around `a` when they coincide), `r` wide at a fifth of its length. */
function pushBone(out: number[], a: THREE.Vector3, b: THREE.Vector3, r: number): void {
  const axis = new THREE.Vector3().subVectors(b, a)
  const len = axis.length()
  const dir = len > 1e-9 ? axis.clone().divideScalar(len) : new THREE.Vector3(0, 1, 0)
  const side = Math.abs(dir.y) < 0.99 ? new THREE.Vector3(0, 1, 0).cross(dir).normalize() : new THREE.Vector3(1, 0, 0)
  const up = new THREE.Vector3().crossVectors(dir, side)
  const tip = len > 1e-9 ? b : a.clone().addScaledVector(dir, r)
  const tail = len > 1e-9 ? a : a.clone().addScaledVector(dir, -r)
  const mid = len > 1e-9 ? a.clone().addScaledVector(dir, len * 0.2) : a
  const ring = [side, up, side.clone().negate(), up.clone().negate()].map(d => mid.clone().addScaledVector(d, r))
  for (let k = 0; k < 4; k++) {
    const p = ring[k]!, q = ring[(k + 1) % 4]!
    out.push(tail.x, tail.y, tail.z, q.x, q.y, q.z, p.x, p.y, p.z)
    out.push(tip.x, tip.y, tip.z, p.x, p.y, p.z, q.x, q.y, q.z)
  }
}

/**
 * The bone mesh of `root`'s node hierarchy in its current pose, added to `root`. Null when there are fewer than two
 * nodes or they all sit on one point (nothing to draw).
 */
export function buildArmature(root: THREE.Object3D): THREE.SkinnedMesh | null {
  root.updateMatrixWorld(true)
  const nodes: THREE.Object3D[] = []
  root.traverse(o => { if (o !== root && !(o as THREE.Camera).isCamera && !(o as THREE.Light).isLight) nodes.push(o) })
  if (nodes.length < 2) return null
  const toLocal = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const at = nodes.map(n => new THREE.Vector3().setFromMatrixPosition(n.matrixWorld).applyMatrix4(toLocal))
  const index = new Map(nodes.map((n, i) => [n, i]))
  const extent = new THREE.Box3().setFromPoints(at).getSize(new THREE.Vector3()).length()
  if (!(extent > 1e-9)) return null
  const lo = extent * 0.004, hi = extent * 0.03, joint = extent * 0.012
  const positions: number[] = [], skinIndex: number[] = [], skinWeight: number[] = []
  const bind = (from: number, bone: number) => { for (let i = from; i < positions.length; i += 3) { skinIndex.push(bone, 0, 0, 0); skinWeight.push(1, 0, 0, 0) } }
  nodes.forEach((n, i) => {
    let start = positions.length
    pushBone(positions, at[i]!, at[i]!, joint)
    bind(start, i)
    for (const c of n.children) {
      const k = index.get(c)
      if (k === undefined) continue
      const len = at[i]!.distanceTo(at[k]!)
      if (len < 1e-9) continue
      start = positions.length
      pushBone(positions, at[i]!, at[k]!, THREE.MathUtils.clamp(len * 0.1, lo, hi))
      bind(start, i)
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4))
  g.computeVertexNormals()
  const material = new THREE.MeshStandardMaterial({ name: 'Skeleton', color: 0xe9dcc0, roughness: 0.6, metalness: 0 })
  const mesh = new THREE.SkinnedMesh(g, material)
  mesh.name = 'Skeleton'
  mesh.userData[ARMATURE_FLAG] = true
  mesh.frustumCulled = false
  root.add(mesh)
  mesh.updateMatrixWorld(true)
  mesh.bind(new THREE.Skeleton(nodes as THREE.Bone[]), mesh.matrixWorld)
  return mesh
}
