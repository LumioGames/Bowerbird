import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { REPO, type Bowerbird } from '../helpers/server'
import { idOf, openDetail } from '../helpers/b-server'
import { decodePng } from '../helpers/b-ui'
import { startModeling } from '../helpers/m-modeling'

/**
 * modeling-plugin.md「设计稿」「编辑器 · 参考图」「给 Agent 的 · 对照」(D2), on the modeling sample's design sheet
 * (fixtures/scripts/lib/modeling.mjs `sheetFiles`: modeling/sheet/chest.md with its target size, a turnaround and an
 * ID map listing base, lid.board and lid.handle), through the real commands against a real server, in a headless
 * browser:
 *   - bb create bowerbird.modeling:blockout from the ID map: the source is in the library with source relations to
 *     the ID map (role id-map) and the turnaround (role turnaround);
 *   - bb render --json: the part-by-part comparison in summary.data.compare, every part overlapping the ID map by at
 *     least 0.9 in every view it is compared in;
 *   - bb render view=front overlay=reference: the turnaround laid over the front view;
 *   - the editor:「参考」on「四视图」in the front view lays the turnaround over the viewport;
 *   - the ID map's check page: the rules by their Chinese names, no rule id (`sheet-…`).
 * The tests run in order: the source the first one makes is the one the others look at.
 */
const ID_MAP = 'modeling/sheet/chest_idmap.png'
const TURNAROUND = 'modeling/sheet/chest_turnaround.png'
const SOURCE = 'modeling/sheet/chest.model.ts'
const PARTS = ['base', 'lid.board', 'lid.handle']

let bb: Bowerbird
let tmp = ''

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  test.setTimeout(240_000)
  bb = await startModeling()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-modeling-reference-'))
})
test.afterAll(async () => {
  await bb?.stop()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

interface Run { code: number; out: string; err: string }

/** `bb <command> …` (the built command, helpers/b-launch.mjs) against this server, in the temp folder. */
function bbRun(args: string[]): Promise<Run> {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(REPO, 'e2e/helpers/b-launch.mjs'), ...args], {
      cwd: tmp, env: { ...process.env, BOWERBIRD_URL: bb.url, BOWERBIRD_HOME: bb.home }, maxBuffer: 16 * 1024 * 1024, timeout: 280_000
    }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0
      resolve({ code, out: String(out), err: String(err) })
    })
  })
}

async function ok(args: string[]): Promise<Run> {
  const r = await bbRun(args)
  expect(r.err, `bb ${args.join(' ')}`).toBe('')
  expect(r.code).toBe(0)
  return r
}

interface Delta { dx: number; dy: number; dw: number; dh: number; dwPercent: number; dhPercent: number; iou: number }
interface Compare { parts: Record<string, Partial<Record<'front' | 'side' | 'back' | 'top', Delta>>>; missingInSource: string[]; missingInSheet: string[] }

/** Pixels of the reference overlay's canvas that are not transparent. */
async function overlayPixels(page: Page): Promise<number> {
  return page.locator('[data-reference-overlay]').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++
    return n
  })
}

test('blockout from the ID map: the source is in the library, with source relations to the ID map and the turnaround', async () => {
  test.setTimeout(120_000)
  const r = await ok(['create', 'bowerbird.modeling:blockout', '--input', `id-map=${ID_MAP}`, '--wait'])
  expect(r.out).toContain('已生成 chest.model.ts：3 个部件')
  await expect.poll(async () => idOf(bb, SOURCE).catch(() => null), { timeout: 60_000, intervals: [300] }).not.toBeNull()
  const source = await bb.api.assets.get(bb.lib, await idOf(bb, SOURCE))
  const roleOf = (role: string) => source.relations.outgoing.find(x => x.type === 'source' && x.role === role)?.to
  expect(roleOf('id-map')).toBe(await idOf(bb, ID_MAP))
  expect(roleOf('turnaround')).toBe(await idOf(bb, TURNAROUND))
})

test('render --json: every part in every view it is compared in overlaps the ID map by at least 0.9; nothing missing on either side', async () => {
  test.setTimeout(180_000)
  const r = await ok(['render', SOURCE, '--json', '--out', path.join(tmp, 'sheet.png')])
  const summary = (JSON.parse(r.out) as { summary: { lines: string[]; data: Record<string, unknown> } }).summary
  const compare = summary.data.compare as Compare
  expect(Object.keys(compare.parts).sort()).toEqual(PARTS)
  for (const part of PARTS) {
    const views = Object.entries(compare.parts[part]!)
    expect(views.length, part).toBeGreaterThan(0)
    for (const [view, d] of views) expect(d!.iou, `${part} ${view}`).toBeGreaterThanOrEqual(0.9)
  }
  expect(compare.missingInSource).toEqual([])
  expect(compare.missingInSheet).toEqual([])
  expect(summary.lines).toContain('逐件对照 ID 图（长度是米）：3 个部件')
})

test('render view=front overlay=reference: the picture is made, with the turnaround laid over the view', async () => {
  test.setTimeout(180_000)
  const laid = path.join(tmp, 'front-laid.png'), plain = path.join(tmp, 'front.png')
  await ok(['render', SOURCE, '--param', 'view=front', '--param', 'overlay=reference', '--out', laid])
  await ok(['render', SOURCE, '--param', 'view=front', '--out', plain])
  const a = decodePng(fs.readFileSync(laid)), b = decodePng(fs.readFileSync(plain))
  expect([a.width, a.height]).toEqual([1024, 1024])
  let differ = 0
  for (let i = 0; i < a.data.length; i++) if (Math.abs(a.data[i]! - b.data[i]!) > 8) differ++
  expect(differ).toBeGreaterThan(0)
})

test('the editor:「参考」on「四视图」in the front view lays the turnaround over the viewport', async ({ page }) => {
  test.setTimeout(120_000)
  await openDetail(page, bb, SOURCE)
  await expect(page.locator('[data-model-editor]')).toHaveAttribute('data-run', 'ok', { timeout: 60_000 })
  const viewport = page.locator('[data-model-viewport]')
  await viewport.getByRole('radio', { name: '正', exact: true }).click()
  const toggle = page.locator('[data-reference-switch]')
  await toggle.getByRole('radio', { name: '四视图' }).click()
  await expect(viewport).toHaveAttribute('data-reference', 'turnaround')
  await expect.poll(() => overlayPixels(page), { timeout: 15_000 }).toBeGreaterThan(0)
})

test('the ID map\'s check page: the rules by their Chinese names, no rule id', async ({ page }) => {
  await openDetail(page, bb, ID_MAP, 'rev')
  const rows = page.locator('.w2-chk-row')
  for (const name of ['四视图各格的高', '四视图各格的宽', '四视图各格的深', 'ID 图的部件清单', 'ID 图的颜色', 'ID 图和四视图的轮廓']) {
    await expect(rows.filter({ hasText: name })).toHaveCount(1)
  }
  await expect.poll(async () => /sheet-[a-z]/.test(await page.locator('body').innerText())).toBe(false)
})
