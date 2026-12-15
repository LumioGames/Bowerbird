import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { idOf, openDetail, startBB, waitReady } from '../helpers/b-server'
import { browseFolder, cell, decodePng, expectToolbarWhole } from '../helpers/b-ui'
import type { Bowerbird } from '../helpers/server'
// @ts-expect-error — the sample generator is plain JS
import { writeStage } from '../../fixtures/scripts/generate-stage.mjs'

/**
 * scenes.md「打开即所见」「默认预览设定」(ADR-113, ADR-114): a scene opens as its file says, on the stage sample
 * (fixtures/scripts/generate-stage.mjs):
 *   - its own look, `defaults.camera` and `defaults.time`, playing its range on a real clock, each shot's camera;
 *   - temporary changes (camera, time) in the page address, the same picture after a refresh,「回到场景默认」;
 *   - a version 1 scene; 「存为场景默认」writing only what changed;
 *   - a look whose base is not there: the error names the file and field, nothing is drawn;
 *   - the internal resolution of the look, changed by a shot;
 *   - the W2 layout: the timeline docked under the picture (a shot double-clicked zooms to it, the playhead dragged
 *     moves the time), the outliner and the details sharing one selection.
 */
let bb: Bowerbird

test.beforeAll(async () => {
  bb = await startBB({ library: 'empty' })
  const written = writeStage(bb.root) as string[]
  await waitReady(bb, written.length)
})
test.afterAll(async () => { await bb?.stop() })

const pane = (page: Page) => page.locator('.w2-dpane')
const canvas = (page: Page) => pane(page).locator('canvas').first()
const cameraButton = (page: Page) => pane(page).locator('[data-active-camera]')
const timeline = (page: Page) => pane(page).locator('[data-scene-timeline]')
const stageBox = (page: Page) => pane(page).locator('[data-internal-height]')
const sceneTime = async (page: Page) => Number(await timeline(page).getAttribute('data-scene-time'))
/** Stop at frame `n` (the stage scenes run at 12 fps): Home stops at the start, each → is one frame. */
async function seekFrame(page: Page, n: number) {
  await timeline(page).focus()
  await page.keyboard.press('Home')
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowRight')
}

async function openPanel(page: Page) {
  const b = pane(page).getByRole('button', { name: '查看选项' })
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click()
}
async function pickCamera(page: Page, name: string) {
  await cameraButton(page).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', name)
}
/**
 * The page that is open renders the library's thumbnails (the browser render worker), on the same thread as the
 * viewer: let them finish first, so the viewer's clock is timed on its own.
 */
async function thumbnailsDone() {
  await expect.poll(async () => {
    const r = await bb.api.search(bb.lib, { limit: 200 } as never) as { items: Array<{ path: string; thumbState: string }> }
    return r.items.filter(x => x.thumbState === 'pending' || x.thumbState === 'render').map(x => x.path)
  }, { timeout: 150_000, intervals: [1000] }).toEqual([])
}
/** Once the picture is drawn, the time moves on by itself within a second. */
async function expectPlaying(page: Page) {
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', /^\d+$/)
  const t0 = await sceneTime(page)
  await expect.poll(() => sceneTime(page), { timeout: 1000, intervals: [100] }).not.toBe(t0)
}
type Box = { x: number; y: number; width: number; height: number }
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
/**
 * The temporary-switch pill sits inside the picture and off the view gizmo; its buttons are whole and nothing covers
 * them (the W2 layout: the outliner and the details take the right of the viewer).
 */
async function expectTempClear(page: Page) {
  const temp = pane(page).locator('[data-scene-temp]')
  await expect(temp).toBeVisible()
  const picture = (await pane(page).locator('[data-scene-picture]').boundingBox())!
  const gizmo = (await pane(page).locator('svg.bbm-gizmo').boundingBox())!
  expect(overlap((await temp.boundingBox())!, gizmo)).toBe(false)
  const buttons = await temp.getByRole('button').all()
  expect(buttons).toHaveLength(2)
  for (const b of buttons) {
    const r = (await b.boundingBox())!
    expect(r.x).toBeGreaterThanOrEqual(picture.x)
    expect(r.x + r.width).toBeLessThanOrEqual(picture.x + picture.width)
    expect(overlap(r, gizmo)).toBe(false)
    expect(await b.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(await b.evaluate(el => {
      const at = el.getBoundingClientRect()
      const hit = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)
      return !!hit && el.contains(hit)
    })).toBe(true)
  }
}

/** Every pixel of the canvas is empty: nothing was drawn. */
async function expectBlank(page: Page) {
  const url = await canvas(page).evaluate((c: HTMLCanvasElement) => (c.width && c.height ? c.toDataURL('image/png') : ''))
  if (!url) return
  const px = decodePng(Buffer.from(url.split(',')[1]!, 'base64'))
  let alpha = 0
  for (let i = 3; i < px.data.length; i += px.channels) alpha = Math.max(alpha, px.data[i]!)
  expect(alpha).toBe(0)
}

