import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '../helpers/test'
import { startBowerbird, waitIdle, type Bowerbird } from '../helpers/server'
import { idOf, libPath, openDetail } from '../helpers/b-server'
import { browseFolder, cell, decodePng, pngStats, toast } from '../helpers/b-ui'
// @ts-expect-error — the sample generator is plain JS
import { writeRig } from '../../fixtures/scripts/generate-rig.mjs'

/**
 * builtin-plugins.md「3D 模型」: animations (ADR-085 … ADR-089) on the rig sample (fixtures/scripts/generate-rig.mjs):
 * a skinned puppet whose first clip does not start in the rest pose, animation-only GLB and FBX files, an empty GLB.
 *   - 取景: a model opens in its rest pose; a clip that carries it away stays in the picture and in its size box
 *   - 格式: files with clips and no mesh are「动画」with a「段数 · 时长」badge
 *   - 缩略图: bones when there is no mesh, the paired model's mesh otherwise, a failure when there is nothing to draw
 *   - 配对: the `uses` relation made at extraction, the merged clip list, pairing by hand, going from one to the other
 *   - 播放: frame steps, frame read-out, the ruler, speeds, the clip table, display names, the transition preview
 */
let bb: Bowerbird
let seed = ''

test.beforeAll(async () => {
  seed = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-rig-'))
  writeRig(seed)
  bb = await startBowerbird({ library: { dir: seed } })
  if ((await bb.api.libraries.get(bb.lib)).state !== 'ready') await bb.api.libraries.init(bb.lib)
  const end = Date.now() + 60_000
  for (;;) {
    const r = await bb.api.search(bb.lib, { limit: 50 } as never) as { total: number }
    if (r.total >= 6) break
    if (Date.now() > end) throw new Error('the rig sample was not registered')
    await new Promise(r => setTimeout(r, 300))
  }
  await waitIdle(bb)
})
test.afterAll(async () => { await bb?.stop(); if (seed) fs.rmSync(seed, { recursive: true, force: true }) })

const pane = (page: Page) => page.locator('.w2-dpane')
const canvas = (page: Page) => pane(page).locator('canvas').first()
const bar = (page: Page) => pane(page).locator('[data-timeline]')
const frames = (page: Page) => bar(page).locator('[data-frames]')
const clipLabel = (page: Page) => bar(page).locator('[data-clip-label]')
const table = (page: Page) => pane(page).getByRole('table', { name: '动作' })
const row = (page: Page, name: string) => table(page).locator(`[data-clip-row="${name}"]`)

async function openModel(page: Page, p: string) {
  const id = await openDetail(page, bb, p)
  await expect(pane(page).getByRole('group', { name: '视图方向' })).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(800) // first frames
  return id
}
async function openPanel(page: Page) {
  const b = pane(page).getByRole('button', { name: '查看选项' })
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click()
  await expect(table(page)).toBeVisible()
}
async function detail(p: string) { return bb.api.assets.get(bb.lib, await idOf(bb, p)) }

/** The canvas's own pixels — what was rendered, without the page's overlays on top (view cube, animation bar, notes). */
async function rendered(page: Page) {
  const url = await canvas(page).evaluate(c => (c as HTMLCanvasElement).toDataURL('image/png'))
  return decodePng(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
}

/**
 * Where blue is on the canvas (the studio background and the shadow are grey): the puppet and, while the size box is
 * shown, its lines — which enclose the puppet. The box of it in 0 … 1, and how many pixels.
 */
async function blueBox(page: Page) {
  const px = await rendered(page)
  let x0 = px.width, x1 = -1, y0 = px.height, y1 = -1, n = 0
  for (let y = 0; y < px.height; y += 2) for (let x = 0; x < px.width; x += 2) {
    const i = (y * px.width + x) * px.channels
    if (px.data[i + 2]! - px.data[i]! > 28) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  }
  return { n, x0: x0 / px.width, x1: x1 / px.width, y0: y0 / px.height, y1: y1 / px.height }
}
/** Pixels of the bone colour (warm, lighter than the grey around it). */
async function bonePixels(page: Page) {
  const px = await rendered(page)
  let n = 0
  for (let i = 0; i < px.data.length; i += px.channels * 4) if (px.data[i]! - px.data[i + 2]! > 16 && px.data[i]! > 150) n++
  return n
}
/** Opaque pixels of an asset's stored thumbnail, as the browser decodes it. */
async function thumbPixels(page: Page, p: string) {
  const d = await detail(p)
  expect(d.thumbnail).toBeTruthy()
  return page.evaluate(async url => {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0)
    const data = g.getImageData(0, 0, c.width, c.height).data
    let opaque = 0, blue = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 8) { opaque++; if (data[i + 2]! - data[i]! > 28) blue++ }
    return { w: c.width, h: c.height, opaque, blue }
  }, d.thumbnail!)
}

