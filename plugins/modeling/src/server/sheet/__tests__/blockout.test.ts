/**
 * Blockout from an ID map: the text it writes runs in the kernel and each part's box comes out within a millimetre of
 * what was measured; what it says about views it could not measure; names a source cannot use as they are; the job
 * registers `<name>.model.ts` belonging to the design object; the three ways it fails.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { localizeMessage, messageSource, type AssetDetail } from '@bowerbird/schema'
import type { AssetInfo, CreateRequest } from '@bowerbird/plugin-sdk'
import type { PartEntry } from '../../../shared/parts.js'
import { measureSheet } from '../../../shared/sheet-measure.js'
import { partBoxes } from '../../../shared/to-meters.js'
import { blank, fillRect, hex, paintSheet, type SheetBox } from '../../../shared/__tests__/paint.js'
import { blockoutCreator, writeBlockout } from '../blockout.js'
import { detail, files, guid, job, library, partBounds, png, runSource } from './fixtures.js'

afterAll(() => files.cleanup())

const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] as Array<'front' | 'side' | 'back' | 'top'> }
const PARTS: PartEntry[] = [
  { color: '#E53935', name: 'body', material: 'wood' },
  { color: '#43A047', name: 'lid.top', material: 'wood' },
  { color: '#1E88E5', name: 'lid.knob', material: 'dark iron' }
]
/** A chest 0.8 × 0.6 × 0.5 m whose edges fall between pixels' worth of millimetres (233 px a metre). */
const CHEST: SheetBox[] = [
  { color: hex('#E53935'), min: [-0.4, 0, -0.25], max: [0.4, 0.41, 0.25] },
  { color: hex('#43A047'), min: [-0.4, 0.41, -0.25], max: [0.4, 0.53, 0.25] },
  { color: hex('#1E88E5'), min: [-0.06, 0.53, 0.07], max: [0.06, 0.6, 0.19] }
]
const TARGET = { w: 0.8, h: 0.6, d: 0.5 }
const sheet = () => paintSheet({ grid: GRID, cell: 256, ppm: 233, boxes: CHEST })