test('打开即所见：场景自带的设定、defaults.camera、时间在走；刷新后一样', async ({ page }) => {
  test.setTimeout(240_000)
  await browseFolder(page, bb, 'stage')
  await thumbnailsDone()
  await cell(page, 'route.scene.json').dblclick()
  await expect(page.locator('.w2-dh b')).toHaveText('route.scene.json')
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'wide')
  await expect(timeline(page)).toBeVisible()
  await expectPlaying(page)
  await openPanel(page)
  const source = pane(page).locator('[data-look-source]')
  await expect(source).toHaveAttribute('data-look-source', 'scene')
  await expect(source).toHaveAttribute('data-look-id', 'scene:stage/route.scene.json')
  await expect(source).toContainText('场景自带')
  // nothing temporary: the address has no view parameters
  expect(new URL(page.url()).searchParams.get('camera')).toBeNull()

  await page.reload()
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'wide')
  await expect(timeline(page)).toBeVisible()
  await expectPlaying(page)
})

test('临时切换写进网址：换镜头、拖时间，刷新后同一画面；回到场景默认去掉参数', async ({ page }) => {
  await openDetail(page, bb, 'stage/route.scene.json')
  await expect(timeline(page)).toBeVisible()
  await pickCamera(page, 'follow')
  // Closing the camera menu restores focus to its trigger asynchronously and can steal Home.
  // Seek absolutely on the ruler: the full six-second route opens with frame 36 at its centre.
  await timeline(page).locator('[data-ruler]').click()
  const play = timeline(page).getByRole('button', { name: '播放（空格）', exact: true })
  await expect(play).toBeVisible()
  await expect(timeline(page)).toHaveAttribute('data-scene-time', '3.000')
  await expect.poll(() => new URL(page.url()).searchParams.get('camera')).toBe('follow')
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).toBe('3')
  await expect(pane(page).locator('[data-scene-temp]')).toContainText('临时：')

  await page.reload()
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'follow')
  await expect(play).toBeVisible()
  await expect(timeline(page)).toHaveAttribute('data-scene-time', '3.000')
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', '180') // 跟拍 has actually drawn
  // the pill clears the gizmo and keeps its buttons whole, here and in a narrower window (a smaller picture)
  await expect(async () => { await expectTempClear(page) }).toPass({ timeout: 5000 })
  const viewport = page.viewportSize()!
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect(async () => { await expectTempClear(page) }).toPass({ timeout: 5000 })
  await page.setViewportSize(viewport)
  await expect(async () => { await expectTempClear(page) }).toPass({ timeout: 5000 })
  await expect(play).toBeVisible()
  await expect(timeline(page)).toHaveAttribute('data-scene-time', '3.000') // still stopped after the resizes

  await pane(page).getByRole('button', { name: '回到场景默认' }).click()
  await expect.poll(() => new URL(page.url()).searchParams.get('camera')).toBeNull()
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).toBeNull()
  await expect(pane(page).locator('[data-scene-temp]')).toHaveCount(0)
  await expectPlaying(page)
})

test('version 1 的场景照常显示，镜头 main 可选', async ({ page }) => {
  await openDetail(page, bb, 'stage/still.scene.json')
  await expect(pane(page).locator('[data-viewer-failure]')).toHaveCount(0)
  await expect(timeline(page)).toBeVisible() // the walker plays its clip
  await pickCamera(page, 'main')
  await expect.poll(async () => {
    const url = await canvas(page).evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'))
    const px = decodePng(Buffer.from(url.split(',')[1]!, 'base64'))
    let alpha = 0
    for (let i = 3; i < px.data.length; i += px.channels) alpha = Math.max(alpha, px.data[i]!)
    return alpha
  }).toBeGreaterThan(0)
})

test('存为场景默认：只把 defaults.camera 改成 side，其余不动', async ({ page }) => {
  const file = path.join(bb.root, 'stage/twin-b.scene.json')
  const before = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  await openDetail(page, bb, 'stage/twin-b.scene.json')
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'main')
  await pickCamera(page, 'side')
  const temp = pane(page).locator('[data-scene-temp]')
  await expect(temp).toContainText('镜头 side')
  await temp.getByRole('button', { name: '存为场景默认' }).click()
  await expect.poll(() => (JSON.parse(fs.readFileSync(file, 'utf8')) as { defaults?: { camera?: string } }).defaults?.camera, { timeout: 15_000 }).toBe('side')
  const after = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  expect(after).toEqual({ ...before, defaults: { ...(before.defaults as object), camera: 'side' } })
  // the default now: no temporary bar, no parameters
  await expect(temp).toHaveCount(0)
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'side')
  expect(new URL(page.url()).searchParams.get('camera')).toBeNull()
})

