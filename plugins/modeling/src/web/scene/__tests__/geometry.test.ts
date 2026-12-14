/** A part's mesh as three.js geometry: the same vertices and triangles, the faces and edges it names. */
import { describe, expect, it } from 'vitest'
import { edgesGeometry, facesGeometry, toGeometry } from '../geometry'
import { boxMesh } from './fixtures'

describe('toGeometry', () => {
  it('keeps every vertex, normal, uv and triangle of the mesh', () => {
    const mesh = boxMesh(1, 2, 3)
    const g = toGeometry(mesh)
    expect(g.getAttribute('position').count).toBe(24)
    expect(g.getAttribute('normal').count).toBe(24)
    expect(g.getAttribute('uv').count).toBe(24)
    expect(g.getIndex()!.count).toBe(36)
    expect(Array.from(g.getIndex()!.array)).toEqual(Array.from(mesh.indices))
    expect(Array.from(g.getAttribute('position').array)).toEqual(Array.from(mesh.positions))
    const box = g.boundingBox!
    expect(box.min.toArray()).toEqual([-0.5, -1, -1.5])
    expect(box.max.toArray()).toEqual([0.5, 1, 1.5])
  })

  it('computes normals when the mesh has none', () => {
    const mesh = { ...boxMesh(1, 1, 1), normals: new Float32Array(0), uvs: new Float32Array(0) }
    const g = toGeometry(mesh)
    expect(g.getAttribute('normal').count).toBe(24)
    expect(g.getAttribute('uv')).toBeUndefined()
  })
})

describe('the faces and edges drawn on top', () => {
  it('a set of faces is just their triangles, in buffers of their own', () => {
    const mesh = boxMesh(1, 1, 1)
    const top = facesGeometry(mesh, [4])
    expect(top.getAttribute('position').count).toBe(6)
    // the top face's triangles (16, 17, 18) and (16, 18, 19): every vertex at y = 0.5
    const ys = Array.from(top.getAttribute('position').array).filter((_, i) => i % 3 === 1)
    expect(ys).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    expect(top.getAttribute('position').array).not.toBe(mesh.positions)
    expect(facesGeometry(mesh, [0, 1]).getAttribute('position').count).toBe(12)
    expect(facesGeometry(mesh, [99]).getAttribute('position').count).toBe(0)
  })

  it('edges are the mesh\'s own; without them, the triangles\' edges', () => {
    const mesh = boxMesh(1, 1, 1)
    expect(edgesGeometry(mesh, toGeometry(mesh)).getAttribute('position').count).toBe(24)
    const bare = { ...mesh, edges: new Float32Array(0), edgeNames: [] }
    // 12 triangles × 3 sides, each a segment of two points
    expect(edgesGeometry(bare, toGeometry(bare)).getAttribute('position').count).toBeGreaterThan(24)
  })
})
