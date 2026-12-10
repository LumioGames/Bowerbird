import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { idOf, openDetail, startBB, waitReady } from '../helpers/b-server'
import { browseFolder, cell, decodePng } from '../helpers/b-ui'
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
 *   - the internal resolution of the look, changed by a shot.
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
const timebar = (page: Page) => pane(page).locator('[data-scene-timebar]')
const stageBox = (page: Page) => pane(page).locator('[data-internal-height]')
const sceneTime = async (page: Page) => Number(await timebar(page).getAttribute('data-scene-time'))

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
  await expect(timebar(page)).toBeVisible()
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
  await expect(timebar(page)).toBeVisible()
  await expectPlaying(page)
})

test('临时切换写进网址：换镜头、拖时间，刷新后同一画面；回到场景默认去掉参数', async ({ page }) => {
  await openDetail(page, bb, 'stage/route.scene.json')
  await expect(timebar(page)).toBeVisible()
  await pickCamera(page, 'follow')
  await timebar(page).getByRole('slider', { name: '时间轴' }).fill('36') // 12 fps: 3 s
  await expect(timebar(page)).toHaveAttribute('data-scene-time', '3.000')
  await expect.poll(() => new URL(page.url()).searchParams.get('camera')).toBe('follow')
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).toBe('3')
  await expect(pane(page).locator('[data-scene-temp]')).toContainText('临时：')

  await page.reload()
  await expect(cameraButton(page)).toHaveAttribute('data-active-camera', 'follow')
  await expect(timebar(page)).toHaveAttribute('data-scene-time', '3.000')
  await page.waitForTimeout(500)
  await expect(timebar(page)).toHaveAttribute('data-scene-time', '3.000') // stopped there

  await pane(page).getByRole('button', { name: '回到场景默认' }).click()
  await expect.poll(() => new URL(page.url()).searchParams.get('camera')).toBeNull()
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).toBeNull()
  await expect(pane(page).locator('[data-scene-temp]')).toHaveCount(0)
  await expectPlaying(page)
})

test('version 1 的场景照常显示，镜头 main 可选', async ({ page }) => {
  await openDetail(page, bb, 'stage/still.scene.json')
  await expect(pane(page).locator('[data-viewer-failure]')).toHaveCount(0)
  await expect(timebar(page)).toBeVisible() // the walker plays its clip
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
  await expect(timebar(page)).toBeVisible()
  const slider = timebar(page).getByRole('slider', { name: '时间轴' })
  await slider.fill('12') // 1 s: 开场
  await expect(timebar(page)).toHaveAttribute('data-scene-time', '1.000')
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', '240')
  await slider.fill('36') // 3 s: 跟拍
  await expect(timebar(page)).toHaveAttribute('data-scene-time', '3.000')
  await expect(stageBox(page)).toHaveAttribute('data-internal-height', '180')
})
