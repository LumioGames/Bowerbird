/**
 * The base-mesh sample (fixtures/imported.model.ts) through runModel: its base.glb is written here with writeGlb (it
 * is not kept in the repository). With the file it runs through, without it it is `missing-file`; one run leaves
 * nothing behind for the next; and the file the static reader names (readSourceInfo) is the one the run looks for.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import imported from '../../../fixtures/imported.model.ts'
import type { BuiltMesh, RunOutcome } from '../../contract.js'
import { partNodes, worldBounds } from '../../contract-util.js'
import { boxMesh, glbOf, joinMeshes, mat } from '../../import/__tests__/helpers.js'
import { readSourceInfo, resolveSourcePath } from '../../static/read-source.js'
import { runModel } from '../run-model.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures')
const TEXT = fs.readFileSync(path.join(FIXTURES, 'imported.model.ts'), 'utf8')
const sites = { prefix: FIXTURES + '/', lineOffset: 0 }
const ENTRY = 'imported.model.ts'

type Ok = Omit<Extract<RunOutcome, { ok: true }>, 'ms'>

/** The sample's base: a body 0.4 × 1 × 0.4 on the ground with a loose triangle high above it, and a handle beside it. */
function baseGlb(): Uint8Array {
  const shard: BuiltMesh = {
    ...boxMesh([1, 1, 1]),
    positions: new Float32Array([0, 3, 0, 0.1, 3, 0, 0, 3.1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array(6),
    indices: new Uint32Array([0, 1, 2]),
    triFace: new Uint32Array([0])
  }
  return glbOf(
    [
      { name: 'Body', mesh: joinMeshes(boxMesh([0.4, 1, 0.4], [0, 0.5, 0]), shard), material: 0 },
      { name: 'Handle', mesh: boxMesh([0.05, 0.3, 0.05], [0.3, 0.6, 0]), material: 1 }
    ],
    { root: 'Scene', materials: [mat('paint', { color: '#336699', roughness: 0.5 }), mat('steel', { metallic: 1 })] }
  )
}

function run(files: Record<string, Uint8Array>, params?: Record<string, number>) {
  return runModel(imported, { entry: ENTRY, files, sites, ...(params === undefined ? {} : { params }) })
}

function ok(outcome: ReturnType<typeof run>): Ok {
  if (!outcome.ok) throw new Error(`应当运行成功，实际报错 ${outcome.error.code}：${outcome.error.message}`)
  return outcome
}

describe('imported.model.ts', () => {
  it('带着 files 能跑通：碎片去掉了，高是参数 height，把手换了材质、复制、镜像', () => {
    const out = ok(run({ 'base.glb': baseGlb() }))
    const { model } = out
    expect(partNodes(model).map(i => model.nodes[i]!.path)).toEqual(['body', 'grip', 'grip_left'])
    expect(model.bounds.min[1]).toBeCloseTo(0, 9)
    expect(model.bounds.max[1]).toBeCloseTo(0.9, 6)
    const at = (p: string) => worldBounds(model, model.nodes.findIndex(n => n.path === p))
    expect(at('grip').min[0]).toBeCloseTo(0.275 * 0.9, 6)
    expect(at('grip_left').max[0]).toBeCloseTo(-0.275 * 0.9, 6)
    expect(model.materials.map(m => [m.name, m.defined])).toEqual([['paint', true], ['brass', true]])
    const body = model.nodes.find(n => n.path === 'body')!.mesh!
    expect(body.faces.length).toBe(12)
    expect(body.faces.every(f => f.names.length === 1 && f.names[0] === 'mesh')).toBe(true)
    expect(out.steps.map(s => s.op)).toEqual(['importGlb', 'dropLoose', 'scaleTo', 'material', 'rename', 'copy', 'mirror', 'assembly'])
    expect(out.warnings).toEqual([])
  })

  it('params 改高：跟着缩放', () => {
    const { model } = ok(run({ 'base.glb': baseGlb() }, { height: 1.5 }))
    expect(model.bounds.max[1] - model.bounds.min[1]).toBeCloseTo(1.5, 6)
  })

  it('不带 files：missing-file，句子里有底模的路径，位置是 importGlb 那一行', () => {
    const out = run({})
    if (out.ok) throw new Error('应当报错')
    expect(out.error.code).toBe('missing-file')
    expect(out.error.message).toContain('base.glb')
    expect(out.error.site?.file).toBe(ENTRY)
    expect(out.error.site?.line).toBe(TEXT.split('\n').findIndex(l => l.includes("importGlb('base'")) + 1)
  })

  it('两次运行之间不留状态：同一个进程里先带底模跑，再不带 files 跑，第二次报 missing-file', () => {
    expect(run({ 'base.glb': baseGlb() }).ok).toBe(true)
    const second = run({})
    expect(second.ok ? 'ok' : second.error.code).toBe('missing-file')
    // 再带上又能跑通
    expect(run({ 'base.glb': baseGlb() }).ok).toBe(true)
  })

  it('不运行就读出的数据文件，正是运行时要的那一个', () => {
    const info = readSourceInfo(TEXT)
    expect(info.files).toEqual(['./base.glb'])
    const files = Object.fromEntries(info.files.map(f => [resolveSourcePath(ENTRY, f)!, baseGlb()]))
    expect(Object.keys(files)).toEqual(['base.glb'])
    expect(run(files).ok).toBe(true)
  })
})