test('格式：有片段没有网格的是「动画」，角标是段数与总时长；模型仍是模型（ADR-086）', async ({ page }) => {
  const want: Array<[string, string, string]> = [
    ['rig/puppet.glb', 'model', '132 面'],
    ['rig/puppet@bow.glb', 'animation', '1 段 · 1.5 秒'],
    ['rig/puppet@moves.glb', 'animation', '2 段 · 2.0 秒'],
    ['rig/loose/crane@swing.glb', 'animation', '1 段 · 2.0 秒'],
    ['rig/loose/crane@turn.fbx', 'animation', '2 段 · 2.5 秒']
  ]
  for (const [p, format, badge] of want) expect(await detail(p), p).toMatchObject({ format, badge })
  expect((await detail('rig/puppet@moves.glb')).tech).toMatchObject({ animations: 2, duration: 2, bones: 12, frameRate: 30 })
  const only = await bb.api.search(bb.lib, { filter: { format: ['animation'] }, limit: 50 } as never) as { items: Array<{ name: string }> }
  expect(only.items.map(i => i.name).sort()).toEqual(['crane@swing.glb', 'crane@turn.fbx', 'puppet@bow.glb', 'puppet@moves.glb'])
  // the grid says it in words, and the inspector lists the clips
  await browseFolder(page, bb, 'rig')
  await expect(page.getByText('2 段 · 2.0 秒')).toBeVisible()
  await openModel(page, 'rig/puppet@moves.glb')
  const info = page.locator('.w2-insp, aside').filter({ hasText: '技术信息' }).last()
  await expect(info).toContainText('2 段')
  await expect(info).toContainText('30 帧/秒')
  await expect(info).toContainText('1.00 秒 · 31 帧')
})

test('配对：提取时自动建立「动画 → 模型」的引用关系，带位置名；没有模型的不配（ADR-088）', async () => {
  const model = await detail('rig/puppet.glb')
  for (const p of ['rig/puppet@bow.glb', 'rig/puppet@moves.glb']) {
    const d = await detail(p)
    expect(d.relations.outgoing.map(r => [r.type, r.to, r.slot, r.broken])).toEqual([['uses', model.id, 'puppet.glb', false]])
    expect(d.unresolvedRefs).toEqual([])
    // worked out, like a texture slot: no .bmeta is written for it while nobody said anything about the file (ADR-067)
    expect(fs.existsSync(path.join(bb.root, p + '.bmeta'))).toBe(false)
  }
  expect(model.relations.incoming.map(r => r.target?.name).sort()).toEqual(['puppet@bow.glb', 'puppet@moves.glb'])
  expect(fs.existsSync(path.join(bb.root, 'rig/puppet.glb.bmeta'))).toBe(false)
  for (const p of ['rig/loose/crane@swing.glb', 'rig/loose/crane@turn.fbx']) expect((await detail(p)).relations.outgoing).toEqual([])
})