describe('writeBlockout', () => {
  const measured = partBoxes(measureSheet(sheet(), GRID, PARTS), TARGET)
  const text = writeBlockout({ name: 'chest', idMapPath: 'props/chest/chest_id.png', target: TARGET, parts: PARTS, boxes: measured })

  it('runs in the kernel; every part comes out within a millimetre of what was measured', () => {
    const got = partBounds(runSource('props/chest/chest.model.ts', text))
    expect(Object.keys(got).sort()).toEqual(['body', 'lid.knob', 'lid.top'])
    for (const p of PARTS) {
      const want = measured[p.name]!.box!
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(got[p.name]!.min[i]! - want.min[i]!), `${p.name} min ${i}`).toBeLessThanOrEqual(0.001)
        expect(Math.abs(got[p.name]!.max[i]! - want.max[i]!), `${p.name} max ${i}`).toBeLessThanOrEqual(0.001)
      }
    }
    // and what was measured is the drawn chest, to a pixel (1 / 233 m)
    for (const [i, p] of PARTS.entries()) {
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(measured[p.name]!.box!.min[k]! - CHEST[i]!.min[k]!)).toBeLessThan(1 / 233 + 1e-9)
        expect(Math.abs(measured[p.name]!.box!.max[k]! - CHEST[i]!.max[k]!)).toBeLessThan(1 / 233 + 1e-9)
      }
    }
  })

  it('two comment lines on top: the ID map and the target size', () => {
    const lines = text.split('\n')
    expect(lines[0]).toMatch(/^\/\/ /)
    expect(lines[0]).toContain('props/chest/chest_id.png')
    expect(lines[1]).toMatch(/^\/\/ /)
    expect(lines[1]).toContain('0.8')
    expect(lines[1]).toContain('0.6')
    expect(lines[1]).toContain('0.5')
    expect(lines[2]).not.toMatch(/^\/\//)
  })

  it('one defineMaterial per material, a box, a placement and a material per part, sizes to three decimals, groups as assemblies', () => {
    expect(text.match(/defineMaterial\(/g)).toHaveLength(2)
    expect(text).toContain("defineMaterial('wood')")
    expect(text).toContain("defineMaterial('dark iron')")
    expect(text).toMatch(/box\('body', 0\.800, 0\.41\d, 0\.500\)/)
    expect(text.match(/= box\(/g)).toHaveLength(3)
    expect(text.match(/= at\(/g)).toHaveLength(3)
    expect(text.match(/^\s*material\(/gm)).toHaveLength(3)
    expect(text).toMatch(/assembly\('lid', \[/)
    expect(text).toMatch(/assembly\('chest', \[/)
    expect(text).toContain("name: 'chest'")
  })

  it('a view a part was not seen in is named on its line; the body is hidden in the top view', () => {
    const bodyLine = text.split('\n').find(l => l.includes("box('body'"))!
    expect(bodyLine).toMatch(/\/\/.*顶面/)
    const knobLine = text.split('\n').find(l => l.includes("box('knob'"))!
    expect(knobLine).not.toContain('//')
  })

  it('a part without a box is a comment only, a group left empty is not written, and the rest still runs', () => {
    const parts: PartEntry[] = [
      { color: '#FF0000', name: 'body' },
      { color: '#00FF00', name: 'lid.top' },
      { color: '#0000FF', name: 'handle' }
    ]
    const boxes = {
      body: { box: { min: [-0.2, 0, -0.1], max: [0.2, 0.3, 0.1] } as const, from: ['front', 'side'] as const, missing: ['back', 'top'] as const },
      'lid.top': { box: null, from: ['front'] as const, missing: ['side'] as const }
    } as unknown as ReturnType<typeof partBoxes>
    const t = writeBlockout({ name: 'crate', idMapPath: 'crate_id.png', target: { w: 0.4, h: 0.3, d: 0.2 }, parts, boxes })
    expect(t).not.toContain('defineMaterial')
    expect(t).not.toMatch(/^\s*material\(/m)
    expect(t).not.toMatch(/assembly\('lid'/)
    const lines = t.split('\n')
    const lid = lines.find(l => l.includes('lid.top'))!
    expect(lid).toMatch(/^\s*\/\//)
    expect(lid).toContain('侧面')
    const handle = lines.find(l => l.includes('handle'))!
    expect(handle).toMatch(/^\s*\/\//)
    expect(lines.find(l => l.includes("box('body'"))).toMatch(/背面、顶面/)
    expect(Object.keys(partBounds(runSource('crate.model.ts', t)))).toEqual(['body'])
  })

  it('names a source cannot use as they are still run: reserved words, the kernel\'s own names, a model name that is not one', () => {
    const parts: PartEntry[] = [
      { color: '#000001', name: 'box', material: 'class' },
      { color: '#000002', name: 'class' },
      { color: '#000003', name: 'group.material' },
      { color: '#000004', name: 'module' },
      { color: '#000005', name: 'chest' }
    ]
    const b = (x: number) => ({ box: { min: [x, 0, 0], max: [x + 0.1, 0.1, 0.1] }, from: ['front', 'side'], missing: [] })
    const boxes = { box: b(0), class: b(0.2), 'group.material': b(0.4), module: b(0.6), chest: b(0.8) } as unknown as ReturnType<typeof partBoxes>
    for (const name of ['chest', '宝箱 Chest', '2 boxes', '\n// x']) {
      const t = writeBlockout({ name, idMapPath: 'a\nb.png', target: { w: 1, h: 0.1, d: 0.1 }, parts, boxes })
      expect(t.split('\n')[1]).toMatch(/^\/\//)
      const got = partBounds(runSource('x.model.ts', t))
      expect(Object.keys(got).sort(), name).toEqual(['box', 'chest', 'class', 'group.material', 'module'])
      expect(got['group.material']!.min[0]).toBeCloseTo(0.4, 6)
    }
  })
})

describe('blockout creator', () => {
  const ID = guid(1), DESIGN = guid(2)
  const idMap = (over: Partial<AssetDetail> = {}) => detail({
    id: ID, path: 'props/chest/chest_id.png', views: GRID, targetSize: { ...TARGET, from: DESIGN },
    fields: { 'bowerbird-modeling': { parts: PARTS } }, ...over
  })
  const design = detail({ id: DESIGN, path: 'props/chest/chest.md', format: 'doc' })
  const request = (over: Partial<CreateRequest> = {}): CreateRequest => ({
    params: {}, inputs: [{ role: 'id-map', asset: { id: ID, path: 'props/chest/chest_id.png', name: 'chest_id.png', format: 'image' } as AssetInfo }],
    actor: 'user:test', ...over
  })
  const setup = async (map = idMap()) => {
    const file = files.write(`id-${Math.random().toString(36).slice(2)}.png`, await png(sheet()))
    return blockoutCreator({ library: library([map, design], { [ID]: file }) })
  }

  it('declares its name, input and parameter', async () => {
    const c = await setup()
    expect(c.id).toBe('blockout')
    expect(c.displayName).toBe('粗模')
    expect(c.inputs).toEqual([{ role: 'id-map', formats: ['image'], views: true, required: true }])
    expect(Object.keys((c.params as { properties: object }).properties)).toEqual(['name'])
  })

  it('registers <design object name>.model.ts next to the ID map, belonging to the design object; the text runs', async () => {
    const c = await setup()
    const j = job()
    await c.run(request(), j)
    expect(j.registered).toHaveLength(1)
    const out = j.registered[0]!
    expect(out.file.kind).toBe('bytes')
    expect(out.file.kind === 'bytes' && out.file.name).toBe('chest.model.ts')
    expect(out.folder).toBe('props/chest')
    expect(out.relations).toEqual([{ type: 'source', to: ID, role: 'id-map' }, { type: 'belongs', to: DESIGN }])
    const text = new TextDecoder().decode(out.file.kind === 'bytes' ? out.file.data : new Uint8Array())
    expect(Object.keys(partBounds(runSource('props/chest/chest.model.ts', text))).sort()).toEqual(['body', 'lid.knob', 'lid.top'])
  })

  it('the name and folder given win', async () => {
    const c = await setup()
    const j = job()
    await c.run(request({ params: { name: 'chest_blockout' }, folder: 'work' }), j)
    const out = j.registered[0]!
    expect(out.file.kind === 'bytes' && out.file.name).toBe('chest_blockout.model.ts')
    expect(out.folder).toBe('work')
  })

  it('fails when the design object has no target size', async () => {
    const c = await setup(idMap({ targetSize: null }))
    const j = job()
    await expect(c.run(request(), j)).rejects.toThrow('ID 图所属的设计对象没有写目标尺寸')
    expect(j.registered).toEqual([])
  })

  it('fails without a parts list, and lists the problems of a bad one', async () => {
    const none = await setup(idMap({ fields: {} }))
    await expect(none.run(request(), job())).rejects.toThrow(/部件清单/)
    const bad = await setup(idMap({ fields: { 'bowerbird-modeling': { parts: [...PARTS, { color: '#FFFFFF', name: 'Lid' }, { color: '#E53935', name: 'handle' }] } } }))
    const err = await bad.run(request(), job()).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('第 4 项')
    expect((err as Error).message).toContain('Lid')
    expect((err as Error).message).toContain('第 5 项')
    expect((err as Error).message).toContain('#E53935')
  })

  it('fails when the picture has no turnaround grid', async () => {
    const c = await setup(idMap({ views: null }))
    await expect(c.run(request(), job())).rejects.toThrow('这张图没有标四视图的格子')
  })

  describe('the source points at the ID map and at the turnaround it was made from (S3b)', () => {
    const SHEET = guid(3)
    const turnaround = (views: typeof GRID | null) => detail({ id: SHEET, path: 'props/chest/chest_turnaround.png', views })
    const withTurnaround = (views: typeof GRID | null) => idMap({
      relations: { outgoing: [{ type: 'source', from: ID, to: SHEET, role: 'turnaround' }], incoming: [] } as unknown as AssetDetail['relations']
    })
    const run = async (map: AssetDetail, others: AssetDetail[]) => {
      const file = files.write(`id-${Math.random().toString(36).slice(2)}.png`, await png(sheet()))
      const j = job()
      await blockoutCreator({ library: library([map, design, ...others], { [ID]: file }) }).run(request(), j)
      return j.registered[0]!.relations
    }

    it('the ID map has a turnaround with a grid: both source relations, then belongs', async () => {
      expect(await run(withTurnaround(GRID), [turnaround(GRID)])).toEqual([
        { type: 'source', to: ID, role: 'id-map' },
        { type: 'source', to: SHEET, role: 'turnaround' },
        { type: 'belongs', to: DESIGN }
      ])
    })

    it('no turnaround relation: the ID map and belongs', async () => {
      expect(await run(idMap(), [])).toEqual([{ type: 'source', to: ID, role: 'id-map' }, { type: 'belongs', to: DESIGN }])
    })

    it('the turnaround has no grid: no relation to it', async () => {
      expect(await run(withTurnaround(null), [turnaround(null)])).toEqual([{ type: 'source', to: ID, role: 'id-map' }, { type: 'belongs', to: DESIGN }])
    })
  })

  describe('--replace and a source of that name already there (S3b)', () => {
    const OLD = guid(4)
    const old = (format = 'model-source') => detail({ id: OLD, path: 'work/old_chest.model.ts', format })
    const setupWith = async (others: AssetDetail[]) => {
      const file = files.write(`id-${Math.random().toString(36).slice(2)}.png`, await png(sheet()))
      return blockoutCreator({ library: library([idMap(), design, ...others], { [ID]: file }) })
    }

    it('--replace a model source: replaceAsset with the text and the relations, the file name kept; nothing registered', async () => {
      const c = await setupWith([old()])
      const j = job({ replaceAssetId: OLD })
      await c.run(request(), j)
      expect(j.registered).toEqual([])
      expect(j.replaced).toHaveLength(1)
      const { id, output } = j.replaced[0]!
      expect(id).toBe(OLD)
      expect(output.file.kind === 'bytes' && output.file.name).toBe('old_chest.model.ts')
      expect(output.relations).toEqual([{ type: 'source', to: ID, role: 'id-map' }, { type: 'belongs', to: DESIGN }])
      const text = new TextDecoder().decode(output.file.kind === 'bytes' ? output.file.data : new Uint8Array())
      expect(Object.keys(partBounds(runSource('work/old_chest.model.ts', text))).sort()).toEqual(['body', 'lid.knob', 'lid.top'])
    })

    it('--replace something that is not a model source fails, nothing written', async () => {
      const c = await setupWith([old('image')])
      const j = job({ replaceAssetId: OLD })
      await expect(c.run(request(), j)).rejects.toThrow('只能替换模型源：work/old_chest.model.ts 不是')
      expect(j.registered).toEqual([])
      expect(j.replaced).toEqual([])
    })

    it('--replace when the kernel cannot replace: fails and says so', async () => {
      const c = await setupWith([old()])
      const j = job({ replaceAssetId: OLD, canReplace: false })
      await expect(c.run(request(), j)).rejects.toThrow('当前内核版本不支持替换已有资产')
      expect(j.registered).toEqual([])
    })

    it('<name>.model.ts is already in the folder and no --replace: fails, nothing registered', async () => {
      const there = detail({ id: guid(5), path: 'props/chest/chest.model.ts', format: 'model-source' })
      const c = await setupWith([there])
      const j = job()
      await expect(c.run(request(), j)).rejects.toThrow('props/chest 里已经有 chest.model.ts：换一个名字（参数 name），或用 --replace 替换它')
      expect(j.registered).toEqual([])
    })

    it('the same in the library root says 根目录', async () => {
      const there = detail({ id: guid(5), path: 'chest.model.ts', format: 'model-source' })
      const c = await setupWith([there])
      await expect(c.run(request({ folder: '' }), job())).rejects.toThrow('根目录 里已经有 chest.model.ts：换一个名字（参数 name），或用 --replace 替换它')
    })

    it('a dry run neither registers nor replaces', async () => {
      const c = await setupWith([old()])
      const plain = job()
      await c.run(request({ dryRun: true }), plain)
      const replacing = job({ replaceAssetId: OLD })
      await c.run(request({ dryRun: true }), replacing)
      for (const j of [plain, replacing]) {
        expect(j.registered).toEqual([])
        expect(j.replaced).toEqual([])
      }
      const message = replacing.messages.at(-1)!
      expect(messageSource(message)).toBe('试运行：会替换 work/old_chest.model.ts，3 个部件')
      expect(localizeMessage(message, 'en')).toBe('Dry run. Would replace work/old_chest.model.ts with 3 parts.')
    })
  })

  it('fails when not one part could be measured in full', async () => {
    const img = blank(512, 512)
    fillRect(img, 20, 20, 50, 50, hex('#E53935'))
    const file = files.write('one-view.png', await png(img))
    const c = blockoutCreator({ library: library([idMap(), design], { [ID]: file }) })
    const j = job()
    await expect(c.run(request(), j)).rejects.toThrow(/量/)
    expect(j.registered).toEqual([])
  })
})
