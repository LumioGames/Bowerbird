/**
 * The Git LFS version plugin (versioning.md「Git LFS 插件」, ADR-096) in its read-only way, on the layout it was made
 * for: the library is `Art/` inside a game project's Git repository that the plugin does not manage.
 * Installed from its folder and enabled like any plugin (plugin-system.md「安装与更新」); the versions tab then
 * previews, compares and restores what the repository's commits hold, and the repository gets no commit from it.
 * Build first: pnpm build. Needs `git`; git-lfs is not needed (the LFS commit is made by hand).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { expect, test, type Page } from '../helpers/test'
import { REPO, startBowerbird, type Bowerbird } from '../helpers/server'
import { detailTabs, libPath, waitReady } from '../helpers/b-server'
import { dialog, toast } from '../helpers/b-ui'

const PLUGIN = path.join(REPO, 'plugins-optional/version-git')
const PLUGIN_ID = 'bowerbird.version-git'

let bb: Bowerbird
let game = ''
let art = ''
let gitConfig = ''
const saved: Record<string, string | undefined> = {}
const ids = { note: '', icon: '' }

const sha = (data: string | Uint8Array) => 'sha256:' + createHash('sha256').update(data).digest('hex')
/** git as the person who owns the game repository. */
const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], { cwd: game }).toString().trim()

/** A plain one-colour PNG. */
function png(rgb: [number, number, number], size = 48): Buffer {
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set(rgb, y * (size * 3 + 1) + 1 + x * 3)
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** Commit a picture the way Git LFS does: the commit holds the pointer, the content sits in the local LFS store. */
function commitLfs(rel: string, content: Buffer): void {
  const oid = createHash('sha256').update(content).digest('hex')
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.byteLength}\n`
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: game, input: pointer }).toString().trim()
  g('update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`)
  const dir = path.join(game, '.git/lfs/objects', oid.slice(0, 2), oid.slice(2, 4))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, oid), content)
}

const NOTE_1 = '# 船\n\n第一版：木船，两支桨。\n'
const NOTE_2 = '# 船\n\n第二版：没有提交过的草稿。\n'
const NOTE_3 = '# 船\n\n第三版：加了船篷。\n'
const RED = png([200, 40, 40])
const BLUE = png([40, 80, 200])

test.beforeAll(async () => {
  // the owner's Git settings (signing, line endings…) stay out of the test
  gitConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-e2e-gitconfig-'))
  fs.writeFileSync(path.join(gitConfig, 'config'), '[init]\n\tdefaultBranch = main\n')
  for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(gitConfig, 'config'), GIT_CONFIG_SYSTEM: os.devNull, GIT_CONFIG_NOSYSTEM: '1' })) { saved[k] = process.env[k]; process.env[k] = v }

  game = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-e2e-game-')))
  art = path.join(game, 'Art')
  fs.mkdirSync(art)
  fs.writeFileSync(path.join(game, 'README.md'), '# 游戏工程\n')
  g('init', '--quiet')
  g('add', 'README.md'); g('commit', '--quiet', '-m', '工程开头')

  bb = await startBowerbird({ library: 'none' })
  bb.lib = (await bb.api.libraries.add({ root: art, create: true })).id
  bb.root = art
  await waitReady(bb)
  // installed from its folder and enabled for this library, as plugin-system.md「安装与更新」describes
  await bb.api.plugins.install(PLUGIN)
  await bb.api.plugins.enable(PLUGIN_ID, bb.lib)

  // a note: v1 committed by the owner, v2 never committed, v3 committed
  ids.note = (await bb.api.assets.register(bb.lib, { folder: 'docs', tags: ['船'] }, { name: 'boat.md', data: Buffer.from(NOTE_1) })).asset!.id
  // an icon made from the note (a source relation, so it will be told when the note changes)
  ids.icon = (await bb.api.assets.register(bb.lib, { folder: 'ui', relations: [{ type: 'source', to: ids.note }] }, { name: 'boat_icon.png', data: RED })).asset!.id
  g('add', 'Art/docs'); commitLfs('Art/ui/boat_icon.png', RED); g('add', 'Art/ui/boat_icon.png.bmeta')
  g('commit', '--quiet', '-m', '美术：船的说明和图标')
  await bb.api.assets.replaceContent(bb.lib, ids.note, { name: 'boat.md', data: Buffer.from(NOTE_2) })
  await bb.api.assets.replaceContent(bb.lib, ids.note, { name: 'boat.md', data: Buffer.from(NOTE_3) })
  await bb.api.assets.replaceContent(bb.lib, ids.icon, { name: 'boat_icon.png', data: BLUE })
  g('add', 'Art/docs'); commitLfs('Art/ui/boat_icon.png', BLUE); g('add', 'Art/ui/boat_icon.png.bmeta')
  g('commit', '--quiet', '-m', '美术：船加了船篷')
  await waitReady(bb)
})