test('缩略图：没有网格画骨骼，配了模型用模型摆片段中间一帧；画面是空的记为失败（ADR-087）', async ({ page }) => {
  await browseFolder(page, bb, 'rig')
  const all = ['rig/puppet.glb', 'rig/puppet@bow.glb', 'rig/puppet@moves.glb', 'rig/loose/crane@swing.glb', 'rig/loose/crane@turn.fbx', 'rig/loose/nothing.glb']
  await expect.poll(async () => (await Promise.all(all.map(detail))).map(d => d.thumbState).filter(s => s !== 'ready' && s !== 'failed'), { timeout: 90_000 }).toEqual([])
  // bones: something is in the picture, and none of it is the model's blue
  for (const p of ['rig/loose/crane@swing.glb', 'rig/loose/crane@turn.fbx']) {
    expect((await detail(p)).thumbState, p).toBe('ready')
    const t = await thumbPixels(page, p)
    expect(t.opaque, p).toBeGreaterThan(1500)
    expect(t.blue, p).toBe(0)
  }
  // on the model's mesh, in the middle of the clip: jumping with the arms up is a narrower picture than the T-pose at rest
  const rest = await thumbPixels(page, 'rig/puppet.glb')
  const jump = await thumbPixels(page, 'rig/puppet@moves.glb')
  expect(rest.blue).toBeGreaterThan(5000)
  expect(jump.blue).toBeGreaterThan(5000)
  expect(jump.w / jump.h).toBeLessThan(rest.w / rest.h - 0.1)
  // an empty scene: no thumbnail, and the reason says so
  const none = await detail('rig/loose/nothing.glb')
  expect(none.format).toBe('model')
  expect(none.thumbState).toBe('failed')
  expect(none.thumbnail).toBeNull()
  expect(none.stages.find(s => s.stage === 'thumbnail')).toMatchObject({ status: 'failed', error: '画面是空的：文件里没有可以画的网格或骨骼' })
})

test('取景：模型打开是静止姿态；选了把模型带走的片段，人还在画面正中、尺寸框跟着走（ADR-085）', async ({ page }) => {
  await openModel(page, 'rig/puppet.glb')
  // the rest pose, though the file's first clip (lean) starts 0.4 m to the side
  await expect(clipLabel(page)).toHaveText('静止姿态')
  await expect(bar(page).getByRole('slider', { name: '时间轴' })).toBeDisabled()
  await expect(pane(page).locator('.bbm-scale small')).toHaveText('1.16 × 1.13 × 0.23 m')
  const rest = await blueBox(page)
  expect(rest.n).toBeGreaterThan(2000)
  const centred = (b: Awaited<ReturnType<typeof blueBox>>) => {
    expect(b.x0).toBeGreaterThan(0.03); expect(b.x1).toBeLessThan(0.97); expect(b.y0).toBeGreaterThan(0.03); expect(b.y1).toBeLessThan(0.97)
    expect(Math.abs((b.x0 + b.x1) / 2 - 0.5)).toBeLessThan(0.14)
  }
  centred(rest)
  // lean: the size box is this frame's, not the rest pose's
  await clipLabel(page).click()
  await page.getByRole('menuitem', { name: /^lean/ }).click()
  await expect(clipLabel(page)).toHaveText('lean')
  await expect(pane(page).locator('.bbm-scale small')).not.toHaveText('1.16 × 1.13 × 0.23 m')
  await page.waitForTimeout(900) // the camera glides over
  centred(await blueBox(page))
  // walk_off ends 0.8 m away: at its last frame the puppet is still inside the picture, and「复位视图」keeps it there
  await clipLabel(page).click()
  await page.getByRole('menuitem', { name: /^walk_off/ }).click()
  await bar(page).getByRole('slider', { name: '时间轴' }).fill('30')
  await expect(frames(page)).toHaveText('帧 30 / 30 · 30 帧/秒')
  await page.waitForTimeout(900)
  const end = await blueBox(page)
  expect(end.n).toBeGreaterThan(1000)
  expect(end.x0).toBeGreaterThan(0.03); expect(end.x1).toBeLessThan(0.97); expect(end.y0).toBeGreaterThan(0.03); expect(end.y1).toBeLessThan(0.97)
  await pane(page).getByRole('button', { name: '复位视图' }).click()
  await page.waitForTimeout(900)
  const again = await blueBox(page)
  expect(again.x0).toBeGreaterThan(0.03); expect(again.x1).toBeLessThan(0.97)
  // back to the rest pose: the model's own size again
  await clipLabel(page).click()
  await page.getByRole('menuitem', { name: '静止姿态' }).click()
  await expect(pane(page).locator('.bbm-scale small')).toHaveText('1.16 × 1.13 × 0.23 m')
})