test('底子不存在：说出文件和字段，画布不画默认画面', async ({ page }) => {
  const twin = JSON.parse(fs.readFileSync(path.join(bb.root, 'stage/twin-a.scene.json'), 'utf8')) as { lookdev: { base: string } }
  twin.lookdev.base = 'looks/nowhere.lookdev.json'
  fs.writeFileSync(path.join(bb.root, 'stage/lost-base.scene.json'), JSON.stringify(twin, null, 2) + '\n')
  await expect.poll(async () => idOf(bb, 'stage/lost-base.scene.json').then(() => true, () => false), { timeout: 30_000 }).toBe(true)
  await waitReady(bb)
  await openDetail(page, bb, 'stage/lost-base.scene.json')
  const failure = pane(page).locator('[data-viewer-failure]')
  await expect(failure).toContainText('无法加载场景')
  await expect(failure).toContainText('stage/lost-base.scene.json 的 lookdev.base：资产库里没有')
  await page.waitForTimeout(800)
  await expectBlank(page)
})

test('低分辨率：开场 240，跟拍分镜改成 180', async ({ page }) => {
  await openDetail(page, bb, 'stage/route.scene.json')
  await expect(timeline(page)).toBeVisible()
  await seekFrame(page, 12) // 1 s: 开场
  await expect(timeline(page)).toHaveAttribute('data-scene-time', '1.000')
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', '240')
  await seekFrame(page, 36) // 3 s: 跟拍
  await expect(timeline(page)).toHaveAttribute('data-scene-time', '3.000')
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', '180')
})

test('时间轴：双击分镜放大到那一段，拖播放头改时间', async ({ page }) => {
  await openDetail(page, bb, 'stage/route.scene.json')
  await expect(timeline(page)).toBeVisible()
  const view = async (): Promise<[number, number]> => [Number(await timeline(page).getAttribute('data-view-start')), Number(await timeline(page).getAttribute('data-view-end'))]
  const [s0, e0] = await view()
  await timeline(page).locator('button[data-shot="跟拍"]').dblclick()
  await expect.poll(async () => { const [s, e] = await view(); return e - s }).toBeLessThan(e0 - s0)
  const [s1, e1] = await view()
  expect(s1).toBeLessThanOrEqual(2)
  expect(e1).toBeGreaterThanOrEqual(4.5)

  // back to the whole timeline (F); the playhead dragged along the ruler: the time follows it and stays there
  await timeline(page).focus()
  await page.keyboard.press('f')
  await expect.poll(view).toEqual([s0, e0])
  const at = (frac: number) => s0 + (e0 - s0) * frac
  const box = (await timeline(page).locator('[data-ruler]').boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * 0.2, y)
  await page.mouse.down()
  await expect.poll(() => sceneTime(page)).toBeCloseTo(at(0.2), 0)
  await page.mouse.move(box.x + box.width * 0.7, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => sceneTime(page)).toBeCloseTo(at(0.7), 0)
  const t = await sceneTime(page)
  await page.waitForTimeout(500)
  expect(await sceneTime(page)).toBe(t)
})

test('大纲点一行，细节就是那个物体；时间轴上它的轨道也选中', async ({ page }) => {
  await openDetail(page, bb, 'stage/route.scene.json')
  await expect(timeline(page)).toBeVisible()
  const outliner = pane(page).locator('[data-scene-outliner]')
  const details = pane(page).locator('[data-scene-details]')
  await outliner.locator('[role=treeitem][data-path="walker"]').click()
  await expect(details.locator('[data-name]')).toHaveText('walker')
  await expect(timeline(page).locator('[data-object="walker"]')).toHaveAttribute('aria-selected', 'true')
  await outliner.locator('[role=treeitem][data-path="镜头/follow"]').click()
  await expect(details.locator('[data-name]')).toHaveText('follow')
  await expect(outliner.locator('[role=treeitem][data-path="walker"]')).toHaveAttribute('aria-selected', 'false')
})