test.afterAll(async () => {
  await bb?.stop()
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  for (const d of [game, gitConfig]) if (d) fs.rmSync(d, { recursive: true, force: true })
})

async function openVersions(page: Page, id: string, name: string) {
  await page.goto(libPath(bb, `/asset/${encodeURIComponent(id)}`))
  await expect(page.locator('.w2-dh b')).toHaveText(name)
  await detailTabs(page).getByRole('tab', { name: /^版本/ }).click()
  await expect(page.locator('.w2-vt__plug')).toHaveText('Git LFS')
}
const rows = (page: Page) => page.locator('.w2-vt__list .w2-vtr')
const preview = (page: Page) => page.locator('.w2-vt__prev')
/** The compare page keeps a hidden copy of each side's text for its info table; look at the one on screen. */
const shown = (page: Page, text: string) => page.getByText(text).filter({ visible: true }).first()

test('装上并启用后，插件按只读方式工作，说明它读的是哪个仓库', async () => {
  const list = await bb.api.plugins.list()
  const p = list.plugins.find(x => x.id === PLUGIN_ID)!
  expect(p).toMatchObject({ packageName: '@bowerbird/plugin-version-git', builtin: false, status: 'enabled', source: 'path', missingTools: [] })
  expect((await bb.api.libraries.get(bb.lib)).versionStore).toEqual({ id: PLUGIN_ID, displayName: 'Git LFS' })
  const res = await fetch(`${bb.api.plugins.routeUrl(PLUGIN_ID, 'status')}?library=${encodeURIComponent(bb.lib)}`)
  expect(await res.json()).toMatchObject({ mode: 'readonly', wanted: 'readonly', state: 'readonly', ready: true, dirty: false, repository: game, folder: 'Art/' })
  // sync is for the managed way only
  const sync = await fetch(`${bb.api.plugins.routeUrl(PLUGIN_ID, 'sync')}?library=${encodeURIComponent(bb.lib)}`, { method: 'POST', headers: { origin: bb.url, 'content-type': 'application/json' }, body: '{}' })
  expect(sync.status).toBe(409)
})

test('版本页：提交过的版本能预览、与当前版本对比；没提交过的显示「未保存内容」', async ({ page }) => {
  await openVersions(page, ids.note, 'boat.md')
  await expect(rows(page)).toHaveCount(3)
  await expect(rows(page).nth(0)).toContainText('v3')
  await expect(rows(page).nth(0)).toContainText('当前')
  await expect(rows(page).nth(1)).toContainText('未保存内容')
  await expect(rows(page).nth(0)).not.toContainText('未保存内容')
  await expect(rows(page).nth(2)).not.toContainText('未保存内容')

  // the current version is shown first; an old one is read from the repository's history
  await expect(preview(page)).toContainText('第三版：加了船篷。')
  await rows(page).nth(2).click()
  await expect(preview(page)).toContainText('第一版：木船，两支桨。')
  await expect(preview(page).getByRole('button', { name: '恢复为当前版本…' })).toBeVisible()

  // the version that was never committed: no preview, nothing to compare or restore
  await rows(page).nth(1).click()
  await expect(preview(page).locator('.w2-vt__none')).toBeVisible()
  await expect(preview(page).getByRole('button', { name: '恢复为当前版本…' })).toHaveCount(0)
  await expect(preview(page).getByRole('button', { name: '与当前版本对比' })).toHaveCount(0)

  await rows(page).nth(2).click()
  await preview(page).getByRole('button', { name: '与当前版本对比' }).click()
  await expect(page).toHaveURL(/\/compare\?.*av=1.*bv=3|\/compare\?.*bv=3.*av=1/)
  await expect(shown(page, '第一版：木船，两支桨。')).toBeVisible()
  await expect(shown(page, '第三版：加了船篷。')).toBeVisible()
})

test('Git LFS 的图片：旧版本的内容从本机的 LFS 对象里读出来', async ({ page }) => {
  const old = page.waitForResponse(r => r.url().includes(`/versions/${encodeURIComponent(sha(RED))}/file`) && r.status() === 200)
  await openVersions(page, ids.icon, 'boat_icon.png')
  await expect(rows(page)).toHaveCount(2)
  await expect(rows(page).nth(1)).not.toContainText('未保存内容')
  await rows(page).nth(1).click()
  expect((await (await old).body()).equals(RED)).toBe(true)
  await expect(preview(page).locator('img, canvas').first()).toBeVisible()
  // and straight from the interface
  const direct = await fetch(bb.api.assets.versionFileUrl(bb.lib, ids.icon, sha(RED)))
  expect(Buffer.from(await direct.arrayBuffer()).equals(RED)).toBe(true)
})