test('动画资产：借模型的网格来播；逐帧、帧号与帧率、带刻度的时间轴、播放', async ({ page }) => {
  await openModel(page, 'rig/puppet@bow.glb')
  await expect(clipLabel(page)).toHaveText('bow')
  await expect(frames(page)).toHaveText('帧 0 / 45 · 30 帧/秒')
  expect((await blueBox(page)).n).toBeGreaterThan(2000) // the puppet's mesh, not bones
  await expect(pane(page).getByText('没有配模型，画的是骨骼')).toHaveCount(0)
  // the ruler: a tick a frame, a number every 5 frames at this width
  const ruler = bar(page).locator('[data-ruler]')
  await expect(ruler).toHaveAttribute('data-minor', '1')
  expect(Number(await ruler.getAttribute('data-major'))).toBeGreaterThanOrEqual(5)
  expect(await ruler.locator('line').count()).toBe(46)
  // frame steps: buttons, then the arrow keys once the viewer has the focus (Shift: ten)
  const start = decodePng(await canvas(page).screenshot())
  await bar(page).getByRole('button', { name: '下一帧' }).click()
  await expect(frames(page)).toHaveText('帧 1 / 45 · 30 帧/秒')
  await canvas(page).click({ position: { x: 30, y: 30 } })
  await page.keyboard.press('ArrowRight')
  await expect(frames(page)).toHaveText('帧 2 / 45 · 30 帧/秒')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(frames(page)).toHaveText('帧 12 / 45 · 30 帧/秒')
  await page.keyboard.press('ArrowLeft')
  await expect(frames(page)).toHaveText('帧 11 / 45 · 30 帧/秒')
  await expect(bar(page).getByRole('slider', { name: '时间轴' })).toHaveValue('11')
  // the arrow keys stepped frames: the page did not go to the next asset
  await expect(page.locator('.w2-dh b')).toHaveText('puppet@bow.glb')
  const bowed = decodePng(await canvas(page).screenshot())
  let moved = 0
  for (let i = 0; i < start.data.length; i += start.channels * 16) if (Math.abs(start.data[i]! - bowed.data[i]!) > 12) moved++
  expect(moved).toBeGreaterThan(200)
  await bar(page).getByRole('button', { name: '上一帧' }).click()
  await expect(frames(page)).toHaveText('帧 10 / 45 · 30 帧/秒')
  // play and pause
  await bar(page).getByRole('button', { name: '播放' }).click()
  await expect.poll(async () => frames(page).innerText(), { timeout: 5000 }).not.toBe('帧 10 / 45 · 30 帧/秒')
  await bar(page).getByRole('button', { name: '暂停' }).click()
  const at = await frames(page).innerText()
  await page.waitForTimeout(400)
  expect(await frames(page).innerText()).toBe(at)
  // the panel says whose mesh it is, and goes there
  await openPanel(page)
  const model = pane(page).getByTitle('打开 puppet.glb')
  await expect(model).toBeVisible()
  await model.click()
  await expect(page.locator('.w2-dh b')).toHaveText('puppet.glb')
})

