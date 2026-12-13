/**
 * The sheet-consistency check: which assets it looks at, and for each rule a picture that passes and one that does not
 * (with the measured numbers in the sentence and per cell in `values`); the tolerance setting; decoding the picture.
 */
import { afterAll, describe, expect, it } from 'vitest'
import type { AssetDetail, Relation } from '@bowerbird/schema'
import type { AssetInfo, CheckResult, SettingsReader } from '@bowerbird/plugin-sdk'
import { assetFileFor } from '@bowerbird/plugin-sdk/testing'
import { decodeRgba } from '@bowerbird/pipeline-kit'
import type { PartEntry } from '../../../shared/parts.js'
import { blank, fillRect, hex, paintSheet, type Raster, type SheetBox } from '../../../shared/__tests__/paint.js'
import { sheetValidator } from '../validator.js'
import { deepPng, detail, files, greyPng, guid, library, png, rgbJpeg } from './fixtures.js'

afterAll(() => files.cleanup())

const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] as Array<'front' | 'side' | 'back' | 'top'> }
const RED = hex('#E53935'), GREEN = hex('#43A047'), BLUE = hex('#1E88E5')
const PARTS: PartEntry[] = [
  { color: '#E53935', name: 'body', material: 'wood' },
  { color: '#43A047', name: 'lid.top', material: 'wood' },
  { color: '#1E88E5', name: 'lid.knob', material: 'iron' }
]
const CHEST: SheetBox[] = [
  { color: RED, min: [-0.4, 0, -0.25], max: [0.4, 0.4, 0.25] },
  { color: GREEN, min: [-0.4, 0.4, -0.25], max: [0.4, 0.55, 0.25] },
  { color: BLUE, min: [-0.05, 0.55, 0.1], max: [0.05, 0.6, 0.2] }
]
/** Front, side, back figures 120 px high; front, back, top 160 px wide; side 100 px wide, top 100 px high. */
const chest = (boxes = CHEST) => paintSheet({ grid: GRID, cell: 200, ppm: 200, boxes })

const ID = guid(1), SHEET = guid(2)
const settings = (values: Record<string, unknown> = {}): SettingsReader => ({ get: <T>(k: string) => values[k] as T | undefined, all: () => ({ ...values }) })

async function check(img: Raster, opts: { parts?: unknown; relations?: Relation[]; others?: Array<{ detail: AssetDetail; img: Raster }>; tolerance?: number } = {}): Promise<CheckResult[]> {
  const file = files.write(`sheet-${Math.random().toString(36).slice(2)}.png`, await png(img))
  const fields = opts.parts === undefined ? {} : { 'bowerbird-modeling': { parts: opts.parts } }
  const self = detail({ id: ID, path: 'props/chest/chest_id.png', views: GRID, fields })
  const paths: Record<string, string> = { [ID]: file }
  for (const o of opts.others ?? []) paths[o.detail.id] = files.write(`other-${Math.random().toString(36).slice(2)}.png`, await png(o.img))
  const v = sheetValidator({ library: library([self, ...(opts.others ?? []).map(o => o.detail)], paths), settings: settings(opts.tolerance === undefined ? {} : { sheetTolerancePercent: opts.tolerance }) })
  return v.check(assetFileFor(file, { id: ID, views: GRID, relations: opts.relations ?? [] }))
}
const rule = (results: CheckResult[], name: string) => results.find(r => r.rule === name)

