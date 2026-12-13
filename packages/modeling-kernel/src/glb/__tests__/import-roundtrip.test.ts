/**
 * From reading to writing: a base mesh with a colour map and a normal map is imported (importGlb in runModel), the
 * model written with writeGlb and read back (readGlb). The images written are the base's own bytes, once each; the
 * meshes and materials come back as they went in, and importing the written file again gives the same model.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { BuiltModel, RunOutcome } from '../../contract.js'
import { defineModel, importGlb } from '../../index.js'
import { readGlb } from '../../import/glb-read.js'
import { PNG_2X2, boxMesh, glbOf, mat, translate } from '../../import/__tests__/helpers.js'
import { runModel } from '../../run/run-model.js'
import { writeGlb } from '../write.js'

const FILE_PATH = fileURLToPath(import.meta.url)
const SITES = { prefix: path.dirname(FILE_PATH) + '/', lineOffset: 0 }
const ENTRY = path.basename(FILE_PATH)

/** A 1×1 PNG, different from PNG_2X2, for the normal map. */
const PNG_1X1 = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC'), c => c.charCodeAt(0))

function importModel(bytes: Uint8Array): BuiltModel {
  const out: Omit<RunOutcome, 'ms'> = runModel(defineModel({ name: 'm', build: () => importGlb('crate', './base.glb') }), { entry: ENTRY, files: { 'base.glb': bytes }, sites: SITES })
  if (!out.ok) throw new Error(`${out.error.code}：${out.error.message}`)
  return out.model
}

const BASE = glbOf(
  [
    { name: 'body', mesh: boxMesh([1, 2, 1], [0, 1, 0]), material: 0, matrix: translate(0.5, 0, 0) },
    { name: 'lid', mesh: boxMesh([0.5, 0.1, 0.5]), material: 1, matrix: translate(0, 2.05, 0) }
  ],
  {
    materials: [
      mat('wood', { color: '#8a5a2b', roughness: 0.7, colorImage: 0, normalImage: 1 }),
      mat('brass', { color: '#b5a642', roughness: 0.25, metallic: 1, colorImage: 0 })
    ],
    images: [{ path: 'a.png', mime: 'image/png', data: PNG_2X2 }, { path: 'b.png', mime: 'image/png', data: PNG_1X1 }]
  }
)

describe('导入的贴图写进成品', () => {
  const model = importModel(BASE)

  it('成品的图片是底模里的那两张，各一份，路径是「<底模>#<下标>」', () => {
    expect(model.images).toEqual([
      { path: 'base.glb#0', mime: 'image/png', data: PNG_2X2 },
      { path: 'base.glb#1', mime: 'image/png', data: PNG_1X1 }
    ])
    expect(model.materials.map(m => [m.name, m.colorImage, m.normalImage])).toEqual([['wood', 0, 1], ['brass', 0, null]])
  })

  it('writeGlb 写出来再读回：材质、贴图的字节、网格都对得上', () => {
    const scene = readGlb(writeGlb(model))
    const parts = scene.nodes.filter(n => n.primitives.length > 0)
    expect(parts.map(n => n.name)).toEqual(['body', 'lid'])
    const wood = scene.materials[parts[0]!.primitives[0]!.material!]!
    const brass = scene.materials[parts[1]!.primitives[0]!.material!]!
    expect(wood).toMatchObject({ name: 'wood', color: '#8a5a2b', roughness: 0.7, metallic: 0 })
    expect(wood.colorImage?.data).toEqual(PNG_2X2)
    expect(wood.normalImage?.data).toEqual(PNG_1X1)
    expect(brass.colorImage?.data).toEqual(PNG_2X2)
    for (const [i, n] of parts.entries()) {
      const mesh = model.nodes.find(x => x.name === n.name)!.mesh!
      const prim = n.primitives[0]!
      expect(prim.positions, `${i}`).toEqual(mesh.positions)
      expect(prim.normals).toEqual(mesh.normals)
      expect(prim.uvs).toEqual(mesh.uvs)
      expect(prim.indices).toEqual(mesh.indices)
    }
  })

  it('把写出来的成品再导入一次：部件、网格、材质和第一次相同', () => {
    const again = importModel(writeGlb(model))
    expect(again.nodes.map(n => [n.path, n.kind])).toEqual(model.nodes.map(n => [n.path, n.kind]))
    for (const n of model.nodes) {
      const m = again.nodes.find(x => x.path === n.path)!
      expect(m.matrix).toEqual(n.matrix)
      if (n.mesh === null) continue
      for (const key of ['positions', 'normals', 'uvs', 'indices', 'triFace'] as const) expect(m.mesh![key], `${n.path}.${key}`).toEqual(n.mesh[key])
    }
    expect(again.materials).toEqual(model.materials)
    expect(again.images.map(i => i.data)).toEqual(model.images.map(i => i.data))
  })
})
