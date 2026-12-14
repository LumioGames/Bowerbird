import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { test, expect } from '../helpers/test'
import { REPO, type Bowerbird } from '../helpers/server'
import { detailTabs, idOf, openDetail } from '../helpers/b-server'
import { startModeling } from '../helpers/m-modeling'

/**
 * modeling-plugin.md「运行：只在浏览器的沙箱里」(ADR-122, ADR-126), on the modeling sample (helpers/m-modeling.ts):
 *   - 逃逸: escape.model.ts, its probe pointed at a server of the test's own that counts what reaches it, opened in the
 *     page: the error says all three ways out were stopped, and nothing reached the server (which does count: the test
 *     process's own request does);
 *   - 沙箱页面: the plugin's sandbox route carries the policy word for word, and opened in a tab of its own its origin
 *     is null;
 *   - 超时: runaway.model.ts with the time limit at 2 seconds stops with「运行超时」, and the page still answers.
 * The page shows a run's outcome once the editor is in (wave 2); this file runs then.
 */
const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"
const LIVE = 'modeling/escape-live.model.ts'

let bb: Bowerbird

test.beforeAll(async () => {
  test.setTimeout(240_000)
  bb = await startModeling()
})
test.afterAll(async () => { await bb?.stop() })

const sandboxUrl = () => bb.api.plugins.routeUrl('bowerbird.modeling', 'sandbox') + '?library=' + encodeURIComponent(bb.lib)

/** A server on 127.0.0.1 that answers every request with 204 (CORS open) and counts them. */
async function countingServer(): Promise<{ url: string; count: () => number; close: () => Promise<void> }> {
  let n = 0
  const server = http.createServer((_req, res) => {
    n++
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*' })
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    count: () => n,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  }
}

test('escape: XMLHttpRequest, importScripts and self.parent.document are all stopped, and nothing reaches the network', async ({ page }) => {
  test.setTimeout(180_000)
  const probe = await countingServer()
  try {
    const text = fs.readFileSync(path.join(REPO, 'packages/modeling-kernel/fixtures/escape.model.ts'), 'utf8')
    expect(text).toContain('http://bowerbird.invalid')
    fs.mkdirSync(path.join(bb.root, 'modeling'), { recursive: true })
    fs.writeFileSync(path.join(bb.root, LIVE), text.split('http://bowerbird.invalid').join(probe.url))
    await bb.api.libraries.rescan(bb.lib)
    await expect.poll(async () => idOf(bb, LIVE).catch(() => null), { timeout: 60_000, intervals: [300] }).not.toBeNull()

    await openDetail(page, bb, LIVE)
    const said = page.getByText(/XMLHttpRequest 拦住了/).first()
    await expect(said).toBeVisible({ timeout: 60_000 })
    await expect(said).toContainText('importScripts 拦住了')
    await expect(said).toContainText('读 self.parent.document 拦住了')
    await expect(said).not.toContainText('没拦住')

    await page.waitForTimeout(1000)
    expect(probe.count(), 'requests from the sandbox that reached the counting server').toBe(0)
    const own = await fetch(probe.url + '/escape-probe?from-the-test')
    expect(own.status).toBe(204)
    expect(probe.count(), 'the counting server counts').toBe(1)
  } finally {
    await probe.close()
  }
})

test('the sandbox page: its policy header word for word; opened in a tab of its own, its origin is null', async ({ context }) => {
  const res = await fetch(sandboxUrl())
  expect(res.status).toBe(200)
  expect(res.headers.get('content-security-policy')).toBe(POLICY)
  expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(await res.text()).toContain('<script>')

  const tab = await context.newPage()
  try {
    await tab.goto(sandboxUrl())
    expect(await tab.evaluate(() => self.origin)).toBe('null')
  } finally {
    await tab.close()
  }
})

test('timeout: runaway.model.ts at a 2 second limit stops with「运行超时」, and the page still answers', async ({ page }) => {
  test.setTimeout(120_000)
  await bb.api.plugins.putLibrarySettings(bb.lib, 'bowerbird.modeling', { runTimeoutSeconds: 2 })
  try {
    await openDetail(page, bb, 'modeling/runaway.model.ts')
    await expect(page.getByText(/运行超时/).first()).toBeVisible({ timeout: 30_000 })
    // 「版本」is there with or without a create kind (with one, the second tab is「画布」, not「关系」).
    const versions = detailTabs(page).getByRole('tab', { name: /^版本/ })
    await versions.click()
    await expect(versions).toHaveAttribute('aria-selected', 'true')
  } finally {
    await bb.api.plugins.putLibrarySettings(bb.lib, 'bowerbird.modeling', { runTimeoutSeconds: 20 })
  }
})