// scene-plugin.md「查看器」at narrow windows (the info column open): the toolbar folds into「⋯」and down to icons
// instead of squeezing its words, the temporary pill is an icon in a corner of the small picture, and 细节 shows whole
// numbers (a vector that does not fit beside its label goes under it).
test('窄窗口：工具栏收进「⋯」不挤字，临时提示是画面角上的图标，细节里的数整个显示', async ({ page }) => {
  const route = JSON.parse(fs.readFileSync(path.join(bb.root, 'stage/route.scene.json'), 'utf8')) as { items: Array<{ name: string; position?: number[]; rotation?: number[] }> }
  const crate = route.items.find(i => i.name === 'crate-a')!
  crate.position = [-2.141, 0.035, -1.575]
  crate.rotation = [0, -78.344, 0]
  fs.writeFileSync(path.join(bb.root, 'stage/far.scene.json'), JSON.stringify(route, null, 2) + '\n')
  await expect.poll(async () => idOf(bb, 'stage/far.scene.json').then(() => true, () => false), { timeout: 30_000 }).toBe(true)
  await waitReady(bb)
  await openDetail(page, bb, 'stage/far.scene.json')
  await expect(timeline(page)).toBeVisible()
  await pickCamera(page, 'follow')
  await pane(page).locator('[data-scene-outliner] [role=treeitem][data-path="crate-a"]').click()
  const details = pane(page).locator('[data-scene-details]')
  await expect(details.locator('[data-name]')).toHaveText('crate-a')
  const temp = pane(page).locator('[data-scene-temp]')

  // 1440: nothing folded, the pill wrapped beside the gizmo as before
  expect(await expectToolbarWhole(pane(page))).toBe(0)
  await expect(temp).toHaveAttribute('data-mode', 'wrap')

  for (const size of [{ width: 1100, height: 800 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(size)
    expect(await expectToolbarWhole(pane(page)), `${size.width}`).toBeGreaterThan(0)
    // what was folded is in the「⋯」menu: 转台 and 尺寸 first
    await pane(page).getByRole('button', { name: '更多', exact: true }).click()
    await expect(page.getByRole('menuitemcheckbox', { name: '转台' })).toBeVisible()
    await page.keyboard.press('Escape')
    // the pill: an icon with its two buttons, over at most a fifth of what shows the scene (the 16:9 frame, not its
    // black bars: at 1024 it goes to the bottom bar)
    await expect(temp).toHaveAttribute('data-mode', 'icon')
    await expectTempClear(page)
    const frame = (await pane(page).locator('[data-stage-box]').boundingBox())!
    const pill = (await temp.boundingBox())!
    const across = Math.max(0, Math.min(pill.x + pill.width, frame.x + frame.width) - Math.max(pill.x, frame.x))
    const down = Math.max(0, Math.min(pill.y + pill.height, frame.y + frame.height) - Math.max(pill.y, frame.y))
    expect(across * down, `${size.width}`).toBeLessThanOrEqual(0.2 * frame.width * frame.height)
    // 细节: every number whole
    for (const field of ['transform.position', 'transform.rotation']) {
      const inputs = details.locator(`[data-field="${field}"] input`)
      await expect(inputs).toHaveCount(3)
      for (const input of await inputs.all()) expect(await input.evaluate((i: HTMLInputElement) => i.scrollWidth <= i.clientWidth + 1), `${field} ${await input.inputValue()}`).toBe(true)
    }
    await expect(details.locator('[data-field="transform.rotation"] input').nth(1)).toHaveValue('-78.344')
  }
})

// P2-12: the grid's hover preview of a scene starts from its thumbnail's shot (defaults.time, that moment's camera, the
// aspect of defaults.size, the look's internal resolution) and plays the timeline on as the viewer does; a scene that
// does not move and is seen through a camera stays its thumbnail (scene-hover.ts).
test('网格悬停：场景从缩略图那一刻按时间轴播放，宽高比同缩略图；不动、有镜头的场景停在缩略图', async ({ page }) => {
  test.setTimeout(240_000)
  await browseFolder(page, bb, 'stage')
  await thumbnailsDone()
  await page.reload()
  const route = cell(page, 'route.scene.json')
  await expect(route.locator('img').first()).toBeVisible({ timeout: 15_000 })
  await route.hover()
  const cv = route.locator('canvas.bbm-cell3d')
  await expect(cv).toBeVisible({ timeout: 30_000 })
  const [w, h] = await cv.evaluate((c: HTMLCanvasElement) => [c.width, c.height])
  // 640:360 at the internal height of dusk (240; 180 once 跟拍 plays), not the cell's square
  expect(Math.abs(w! / h! - 640 / 360)).toBeLessThan(0.01)
  expect([240, 180]).toContain(h)
  const first = await cv.evaluate((c: HTMLCanvasElement) => c.toDataURL())
  await expect.poll(() => cv.evaluate((c: HTMLCanvasElement) => c.toDataURL()), { timeout: 5000, intervals: [200] }).not.toBe(first)
  await page.mouse.move(5, 5)
  await expect(cv).toHaveCount(0)

  const twin = cell(page, 'twin-a.scene.json')
  await twin.hover()
  await page.waitForTimeout(3000)
  await expect(twin.locator('canvas.bbm-cell3d')).toHaveCount(0)
})
