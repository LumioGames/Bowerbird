import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { startBB, idOf, openDetail, waitReady, libPath } from '../helpers/b-server'
import { browseFolder, cell } from '../helpers/b-ui'
import { REPO, waitIdle, type Bowerbird } from '../helpers/server'
// @ts-expect-error — plain ESM script without type declarations
import { writeStage } from '../../fixtures/scripts/generate-stage.mjs'

/**
 * scenes.md「默认预览设定」, ADR-114: one preview look everywhere — a scene's own, the deepest `lookdevByFolder` row,
 * the library's `lookdev`, the built-in studio — for grid thumbnails (`thumbnails: studio | preview | full`), quick
 * look, the viewer and `bb render`. Runs on the stage sample (fixtures/scripts/lib/stage.mjs) in an empty library:
 * `stage/looks/dusk.lookdev.json` draws at 240 px high with `filter: nearest`.
 *
 * Whether a thumbnail has its look's background is checked with `builtin:sunset` (an environment background), not
 * with dusk: dusk's `background: { type: 'color' }` does not draw anywhere today — the colour background's shader
 * uses `bbColor` without declaring it (lookdev/runtime.ts `buildBackground`), so its program does not link.
 *
 * The look-source display in quick look and the viewer (`[data-look-source]`, `data-look-folder`, `data-look-id`) is
 * card K1's; the `bb render` summary is card K2's: those checks have tests of their own, after the others.
 */
let bb: Bowerbird
test.beforeAll(async ({}, info) => {
  info.setTimeout(180_000)
  bb = await startBB({ library: 'empty' })
  writeStage(bb.root)
  await waitReady(bb, STAGE_FILES, 120_000)
})
test.afterAll(async () => { await bb?.stop() })

/**
 * Let the open page finish the renders a settings change queued before the test ends: Playwright closes it without
 * pagehide, and a render task it had taken stays leased to it for 120 s (ADR-052), holding the next test's thumbnail.
 */
test.afterEach(async ({ page }) => {
  if (!bb || !page.url().startsWith(bb.url)) return
  await expect.poll(async () => {
    const j = await bb.api.jobs.overview(bb.lib)
    return j.busy + j.waitingRender
  }, { timeout: 150_000, intervals: [500, 1000, 2000] }).toBe(0)
})

/** rig/ (puppet, two animation files, three loose ones) and stage/ (prop, LookDev, four scenes). */
const STAGE_FILES = 12
const MODEL = 'bowerbird.model'
const DUSK = 'stage/looks/dusk.lookdev.json'
/** dusk.lookdev.json `resolution.height`. */
const DUSK_HEIGHT = 240

/**
 * Save the model plugin's library settings and let the pipeline take them in: thumbnails whose look changed are
 * queued again (their cache key follows the look, render-inputs.ts) before anyone reads their state.
 */
async function settings(values: Record<string, unknown>): Promise<void> {
  await bb.api.plugins.putLibrarySettings(bb.lib, MODEL, values)
  await new Promise(r => setTimeout(r, 1000))
  await waitIdle(bb)
}

interface Thumb { url: string; aspect: number | null }

/** The asset's thumbnail once it is ready and is not `old` (the render worker of an open page draws it). */
async function readyThumb(p: string, old: string | null = null, timeout = 150_000): Promise<Thumb> {
  const id = await idOf(bb, p)
  let got: Thumb | null = null
  await expect.poll(async () => {
    const a = await bb.api.assets.get(bb.lib, id)
    if (a.thumbState === 'ready' && a.thumbnail && a.thumbnail !== old) got = { url: a.thumbnail, aspect: a.aspect }
    return got ? 'ready' : `${p}: ${a.thumbState} ${a.thumbnail ?? ''}`
  }, { timeout, intervals: [500, 1000, 2000] }).toBe('ready')
  return got!
}

/** The picture behind a thumbnail URL, decoded in the page: its size and the alpha of a corner pixel. */
async function picture(page: Page, url: string): Promise<{ width: number; height: number; cornerAlpha: number }> {
  return page.evaluate(async u => {
    const img = new Image()
    img.src = u
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(img, 0, 0)
    return { width: img.naturalWidth, height: img.naturalHeight, cornerAlpha: ctx.getImageData(1, 1, 1, 1).data[3]! }
  }, url)
}

/** `bb render …` against this server (packages/cli through b-launch.mjs), in `cwd`. */
function bbCli(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(REPO, 'e2e/helpers/b-launch.mjs'), ...args], {
      cwd, env: { ...process.env, BOWERBIRD_URL: bb.url }, timeout: 150_000, maxBuffer: 8 << 20
    }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, out: `${stdout}\n${stderr}` })
    })
  })
}

/* ───────────── thumbnails (this card alone) ───────────── */

