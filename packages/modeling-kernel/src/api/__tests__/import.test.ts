/**
 * Importing a base mesh (api/import.ts) through runModel: importGlb makes one part per node with a mesh, named after
 * the node, the materials carried over; every triangle is a face named `mesh`, made by the importGlb step. The
 * whole-object operations scaleTo, dropLoose, rename, and the usual at, mirror, copy, material work on what was
 * imported; operations that pick faces or edges by name say why they cannot. Skins and animations become warnings.
 * The models are written in this file, so `./base.glb` in them is the library path `base.glb`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { BuiltMesh, BuiltModel, RunOutcome, Vec3 } from '../../contract.js'
import { partNodes, worldBounds, worldMatrix } from '../../contract-util.js'
import { ModelingError } from '../../core/error.js'
import {
  assembly, at, bbox, bevel, box, cage, copy, defineMaterial, defineModel, dropLoose, extrudeFaces, face, importGlb, inset, joint, local,
  loopCut, material, mirror, rename, scaleTo, subtract
} from '../../index.js'
import { runModel } from '../../run/run-model.js'
import { PNG_2X2, boxMesh, glbOf, joinMeshes, mat, patchGlb, translate } from '../../import/__tests__/helpers.js'

const FILE_PATH = fileURLToPath(import.meta.url)
const FILE = path.basename(FILE_PATH)
const SITES = { prefix: path.dirname(FILE_PATH) + '/', lineOffset: 0 }
const LINES = fs.readFileSync(FILE_PATH, 'utf8').split('\n')

function lineOf(text: string): number {
  const i = LINES.findIndex(l => l.includes(text))
  if (i < 0) throw new Error(`找不到「${text}」`)
  return i + 1
}

type Ok = Omit<Extract<RunOutcome, { ok: true }>, 'ms'>
type Failed = Omit<Extract<RunOutcome, { ok: false }>, 'ms'>

function run(build: () => unknown, files: Record<string, Uint8Array>, extra: { untilStep?: number } = {}) {
  return runModel(defineModel({ name: 'm', build }), { entry: FILE, files, sites: SITES, ...extra })
}

function ok(outcome: ReturnType<typeof run>): Ok {
  if (!outcome.ok) throw new Error(`应当运行成功，实际报错 ${outcome.error.code}：${outcome.error.message}`)
  return outcome
}

function failed(outcome: ReturnType<typeof run>): Failed {
  if (outcome.ok) throw new Error('应当报错，实际运行成功')
  return outcome
}

const part = (m: BuiltModel, p: string): number => {
  const i = m.nodes.findIndex(n => n.path === p)
  if (i < 0) throw new Error(`模型里没有 ${p}：${m.nodes.map(n => n.path).join('、')}`)
  return i
}
const meshOf = (m: BuiltModel, p: string): BuiltMesh => m.nodes[part(m, p)]!.mesh!
const close = (a: readonly number[], b: readonly number[], digits = 6): void => a.forEach((v, i) => expect(v, `第 ${i} 个数`).toBeCloseTo(b[i]!, digits))

/** The crate: a body 1×2×1 standing on y = 0, a lid on it (a child node), an empty node; two materials, one texture. */
function crate(): Uint8Array {
  return glbOf(
    [
      { name: 'Body', mesh: boxMesh([1, 2, 1], [0, 1, 0]), material: 0, matrix: translate(0.5, 0, -0.25) },
      { name: 'Lid.001', mesh: boxMesh([0.5, 0.1, 0.5]), material: 1, matrix: translate(0, 2.05, 0), parent: 0 },
      { name: 'empty', mesh: null }
    ],
    {
      root: 'Crate',
      materials: [mat('wood', { color: '#8a5a2b', roughness: 0.7 }), mat('brass', { color: '#b5a642', roughness: 0.25, metallic: 1, colorImage: 0 })],
      images: [{ path: 'x.png', mime: 'image/png', data: PNG_2X2 }]
    }
  )
}

const CRATE = crate()

