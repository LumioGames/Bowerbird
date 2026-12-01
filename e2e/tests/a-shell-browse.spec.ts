/**
 * web-shell.md「回到上次的位置」「只看成品」, the exclusion syntax (search.md「排除」), 文件夹默认值「套用到已有文件…」,
 * the relation graph's type switches and「适应」, and what the end of a scan says (ADR-080 … ADR-084).
 * Runs on a small library the spec writes itself (plain PNGs and a Markdown file): no sample library, no ffmpeg.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { expect, test, type Page } from '../helpers/test'
import { startBowerbird, type Bowerbird } from '../helpers/a-server'
import { cell, dialog, folderRow, grid, inspector, libUrl, openBrowse, toast, toolbar, viewRow, waitScanned } from '../helpers/a-app'

let bb: Bowerbird
const ids = new Map<string, string>()
test.afterEach(async () => { await bb?.stop() })

/** A small valid PNG (8-bit RGB) whose pixels depend on `seed`, so every file has its own content. */
function png(seed: number, w = 48, h = w): Buffer {
  const row = w * 3 + 1
  const raw = Buffer.alloc(row * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * row + 1 + x * 3
    raw[o] = (seed * 53) & 255; raw[o + 1] = (seed * 97 + x * 3) & 255; raw[o + 2] = (seed * 151 + y * 3) & 255
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** Write a file into the library as if it had been there a while (outside the scanner's 2 s stability window). */
function put(rel: string, data: Buffer | string, ageSec = 30): void {
  const abs = path.join(bb.root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, data)
  const at = Date.now() / 1000 - ageSec
  fs.utimesSync(abs, at, at)
}

const FILES: Record<string, { seed: number; stage: 'reference' | 'production' | 'runtime' }> = {
  'props/chest/chest.png': { seed: 1, stage: 'runtime' },
  'props/chest/chest_wip.png': { seed: 2, stage: 'production' },
  'props/chest/chest_concept.png': { seed: 3, stage: 'reference' },
  'props/refs/mood.png': { seed: 4, stage: 'reference' },
  'props/refs/photo.png': { seed: 5, stage: 'reference' },
  'ui/icon_ok.png': { seed: 6, stage: 'runtime' },
  'ui/icon_old_preview.png': { seed: 7, stage: 'production' }
}
const id = (rel: string) => ids.get(rel)!

/**
 * props/chest: one finished file, its work file and its concept (chest ← chest_wip ← chest_concept, sources);
 * chest looked at mood, mood looked at photo (references); chest belongs to docs/notes.md. ui: one finished icon
 * and one left-over preview.
 */
test.beforeEach(async () => {
  bb = await startBowerbird({ library: 'empty' })
  for (const [rel, f] of Object.entries(FILES)) put(rel, png(f.seed))
  put('docs/notes.md', '# 宝箱\n\n设计说明。\n')
  await bb.api.libraries.rescan(bb.lib)
  await waitScanned(bb)
  ids.clear()
  for (const a of (await bb.api.search(bb.lib, { limit: 100 })).items) ids.set(a.path, a.id)
  for (const [rel, f] of Object.entries(FILES)) await bb.api.assets.patch(bb.lib, id(rel), { stage: f.stage })
  await bb.api.assets.patch(bb.lib, id('docs/notes.md'), { stage: 'reference' })
  await bb.api.relations.add(bb.lib, id('props/chest/chest.png'), { type: 'source', to: id('props/chest/chest_wip.png') })
  await bb.api.relations.add(bb.lib, id('props/chest/chest_wip.png'), { type: 'source', to: id('props/chest/chest_concept.png') })
  await bb.api.relations.add(bb.lib, id('props/chest/chest.png'), { type: 'reference', to: id('props/refs/mood.png') })
  await bb.api.relations.add(bb.lib, id('props/refs/mood.png'), { type: 'reference', to: id('props/refs/photo.png') })
  await bb.api.relations.add(bb.lib, id('props/chest/chest.png'), { type: 'belongs', to: id('docs/notes.md') })
})

const search = (page: Page) => page.getByRole('combobox', { name: '搜索' })
const chips = (page: Page) => toolbar(page).locator('span.font-mono')
const finished = (page: Page) => toolbar(page).getByRole('button', { name: '只看成品' })
const note = (page: Page) => page.locator('[data-finished-note]')
const names = async (page: Page) => (await grid(page).locator('[data-asset-cell] div[title]').allInnerTexts()).map(s => s.trim()).filter(s => /\.\w+$/.test(s)).sort()

test('回到上次的位置：根地址与资产库首页回到上次的文件夹，不带搜索词；页面里点「全部」就是全部；位置不在了进全部', async ({ page }) => {
  await openBrowse(page, bb, 'folder=props%2Fchest&q=' + encodeURIComponent('-name:wip chest'))
  await expect(cell(page, 'chest.png')).toBeVisible()
  await expect(cell(page, 'chest_wip.png')).toHaveCount(0)

  // the root address leads back to the folder — the location only: no words, no conditions
  await page.goto(bb.url + '/')
  await expect(page).toHaveURL(libUrl(bb, '?folder=props%2Fchest'))
  await expect(cell(page, 'chest_wip.png')).toBeVisible()
  await expect(search(page)).toHaveValue('')
  await expect(chips(page)).toHaveCount(0)

  // so does the library's home address opened directly
  await page.goto(libUrl(bb))
  await expect(page).toHaveURL(libUrl(bb, '?folder=props%2Fchest'))

  // 「全部」inside the app is「全部」: the same bare address, not an arrival
  await viewRow(page, 'all').click()
  await expect(page).toHaveURL(libUrl(bb))
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await expect(cell(page, 'mood.png')).toBeVisible()
  // …and「全部」is now what the root address leads to
  await page.goto(bb.url + '/')
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await expect(page).toHaveURL(libUrl(bb))

  // going Back to「全部」stays on「全部」: the arrival was answered once, the history entry is not an arrival again
  await folderRow(page, 'ui').click()
  await expect(page).toHaveURL(libUrl(bb, '?folder=ui'))
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(libUrl(bb))
  await expect(cell(page, 'mood.png')).toBeVisible()

  // a built-in view is a location too
  await viewRow(page, 'pending').click()
  await expect(page).toHaveURL(/view=pending/)
  await expect(viewRow(page, 'pending')).toHaveAttribute('aria-selected', 'true')
  await expect(cell(page, 'chest_concept.png')).toBeVisible()
  await page.goto(bb.url + '/')
  await expect(page).toHaveURL(libUrl(bb, '?view=pending'))

  // an address with parameters opens as written, whatever is remembered
  await page.goto(libUrl(bb, '?q=notes'))
  await expect(cell(page, 'notes.md')).toBeVisible()
  await expect(page).toHaveURL(/\?q=notes$/)

  // a smart folder is a location; one that is gone, like a folder that is gone, leads to「全部」
  await bb.api.views.put(bb.lib, '界面成品', { query: { filter: { folder: 'ui', stage: ['runtime'] } } })
  await page.goto(libUrl(bb, '?smart=' + encodeURIComponent('界面成品')))
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await page.goto(bb.url + '/')
  await expect(page).toHaveURL(/smart=/)
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await bb.api.views.remove(bb.lib, '界面成品')
  await page.goto(bb.url + '/')
  await expect(cell(page, 'mood.png')).toBeVisible()
  await expect(page).toHaveURL(libUrl(bb))
  await page.evaluate(lib => localStorage.setItem('bowerbird.places', JSON.stringify({ [lib]: { loc: { type: 'folder', path: 'props/deleted' } } })), bb.lib)
  await page.goto(libUrl(bb))
  await expect(cell(page, 'mood.png')).toBeVisible()
  await expect(page).toHaveURL(libUrl(bb))
})

test('切换资产库：回到那个库上次的位置；「切回」回到这个库的', async ({ page }) => {
  // a second library with a folder, which this browser was last looking at
  const second = path.join(path.dirname(bb.root), 'second')
  fs.mkdirSync(path.join(second, 'sounds'), { recursive: true })
  const added = await bb.api.libraries.add({ root: second, name: '第二个库' })
  if (added.state === 'uninitialized') await bb.api.libraries.init(added.id)
  const here = (await bb.api.libraries.get(bb.lib)).name

  await openBrowse(page, bb, 'folder=props%2Fchest')
  await expect(cell(page, 'chest.png')).toBeVisible()
  await page.evaluate(([lib, other]) => {
    const all = JSON.parse(localStorage.getItem('bowerbird.places') ?? '{}')
    localStorage.setItem('bowerbird.places', JSON.stringify({ ...all, [other!]: { loc: { type: 'folder', path: 'sounds' } } }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'bowerbird.places' }))
    return lib
  }, [bb.lib, added.id])

  // from the browse page of this library: the other library's folder tree is not loaded yet
  await page.getByRole('complementary', { name: '导航' }).getByRole('button', { name: here }).click()
  await page.getByRole('menuitem', { name: '切换资产库…' }).click()
  const d = dialog(page, '切换资产库')
  await d.getByRole('radio', { name: /第二个库/ }).click()
  await d.getByRole('button', { name: '打开' }).click()
  await expect(page).toHaveURL(`${bb.url}/libraries/${added.id}?folder=sounds`)
  await expect(page.getByText('这个文件夹是空的')).toBeVisible()
  // …and it is still remembered (arriving did not overwrite it with「全部」)
  expect(await page.evaluate(lib => JSON.parse(localStorage.getItem('bowerbird.places')!)[lib].loc, added.id)).toEqual({ type: 'folder', path: 'sounds' })

  await toast(page, '已切换到 第二个库').getByRole('button', { name: '切回' }).click()
  await expect(page).toHaveURL(libUrl(bb, '?folder=props%2Fchest'))
  await expect(cell(page, 'chest.png')).toBeVisible()
})

test('只看成品：只留运行时的；已隐藏 N 个 · 显示；记在浏览器里；待审与智能文件夹不受影响；写了阶段条件以它为准；Agent 搜到的不变', async ({ page }) => {
  await openBrowse(page, bb, 'folder=props%2Fchest')
  await expect(finished(page)).toHaveAttribute('aria-pressed', 'false')
  expect(await names(page)).toEqual(['chest.png', 'chest_concept.png', 'chest_wip.png'])
  await expect(note(page)).toHaveCount(0)

  await finished(page).click()
  await expect(finished(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(cell(page, 'chest_wip.png')).toHaveCount(0)
  expect(await names(page)).toEqual(['chest.png'])
  await expect(note(page)).toContainText('已隐藏 2 个')
  // the address does not change: the switch is not a condition of the query
  await expect(page).toHaveURL(libUrl(bb, '?folder=props%2Fchest'))

  // one click shows everything here, and one more goes back
  await note(page).click()
  await expect(cell(page, 'chest_wip.png')).toBeVisible()
  await expect(note(page)).toContainText('正在显示全部，其中 2 个不是成品')
  await note(page).click()
  await expect(cell(page, 'chest_wip.png')).toHaveCount(0)

  // …but only until this place is left
  await note(page).click()
  await expect(cell(page, 'chest_concept.png')).toBeVisible()
  await folderRow(page, 'ui').click()
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await expect(cell(page, 'icon_old_preview.png')).toHaveCount(0)
  await folderRow(page, 'props/chest').click()
  await expect(cell(page, 'chest.png')).toBeVisible()
  await expect(cell(page, 'chest_concept.png')).toHaveCount(0)

  // a search inside the folder is covered too
  await search(page).fill('chest')
  await expect(page).toHaveURL(/q=chest/)
  await expect(cell(page, 'chest.png')).toBeVisible()
  await expect(cell(page, 'chest_wip.png')).toHaveCount(0)
  await expect(note(page)).toContainText('已隐藏 2 个')

  // a stage named in the search decides instead of the switch
  await search(page).fill('stage:production ')
  await expect(cell(page, 'chest_wip.png')).toBeVisible()
  await expect(cell(page, 'chest.png')).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)

  // nothing finished in a folder that has files: said so, not「文件夹是空的」
  await folderRow(page, 'props/refs').click()
  await expect(page.getByText('这里的 2 个文件都不是成品')).toBeVisible()
  await page.getByRole('button', { name: '全部显示' }).click()
  await expect(cell(page, 'mood.png')).toBeVisible()

  // 待审 shows what waits for review whatever its stage; the switch has no say there
  await viewRow(page, 'pending').click()
  await expect(cell(page, 'chest_concept.png')).toBeVisible()
  await expect(cell(page, 'mood.png')).toBeVisible()
  await expect(note(page)).toHaveCount(0)

  // remembered in this browser, for this library
  await page.goto(libUrl(bb, '?folder=props%2Fchest'))
  await expect(finished(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(cell(page, 'chest.png')).toBeVisible()
  await expect(cell(page, 'chest_wip.png')).toHaveCount(0)
  expect(await page.evaluate(lib => JSON.parse(localStorage.getItem('bowerbird.places')!)[lib].finishedOnly, bb.lib)).toBe(true)

  // an address that names one asset to select shows it, finished or not
  await page.goto(libUrl(bb, `?folder=props%2Fchest&select=${id('props/chest/chest_wip.png')}`))
  await expect(cell(page, 'chest_wip.png')).toBeVisible()
  await expect(cell(page, 'chest_wip.png')).toHaveAttribute('aria-selected', 'true')
  await expect(note(page)).toContainText('正在显示全部')
  await expect(finished(page)).toHaveAttribute('aria-pressed', 'true')

  // what this browser uploads here is shown too, though a new file is not finished yet
  await folderRow(page, 'ui').click()
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  await expect(cell(page, 'icon_old_preview.png')).toHaveCount(0)
  const chooser = page.waitForEvent('filechooser')
  await toolbar(page).getByRole('button', { name: '上传' }).click()
  await (await chooser).setFiles([{ name: 'icon_new.png', mimeType: 'image/png', buffer: png(77) }])
  await page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '上传 1 个文件' }) }).getByRole('button', { name: '上传' }).click()
  await expect(cell(page, 'icon_new.png')).toBeVisible({ timeout: 30_000 })
  await expect(note(page)).toContainText('正在显示全部')
  expect((await bb.api.search(bb.lib, { filter: { name: ['icon_new.png'] } })).items[0]!.stage).not.toBe('runtime')

  // the kernel and what an Agent finds are untouched
  expect((await bb.agent().search(bb.lib, { filter: { folder: 'props/chest' } })).total).toBe(3)

  // switched off (still in ui): everything, and nothing is said to be hidden
  await finished(page).click()
  await expect(finished(page)).toHaveAttribute('aria-pressed', 'false')
  await expect(cell(page, 'icon_old_preview.png')).toBeVisible()
  await expect(note(page)).toHaveCount(0)
})

test('排除：-folder / -name / -format 写在搜索框里成为条件片；筛选面板里按住 Alt 点是排除；地址带着条件，刷新后一样', async ({ page }) => {
  await openBrowse(page, bb)
  await expect(cell(page, 'mood.png')).toBeVisible()
  await search(page).fill('-folder:props/refs ')
  await expect(chips(page)).toHaveText(['-folder:props/refs'])
  await expect(cell(page, 'mood.png')).toHaveCount(0)
  await expect(cell(page, 'photo.png')).toHaveCount(0)
  await expect(cell(page, 'chest.png')).toBeVisible()

  await search(page).fill('-name:_preview ')
  await expect(chips(page)).toHaveText(['-folder:props/refs', '-name:_preview'])
  await expect(cell(page, 'icon_old_preview.png')).toHaveCount(0)
  await expect(cell(page, 'icon_ok.png')).toBeVisible()

  // the panel: ⌥-click leaves a value out, the chip is struck out, the box gets the chip
  await toolbar(page).getByRole('button', { name: '筛选' }).click()
  const panel = page.locator('[data-filter-panel]')
  await expect(panel).toContainText('点一下是排除')
  const doc = panel.getByRole('button', { name: /文档/ })
  await doc.click({ modifiers: ['Alt'] })
  await expect(doc).toHaveAttribute('aria-pressed', 'mixed')
  await expect(chips(page)).toHaveText(['-format:doc', '-folder:props/refs', '-name:_preview'])
  await expect(cell(page, 'notes.md')).toHaveCount(0)
  expect(await names(page)).toEqual(['chest.png', 'chest_concept.png', 'chest_wip.png', 'icon_ok.png'])
  // what was typed shows in the panel's own fields
  await expect(panel).toContainText('props/refs')
  await expect(panel).toContainText('_preview')

  // the conditions are in the address: a reload, or a link, gives the same result
  expect(new URL(page.url()).searchParams.get('q')).toBe('-format:doc -folder:props/refs -name:_preview')
  await page.reload()
  await expect(cell(page, 'icon_ok.png')).toBeVisible()
  expect(await names(page)).toEqual(['chest.png', 'chest_concept.png', 'chest_wip.png', 'icon_ok.png'])

  // name: asks for a file name; a click on a struck-out panel chip clears it
  await search(page).fill('name:chest_* ')
  await expect(cell(page, 'chest_wip.png')).toBeVisible()
  expect(await names(page)).toEqual(['chest_concept.png', 'chest_wip.png'])
  await toolbar(page).getByRole('button', { name: '筛选' }).click()
  await page.locator('[data-filter-panel]').getByRole('button', { name: /文档/ }).click()
  await expect(chips(page)).toHaveText(['-folder:props/refs', 'name:chest_*', '-name:_preview'])

  // the same text through the API (what the command line and MCP send)
  const r = await bb.api.search(bb.lib, { q: '-folder:props/refs -name:_preview -format:doc', sort: 'name', limit: 50 })
  expect(r.items.map(a => a.name)).toEqual(['chest.png', 'chest_concept.png', 'chest_wip.png', 'icon_ok.png'])
})

test('文件夹默认值套用到已有文件：先说清每一项改多少个，确认后才改；已经符合的不再列', async ({ page }) => {
  await bb.api.folders.patch(bb.lib, { path: 'ui', defaults: { stage: 'runtime', tags: ['界面'], review: 'exempt' } })
  await openBrowse(page, bb, 'folder=ui')
  const apply = inspector(page).locator('[data-apply-defaults]')
  await expect(apply).toBeVisible()
  await apply.click()
  const d = dialog(page, /把默认值套用到「ui」里已有的文件/)
  await expect(d).toBeVisible()
  const steps = d.locator('[data-defaults-steps] label')
  await expect(steps).toHaveText([/物料阶段改为「运行时」\s*1 个/, /加上标签「界面」\s*2 个/, /待审的改为免审\s*2 个/])
  // untick one item: it is left alone
  await steps.nth(2).getByRole('checkbox').click()
  // nothing has changed yet
  expect((await bb.api.assets.get(bb.lib, id('ui/icon_old_preview.png'))).stage).toBe('production')
  await d.getByRole('button', { name: '套用', exact: true }).click()
  await expect(toast(page, '已改 2 个文件')).toBeVisible()
  const old = await bb.api.assets.get(bb.lib, id('ui/icon_old_preview.png'))
  const ok = await bb.api.assets.get(bb.lib, id('ui/icon_ok.png'))
  expect([old.stage, ok.stage]).toEqual(['runtime', 'runtime'])
  expect([old.tags, ok.tags]).toEqual([['界面'], ['界面']])
  expect([old.review, ok.review]).toEqual(['pending', 'pending'])
  // files outside the folder are untouched
  expect((await bb.api.assets.get(bb.lib, id('props/chest/chest_wip.png'))).stage).toBe('production')

  // again: only what still differs is listed
  await apply.click()
  await expect(dialog(page, /把默认值套用到/).locator('[data-defaults-steps] label')).toHaveText([/待审的改为免审\s*2 个/])
  await dialog(page).getByRole('button', { name: '套用', exact: true }).click()
  await expect(toast(page, '已改 2 个文件').last()).toBeVisible()
  await expect.poll(async () => (await bb.api.assets.get(bb.lib, id('ui/icon_ok.png'))).review).toBe('exempt')
  // and once everything is in line there is nothing to confirm
  await apply.click()
  await expect(toast(page, '已有的文件都已经符合这些默认值')).toBeVisible()
})

test('关系图：图例是类型开关，参考默认只画中心一层；「适应」缩到整张图放得下，太小时只画缩略图', async ({ page }) => {
  await waitScanned(bb)
  await page.goto(libUrl(bb, `/asset/${id('props/chest/chest.png')}?tab=rel`))
  const graph = page.locator('.w2-rg')
  const node = (name: string) => graph.locator('.w2-gn[data-asset]').filter({ has: page.locator('.w2-gn__name', { hasText: new RegExp(`^${name.replace(/\./g, '\\.')}$`) }) })
  const legend = graph.locator('.w2-rg__legend')
  const type = (k: string) => legend.locator(`button[data-type="${k}"]`)

  // default: sources to the top, the centre's own references only, what it belongs to
  for (const n of ['chest_wip.png', 'chest_concept.png', 'mood.png', 'notes.md']) await expect(node(n)).toBeVisible()
  await expect(node('photo.png')).toHaveCount(0)
  await expect(legend).toHaveText(/来源\s*参考\s*仅中心\s*引用\s*归属\s*上游已更新\s*断链/)
  await expect(type('reference')).toHaveAttribute('aria-pressed', 'mixed')

  // 参考: one level → followed → off → one level
  await type('reference').click()
  await expect(type('reference')).toHaveAttribute('data-state', 'all')
  await expect(node('photo.png')).toBeVisible()
  await type('reference').click()
  await expect(type('reference')).toHaveAttribute('aria-pressed', 'false')
  await expect(node('mood.png')).toHaveCount(0)
  await expect(node('photo.png')).toHaveCount(0)
  await expect(node('chest_concept.png')).toBeVisible()

  // 归属 and 来源 are plain switches
  await type('belongs').click()
  await expect(node('notes.md')).toHaveCount(0)
  await type('source').click()
  await expect(node('chest_wip.png')).toHaveCount(0)
  await expect(graph.locator('.w2-gn')).toHaveCount(1)
  // the choice stays while this page is open: another asset's graph opens the same way
  await page.goto(libUrl(bb, `/asset/${id('props/chest/chest_wip.png')}?tab=rel`))
  await expect(graph.locator('.w2-gn--center')).toContainText('chest_wip.png')
  await page.reload()
  await expect(type('source')).toHaveAttribute('aria-pressed', 'true')
  await expect(node('chest_concept.png')).toBeVisible()

  // 「适应」: in a narrow window the graph does not fit at a readable size — it opens at 55 %, and「适应」shrinks it
  // until every node is inside the view
  await page.setViewportSize({ width: 900, height: 620 })
  await page.goto(libUrl(bb, `/asset/${id('props/chest/chest.png')}?tab=rel`))
  await type('reference').click()
  await expect(node('photo.png')).toHaveCount(1)
  const zoom = graph.locator('.w2-rg__zoom .w2-num')
  const view = graph.locator('.w2-rg__view')
  const allInside = async () => {
    const v = (await view.boundingBox())!
    const boxes = await graph.locator('.w2-gn').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom } }))
    return boxes.length > 0 && boxes.every(b => b.x >= v.x - 1 && b.r <= v.x + v.width + 1 && b.y >= v.y - 1 && b.b <= v.y + v.height + 1)
  }
  await expect(zoom).toHaveText('55%')
  expect(await allInside()).toBe(false)
  await graph.getByRole('button', { name: '适应' }).click()
  await expect.poll(allInside).toBe(true)
  const pct = Number((await zoom.innerText()).replace('%', ''))
  expect(pct).toBeLessThan(55)
  // far out a node is only its picture
  if (pct < 40) {
    await expect(graph.locator('.w2-rg__world')).toHaveClass(/w2-rg--far/)
    await expect(graph.locator('.w2-gn--center .w2-gn__name')).toBeHidden()
  }
  // the zoom-out button now goes below the old 35 % floor only as far as the graph needs
  for (let i = 0; i < 12; i++) await graph.getByRole('button', { name: '缩小' }).click()
  expect(Number((await zoom.innerText()).replace('%', ''))).toBeLessThanOrEqual(Math.min(35, pct))
})

