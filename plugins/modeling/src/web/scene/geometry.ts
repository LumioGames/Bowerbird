/**
 * A part's mesh (`BuiltMesh`, contract.ts) as three.js geometry: the kernel's arrays used as they are (not copied),
 * the triangles of chosen faces (a highlight), and the edges the wireframe draws.
 */
import * as THREE from 'three'
import type { BuiltMesh } from '@bowerbird/modeling-kernel/contract'

/**
 * The mesh as indexed geometry in the node's own space: positions, normals (computed when the mesh has none), uvs
 * (when there is one pair a vertex) and the triangles. Bounding box and sphere are computed.
 */
export function toGeometry(mesh: BuiltMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  const count = Math.floor(mesh.positions.length / 3)
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  if (mesh.normals.length === count * 3 && count > 0) g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
  if (mesh.uvs.length === count * 2 && count > 0) g.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2))
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * The triangles of `faces` (indexes into `mesh.faces`, through `triFace`) as geometry of their own: three vertices a
 * triangle, copied, so disposing it never frees the part's buffers.
 */
export function facesGeometry(mesh: BuiltMesh, faces: readonly number[]): THREE.BufferGeometry {
  const want = new Set(faces)
  const tris = mesh.triFace, src = mesh.indices, pos = mesh.positions
  const out: number[] = []
  for (let t = 0; t < tris.length && t * 3 + 2 < src.length; t++) {
    if (!want.has(tris[t]!)) continue
    for (let k = 0; k < 3; k++) { const v = src[t * 3 + k]! * 3; out.push(pos[v]!, pos[v + 1]!, pos[v + 2]!) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3))
  g.computeBoundingSphere()
  return g
}

/** The segments the wireframe draws: the mesh's own edges, or the triangles' edges when it has none. */
export function edgesGeometry(mesh: BuiltMesh, geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (mesh.edges.length >= 6) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(mesh.edges, 3))
    g.computeBoundingSphere()
    return g
  }
  return new THREE.WireframeGeometry(geometry)
}