test('上游已更新：「对比上游的变化」可用，打开上游新旧两版的对比', async ({ page }) => {
  await page.goto(libPath(bb, `/asset/${encodeURIComponent(ids.icon)}`))
  const banner = page.locator('.w2-dtop [role="status"]').filter({ hasText: '上游已更新，待复核' })
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('boat.md')
  await expect(banner).not.toContainText('需要版本插件')
  const compare = banner.getByRole('button', { name: '对比上游的变化' })
  await expect(compare).toBeEnabled()
  await compare.click()
  await expect(page).toHaveURL(/\/compare\?/)
  await expect(shown(page, '第一版：木船，两支桨。')).toBeVisible()
  await expect(shown(page, '第三版：加了船篷。')).toBeVisible()
})

test('恢复旧版本：成为新的一版，文件写回，仓库里没有多出提交', async ({ page }) => {
  const head = g('rev-parse', 'HEAD')
  const commits = g('rev-list', '--count', 'HEAD')
  await openVersions(page, ids.note, 'boat.md')
  await rows(page).nth(2).click()
  await preview(page).getByRole('button', { name: '恢复为当前版本…' }).click()
  const d = dialog(page)
  await expect(d).toContainText('把 v1 恢复为当前版本？')
  await expect(d).toContainText('会新增一条记录 v4，内容与 v1 相同；v3 仍保留在历史里。')
  await d.getByRole('button', { name: '恢复为当前版本' }).click()
  await expect(toast(page, 'boat.md 已恢复为 v1 的内容，记为 v4')).toBeVisible()

  await expect(rows(page)).toHaveCount(4)
  await expect(rows(page).nth(0)).toContainText('v4')
  await expect(rows(page).nth(0)).toContainText('恢复为 v1')
  await expect(rows(page).nth(0)).toContainText('当前')
  await expect(preview(page)).toContainText('第一版：木船，两支桨。')
  expect(fs.readFileSync(path.join(art, 'docs/boat.md'), 'utf8')).toBe(NOTE_1)
  const v = await bb.api.assets.versions(bb.lib, ids.note)
  expect(v.versions.map(x => [x.n, x.hasContent])).toEqual([[1, true], [2, false], [3, true], [4, true]])
  expect(v.versions[3]).toMatchObject({ restoredFrom: 1, hash: sha(NOTE_1) })

  // the restore is a change in the owner's working tree: no commit, nothing staged, no .gitattributes written
  await new Promise(r => setTimeout(r, 6000))   // past the kernel's five-second commit window
  expect(g('rev-parse', 'HEAD')).toBe(head)
  expect(g('rev-list', '--count', 'HEAD')).toBe(commits)
  expect(g('diff', '--cached', '--name-only')).toBe('')
  expect(g('diff', '--name-only', '--', 'Art/docs').split('\n').sort()).toEqual(['Art/docs/boat.md', 'Art/docs/boat.md.bmeta'])
  expect(fs.existsSync(path.join(art, '.gitattributes'))).toBe(false)
  expect(fs.existsSync(path.join(game, '.gitattributes'))).toBe(false)
})

test('恢复图片的旧版本：不刷新页面，当前版本的预览就是恢复的内容；刷新后也是', async ({ page }) => {
  /** Centre pixel of the picture the versions tab shows. */
  const colour = () => preview(page).locator('img').first().evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const x = c.getContext('2d')!
    x.drawImage(img, 0, 0)
    return [...x.getImageData(c.width >> 1, c.height >> 1, 1, 1).data.slice(0, 3)]
  })
  await openVersions(page, ids.icon, 'boat_icon.png')
  await expect(rows(page).nth(0)).toContainText('当前')
  await expect.poll(colour).toEqual([40, 80, 200])
  await rows(page).nth(1).click()
  await expect.poll(colour).toEqual([200, 40, 40])
  await preview(page).getByRole('button', { name: '恢复为当前版本…' }).click()
  await dialog(page).getByRole('button', { name: '恢复为当前版本' }).click()
  await expect(toast(page, 'boat_icon.png 已恢复为 v1 的内容，记为 v3')).toBeVisible()
  await expect(rows(page)).toHaveCount(3)
  // the page already showed the current picture once (blue): it must not show that one again
  await rows(page).nth(0).click()
  await expect(rows(page).nth(0)).toContainText('当前')
  await expect.poll(colour).toEqual([200, 40, 40])

  await page.reload()
  await expect(page.locator('.w2-vt__plug')).toHaveText('Git LFS')
  await rows(page).nth(0).click()
  await expect.poll(colour).toEqual([200, 40, 40])
})