describe('importGlb', () => {
  it('每个带网格的节点一个部件，名字取节点名，在模型空间里的位置不变', () => {
    const { model, steps } = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE }))
    expect(model.nodes.map(n => [n.path, n.kind, n.parent])).toEqual([['crate', 'group', null], ['body', 'part', 0], ['lid_001', 'part', 0]])
    close([...worldBounds(model, part(model, 'body')).min, ...worldBounds(model, part(model, 'body')).max], [0, 0, -0.75, 1, 2, 0.25])
    close([...worldBounds(model, part(model, 'lid_001')).min, ...worldBounds(model, part(model, 'lid_001')).max], [0.25, 2, -0.5, 0.75, 2.1, 0])
    // 部件的原点是节点的原点（父节点的变换乘进去了）
    close(worldMatrix(model, part(model, 'lid_001')), translate(0.5, 2.05, -0.25))
    expect(steps).toEqual([{ index: 0, op: 'importGlb', label: "importGlb('crate', './base.glb')", site: { file: FILE, line: lineOf("importGlb('crate', './base.glb'), { 'base.glb': CRATE }"), column: expect.any(Number) }, parts: ['crate'] }])
  })

  it('每个三角形一块面，面名只有 mesh，是 importGlb 那一步造的；triFace 是 0、1、2……；没有边', () => {
    const { model } = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE }))
    const body = meshOf(model, 'body')
    expect(body.indices.length).toBe(36)
    expect(body.faces).toEqual(Array.from({ length: 12 }, () => ({ names: ['mesh'], step: 0 })))
    expect(Array.from(body.triFace)).toEqual(Array.from({ length: 12 }, (_, i) => i))
    expect(body.edges.length).toBe(0)
    expect(body.edgeNames).toEqual([])
    // 法线是底模自己的：每个面的法线都朝外、单位长
    for (let t = 0; t < body.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => body.indices[t + k]!)
      const p = (i: number): Vec3 => [body.positions[i * 3]!, body.positions[i * 3 + 1]!, body.positions[i * 3 + 2]!]
      const u = p(b!).map((v, k) => v - p(a!)[k]!), w = p(c!).map((v, k) => v - p(a!)[k]!)
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!]
      const vn = [body.normals[a! * 3]!, body.normals[a! * 3 + 1]!, body.normals[a! * 3 + 2]!]
      expect(n[0]! * vn[0]! + n[1]! * vn[1]! + n[2]! * vn[2]!).toBeGreaterThan(0)
    }
  })

  it('材质原样带过来（defined 为真），贴图的路径是「<底模的路径>#<图片的下标>」', () => {
    const { model } = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE }))
    expect(model.materials).toEqual([
      { name: 'wood', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true },
      { name: 'brass', color: '#b5a642', roughness: 0.25, metallic: 1, colorImage: 0, normalImage: null, defined: true }
    ])
    expect(model.images).toEqual([{ path: 'base.glb#0', mime: 'image/png', data: PNG_2X2 }])
    expect(model.nodes[part(model, 'body')]!.material).toBe(0)
    expect(model.nodes[part(model, 'lid_001')]!.material).toBe(1)
  })

  it('同一个底模导入两次：部件名重名加序号，材质和贴图各只一份', () => {
    const { model } = ok(run(() => assembly('m', [importGlb('a', './base.glb'), importGlb('b', './base.glb')]), { 'base.glb': CRATE }))
    expect(partNodes(model).map(i => model.nodes[i]!.path)).toEqual(['a.body', 'a.lid_001', 'b.body_2', 'b.lid_001_2'])
    expect(model.materials.map(m => m.name)).toEqual(['wood', 'brass'])
    expect(model.images.length).toBe(1)
  })

  it('节点名里不合法的字符换成 _，大写换成小写；重名加序号；没有名字的叫 node_<序号>', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }, { name: 'f' }]), json => {
      json.nodes[1].name = 'Left Leg.001'
      json.nodes[2].name = 'leg'
      json.nodes[3].name = 'leg'
      json.nodes[4].name = '9lives'
      json.nodes[5].name = '椅子'
      delete json.nodes[6].name
    })
    const { model } = ok(run(() => importGlb('chair', './base.glb'), { 'base.glb': bytes }))
    expect(partNodes(model).map(i => model.nodes[i]!.path)).toEqual(['left_leg_001', 'leg', 'leg_2', 'node_9lives', 'node_5', 'node_6'])
  })

  it('一个节点的网格有几种材质：按材质分成几个部件 <节点名>_1、_2……；同一种材质的图元合成一个部件', () => {
    const two = patchGlb(glbOf([{ name: 'seat', material: 0 }], { materials: [mat('wood'), mat('cloth')] }), json => {
      json.meshes[0].primitives.push({ ...json.meshes[0].primitives[0], material: 1 })
    })
    const m1 = ok(run(() => importGlb('chair', './base.glb'), { 'base.glb': two })).model
    expect(partNodes(m1).map(i => [m1.nodes[i]!.path, m1.materials[m1.nodes[i]!.material!]!.name])).toEqual([['seat_1', 'wood'], ['seat_2', 'cloth']])
    const same = patchGlb(glbOf([{ name: 'seat', material: 0 }], { materials: [mat('wood')] }), json => {
      json.meshes[0].primitives.push({ ...json.meshes[0].primitives[0] })
    })
    const m2 = ok(run(() => importGlb('chair', './base.glb'), { 'base.glb': same })).model
    expect(partNodes(m2).map(i => m2.nodes[i]!.path)).toEqual(['seat'])
    expect(meshOf(m2, 'seat').faces.length).toBe(24)
  })

  it('节点带旋转、缩放、镜像：模型空间里的点不变，三角形的朝向和法线一致', () => {
    const bytes = patchGlb(glbOf([{ name: 'a', mesh: boxMesh([1, 2, 3], [1, 0, 0]) }]), json => {
      delete json.nodes[1].matrix
      json.nodes[1].translation = [0, 1, 0]
      json.nodes[1].rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2]
      json.nodes[1].scale = [-2, 1, 1]
    })
    const { model } = ok(run(() => importGlb('m', './base.glb'), { 'base.glb': bytes }))
    // 盒子 x∈[0.5,1.5] y∈[-1,1] z∈[-1.5,1.5] → 缩放 x×-2：x∈[-3,-1] → 绕 Y 转 90°：(x,z)→(z,-x) → 上移 1
    const b = worldBounds(model, part(model, 'a'))
    close([...b.min, ...b.max], [-1.5, 0, 1, 1.5, 2, 3])
    const mesh = meshOf(model, 'a')
    const wm = worldMatrix(model, part(model, 'a'))
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const ids = [0, 1, 2].map(k => mesh.indices[t + k]!)
      const p = ids.map(i => [0, 1, 2].map(k => mesh.positions[i * 3 + k]!))
      const u = p[1]!.map((v, k) => v - p[0]![k]!), w = p[2]!.map((v, k) => v - p[0]![k]!)
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!]
      const vn = [0, 1, 2].map(k => mesh.normals[ids[0]! * 3 + k]!)
      expect(n[0]! * vn[0]! + n[1]! * vn[1]! + n[2]! * vn[2]!).toBeGreaterThan(0)
      // 法线朝外：模型空间里从盒子中心指向这块面
      const centre = [0, 1, 2]
      const wn = [0, 1, 2].map(r => wm[r]! * vn[0]! + wm[4 + r]! * vn[1]! + wm[8 + r]! * vn[2]!)
      const wp = [0, 1, 2].map(r => wm[r]! * p[0]![0]! + wm[4 + r]! * p[0]![1]! + wm[8 + r]! * p[0]![2]! + wm[12 + r]!)
      expect(wn.reduce((s, v, k) => s + v * (wp[k]! - centre[k]!), 0)).toBeGreaterThan(0)
    }
  })

  it('带骨骼、带动画的底模：照读网格，warnings 里各一句，同一个底模只说一次', () => {
    const rigged = patchGlb(CRATE, json => {
      json.skins = [{ joints: [1] }]
      json.nodes[1].skin = 0
      json.animations = [{ channels: [], samplers: [] }]
    })
    const out = ok(run(() => assembly('m', [importGlb('a', './base.glb'), importGlb('b', './base.glb')]), { 'base.glb': rigged }))
    expect(out.warnings).toEqual(['底模 base.glb 带骨骼，成品里没有', '底模 base.glb 带动画，成品里没有'])
    expect(ok(run(() => importGlb('a', './base.glb'), { 'base.glb': CRATE })).warnings).toEqual([])
  })

  it('files 里没有：missing-file，句子里有路径，位置是 importGlb 那一行', () => {
    const out = failed(run(() => importGlb('crate', './nope.glb'), { 'base.glb': CRATE }))
    expect(out.error.code).toBe('missing-file')
    expect(out.error.message).toContain('nope.glb')
    expect(out.error.site?.line).toBe(lineOf("importGlb('crate', './nope.glb')"))
    expect(out.error.step).toBe(0)
  })

  it('压缩过的底模：IMPORT-002，句子照写', () => {
    const draco = patchGlb(CRATE, json => { json.extensionsUsed = ['KHR_draco_mesh_compression'] })
    const out = failed(run(() => importGlb('crate', './base.glb'), { 'base.glb': draco }))
    expect(out.error.code).toBe('IMPORT-002')
    expect(out.error.message).toContain('底模用了压缩（KHR_draco_mesh_compression），先用别的工具解开再导入')
    expect(out.error.site?.line).toBe(lineOf("importGlb('crate', './base.glb'), { 'base.glb': draco }"))
  })

  it('名字不合法、和已有的物体重名：CODE-012', () => {
    expect(failed(run(() => importGlb('Crate', './base.glb'), { 'base.glb': CRATE })).error.code).toBe('CODE-012')
    expect(failed(run(() => { box('crate', 1, 1, 1); return importGlb('crate', './base.glb') }, { 'base.glb': CRATE })).error.code).toBe('CODE-012')
  })

  it('在 build 外面调：CODE-002', () => {
    expect(() => importGlb('crate', './base.glb')).toThrow(ModelingError)
    try {
      importGlb('crate', './base.glb')
    } catch (e) {
      expect((e as ModelingError).code).toBe('CODE-002')
    }
  })

  it('路径相对调用它的那份源：另一个文件夹里的源导入它旁边的底模', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-m1-'))
    try {
      fs.mkdirSync(path.join(dir, 'parts'))
      fs.writeFileSync(path.join(dir, 'parts', 'legs.model.ts'), "import { importGlb } from 'bowerbird:modeling'\nexport function legs() {\n  return importGlb('legs', './legs.glb')\n}\n")
      fs.writeFileSync(path.join(dir, 'chair.model.ts'), "import { defineModel, assembly } from 'bowerbird:modeling'\nimport { legs } from './parts/legs.model.ts'\nexport default defineModel({ name: 'chair', build() { return assembly('chair', [legs()]) } })\n")
      const mod = await import(pathToFileURL(path.join(dir, 'chair.model.ts')).href) as { default: unknown }
      const sites = { prefix: dir + '/', lineOffset: 0 }
      const good = runModel(mod.default, { entry: 'chair.model.ts', files: { 'parts/legs.glb': CRATE }, sites })
      expect(good.ok).toBe(true)
      const bad = runModel(mod.default, { entry: 'chair.model.ts', files: { 'legs.glb': CRATE }, sites })
      expect(bad.ok ? null : [bad.error.code, bad.error.site?.file, bad.error.site?.line]).toEqual(['missing-file', 'parts/legs.model.ts', 3])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('两次运行之间不留状态：先带着底模跑，再不带 files 跑同一份源，第二次报 missing-file', () => {
    const def = defineModel({ name: 'm', build: () => importGlb('crate', './base.glb') })
    const first = runModel(def, { entry: FILE, files: { 'base.glb': CRATE }, sites: SITES })
    expect(first.ok).toBe(true)
    const second = runModel(def, { entry: FILE, files: {}, sites: SITES })
    expect(second.ok ? null : second.error.code).toBe('missing-file')
  })

  it('回放：做到 importGlb 那一步，底模的部件挂在根下面的组里', () => {
    const out = ok(run(() => { const a = importGlb('crate', './base.glb'); return scaleTo(a, { height: 1 }) }, { 'base.glb': CRATE }, { untilStep: 0 }))
    expect(out.model.nodes.map(n => n.path)).toEqual(['m', 'crate', 'crate.body', 'crate.lid_001'])
  })

  it('同一份源跑两次，结果逐字节相同', () => {
    const a = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE })).model
    const b = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE })).model
    expect(b).toStrictEqual(a)
  })
})

