import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import type { Bowerbird } from '../helpers/server'
import { idOf, openDetail } from '../helpers/b-server'
import { startModeling } from '../helpers/m-modeling'

/**
 * modeling-plugin.md「编辑器」, on the modeling sample (helpers/m-modeling.ts), in order on one library:
 *   - 打开: modeling/stool.model.ts shows its two parts in the outliner (`[data-part]`), the run marked ok;
 *   - 回放: the first step clicked leaves only `seat`;
 *   - 参数、写回、保存: `height` tried at 0.5 changes the selected leg's height in the properties;「写回」puts 0.5 in the
 *     source; saving writes the source and registers modeling/stool.glb with its source relation back to it — and the
 *     editor's own save is not taken for a change from elsewhere;
 *   - 出错: `'top'` changed to `'topp'` marks the run `error`, the failed line carries the sentence, the picture stays;
 *   - 别处改了源: the file changed on disk by the test and scanned, the editor follows it (text and parameters).
 */
const STOOL = 'modeling/stool.model.ts'
const PRODUCT = 'modeling/stool.glb'

let bb: Bowerbird

test.beforeAll(async () => {
  test.setTimeout(240_000)
  bb = await startModeling()
})
test.afterAll(async () => { await bb?.stop() })

const editor = (page: Page) => page.locator('[data-model-editor]')
const parts = (page: Page) => page.locator('[data-model-outliner] [data-part]')
const source = (page: Page) => page.locator('[data-model-source] textarea')

/** Open the stool in the editor and wait for its first good run. */
async function openStool(page: Page): Promise<void> {
  await openDetail(page, bb, STOOL)
  await expect(editor(page)).toHaveAttribute('data-run', 'ok', { timeout: 60_000 })
}