test('模型的片段列表：自带的与动画资产的并在一起；帧数、循环、来源；调速；显示名写进片段所在文件的 .bmeta', async ({ page }) => {
  await openModel(page, 'rig/puppet.glb')
  await openPanel(page)
  await expect(table(page).getByRole('columnheader')).toHaveText(['片段', '帧数', '循环', '来源'])
  // own clips first, then each animation asset's as it arrives (by file name)
  await expect(table(page).locator('[data-clip-row]')).toHaveCount(7, { timeout: 20_000 })
  expect(await table(page).locator('[data-clip-row]').evaluateAll(els => els.map(e => e.getAttribute('data-clip-row')))).toEqual(['rest', 'lean', 'wave', 'walk_off', 'bow', 'jump', 'nod'])
  const cells = async (name: string) => (await row(page, name).getByRole('cell').allInnerTexts()).map(s => s.trim())
  expect(await cells('lean')).toEqual(['lean', '61', '', '自带'])
  expect(await cells('walk_off')).toEqual(['walk_off', '31', '', '自带'])
  expect(await cells('bow')).toEqual(['bow', '46', '', 'puppet@bow.glb'])
  expect(await cells('jump')).toEqual(['jump', '31', '', 'puppet@moves.glb'])
  // loop: read from the keys — walk_off ends somewhere else
  await expect(row(page, 'lean').getByRole('switch')).toBeChecked()
  await expect(row(page, 'walk_off').getByRole('switch')).not.toBeChecked()
  // …which is what the column says; the bar's loop switch is the viewer's and stays on for a clip that does not loop
  const loopSwitch = bar(page).getByRole('button', { name: '循环' })
  await row(page, 'walk_off').click()
  await expect(clipLabel(page)).toHaveText('walk_off')
  await expect(loopSwitch).toHaveAttribute('aria-pressed', 'true')
  await loopSwitch.click()
  await row(page, 'lean').click()
  await expect(loopSwitch).toHaveAttribute('aria-pressed', 'false')
  await loopSwitch.click()
  // a clip of another file plays on this model
  const before = (await blueBox(page)).y0
  await row(page, 'jump').click()
  await expect(clipLabel(page)).toHaveText('jump')
  await bar(page).getByRole('slider', { name: '时间轴' }).fill('15')
  await page.waitForTimeout(900)
  await expect(pane(page).locator('.bbm-scale small')).not.toHaveText('1.16 × 1.13 × 0.23 m')
  expect(before).toBeGreaterThan(0)
  // speeds
  await expect(pane(page).getByRole('radiogroup', { name: '速度' }).getByRole('radio')).toHaveText(['0.1×', '0.25×', '0.5×', '1×', '2×'])
  await pane(page).getByRole('radiogroup', { name: '速度' }).getByRole('radio', { name: '0.25×' }).click()
  await expect(pane(page).getByRole('radiogroup', { name: '速度' }).getByRole('radio', { name: '0.25×' })).toBeChecked()
  // a display name for a clip that lives in another file: written to that file's .bmeta, under the plugin's namespace
  await row(page, 'bow').hover()
  await row(page, 'bow').getByRole('button', { name: '给 bow 起显示名' }).click()
  const field = row(page, 'bow').getByRole('textbox', { name: '给 bow 起显示名' })
  await field.fill('鞠躬')
  await field.press('Enter')
  await expect(row(page, 'bow')).toContainText('鞠躬')
  await expect(row(page, 'bow')).toContainText('bow')
  await expect.poll(async () => (await detail('rig/puppet@bow.glb')).fields['bowerbird-model']).toEqual({ clips: { bow: { title: '鞠躬' } } })
  // now that something was said about the file it has a .bmeta — with the name, and with the relation that was worked out
  const meta = JSON.parse(fs.readFileSync(path.join(bb.root, 'rig/puppet@bow.glb.bmeta'), 'utf8'))
  expect(meta.fields).toEqual({ 'bowerbird-model': { clips: { bow: { title: '鞠躬' } } } })
  expect(meta.relations).toEqual([{ type: 'uses', to: (await detail('rig/puppet.glb')).id, slot: 'puppet.glb' }])
  expect((await detail('rig/puppet.glb')).fields['bowerbird-model']).toBeUndefined()
  // an own clip's goes to the model's; the loop column can be overruled the same way
  await row(page, 'walk_off').getByRole('switch').click()
  await expect(row(page, 'walk_off').getByRole('switch')).toBeChecked()
  await expect.poll(async () => (await detail('rig/puppet.glb')).fields['bowerbird-model']).toEqual({ clips: { walk_off: { loop: true } } })
  // the source column goes to the animation asset, which shows the same name
  await row(page, 'bow').getByTitle('打开 puppet@bow.glb').click()
  await expect(page.locator('.w2-dh b')).toHaveText('puppet@bow.glb')
  await expect(clipLabel(page)).toHaveText('鞠躬', { timeout: 30_000 })
})