describe('scaleTo', () => {
  it('scaleTo({ height: 1 }) 后包围盒高是 1，等比缩放，原点不动', () => {
    const { model } = ok(run(() => scaleTo(importGlb('crate', './base.glb'), { height: 1 }), { 'base.glb': CRATE }))
    expect(model.bounds.max[1] - model.bounds.min[1]).toBeCloseTo(1, 9)
    const s = 1 / 2.1
    close([...model.bounds.min, ...model.bounds.max], [0, 0, -0.75 * s, 1 * s, 1, 0.25 * s], 9)
    // 法线不变，UV 不变
    const before = ok(run(() => importGlb('crate', './base.glb'), { 'base.glb': CRATE })).model
    expect(meshOf(model, 'body').normals).toEqual(meshOf(before, 'body').normals)
    expect(meshOf(model, 'body').uvs).toEqual(meshOf(before, 'body').uvs)
  })

  it('width、depth 各按 X、Z；对 Solid 一样能用', () => {
    const w = ok(run(() => assembly('m', [scaleTo(box('b', 1, 2, 4), { width: 3 })]), {})).model
    close([...w.bounds.min, ...w.bounds.max], [-1.5, 0, -6, 1.5, 6, 6], 9)
    const d = ok(run(() => assembly('m', [scaleTo(box('b', 1, 2, 4), { depth: 2 })]), {})).model
    close([...d.bounds.min, ...d.bounds.max], [-0.25, 0, -1, 0.25, 1, 1], 9)
  })

  it('给了不止一项、一项没给、不是正数、不认识的项：GEOM-002', () => {
    for (const target of [{ height: 1, width: 1 }, {}, { height: -1 }, { height: Number.NaN }, { size: 1 }]) {
      const out = failed(run(() => assembly('m', [scaleTo(box('b', 1, 1, 1), target as never)]), {}))
      expect(out.error.code, JSON.stringify(target)).toBe('GEOM-002')
      expect(out.error.message).toContain('scaleTo')
    }
  })

  it('装配体：部件的位置、挂点、转轴的支点跟着缩放，slide 的范围（米）跟着缩放，hinge 的（度）不变', () => {
    const { model } = ok(run(() => {
      const body = box('body', 1, 1, 1)
      const hingeAt = bbox(body, '+Y-Z')
      const lid = at(box('lid', 1, 0.1, 1), hingeAt)
      joint('lid_hinge', lid, hingeAt, { kind: 'hinge', axis: '+X', range: [0, 90] })
      const slideAt = bbox(body, '+Z')
      const drawer = at(box('drawer', 0.5, 0.2, 0.5), slideAt)
      joint('drawer_slide', drawer, slideAt, { kind: 'slide', axis: '+Z', range: [0, 0.4] })
      const chest = assembly('chest', [body, lid, drawer], { anchors: { top: bbox(body, '+Y') } })
      return assembly('m', [scaleTo(chest, { height: 2.2 })])
    }, {}))
    close([...model.bounds.min, ...model.bounds.max], [-1, 0, -2, 1, 2.2, 1.5], 9)
    const node = (p: string) => model.nodes[part(model, p)]!
    close(worldMatrix(model, part(model, 'chest.lid_hinge')).slice(12, 15), [0, 2, -1], 9)
    close(worldMatrix(model, part(model, 'chest.drawer_slide')).slice(12, 15), [0, 1, 1], 9)
    close(worldMatrix(model, part(model, 'top')).slice(12, 15), [0, 2, 0], 9)
    expect(node('chest.lid_hinge').joint!.range).toEqual([0, 90])
    close(node('chest.drawer_slide').joint!.range, [0, 0.8], 12)
  })

  it('用掉输入：之后再用原来的报 CODE-010', () => {
    const out = failed(run(() => { const b = box('b', 1, 1, 1); scaleTo(b, { height: 2 }); return assembly('m', [b]) }, {}))
    expect(out.error.code).toBe('CODE-010')
  })
})