/** Pixels of the viewport's canvas that are not transparent (not the reference overlay's canvas, D2). */
async function drawnPixels(page: Page): Promise<number> {
  return page.locator('[data-model-viewport] canvas:not([data-reference-overlay])').evaluate((c: HTMLCanvasElement) => {
    const copy = document.createElement('canvas')
    copy.width = c.width
    copy.height = c.height
    const ctx = copy.getContext('2d')!
    ctx.drawImage(c, 0, 0)
    const d = ctx.getImageData(0, 0, copy.width, copy.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++
    return n
  })
}

test('open: stool.model.ts shows its two parts, the run ok, the view and shading marked', async ({ page }) => {
  await openStool(page)
  await expect(parts(page)).toHaveCount(2)
  await expect(page.locator('[data-model-outliner] [data-part="seat"]')).toBeVisible()
  await expect(page.locator('[data-model-outliner] [data-part="leg"]')).toBeVisible()
  const viewport = page.locator('[data-model-viewport]')
  await expect(viewport).toHaveAttribute('data-view', 'persp')
  await expect(viewport).toHaveAttribute('data-shading', /^(solid|wire|preview|id)$/)
  await viewport.getByRole('radio', { name: '正', exact: true }).click()
  await expect(viewport).toHaveAttribute('data-view', 'front')
  await viewport.getByRole('radio', { name: '线框' }).click()
  await expect(viewport).toHaveAttribute('data-shading', 'wire')
  await viewport.getByRole('radio', { name: '实体' }).click()
  await expect.poll(() => drawnPixels(page), { timeout: 15_000 }).toBeGreaterThan(0)
})

test('replay: the first step clicked leaves only seat', async ({ page }) => {
  await openStool(page)
  await page.locator('[data-model-steps] [data-step="0"] button').click()
  await expect(parts(page)).toHaveCount(1, { timeout: 30_000 })
  await expect(parts(page).first()).toHaveAttribute('data-part', 'seat')
  await expect(page.locator('[data-model-steps] [data-step="0"]')).toHaveAttribute('data-current', 'true')
  await page.locator('[data-model-steps]').getByRole('button', { name: '回到最后' }).click()
  await expect(parts(page)).toHaveCount(2, { timeout: 30_000 })
})

test('height at 0.5 changes the leg\'s height;「写回」puts it in the source; saving makes stool.glb with its source relation', async ({ page }) => {
  test.setTimeout(150_000)
  await openStool(page)
  await page.locator('[data-model-outliner] [data-part="leg"]').click()
  const height = page.locator('[data-model-properties] [data-prop="height"]')
  await expect(height).toContainText('0.420')

  const box = page.locator('[data-param="height"] input[type="text"]')
  await box.click()
  await box.fill('0.5')
  await box.press('Enter')
  await expect(height).toContainText('0.470', { timeout: 30_000 })
  await expect(source(page)).toHaveValue(/height: \{ default: 0\.45,/)

  await page.locator('[data-param="height"] [data-write-back]').click()
  await expect(source(page)).toHaveValue(/height: \{ default: 0\.5,/)
  await expect(page.locator('[data-model-source]')).toHaveAttribute('data-dirty', 'true')

  await page.locator('[data-model-source]').getByRole('button', { name: '保存' }).click()
  await expect(page.locator('[data-model-source]')).not.toHaveAttribute('data-dirty', 'true', { timeout: 30_000 })
  expect(fs.readFileSync(path.join(bb.root, STOOL), 'utf8')).toContain('height: { default: 0.5,')

  const stoolId = await idOf(bb, STOOL)
  await expect.poll(async () => idOf(bb, PRODUCT).catch(() => null), { timeout: 60_000, intervals: [500] }).not.toBeNull()
  const product = await bb.api.assets.get(bb.lib, await idOf(bb, PRODUCT))
  expect(product.relations.outgoing.some(r => r.type === 'source' && r.to === stoolId && r.role === 'model-source')).toBe(true)
  expect(product.provenance?.method).toBe('bowerbird.modeling/build')
  expect(fs.existsSync(path.join(bb.root, PRODUCT))).toBe(true)
  await expect(page.getByText('已生成 modeling/stool.glb').first()).toBeVisible({ timeout: 30_000 })

  // the editor's own save is not a change from elsewhere
  await page.waitForTimeout(2000)
  await expect(page.locator('[data-banner="conflict"]')).toHaveCount(0)
})

test('an error: \'topp\' marks the run error, the failed line carries the sentence, the picture stays', async ({ page }) => {
  await openStool(page)
  await expect.poll(() => drawnPixels(page), { timeout: 15_000 }).toBeGreaterThan(0)
  const text = await source(page).inputValue()
  expect(text).toContain("bevel(seat, 'top', 0.004)")
  await source(page).fill(text.replace("'top'", "'topp'"))
  await expect(editor(page)).toHaveAttribute('data-run', 'error', { timeout: 30_000 })

  const line = text.split('\n').findIndex(l => l.includes("bevel(seat, 'top'")) + 1
  await expect(page.locator(`[data-model-source] [data-line="${line}"]`)).toHaveAttribute('data-mark', 'error')
  await expect(page.locator('[data-model-source] [data-source-error]').first()).toContainText('topp')
  await expect(page.locator('[data-model-steps] [data-step-error]').first()).toContainText('topp')
  await expect(page.locator('[data-model-viewport] [data-veil]')).toBeVisible()
  await expect(parts(page)).toHaveCount(2)
  expect(await drawnPixels(page)).toBeGreaterThan(0)
})

test('changed on disk and scanned: the editor follows the file', async ({ page }) => {
  test.setTimeout(120_000)
  await openStool(page)
  const file = path.join(bb.root, STOOL)
  const before = fs.readFileSync(file, 'utf8')
  expect(before).toContain('seat: { default: 0.32,')
  const after = before.replace('seat: { default: 0.32,', 'seat: { default: 0.4,') + '// changed on disk\n'
  fs.writeFileSync(file, after)
  await bb.api.libraries.rescan(bb.lib)
  await expect(source(page)).toHaveValue(after, { timeout: 60_000 })
  await expect(editor(page)).toHaveAttribute('data-run', 'ok', { timeout: 30_000 })
  await expect(page.locator('[data-param="seat"] input[type="text"]')).toHaveValue('0.4', { timeout: 30_000 })
  await expect(page.locator('[data-banner="conflict"]')).toHaveCount(0)
})