test('全库 lookdev 设成 dusk、thumbnails: full 后 rig/puppet.glb 的网格缩略图重画：地址变了，高是 240 的整数倍', async ({ page }) => {
  test.setTimeout(360_000)
  await settings({})
  await browseFolder(page, bb, 'rig')
  await expect(cell(page, 'puppet.glb')).toBeVisible()
  const studio = await readyThumb('rig/puppet.glb')
  // the built-in studio thumbnail has no background
  expect((await picture(page, studio.url)).cornerAlpha).toBeLessThan(16)

  await settings({ lookdev: DUSK, thumbnails: 'full' })
  const dusk = await readyThumb('rig/puppet.glb', studio.url)
  expect(dusk.url).not.toBe(studio.url)
  const pic = await picture(page, dusk.url)
  // 240 px high inside with `nearest`: the thumbnail is a whole multiple of it, the long edge at most 512
  expect(pic.height % DUSK_HEIGHT).toBe(0)
  expect(Math.max(pic.width, pic.height)).toBeLessThanOrEqual(512)
  expect(dusk.aspect).toBeCloseTo(pic.width / pic.height, 3)
})

test('给 rig 文件夹配一行 lookdevByFolder（builtin:sunset）：rig/puppet.glb 重画、画了背景，stage/props/crate.glb 仍是全库默认、不重画；改成 thumbnails: preview 后不画背景', async ({ page }) => {
  test.setTimeout(360_000)
  await settings({ lookdev: DUSK, thumbnails: 'full' })
  await browseFolder(page, bb, 'stage/props')
  const crate = await readyThumb('stage/props/crate.glb')
  const puppet = await readyThumb('rig/puppet.glb')

  await settings({ lookdev: DUSK, thumbnails: 'full', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }] })
  await browseFolder(page, bb, 'rig')
  const sunset = await readyThumb('rig/puppet.glb', puppet.url)
  expect(sunset.url).not.toBe(puppet.url)
  // sunset has no low-resolution setting: the usual 512 px long edge
  const pic = await picture(page, sunset.url)
  expect(Math.max(pic.width, pic.height)).toBe(512)
  // `full` draws the look as the viewer does: its background fills the corners
  expect(pic.cornerAlpha).toBeGreaterThan(240)
  // crate's look did not change, so neither did its thumbnail
  const a = await bb.api.assets.get(bb.lib, await idOf(bb, 'stage/props/crate.glb'))
  expect(a.thumbState).toBe('ready')
  expect(a.thumbnail).toBe(crate.url)

  // `preview`: the same look without its background (forThumbnail)
  await settings({ lookdev: DUSK, thumbnails: 'preview', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }] })
  const preview = await readyThumb('rig/puppet.glb', sunset.url)
  expect(preview.url).not.toBe(sunset.url)
  const bare = await picture(page, preview.url)
  expect(bare.cornerAlpha).toBeLessThan(16)
  expect(Math.max(bare.width, bare.height)).toBe(512)
})

test('stage/route.scene.json 自带 lookdev：缩略图按场景画，宽高比是 defaults.size 的 16:9（640:360），高是 240 的整数倍', async ({ page }) => {
  test.setTimeout(360_000)
  await browseFolder(page, bb, 'stage')
  await expect(cell(page, 'route.scene.json')).toBeVisible()
  const route = await readyThumb('stage/route.scene.json')
  expect(route.aspect).not.toBeNull()
  expect(Math.abs(route.aspect! - 640 / 360)).toBeLessThan(0.01)
  const pic = await picture(page, route.url)
  // the scene's look (base dusk.lookdev.json: 240 px high, nearest) at 16:9 is 427 × 240 inside
  expect(pic.height % DUSK_HEIGHT).toBe(0)
  expect(Math.abs(pic.width / pic.height - 640 / 360)).toBeLessThan(0.01)
})

/* ───────────── the settings page ───────────── */

test('设置页的「3D 模型」插件设置里有「按文件夹的预览设定」一栏（随资产库）和「缩略图」三档', async ({ page }) => {
  await page.goto(libPath(bb, `/settings/${MODEL}`))
  const body = page.locator('.w2-st__body')
  await expect(body.locator('h2')).toBeVisible()
  const card = body.locator('.w2-st__h3', { hasText: '按文件夹的预览设定' })
  await expect(card).toBeVisible()
  await expect(card.locator('..')).toContainText('随资产库')
  const thumbs = body.getByRole('combobox', { name: '缩略图' })
  await expect(thumbs.locator('option:not([disabled])')).toHaveText(['内置工作室', '预览设定（不画背景）', '和查看器一样'])
})

// P2-11: `thumbnails` has no manifest default (so the server sees the old switch); with only the old switch saved the
// dropdown is「未设置」, not「内置工作室」, and picking「内置工作室」saves.
test('只存了旧开关 thumbnailLookdev 的库：「缩略图」显示「未设置」，选「内置工作室」能存下', async ({ page }) => {
  await settings({ thumbnailLookdev: true })
  await page.goto(libPath(bb, `/settings/${MODEL}`))
  const thumbs = page.locator('.w2-st__body').getByRole('combobox', { name: '缩略图' })
  await expect(thumbs.locator('option:checked')).toHaveText('未设置')
  await thumbs.selectOption({ label: '内置工作室' })
  await expect.poll(async () => (await bb.api.plugins.librarySettings(bb.lib, MODEL)).values)
    .toEqual({ thumbnailLookdev: true, thumbnails: 'studio' })
  await expect(thumbs.locator('option:checked')).toHaveText('内置工作室')
})