describe('dropLoose', () => {
  /** A box (12 triangles, its 24 corners split by side), and away from it a quad (2 triangles) and a lone triangle. */
  function debris(): Uint8Array {
    const quad = boxMesh([0.1, 0.1, 0.1], [5, 0, 0])
    const quadOnly: BuiltMesh = { ...quad, indices: quad.indices.slice(0, 6), triFace: quad.triFace.slice(0, 2), faces: quad.faces.slice(0, 1) }
    const tri: BuiltMesh = { ...quad, positions: new Float32Array([0, 9, 0, 0.1, 9, 0, 0, 9.1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]), triFace: new Uint32Array([0]), faces: quad.faces.slice(0, 1) }
    return glbOf([{ name: 'thing', mesh: joinMeshes(boxMesh([1, 1, 1]), quadOnly, tri) }])
  }

  it('一个主体加两个碎片：dropLoose 后只剩主体', () => {
    const before = ok(run(() => importGlb('t', './base.glb'), { 'base.glb': debris() })).model
    expect(meshOf(before, 'thing').faces.length).toBe(15)
    const { model } = ok(run(() => dropLoose(importGlb('t', './base.glb')), { 'base.glb': debris() }))
    expect(meshOf(model, 'thing').faces.length).toBe(12)
    close([...model.bounds.min, ...model.bounds.max], [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], 9)
    // 没变的面还记着是 importGlb 那一步造的
    expect(new Set(meshOf(model, 'thing').faces.map(f => f.step))).toEqual(new Set([0]))
  })

  it('keep 给数字：留面数不少于它的', () => {
    const faces = (keep: number): number => meshOf(ok(run(() => dropLoose(importGlb('t', './base.glb'), { keep }), { 'base.glb': debris() })).model, 'thing').faces.length
    expect(faces(2)).toBe(14)
    expect(faces(1)).toBe(15)
    expect(faces(12)).toBe(12)
  })

  it('一块都不剩、keep 写得不对：GEOM-002', () => {
    for (const keep of [13, 0, 1.5, -1, 'big']) {
      const out = failed(run(() => dropLoose(importGlb('t', './base.glb'), { keep: keep as never }), { 'base.glb': debris() }))
      expect(out.error.code, String(keep)).toBe('GEOM-002')
      expect(out.error.message).toContain('dropLoose')
    }
  })
})