describe('sheet-consistency', () => {
  it('looks at pictures with a turnaround grid only', () => {
    const v = sheetValidator({ library: library([]), settings: settings() })
    expect(v.id).toBe('sheet-consistency')
    expect(v.appliesTo({ format: 'image', hasViews: true } as AssetInfo)).toBe(true)
    expect(v.appliesTo({ format: 'image' } as AssetInfo)).toBe(false)
    expect(v.appliesTo({ format: 'image', hasViews: false } as AssetInfo)).toBe(false)
    expect(v.appliesTo({ format: 'model', hasViews: true } as AssetInfo)).toBe(false)
  })

  it('a consistent ID sheet with its list passes every rule; values hold each cell\'s number', async () => {
    const r = await check(chest(), { parts: PARTS })
    expect(r.map(x => x.rule)).toEqual(['sheet-height', 'sheet-width', 'sheet-depth', 'sheet-parts-list', 'sheet-id-colors'])
    for (const x of r) expect(x.verdict, `${x.rule}: ${x.message}`).toBe('pass')
    expect(rule(r, 'sheet-height')!.values).toMatchObject({ views: { front: 120, side: 120, back: 120 }, spread: 0, percent: 2 })
    expect(rule(r, 'sheet-width')!.values).toMatchObject({ views: { front: 160, back: 160, top: 160 } })
    expect(rule(r, 'sheet-depth')!.values).toMatchObject({ views: { side: 100, top: 100 } })
  })

  it('without a parts list: only the three size rules', async () => {
    const r = await check(chest())
    expect(r.map(x => x.rule)).toEqual(['sheet-height', 'sheet-width', 'sheet-depth'])
  })

  it('sheet-height: the side drawn 10 px taller is a warning with the numbers', async () => {
    const img = chest()
    fillRect(img, 290, 50, 20, 10, RED)
    const h = rule(await check(img, { parts: PARTS }), 'sheet-height')!
    expect(h.verdict).toBe('warn')
    expect(h.message).toContain('130')
    expect(h.message).toContain('120')
    expect(h.message).toContain('10')
    expect(h.values).toMatchObject({ views: { front: 120, side: 130, back: 120 }, spread: 10 })
  })

  it('the tolerance is a setting, in per cent of the figure\'s height', async () => {
    const img = chest()
    fillRect(img, 290, 50, 20, 10, RED)
    expect(rule(await check(img, { tolerance: 10 }), 'sheet-height')!.verdict).toBe('pass')
    expect(rule(await check(img, { tolerance: 7 }), 'sheet-height')!.verdict).toBe('warn')
  })

  it('sheet-width: the back drawn 8 px wider is a warning', async () => {
    const img = chest()
    fillRect(img, 180, 300, 8, 20, RED)
    const w = rule(await check(img), 'sheet-width')!
    expect(w.verdict).toBe('warn')
    expect(w.message).toContain('168')
    expect(w.values).toMatchObject({ views: { front: 160, back: 168, top: 160 }, spread: 8 })
  })

  it('sheet-depth: the top drawn 6 px deeper than the side is wide is a warning', async () => {
    const img = chest()
    fillRect(img, 260, 350, 20, 6, GREEN)
    const d = rule(await check(img), 'sheet-depth')!
    expect(d.verdict).toBe('warn')
    expect(d.message).toContain('106')
    expect(d.message).toContain('100')
    expect(d.values).toMatchObject({ views: { side: 100, top: 106 }, spread: 6 })
  })

  it('a rule with fewer than two cells to compare is left out', async () => {
    const img = blank(200, 100)
    fillRect(img, 20, 20, 50, 60, RED)
    fillRect(img, 120, 20, 40, 60, RED)
    const file = files.write('front-side.png', await png(img))
    const grid = { rows: 1, cols: 2, cells: ['front', 'side'] as Array<'front' | 'side'> }
    const v = sheetValidator({ library: library([detail({ id: ID, path: 'fs.png', views: grid })], { [ID]: file }), settings: settings() })
    const r = await v.check(assetFileFor(file, { id: ID, views: grid }))
    expect(r.map(x => x.rule)).toEqual(['sheet-height'])
    expect(r[0]!.verdict).toBe('pass')
  })

  it('sheet-parts-list: problems in the list are a warning listing them', async () => {
    const r = await check(chest(), { parts: [...PARTS, { color: '#E53935', name: 'Handle' }] })
    const p = rule(r, 'sheet-parts-list')!
    expect(p.verdict).toBe('warn')
    expect(p.message).toContain('Handle')
    expect(p.values).toMatchObject({ parts: 3 })
    expect((p.values as { problems: string[] }).problems).toHaveLength(1)
  })

  it('sheet-id-colors: a listed colour found in no cell is a warning naming the part', async () => {
    const r = await check(chest(CHEST.slice(0, 2)), { parts: PARTS })
    const c = rule(r, 'sheet-id-colors')!
    expect(c.verdict).toBe('warn')
    expect(c.message).toContain('lid.knob')
    expect(c.message).toContain('#1E88E5')
    expect(c.values).toMatchObject({ missing: ['lid.knob'] })
  })

  it('sheet-id-colors: more than 1 % of a figure off the list is a warning with the share', async () => {
    const img = chest()
    fillRect(img, 30, 110, 20, 20, [255, 0, 255]) // 400 of the front's 17,800 px: 2.2 %
    const c = rule(await check(img, { parts: PARTS }), 'sheet-id-colors')!
    expect(c.verdict).toBe('warn')
    expect(c.message).toContain('正面')
    expect(c.message).toContain('2.2%')
    expect(c.values).toMatchObject({ views: { front: { unlisted: 400, figurePixels: 17800 } } })
    // 100 px (0.56 %) is under the limit
    const few = chest()
    fillRect(few, 30, 110, 10, 10, [255, 0, 255])
    expect(rule(await check(few, { parts: PARTS }), 'sheet-id-colors')!.verdict).toBe('pass')
  })

  describe('sheet-id-outline: against the turnaround it was made from', () => {
    const sheetDetail = detail({ id: SHEET, path: 'props/chest/chest_turnaround.png', views: GRID })
    const toSheet: Relation[] = [{ type: 'source', to: SHEET, role: 'turnaround' }]
    /** The same chest drawn in greys at twice the size, as a painted sheet would be. */
    const drawn = (shift = 0) => {
      const greys = CHEST.map((b, i) => ({ ...b, color: [[90, 90, 90], [140, 140, 140], [40, 40, 40]][i] as unknown as SheetBox['color'] }))
      const img = paintSheet({ grid: GRID, cell: 400, ppm: 400, boxes: greys, bg: [250, 248, 240] })
      if (shift) {
        // move the front view's figure right by `shift` px
        const copy = img.rgba.slice()
        for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) {
          const from = x - shift
          const px = from >= 0 ? copy.subarray((y * 800 + from) * 4, (y * 800 + from) * 4 + 4) : [250, 248, 240, 255]
          img.rgba.set(px, (y * 800 + x) * 4)
        }
      }
      return img
    }

    it('the figures line up cell by cell: pass', async () => {
      const r = await check(chest(), { parts: PARTS, relations: toSheet, others: [{ detail: sheetDetail, img: drawn() }] })
      const o = rule(r, 'sheet-id-outline')!
      expect(o.verdict, o.message).toBe('pass')
      expect(o.message).toContain('chest_turnaround.png')
    })

    it('the front figure 20 px off in the turnaround (10 px at the ID map\'s size): warning naming the view', async () => {
      const r = await check(chest(), { parts: PARTS, relations: toSheet, others: [{ detail: sheetDetail, img: drawn(20) }] })
      const o = rule(r, 'sheet-id-outline')!
      expect(o.verdict).toBe('warn')
      expect(o.message).toContain('正面')
      expect(o.message).toContain('10')
      expect((o.values as { views: Record<string, { offset: number }> }).views.front!.offset).toBe(10)
    })

    it('a source that is not a turnaround, or not with that role: no outline rule', async () => {
      const plain = detail({ id: SHEET, path: 'ref.png', views: null })
      const r1 = await check(chest(), { parts: PARTS, relations: toSheet, others: [{ detail: plain, img: drawn() }] })
      expect(rule(r1, 'sheet-id-outline')).toBeUndefined()
      const r2 = await check(chest(), { parts: PARTS, relations: [{ type: 'source', to: SHEET, role: 'reference' }], others: [{ detail: sheetDetail, img: drawn() }] })
      expect(rule(r2, 'sheet-id-outline')).toBeUndefined()
    })
  })
})

describe('decodeRgba (pipeline-kit)', () => {
  it('any picture as 8-bit RGBA: colour, grey, with and without alpha', async () => {
    const img = blank(3, 2, [10, 20, 30])
    fillRect(img, 1, 0, 1, 1, [200, 100, 50], 128)
    const out = await decodeRgba(await png(img))
    expect(out.width).toBe(3)
    expect(out.height).toBe(2)
    expect(out.rgba).toBeInstanceOf(Uint8Array)
    expect([...out.rgba]).toEqual([...img.rgba])
    const grey = await decodeRgba(await greyPng(2, 1, [0, 200]))
    expect([...grey.rgba]).toEqual([0, 0, 0, 255, 200, 200, 200, 255])
    const deep = await decodeRgba(await deepPng(2, 2, [255, 128, 0]))
    expect([...deep.rgba.subarray(0, 4)]).toEqual([255, 128, 0, 255])
    expect(deep.rgba.length).toBe(16)
    const rgb = await decodeRgba(await rgbJpeg(4, 4))
    expect(rgb.rgba.length).toBe(4 * 4 * 4)
    expect(rgb.rgba[3]).toBe(255)
  })
})