// A list setting of plain-text rows is a table on the settings page (TableEditor in
// packages/web/src/pages/settings/plugins.tsx): one textbox per cell, named by the field's title.
test('设置页「按文件夹的预览设定」加一行（rig → builtin:sunset），保存后经 API 读回这一行', async ({ page }) => {
  await settings({ lookdev: DUSK, thumbnails: 'full' })
  await page.goto(libPath(bb, `/settings/${MODEL}`))
  const card = page.locator('.w2-st__body').locator('div', { has: page.locator('.w2-st__h3', { hasText: '按文件夹的预览设定' }) }).last()
  await card.getByRole('button', { name: /添加|新增/ }).click()
  await card.getByRole('textbox', { name: '文件夹' }).last().fill('rig')
  await card.getByRole('textbox', { name: 'LookDev' }).last().fill('builtin:sunset')
  await card.getByRole('button', { name: /保存/ }).click()
  await expect.poll(async () => (await bb.api.plugins.librarySettings(bb.lib, MODEL)).values?.lookdevByFolder)
    .toEqual([{ folder: 'rig', lookdev: 'builtin:sunset' }])
})

/* ───────────── look source in quick look and the viewer (card K1), `bb render` summary (card K2) ───────────── */

/** The look-source display K1 puts in quick look's title bar and the viewer's environment section. */
const source = (scope: ReturnType<Page['locator']>) => scope.locator('[data-look-source]').first()

async function quickLook(page: Page, folder: string, name: string) {
  await browseFolder(page, bb, folder)
  await cell(page, name).click()
  await page.keyboard.press(' ')
  const ql = page.getByRole('dialog', { name: '快速预览' })
  await expect(ql).toBeVisible()
  return ql
}

test('[K1] 全库默认是 dusk 时，rig/puppet.glb 的空格预览与查看器显示来源「全库默认」', async ({ page }) => {
  test.setTimeout(180_000)
  await settings({ lookdev: DUSK, thumbnails: 'full' })
  const ql = await quickLook(page, 'rig', 'puppet.glb')
  await expect(source(ql)).toHaveAttribute('data-look-source', 'library', { timeout: 30_000 })
  await expect(source(ql)).toHaveAttribute('data-look-id', `lib:${DUSK}`)
  await page.keyboard.press('Escape')
  await openDetail(page, bb, 'rig/puppet.glb')
  const pane = page.locator('.w2-dpane')
  await expect(source(pane)).toHaveAttribute('data-look-source', 'library', { timeout: 30_000 })
  await expect(source(pane)).toHaveAttribute('data-look-id', `lib:${DUSK}`)
})

test('[K1] rig 文件夹配了 builtin:sunset：rig/puppet.glb 的来源是「文件夹 rig」，stage/props/crate.glb 仍是「全库默认」', async ({ page }) => {
  test.setTimeout(180_000)
  await settings({ lookdev: DUSK, thumbnails: 'full', lookdevByFolder: [{ folder: 'rig', lookdev: 'builtin:sunset' }] })
  const ql = await quickLook(page, 'rig', 'puppet.glb')
  await expect(source(ql)).toHaveAttribute('data-look-source', 'folder', { timeout: 30_000 })
  await expect(source(ql)).toHaveAttribute('data-look-folder', 'rig')
  await expect(source(ql)).toHaveAttribute('data-look-id', 'builtin:sunset')
  await page.keyboard.press('Escape')
  await openDetail(page, bb, 'rig/puppet.glb')
  await expect(source(page.locator('.w2-dpane'))).toHaveAttribute('data-look-source', 'folder', { timeout: 30_000 })
  await expect(source(page.locator('.w2-dpane'))).toHaveAttribute('data-look-folder', 'rig')
  await openDetail(page, bb, 'stage/props/crate.glb')
  await expect(source(page.locator('.w2-dpane'))).toHaveAttribute('data-look-source', 'library', { timeout: 30_000 })
  await expect(source(page.locator('.w2-dpane'))).toHaveAttribute('data-look-id', `lib:${DUSK}`)
})

test('[K2] 全库默认是 dusk 时，bb render rig/puppet.glb 的摘要提到 dusk.lookdev.json', async () => {
  test.setTimeout(240_000)
  await settings({ lookdev: DUSK, thumbnails: 'full' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-e2e-preview-look-'))
  try {
    const r = await bbCli(['render', 'rig/puppet.glb', '--out', path.join(dir, 'puppet.png')], dir)
    expect(r.code, r.out).toBe(0)
    expect(fs.existsSync(path.join(dir, 'puppet.png'))).toBe(true)
    expect(r.out).toContain('dusk.lookdev.json')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