test('扫描结束：新出现的文件算新增；内容变了的文件单独说，「查看」列出是哪些', async ({ page }) => {
  await openBrowse(page, bb, 'folder=props%2Fchest')
  await expect(cell(page, 'chest.png')).toBeVisible()
  // outside Bowerbird: one file gets new content (it has a .bmeta: its stage was set), one new file appears
  put('props/chest/chest.png', png(41), 20)
  put('props/chest/chest_new.png', png(42), 20)
  await toolbar(page).getByRole('button', { name: '重新扫描' }).click()
  await expect(toast(page, /扫描完成 · 新增 1 个/)).toBeVisible({ timeout: 30_000 })
  await expect(toast(page, /收进索引/)).toHaveCount(0)
  const changed = toast(page, '1 个文件内容变了，已记为新版本')
  await expect(changed).toBeVisible()
  await changed.getByRole('button', { name: '查看' }).click()
  const d = dialog(page, /内容变了的文件（1 个）/)
  await expect(d).toBeVisible()
  await expect(d.getByRole('button', { name: /chest\.png/ })).toHaveCount(1)
  await expect(d).toContainText('props/chest/chest.png')
  // the scanner did record the version in the .bmeta
  const meta = JSON.parse(fs.readFileSync(path.join(bb.root, 'props/chest/chest.png.bmeta'), 'utf8')) as { versions: Array<{ by: string }> }
  expect(meta.versions).toHaveLength(2)
  expect(meta.versions[1]!.by).toBe('system:scanner')
  // the row opens the asset
  await d.getByRole('button', { name: /chest\.png/ }).click()
  await expect(page).toHaveURL(new RegExp(`/asset/${id('props/chest/chest.png')}`))
})