describe('对导入的部件', () => {
  const SENTENCE = '导入的网格没有面的名字，第一期只能整件操作'
  const body = (): ReturnType<typeof importGlb>['parts'][number] => importGlb('crate', './base.glb').parts[0]!

  it('bevel 报「导入的网格没有面的名字，第一期只能整件操作」，位置是 bevel 那一行', () => {
    const out = failed(run(() => bevel(body() as never, 'top', 0.01), { 'base.glb': CRATE }))
    expect(out.error.code).toBe('IMPORT-003')
    expect(out.error.message).toContain(SENTENCE)
    expect(out.error.site?.line).toBe(lineOf("bevel(body() as never, 'top', 0.01)"))
    expect(out.error.step).toBe(1)
  })

  it('extrudeFaces、inset、loopCut、face、cage、布尔也一样', () => {
    const ops: Array<[string, () => unknown]> = [
      ['extrudeFaces', () => extrudeFaces(body() as never, '+Y', 0.1)],
      ['inset', () => inset(body() as never, 'mesh', 0.01)],
      ['loopCut', () => loopCut(body() as never, 'mesh')],
      ['face', () => face(body() as never, '+Y')],
      ['cage', () => cage(body() as never)],
      ['subtract', () => subtract(body() as never, box('hole', 0.1, 0.1, 0.1))],
      ['subtract 的工具', () => subtract(box('slab', 1, 1, 1), body() as never)]
    ]
    for (const [name, op] of ops) {
      const out = failed(run(op, { 'base.glb': CRATE }))
      expect(out.error.code, name).toBe('IMPORT-003')
      expect(out.error.message, name).toContain(SENTENCE)
    }
  })

  it('at、mirror、copy、material、bbox、local 照常可用', () => {
    const oak = defineMaterial('oak', { color: '#806040' })
    const { model } = ok(run(() => {
      const base = importGlb('crate', './base.glb')
      const [b] = base.parts
      material(b as never, oak)
      const moved = at(b!, local(b!, { x: 1 }))
      const twin = mirror(copy(moved, 'twin'), 'x')
      const lid = at(base.parts[1]!, bbox(twin, '+Y'))
      return assembly('m', [moved, twin, lid])
    }, { 'base.glb': CRATE }))
    expect(model.materials.map(m => m.name)).toEqual(['oak', 'brass'])
    const moved = worldBounds(model, part(model, 'body'))
    const twin = worldBounds(model, part(model, 'twin'))
    close([...moved.min, ...moved.max], [1, 0, -0.75, 2, 2, 0.25])
    close([...twin.min, ...twin.max], [-2, 0, -0.75, -1, 2, 0.25])
    expect(meshOf(model, 'twin').faces.every(f => f.names.length === 1 && f.names[0] === 'mesh')).toBe(true)
    // 镜像后法线跟着翻：仍朝外
    const mesh = meshOf(model, 'twin')
    const wm = worldMatrix(model, part(model, 'twin'))
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const p = [0, 1, 2].map(r => wm[r]! * mesh.positions[v * 3]! + wm[4 + r]! * mesh.positions[v * 3 + 1]! + wm[8 + r]! * mesh.positions[v * 3 + 2]! + wm[12 + r]!)
      const n = [0, 1, 2].map(r => wm[r]! * mesh.normals[v * 3]! + wm[4 + r]! * mesh.normals[v * 3 + 1]! + wm[8 + r]! * mesh.normals[v * 3 + 2]!)
      const centre = [-1.5, 1, -0.25]
      expect(n.reduce((s, x, k) => s + x * (p[k]! - centre[k]!), 0)).toBeGreaterThan(0)
    }
  })

  it('rename：换名字，面还记着是 importGlb 那一步造的；名字重了或不合法报 CODE-012', () => {
    const { model, steps } = ok(run(() => {
      const base = importGlb('crate', './base.glb')
      const torso = rename(base.parts[0]!, 'torso')
      return assembly('m', [torso, base.parts[1]!])
    }, { 'base.glb': CRATE }))
    expect(partNodes(model).map(i => model.nodes[i]!.path)).toEqual(['torso', 'lid_001'])
    expect(steps.map(s => s.op)).toEqual(['importGlb', 'rename', 'assembly'])
    expect(steps[1]!.parts).toEqual(['torso'])
    expect(new Set(meshOf(model, 'torso').faces.map(f => f.step))).toEqual(new Set([0]))
    for (const name of ['lid_001', 'Torso', '']) {
      const out = failed(run(() => rename(importGlb('crate', './base.glb').parts[0]!, name), { 'base.glb': CRATE }))
      expect(out.error.code, name).toBe('CODE-012')
    }
  })

  it('底模的材质和源里定义的同名、数值不同：MAT-002，句子里说出底模', () => {
    const out = failed(run(() => {
      const base = importGlb('crate', './base.glb')
      const slab = box('slab', 1, 1, 1)
      material(slab, defineMaterial('wood', { color: '#000000' }) as never)
      return assembly('m', [base, slab])
    }, { 'base.glb': CRATE }))
    expect(out.error.code).toBe('MAT-002')
    expect(out.error.message).toContain('底模 base.glb')
  })

  it('rename 一个装配体：只换它自己的名字', () => {
    const { model } = ok(run(() => rename(importGlb('raw', './base.glb'), 'crate'), { 'base.glb': CRATE }))
    expect(model.nodes.map(n => n.path)).toEqual(['crate', 'body', 'lid_001'])
  })
})