test('过渡预览：两段片段之间按时长混合，时间轴上标出混合的那一段', async ({ page }) => {
  await openModel(page, 'rig/puppet.glb')
  await openPanel(page)
  await row(page, 'lean').click()
  await expect(frames(page)).toHaveText('帧 0 / 60 · 30 帧/秒')
  await expect(bar(page).locator('[data-blend-zone]')).toHaveCount(0)
  await pane(page).getByRole('button', { name: '过渡预览' }).click()
  await page.getByRole('menuitem', { name: 'wave' }).click()
  // lean → wave: one second of lean, 0.3 s of both, one second of wave = 2.3 s = 69 frames
  await expect(clipLabel(page)).toHaveText('lean → wave')
  await expect(frames(page)).toHaveText('帧 0 / 69 · 30 帧/秒')
  const zone = bar(page).locator('[data-blend-zone]')
  await expect(zone).toHaveCount(1)
  const z = await zone.evaluate(e => ({ x: Number(e.getAttribute('x')), w: Number(e.getAttribute('width')), total: (e as SVGRectElement).ownerSVGElement!.clientWidth }))
  expect(z.x / z.total).toBeGreaterThan(0.38); expect(z.x / z.total).toBeLessThan(0.5)
  expect(z.w / z.total).toBeGreaterThan(0.1); expect(z.w / z.total).toBeLessThan(0.16)
  // it is a timeline like any other: seek into the blend, step, and the picture is neither clip's
  const slider = bar(page).getByRole('slider', { name: '时间轴' })
  await slider.fill('0'); await page.waitForTimeout(300)
  const a = decodePng(await canvas(page).screenshot())
  await slider.fill('34'); await page.waitForTimeout(300)
  const mid = decodePng(await canvas(page).screenshot())
  await slider.fill('69'); await page.waitForTimeout(300)
  const b = decodePng(await canvas(page).screenshot())
  const diff = (p: typeof a, q: typeof a) => { let n = 0; for (let i = 0; i < p.data.length; i += p.channels * 16) if (Math.abs(p.data[i]! - q.data[i]!) > 12) n++; return n }
  expect(diff(a, mid)).toBeGreaterThan(100); expect(diff(mid, b)).toBeGreaterThan(100)
  // a longer fade makes the timeline longer… no: the shoulders stay a second each, the blend grows
  const fade = pane(page).getByRole('slider', { name: '过渡预览 · 时长' })
  await fade.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await expect(frames(page)).toHaveText('帧 0 / 75 · 30 帧/秒') // 1 + 0.5 + 1
  // choosing a clip leaves the preview
  await row(page, 'wave').click()
  await expect(clipLabel(page)).toHaveText('wave')
  await expect(bar(page).locator('[data-blend-zone]')).toHaveCount(0)
})

test('从一个资产跳到另一个：姿态跟着资产走——回到模型是静止姿态，到动画是它的第一段', async ({ page }) => {
  await openModel(page, 'rig/puppet.glb')
  await openPanel(page)
  await expect(table(page).locator('[data-clip-row]')).toHaveCount(7, { timeout: 20_000 })
  await row(page, 'lean').click()
  await expect(clipLabel(page)).toHaveText('lean')
  await expect(pane(page).locator('.bbm-scale small')).not.toHaveText('1.16 × 1.13 × 0.23 m')
  // to an animation through the list's source link: the shell keeps the same viewer, the pose does not carry over
  await row(page, 'bow').getByTitle('打开 puppet@bow.glb').click()
  await expect(page.locator('.w2-dh b')).toHaveText('puppet@bow.glb')
  await expect(frames(page)).toHaveText('帧 0 / 45 · 30 帧/秒', { timeout: 30_000 })
  await expect(clipLabel(page)).not.toHaveText('lean')
  await expect(clipLabel(page)).not.toHaveText('静止姿态')
  // back to the model through the panel's link: its rest pose and its own size, not the clip that was on before
  await pane(page).getByTitle('打开 puppet.glb').click()
  await expect(page.locator('.w2-dh b')).toHaveText('puppet.glb')
  await expect(clipLabel(page)).toHaveText('静止姿态', { timeout: 30_000 })
  await expect(pane(page).locator('.bbm-scale small')).toHaveText('1.16 × 1.13 × 0.23 m')
  await expect(bar(page).getByRole('slider', { name: '时间轴' })).toBeDisabled()
  // and from the rest pose to the animation again (both are cached by now): its first clip, at frame 0
  await expect(table(page).locator('[data-clip-row]')).toHaveCount(7, { timeout: 20_000 })
  await row(page, 'bow').getByTitle('打开 puppet@bow.glb').click()
  await expect(page.locator('.w2-dh b')).toHaveText('puppet@bow.glb')
  await expect(frames(page)).toHaveText('帧 0 / 45 · 30 帧/秒', { timeout: 30_000 })
  expect((await blueBox(page)).n).toBeGreaterThan(2000)
})