test('检查器预览：比预览框高的缩略图完整显示，不被裁掉', async ({ page }) => {
  // a portrait picture, like a character's thumbnail (387 × 512): taller than the inspector's 16:10 preview
  put('characters/boy.png', png(9, 96, 320))
  await bb.api.libraries.rescan(bb.lib)
  await waitScanned(bb)
  await openBrowse(page, bb, 'folder=characters')
  await cell(page, 'boy.png').click()
  const preview = inspector(page).getByRole('button', { name: '快速预览' })
  const img = preview.locator('img')
  await expect(img).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalHeight > el.naturalWidth)).toBe(true)
  const box = (await preview.boundingBox())!
  const pic = (await img.boundingBox())!
  // the image's box is the preview's box (object-fit: contain draws the whole picture inside it); before the fix
  // the image kept its own height — several times the preview's — and only its top showed
  expect(pic.height).toBeLessThanOrEqual(box.height + 0.5)
  expect(pic.width).toBeLessThanOrEqual(box.width + 0.5)
  expect(pic.y).toBeGreaterThanOrEqual(box.y - 0.5)
  expect(pic.y + pic.height).toBeLessThanOrEqual(box.y + box.height + 0.5)
  expect(await img.evaluate(el => getComputedStyle(el).objectFit)).toBe('contain')
  // in the grid the picture is drawn by the image plugin's own cell, not by this component: it stays inside the
  // cell's picture box, as it did
  const cb = (await cell(page, 'boy.png').locator('[data-thumb-box]').boundingBox())!
  const ci = (await cell(page, 'boy.png').locator('img').boundingBox())!
  expect(ci.y).toBeGreaterThanOrEqual(cb.y - 0.5)
  expect(ci.y + ci.height).toBeLessThanOrEqual(cb.y + cb.height + 0.5)
  expect(ci.x).toBeGreaterThanOrEqual(cb.x - 0.5)
  expect(ci.x + ci.width).toBeLessThanOrEqual(cb.x + cb.width + 0.5)
})
