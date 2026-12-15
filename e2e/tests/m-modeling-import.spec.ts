import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { REPO, type Bowerbird } from '../helpers/server'
import { detailTabs, idOf, openDetail } from '../helpers/b-server'
import { startModeling } from '../helpers/m-modeling'

/**
 * modeling-plugin.md「导入底模」, on the modeling sample (helpers/m-modeling.ts): modeling/imported.model.ts imports
 * modeling/base.glb (written by fixtures/scripts/lib/modeling.mjs: Body with a loose shard, then Handle), drops the
 * shard, scales to the `height` parameter, renames, copies and mirrors the handle. Through the real command against a
 * real server, in a headless browser:
 *   - bb render --json: parts body, grip, grip_left; 0.9 high; with p.height=1.2, 1.2 high;
 *   - bb build: registers modeling/imported.glb with its source relation (role model-source); the source has a source
 *     relation to modeling/base.glb (role 数据文件, ADR-128);
 *   - the editor opens it: the run ok, the three parts in the outliner;
 *   - a library with only the modeling plugin's creator (blockout, no I/O routes): the second detail tab is「关系」,
 *     not the creation canvas (ADR-131).
 */
const IMPORTED = 'modeling/imported.model.ts'
const BASE = 'modeling/base.glb'
const PRODUCT = 'modeling/imported.glb'

let bb: Bowerbird
let tmp = ''

test.beforeAll(async () => {
  test.setTimeout(240_000)
  bb = await startModeling()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-modeling-import-'))
})
test.afterAll(async () => {
  await bb?.stop()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

interface Run { code: number; out: string; err: string }

/** `bb <command> …` (the built command, helpers/b-launch.mjs) against this server, in the temp folder. */
function bbRun(command: 'render' | 'build', args: string[]): Promise<Run> {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(REPO, 'e2e/helpers/b-launch.mjs'), command, ...args], {
      cwd: tmp, env: { ...process.env, BOWERBIRD_URL: bb.url, BOWERBIRD_HOME: bb.home }, maxBuffer: 16 * 1024 * 1024, timeout: 280_000
    }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0
      resolve({ code, out: String(out), err: String(err) })
    })
  })
}

async function ok(command: 'render' | 'build', args: string[]): Promise<Run> {
  const r = await bbRun(command, args)
  expect(r.err, `bb ${command} ${args.join(' ')}`).toBe('')
  expect(r.code).toBe(0)
  return r
}

interface Summary { parts: Array<{ path: string }>; size: { w: number; h: number; d: number } }

/** `bb render <args> --json --out <file>`: the report's data. */
async function render(args: string[], file: string): Promise<Summary> {
  const r = await ok('render', [...args, '--json', '--out', path.join(tmp, file)])
  return (JSON.parse(r.out) as { summary: { data: Summary } }).summary.data
}

test('render: the base\'s parts body, grip, grip_left, 0.9 high; with p.height=1.2, 1.2 high', async () => {
  test.setTimeout(300_000)
  const data = await render([IMPORTED], 'imported.png')
  expect(data.parts.map(p => p.path)).toEqual(['body', 'grip', 'grip_left'])
  expect(Math.abs(data.size.h - 0.9)).toBeLessThan(1e-4)

  const taller = await render([IMPORTED, '--param', 'p.height=1.2'], 'imported-1.2.png')
  expect(Math.abs(taller.size.h - 1.2)).toBeLessThan(1e-4)
})

test('build: registers modeling/imported.glb with its source relation (role model-source); the source points at modeling/base.glb (role 数据文件)', async () => {
  test.setTimeout(300_000)
  const r = await ok('build', [IMPORTED])
  expect(r.out).toContain(`已登记 ${PRODUCT}`)
  const sourceId = await idOf(bb, IMPORTED)
  const product = await bb.api.assets.get(bb.lib, await idOf(bb, PRODUCT))
  const made = product.relations.outgoing.find(rel => rel.type === 'source')
  expect(made?.role).toBe('model-source')
  expect(made?.to).toBe(sourceId)

  const source = await bb.api.assets.get(bb.lib, sourceId)
  const base = source.relations.outgoing.find(rel => rel.type === 'source' && rel.role === '数据文件')
  expect(base?.to).toBe(await idOf(bb, BASE))
})

const editor = (page: Page) => page.locator('[data-model-editor]')

test('the editor opens it: the run ok, body, grip and grip_left in the outliner', async ({ page }) => {
  test.setTimeout(120_000)
  await openDetail(page, bb, IMPORTED)
  await expect(editor(page)).toHaveAttribute('data-run', 'ok', { timeout: 60_000 })
  const names = page.locator('[data-model-outliner] [data-part]')
  await expect.poll(async () => names.evaluateAll(els => els.map(e => e.getAttribute('data-part')))).toEqual(['body', 'grip', 'grip_left'])
})

test('only the modeling plugin\'s creator (no I/O routes): the source opens in View with a Relations tab and no canvas entry (ADR-133)', async ({ page }) => {
  await openDetail(page, bb, IMPORTED)
  await expect(detailTabs(page).getByRole('tab', { name: '查看' })).toHaveAttribute('aria-selected', 'true')
  const second = detailTabs(page).getByRole('tab').nth(1)
  await expect(second).toHaveText(/^关系/)
  await second.click()
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.w2-rg__view')).toBeVisible()
  await expect(page.getByRole('button', { name: '在画布里创作' })).toHaveCount(0)
})
