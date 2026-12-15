/**
 * Full-stack Playwright E2E test for Phase 2 Multi-Modal Generation & Unified Lineage Creation Canvas
 * (ADR-104 ~ ADR-108).
 *
 * Uses a real `bb serve` process, real optional built-in plugins (`bowerbird.gen-image`, `bowerbird.gen-model`),
 * real Chromium browser, and a local in-process Fake OpenAI HTTP server (zero external network calls).
 */
import http from 'node:http'
import zlib from 'node:zlib'
import { test, expect } from '../helpers/test'
import { freePort, startBowerbird, type Bowerbird } from '../helpers/server'
import { openBrowse, sidebar } from '../helpers/a-app'

/** Build a valid 32×32 solid RGBA PNG buffer with zero external dependencies. */
function makePng(r: number, g: number, b: number, a = 255, w = 32, h = 32): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crcBuf])
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a
    }
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

interface FakeOpenAi {
  baseUrl: string
  requests: Array<{ method: string; url: string; body: string; raw: Buffer; contentType: string }>
  close(): Promise<void>
}

async function startFakeOpenAi(): Promise<FakeOpenAi> {
  const port = await freePort()
  const requests: FakeOpenAi['requests'] = []
  const pngA = makePng(64, 156, 255).toString('base64')
  const pngB = makePng(244, 114, 182).toString('base64')

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const body = raw.toString('utf8')
      requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', body, raw, contentType: req.headers['content-type'] ?? '' })
      res.setHeader('content-type', 'application/json')
      if (req.url?.endsWith('/models')) {
        res.end(JSON.stringify({ data: [{ id: 'gpt-image-2.6-sunburst' }, { id: 'gpt-image-2.6-flare' }] }))
        return
      }
      if (req.url?.includes('/images/generations')) {
        let n = 1
        try { n = Number(JSON.parse(body).n ?? 1) } catch { /* ignore */ }
        const data = Array.from({ length: Math.max(1, n) }, (_, i) => ({ b64_json: i % 2 === 0 ? pngA : pngB }))
        res.end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data }))
        return
      }
      if (req.url?.includes('/images/edits')) {
        res.end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: pngA }] }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: { message: 'not found' } }))
    })
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise(resolve => server.close(() => resolve()))
  }
}

test.describe('画布入口提示', () => {
  test.use({ hints: true })

  test('启用生成插件后，导览结束时提示左栏的「新建画布」', async ({ page }) => {
    const bb = await startBowerbird()
    try {
      await bb.api.plugins.enable('bowerbird.gen-image', bb.lib)
      await openBrowse(page, bb)
      const create = sidebar(page).getByRole('tree', { name: '画布' }).getByRole('treeitem', { name: '新建画布' })
      await expect(create).toHaveAttribute('data-onboard', 'side.canvases')
      const bubble = page.locator('[data-onboard-bubble]')
      await bubble.getByRole('button', { name: '跳过' }).click()
      await expect(bubble).toHaveAttribute('aria-label', '画布')
      await expect(bubble).toContainText('从这里新建画布。改动过的画布会保存在本机，随时可以回来继续。')
      await create.click()
      await expect(page.getByTestId('creation-canvas')).toBeVisible()
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('bowerbird.onboarding')!).seen)).toContain('page:side.canvases')
    } finally {
      await bb.stop()
    }
  })
})

