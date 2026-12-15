import { test, expect, type Page } from '../helpers/test'
import { libPath, startBB } from '../helpers/b-server'
import { cell, toast } from '../helpers/b-ui'
import type { Bowerbird } from '../helpers/server'

test.use({ locale: 'en-US' })

let bb: Bowerbird
let job: string
const reason = { source: '无法绘制湖面预览', translations: { en: 'Could not render the lake preview' } }
const cjk = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u

test.beforeAll(async () => {
  bb = await startBB({ library: 'empty' })
  const { api, lib } = bb
  for (const name of ['alpha.txt', 'beta.txt']) await api.assets.register(lib, {}, { name, data: Buffer.from(name) })
  const { asset } = await api.assets.register(lib, {}, {
    name: 'lake.scene.json',
    data: Buffer.from(JSON.stringify({ bowerbird: 'scene', version: 1, name: 'Lake', coordinates: 'gltf', items: [] }))
  })
  // Claim one real browser task before any page can pick it up. Never retry it.
  await expect.poll(async () => {
    const { task } = await api.render.next(lib, [asset!.id])
    if (task) job = task.job
    return task?.assetId
  }).toBe(asset!.id)
  await api.render.submit(lib, job, {}, { error: reason.source, errorI18n: reason, retryable: false })
  await expect.poll(async () => (await api.jobs.get(lib, job)).status).toBe('failed')
})
test.afterAll(async () => { await bb?.stop() })

const locales = ['en', 'zh-CN', 'ja'] as const
type Language = typeof locales[number]

async function switchLanguage(page: Page, lang: Language) {
  await page.goto(libPath(bb, '/settings/machine'))
  if (lang !== 'en') {
    const from = lang === 'zh-CN' ? 'Match system (English)' : '简体中文'
    await page.getByRole('button', { name: from, exact: true }).click()
    await page.getByRole('menuitem', { name: lang === 'zh-CN' ? '简体中文' : '日本語', exact: true }).click()
  }
  await expect(page.locator('html')).toHaveAttribute('lang', lang)
}

for (const view of ['tasks', 'issues'] as const) {
  test(`${view} · 同一条失败记录随界面切换语言`, async ({ page }) => {
    const seen = new Map<Language, string>()
    for (const lang of locales) {
      await switchLanguage(page, lang)
      await page.goto(libPath(bb, view === 'tasks' ? '/settings/tasks' : '/issues'))
      const message = page.getByText(/无法绘制湖面预览|Could not render the lake preview/)
      await expect(message).toBeVisible()
      // The stage label before the colon belongs to the shell (Japanese in ja).
      seen.set(lang, (await message.innerText()).replace(/^.*?[:：]\s*/, ''))
      expect(await bb.api.jobs.get(bb.lib, job)).toMatchObject({ id: job, status: 'failed', errorI18n: reason })
    }
    expect(seen.get('zh-CN')).toBe(reason.source)
    // tasks.tsx renders f.error and issues/model.ts renders d.error, ignoring errorI18n.
    test.fail(true, 'The shell reads the Chinese source field even in English and Japanese.')
    for (const lang of ['en', 'ja'] as const) {
      expect.soft(seen.get(lang), lang).toBe(reason.translations.en)
      expect.soft(seen.get(lang), lang).not.toMatch(cjk)
    }
  })
}

test('改名撞名 · 提示使用接口返回的具体原因', async ({ page }) => {
  const names = { en: ['Rename', 'Name'], 'zh-CN': ['改名', '名称'], ja: ['名前を変更', '名前'] } as const
  const seen = new Map<Language, string>()
  for (const lang of locales) {
    await switchLanguage(page, lang)
    await page.goto(libPath(bb))
    await cell(page, 'alpha.txt').click()
    const [rename, name] = names[lang]
    await page.getByTitle(rename, { exact: true }).filter({ hasText: 'alpha.txt' }).dblclick()
    const input = page.getByRole('textbox', { name, exact: true })
    await input.fill('beta.txt')
    const response = page.waitForResponse(r => r.url().endsWith('/move') && r.request().method() === 'POST')
    await input.press('Enter')
    const res = await response
    expect(res.status()).toBe(409)
    const { error } = await res.json()
    const message = toast(page, error.message).getByText(error.message)
    await expect(message).toBeVisible()
    const text = (await message.innerText()).replace(/^.*?[:：]\s*/, '')
    expect(text).toBe(error.message)
    expect(text).toContain('beta.txt')
    if (lang === 'zh-CN') expect(text).toMatch(/\p{sc=Han}/u)
    else {
      expect(text).toMatch(/already exists/i)
      expect(text).not.toMatch(cjk)
    }
    seen.set(lang, text)
  }
  expect(seen.get('ja')).toBe(seen.get('en'))
})