test('网格悬停与快速预览：动画不转台，循环播放它的片段', async ({ page }) => {
  const id = await idOf(bb, 'rig/puppet@moves.glb')
  await browseFolder(page, bb, 'rig')
  // (the page that is open renders the thumbnail; the cell only plays once it has one)
  await expect.poll(async () => (await bb.api.assets.get(bb.lib, id)).thumbState, { timeout: 60_000 }).toBe('ready')
  const c = cell(page, 'puppet@moves.glb')
  await expect(c.locator('img').first()).toBeVisible({ timeout: 15_000 })
  await c.hover()
  const live = c.locator('canvas.bbm-cell3d')
  await expect(live).toBeVisible({ timeout: 15_000 })
  // it is the puppet's mesh that moves (the model was read through the shell), and it keeps moving: `jump` rises and falls
  const tops: number[] = []
  for (let i = 0; i < 6; i++) {
    const url = await live.evaluate(el => (el as HTMLCanvasElement).toDataURL('image/png'))
    const px = decodePng(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
    let top = px.height, blue = 0
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x += 2) {
      const k = (y * px.width + x) * px.channels
      if (px.data[k + 3]! > 8 && px.data[k + 2]! - px.data[k]! > 28) { blue++; if (y < top) top = y }
    }
    expect(blue).toBeGreaterThan(200)
    tops.push(top / px.height)
    await page.waitForTimeout(170)
  }
  expect(Math.max(...tops) - Math.min(...tops)).toBeGreaterThan(0.08)
  await page.mouse.move(5, 5)
  await expect(live).toHaveCount(0)
  // quick look (Space on the selected cell): the compact viewer plays the clip, no animation bar
  await c.click()
  await page.keyboard.press(' ')
  const ql = page.getByRole('dialog').last()
  await expect(ql.locator('canvas').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  const a = pngStats(await ql.locator('canvas').first().screenshot())
  await page.waitForTimeout(300)
  expect(pngStats(await ql.locator('canvas').first().screenshot()).hash).not.toBe(a.hash)
  await expect(ql.locator('[data-timeline]')).toHaveCount(0)
})

// last: it changes which animations point at the puppet
test('没有模型的动画画骨骼；可以手工配一个模型，关系带位置名', async ({ page }) => {
  const id = await openModel(page, 'rig/loose/crane@swing.glb')
  await expect(pane(page).getByText('没有配模型，画的是骨骼').first()).toBeVisible()
  // (without the size box: its lines are blue too)
  await pane(page).getByRole('button', { name: '尺寸：包围盒与比例尺' }).click()
  await page.waitForTimeout(300)
  expect(await bonePixels(page)).toBeGreaterThan(150)
  expect((await blueBox(page)).n).toBe(0)
  await pane(page).getByRole('button', { name: '配一个模型…' }).first().click()
  const picker = page.getByRole('dialog').last()
  await expect(picker).toContainText('选这段动作要用的模型')
  await picker.getByText('puppet.glb', { exact: true }).first().click()
  const confirm = picker.getByRole('button', { name: /^(选择|确定|选这个)/ })
  if (await confirm.count()) await confirm.first().click()
  await expect(toast(page, '已配上 puppet.glb').last()).toBeVisible()
  const model = await detail('rig/puppet.glb')
  const d = await bb.api.assets.get(bb.lib, id)
  expect(d.relations.outgoing.map(r => [r.type, r.to, r.slot])).toEqual([['uses', model.id, 'puppet.glb']])
  // from now on the .bmeta decides: it holds the relation, and extracting the file again leaves it as it is
  expect(JSON.parse(fs.readFileSync(path.join(bb.root, 'rig/loose/crane@swing.glb.bmeta'), 'utf8')).relations).toEqual([{ type: 'uses', to: model.id, slot: 'puppet.glb' }])
  await bb.api.jobs.retry(bb.lib, { assetIds: [id] })
  await page.waitForTimeout(2500)
  const again = await bb.api.assets.get(bb.lib, id)
  expect(again.stages.find(s => s.stage === 'probe')?.status).toBe('done')
  expect(again.relations.outgoing.map(r => [r.type, r.to, r.slot])).toEqual([['uses', model.id, 'puppet.glb']])
  expect(again.unresolvedRefs).toEqual([])
  // the puppet's mesh now — but this clip moves another skeleton's bones: the list says the tracks do not fit
  await expect.poll(async () => (await blueBox(page)).n, { timeout: 15_000 }).toBeGreaterThan(2000)
  await openPanel(page)
  await expect(row(page, 'wave')).toContainText('有 2 条轨道对不上')
  await expect(pane(page).getByRole('button', { name: '换一个模型…' }).first()).toBeVisible()
})