test.describe('Phase 2 · Optional Built-in Generation Plugins & Unified Creation Canvas', () => {
  let bb: Bowerbird
  let openai: FakeOpenAi

  test.beforeAll(async () => {
    openai = await startFakeOpenAi()
    bb = await startBowerbird({ library: 'empty' })
  })

  test.afterAll(async () => {
    await bb?.stop()
    await openai?.close()
  })

  test('enables generation plugins, configures the gateway, generates and picks candidates, then returns from a canvas node to the original Relations tab', async ({ page }) => {
    // The built-in scene creator has no I/O routes. Only routed creators enable 新建画布.
    const initial = await bb.api.creators.list(bb.lib)
    expect(initial.creators.map(c => c.pluginId)).toContain('bowerbird.scene')
    expect(initial.creators.some(c => !!c.ioRoutes?.length)).toBe(false)

    // 2. Open Settings -> Plugins in browser and enable `bowerbird.gen-image`
    await page.goto(`${bb.url}/libraries/${encodeURIComponent(bb.lib)}/settings/plugins`)
    const genImgCard = page.locator('[data-plugin="bowerbird.gen-image"]')
    await expect(genImgCard).toBeVisible()
    await expect(genImgCard).toContainText('可选内置')
    await genImgCard.getByRole('switch').click()

    // Wait for plugin to become enabled and open its settings
    await expect(genImgCard).toContainText('已启用')
    await genImgCard.getByRole('button', { name: '插件设置' }).click()
    await expect(page.getByTestId('profiles-editor')).toBeVisible()

    // 3. Configure Fake OpenAI gateway Base URL & API key and save
    const firstBaseUrl = page.getByTestId('profiles-editor').locator('input[placeholder="https://api.openai.com/v1"]').first()
    const firstKey = page.getByTestId('profiles-editor').locator('input[type="password"]').first()
    await firstBaseUrl.fill(openai.baseUrl)
    await firstKey.fill('sk-e2e-secret-token')
    await page.getByRole('button', { name: '保存网关配置' }).click()

    // Verify API key is never returned in plain text (writeOnly secret masking)
    const masked = await bb.api.plugins.machineSettings('bowerbird.gen-image')
    const rawJson = JSON.stringify(masked)
    expect(rawJson).not.toContain('sk-e2e-secret-token')
    expect(rawJson).toContain('"set":true')

    // Verify live connectivity test button works
    await page.getByRole('button', { name: '测试连通' }).first().click()
    await expect(page.getByTestId('profiles-editor')).toContainText('连通正常')

    // Verify diagnostics card runs cleanly
    await page.getByRole('button', { name: '立即检测' }).click()
    await expect(page.getByTestId('plugin-diagnostics').locator('..')).toContainText('就绪')

    // 4. Return to browse page and open Day-0 Blank Creation Canvas via 「新建 -> 新建画布」
    await page.goto(`${bb.url}/libraries/${encodeURIComponent(bb.lib)}`)
    await page.getByRole('toolbar').getByRole('button', { name: '新建', exact: true }).click()
    await page.getByRole('menuitem', { name: '新建画布' }).click()
    await expect(page.getByTestId('creation-canvas')).toBeVisible()

    const shellInspector = page.getByRole('complementary', { name: '检查器', exact: true })
    await expect(shellInspector).toHaveCount(0)
    // 5. Verify live server gpt-image-2.6-sunburst schema & custom size validation
    const insp = page.getByTestId('canvas-inspector')
    await expect(insp.getByRole('radiogroup', { name: /complexity/ })).toBeVisible()
    await insp.getByLabel('尺寸 (size)').selectOption('custom')
    await insp.getByLabel('自定义尺寸').fill('1000x1000')
    await expect(insp.getByRole('alert')).toContainText('16 的倍数')
    await expect(insp.getByRole('button', { name: '生成', exact: true })).toBeDisabled()
    await insp.getByLabel('尺寸 (size)').selectOption('1024x1024')

    // 6. Generate 4 candidates on the blank image node (delivery: pick)
    await insp.getByLabel('生成提示词').fill('风格化奇幻橡木宝箱概念设定图，中性灰底')
    const submitted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/runs'))
    await insp.getByLabel('生成提示词').press('Control+Enter')
    expect((await submitted).postDataJSON().params).toEqual({ prompt: '风格化奇幻橡木宝箱概念设定图，中性灰底', size: '1024x1024' })

    // Wait for real job to reach waiting-pick and populate candidates
    await expect(page.getByText('候选 #1')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('候选 #2')).toBeVisible()

    // Verify OpenAI API payload used real model name `gpt-image-2.6-sunburst` and `complexity: high`
    const genReq = openai.requests.find(r => r.url.includes('/images/generations'))
    expect(genReq).toBeTruthy()
    const parsedReq = JSON.parse(genReq!.body)
    expect(parsedReq.n).toBe(4)
    expect(parsedReq.model).toBe('gpt-image-2.6-sunburst')
    expect(parsedReq.complexity).toBe('high')
    expect(parsedReq.input_fidelity).toBeUndefined()

    // 7. Open upgraded Global Quick Look on the waiting-pick candidates (filmstrip + 3x3 tiling + 4-view split + Pick!)
    await page.locator('[data-node-id]').first().hover()
    await page.locator('[data-node-id]').first().getByRole('button', { name: '放大' }).click()
    const ql = page.getByRole('dialog', { name: '快速预览' })
    await expect(ql).toBeVisible()
    await expect(ql.getByTestId('ql-filmstrip')).toBeVisible()
    await ql.getByRole('button', { name: '3×3 平铺' }).click()
    await expect(ql.getByTestId('ql-tiling-grid')).toBeVisible()
    await ql.getByRole('button', { name: '四格拆解' }).click()
    await expect(ql.getByTestId('ql-turnaround-split')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(ql).toContainText('R1 #2')
    await ql.getByRole('button', { name: '局部编辑' }).click()
    const editor = page.getByTestId('local-edit-modal')
    await expect.poll(() => editor.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(32)
    await editor.locator('input[type=range]').first().press('Home')
    const canvas = editor.getByTestId('local-edit-canvas')
    const bounds = (await canvas.boundingBox())!
    await page.mouse.move(bounds.x + bounds.width * 0.4, bounds.y + bounds.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.5, { steps: 4 })
    await page.mouse.up()
    await editor.getByRole('button', { name: '应用标记并生成' }).click()
    await expect(insp.getByRole('button', { name: 'R2 (1)' })).toBeVisible({ timeout: 20_000 })
    const edit = openai.requests.find(r => r.url.endsWith('/images/edits'))!
    const form = await new Response(new Uint8Array(edit.raw), { headers: { 'Content-Type': edit.contentType } }).formData()
    expect(Buffer.from(await (form.get('image') as File).arrayBuffer())).toEqual(makePng(244, 114, 182))
    expect((form.get('markup') as File).type).toBe('image/png')
    expect(form.has('input_fidelity')).toBe(false)
    expect((await bb.api.search(bb.lib, {})).total).toBe(0)
    // The provider returned blue everywhere. The unmarked corner must still match the pink second candidate.
    const output = await page.locator('[data-node-id] img').first().evaluate(async img => {
      const source = img as HTMLImageElement
      await source.decode()
      const scratch = document.createElement('canvas')
      scratch.width = source.naturalWidth
      scratch.height = source.naturalHeight
      const ctx = scratch.getContext('2d')!
      ctx.drawImage(source, 0, 0)
      return { corner: Array.from(ctx.getImageData(0, 0, 1, 1).data), center: ctx.getImageData(16, 16, 1, 1).data[2] }
    })
    expect(output.corner).toEqual([244, 114, 182, 255])
    expect(output.center).toBeGreaterThan(182)

    await insp.getByRole('button', { name: 'R1 (4)' }).click()
    const sourceNode = page.locator('[data-node-id]').first()
    await sourceNode.getByRole('button', { name: '预览候选 #2' }).click()
    await expect(ql).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(ql).toBeHidden()
    await sourceNode.hover()
    await sourceNode.getByRole('button', { name: /输出端口/ }).click()
    await page.getByRole('button', { name: '衍生图片（参考编辑）' }).click()
    await insp.getByLabel('生成提示词').press('Control+Enter')
    await expect(insp.getByRole('button', { name: 'R1 (1)' })).toBeVisible({ timeout: 20_000 })
    const chain = openai.requests.filter(r => r.url.endsWith('/images/edits'))[1]!
    const reference = await new Response(new Uint8Array(chain.raw), { headers: { 'Content-Type': chain.contentType } }).formData()
    expect(Buffer.from(await (reference.get('image') as File).arrayBuffer())).toEqual(makePng(244, 114, 182))
    expect(reference.has('markup')).toBe(false)
    expect((await bb.api.search(bb.lib, {})).total).toBe(1)
    const minimap = page.getByRole('group', { name: '画布缩略图' })
    await expect(minimap).toBeVisible()
    await page.getByRole('button', { name: '整理布局' }).click()
    const xs = await minimap.locator('rect[role=button]').evaluateAll(rects => rects.map(r => Number(r.getAttribute('x'))))
    expect(xs[1]).toBeGreaterThan(xs[0]!)
    const edge = page.locator('[data-edge-id]')
    await edge.locator('foreignObject span').click()
    await expect(edge).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '断开连线' })).toBeVisible()
    await page.keyboard.press('Backspace')
    await expect(edge).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(edge).toHaveCount(1)
    const upstreamAsset = (await bb.api.search(bb.lib, {})).items[0]!
    expect((await bb.api.assets.get(bb.lib, upstreamAsset.id)).versions).toHaveLength(1)
    await sourceNode.getByRole('button', { name: '定稿候选 #1' }).click()
    await expect(sourceNode.getByText('曾是 v1')).toBeVisible()

    await expect.poll(async () => (await bb.api.assets.get(bb.lib, (await bb.api.search(bb.lib, {})).items[0]!.id)).versions.length).toBe(2)
    // 8. Verify newly picked asset is registered in the library with provenance, and can be opened on its own canvas
    await expect.poll(async () => (await bb.api.search(bb.lib, {})).total, { timeout: 15_000 }).toBe(1)
    const searchRes = await bb.api.search(bb.lib, {})
    const createdId = searchRes.items[0]!.id
    const detail = await bb.api.assets.get(bb.lib, createdId)
    expect(detail.provenance?.prompt).toContain('风格化奇幻橡木宝箱概念设定图')

    const stage = page.locator('.bb-cv-stage')
    await stage.evaluate((el, encoded) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
      const drop = new DataTransfer()
      drop.items.add(new File([bytes], 'imported-concept.png', { type: 'image/png' }))
      const rect = el.getBoundingClientRect()
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: drop, clientX: rect.x + 70, clientY: rect.y + 50 }))
    }, makePng(13, 29, 42).toString('base64'))
    await expect(page.getByRole('button', { name: 'imported-concept.png 输出端口' })).toHaveCount(1)
    await expect.poll(async () => (await bb.api.search(bb.lib, {})).total).toBe(2)
    const imported = (await bb.api.search(bb.lib, {})).items.find(a => a.name === 'imported-concept.png')!
    await bb.api.relations.add(bb.lib, createdId, { type: 'source', to: imported.id })

    // ADR-133: View is the default and Relations always contains the graph.
    const assetUrl = `${bb.url}/libraries/${encodeURIComponent(bb.lib)}/asset/${encodeURIComponent(createdId)}`
    await page.goto(assetUrl)
    await expect(page.getByRole('tab', { name: '查看', exact: true })).toHaveAttribute('aria-selected', 'true')
    const detailBar = page.locator('.w2-dbar')
    const launch = detailBar.getByRole('button', { name: '在画布里创作', exact: true })
    await expect(launch).toBeVisible()
    await page.getByRole('tab', { name: /^关系/ }).click()
    await expect(page).toHaveURL(assetUrl + '?tab=rel')
    await expect(page.locator('.w2-rg__view')).toBeVisible()
    await launch.click()
    const canvasUrl = `${bb.url}/libraries/${encodeURIComponent(bb.lib)}/canvas/asset-${createdId}`
    await expect(page).toHaveURL(canvasUrl)
    await expect(page.getByTestId('creation-canvas')).toBeVisible()
    await expect(page.locator(`[data-node-id="prompt:${createdId}"]`)).toBeVisible()
    await expect(page.locator(`[data-node-id="asset:${createdId}"]`)).toBeVisible()

    await expect(shellInspector).toHaveCount(0)

    // Test Local Edit modal opens with gpt-image-2.6 markup mode + default outside-mask lock
    await insp.getByRole('button', { name: '局部编辑', exact: true }).click()
    await expect(page.getByTestId('local-edit-modal')).toBeVisible()
    await expect(page.getByTestId('local-edit-modal')).toContainText('markup')
    await expect(page.getByRole('switch', { name: '锁定遮罩外原图' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: '取消' }).click()

    // Open a different asset from its node. Both in-page Back buttons must preserve the original tab.
    const upstream = page.locator(`[data-node-id="asset:${imported.id}"]`)
    await upstream.click()
    await upstream.getByTitle('进入该资产详情', { exact: true }).click()
    await expect(page).toHaveURL(`${bb.url}/libraries/${encodeURIComponent(bb.lib)}/asset/${imported.id}`)
    await expect(detailBar.getByRole('button', { name: '画布', exact: true })).toBeVisible()
    await detailBar.getByRole('button', { name: '返回', exact: true }).click()
    await expect(page).toHaveURL(canvasUrl)
    await page.getByTestId('creation-canvas').getByRole('button', { name: '返回', exact: true }).click()
    await expect(page).toHaveURL(assetUrl + '?tab=rel')
    await expect(page.getByRole('tab', { name: /^关系/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.w2-rg__view')).toBeVisible()
    await expect(page.getByTestId('creation-canvas')).toHaveCount(0)
    await expect(shellInspector).toBeVisible()

    // 9. Verify Tripo3D (`bowerbird.gen-model`) optional built-in can be enabled and runs 4-step diagnostics
    await page.goto(`${bb.url}/libraries/${encodeURIComponent(bb.lib)}/settings/plugins`)
    const genModelCard = page.locator('[data-plugin="bowerbird.gen-model"]')
    await expect(genModelCard).toBeVisible()
    await genModelCard.getByRole('switch').click()
    await expect(genModelCard).toContainText('已启用')
    await genModelCard.getByRole('button', { name: '插件设置' }).click()
    await page.getByRole('button', { name: '立即检测' }).click()
    await expect(page.getByText('1. 配置完整性')).toBeVisible()
    await expect(page.getByText('2. 本机运行环境')).toBeVisible()
  })
})
