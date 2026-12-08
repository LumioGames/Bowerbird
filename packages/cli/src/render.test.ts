/**
 * `bb render` / `bb_render` (ADR-077): argument parsing, how the browser is found, what is said when something is
 * missing, and — when this computer has a browser and the shell is built — one real run over the real kernel, server
 * and built shell, with a tiny test plugin whose `render` paints a solid colour (no dependency on the model plugin).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createHub, type Hub } from '@bowerbird/core'
import { startServer, type RunningServer } from '@bowerbird/server'
import { createMcpServer, parseSize, pngSize, renderFileName, sequenceFilePaths, TOOL_NAMES, type RenderRequest, type Renderer } from '@bowerbird/mcp'
import { run, type CliIO } from './program.js'
import { locateAssets } from './locate.js'
import { createBrowserRenderer, findBrowser, NO_BROWSER, outcomeResult, playwrightBrowsers, renderPageUrl } from './render.js'

/* ───────────── a tiny PNG reader (first pixel of a solid image) ───────────── */

function firstPixel(png: Uint8Array): [number, number, number, number] {
  const buf = Buffer.from(png)
  let off = 8
  const idat: Buffer[] = []
  let colorType = 6
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('latin1', off + 4, off + 8)
    if (type === 'IHDR') colorType = buf[off + 8 + 9]!
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len))
    off += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  // whatever the filter of row 0, its first pixel is stored as it is
  const px = raw.subarray(1, colorType === 2 ? 4 : 5)
  return [px[0]!, px[1]!, px[2]!, colorType === 2 ? 255 : px[3]!]
}

/* ───────────── a fake CLI around a renderer ───────────── */

const DETAIL = { id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201', name: 'chest.glb', path: 'props/chest.glb', format: 'model', plugin: 'bowerbird.model' }
const ONE_PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000108060000007b40e8dd0000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex')

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })
    if (url.pathname === '/api/v1/libraries') return json({ libraries: [{ id: 'lib', name: '星落', root: '/nowhere', state: 'ready', isLocal: false }], defaultLibrary: 'lib' })
    if (url.pathname === '/api/v1/libraries/lib') return json({ id: 'lib', name: '星落', root: '/nowhere', isLocal: false })
    if (url.pathname.startsWith('/api/v1/libraries/lib/assets/')) return json(DETAIL)
    if (url.pathname === '/api/v1/libraries/lib/resolve') return json({ id: DETAIL.id })
    return new Response('{"error":{"code":"not_found","message":"找不到"}}', { status: 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

async function bb(args: string[], extra: Partial<CliIO> & { cwd?: string } = {}) {
  const out: string[] = []
  const err: string[] = []
  const cwd = extra.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), 'bb-render-'))
  const code = await run(args, {
    out: t => out.push(t), err: t => err.push(t), env: { BOWERBIRD_URL: 'http://127.0.0.1:9' }, cwd, fetch: fakeFetch(),
    createHub: async () => { throw new Error('not used') }, startServer: async () => { throw new Error('not used') },
    runMcpServer: async () => { throw new Error('not used') }, installSignalHandlers: false, ...extra
  })
  const text = out.join('\n')
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { code, out: text, err: err.join('\n'), json, cwd }
}

describe('render: arguments', () => {
  it('size: WxH, one number, default 1024×1024; anything else is refused', () => {
    expect(parseSize(undefined)).toEqual({ width: 1024, height: 1024 })
    expect(parseSize('640x480')).toEqual({ width: 640, height: 480 })
    expect(parseSize('640×480')).toEqual({ width: 640, height: 480 })
    expect(parseSize('512')).toEqual({ width: 512, height: 512 })
    for (const bad of ['0', 'x10', '10x', '-5', '1.5x2', '9000x10', 'big']) expect(() => parseSize(bad)).toThrow(/尺寸要写成/)
  })

  it('default file name: <asset stem>-<camera or view or render>.png and sequenceFilePaths', () => {
    expect(renderFileName('chest.glb', { view: 'front' })).toBe('chest-front.png')
    expect(renderFileName('chest.glb', { camera: 'lakeside' })).toBe('chest-lakeside.png')
    expect(renderFileName('shore.scene.json', { camera: 'lakeside' })).toBe('shore-lakeside.png')
    expect(renderFileName('chest.glb', {})).toBe('chest-render.png')
    expect(renderFileName('lamp.fbx', { view: 'a/b' })).toBe('lamp-a_b.png')
    expect(renderFileName('bundle', {})).toBe('bundle-render.png')
    expect(sequenceFilePaths('/tmp/x.png', 3)).toEqual(['/tmp/x-000.png', '/tmp/x-001.png', '/tmp/x-002.png'])
    expect(sequenceFilePaths('/tmp/clip', 2)).toEqual(['/tmp/clip-000.png', '/tmp/clip-001.png'])
  })

  it('PNG size from its header; other bytes are not a PNG', () => {
    expect(pngSize(ONE_PX)).toEqual({ width: 2, height: 1 })
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeNull()
  })

  it('bb render passes size and params (JSON and --param) to the renderer and writes the default file', async () => {
    const asked: RenderRequest[] = []
    const renderer: Renderer = async r => { asked.push(r); return ONE_PX }
    const r = await bb(['render', DETAIL.id, '--size', '320x200', '--params', '{"lookdev":"builtin:studio","view":"side"}', '--param', 'view=front', '--param', 'time=1.5'], { renderer })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(asked).toEqual([{ baseUrl: 'http://127.0.0.1:9', library: 'lib', id: DETAIL.id, width: 320, height: 200, params: { lookdev: 'builtin:studio', view: 'front', time: 1.5 } }])
    const file = path.join(r.cwd, 'chest-front.png')
    expect(r.out).toBe(file)
    expect(fs.readFileSync(file)).toEqual(ONE_PX)
  })

  it('--out writes there; --json says what was written; frames/fps writes numbered PNGs', async () => {
    const r = await bb(['render', DETAIL.id, '--out', 'shots/a.png', '--json'], { renderer: async () => ONE_PX })
    expect(r.code).toBe(0)
    expect(r.json).toMatchObject({ id: DETAIL.id, width: 2, height: 1, bytes: ONE_PX.length, path: path.join(r.cwd, 'shots', 'a.png') })
    expect(fs.existsSync(path.join(r.cwd, 'shots', 'a.png'))).toBe(true)

    const seqReqs: RenderRequest[] = []
    const seqRenderer: Renderer = Object.assign(
      async () => ONE_PX,
      { renderSequence: async (req: RenderRequest) => { seqReqs.push(req); return [ONE_PX, ONE_PX, ONE_PX] } }
    )
    const seq = await bb(['render', DETAIL.id, '--param', 'frames=3', '--param', 'fps=6', '--out', 'anim/x.png', '--json'], { renderer: seqRenderer })
    expect(seq.err).toBe('')
    expect(seq.code).toBe(0)
    expect(seqReqs).toHaveLength(1)
    expect(seqReqs[0]!.params).toEqual({ frames: 3, fps: 6 })
    const expected = [0, 1, 2].map(i => path.join(seq.cwd, 'anim', `x-00${i}.png`))
    expect(seq.json).toMatchObject({ frames: 3, fps: 6, paths: expected })
    for (const p of expected) expect(fs.readFileSync(p)).toEqual(ONE_PX)
  })

  it('a render that throws: 错误：<code>: <the plugin’s message>, exit 1, no file', async () => {
    const r = await bb(['render', DETAIL.id], { renderer: async () => outcomeResult({ ok: false, code: 'render_failed', message: 'looks/clear.lookdev.json：shading.default.entry 找不到函数 cwShade', plugin: 'bowerbird.model' }) })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：render_failed: looks/clear.lookdev.json：shading.default.entry 找不到函数 cwShade')
    expect(fs.readdirSync(r.cwd)).toEqual([])
  })

  it('a format without render is unsupported, saying which plugin', async () => {
    const r = await bb(['render', DETAIL.id], { renderer: async () => outcomeResult({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model' }) })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：unsupported: 插件 bowerbird.model 不支持出图（格式 model）')
    expect(() => outcomeResult({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model', failed: [{ id: 'bowerbird.model', reason: '404' }] }))
      .toThrow('插件 bowerbird.model 的网页部分没有加载，出不了图：404')
  })

  it('MCP: bb_render is one of the sixteen tools and answers with the picture', async () => {
    expect(TOOL_NAMES).toHaveLength(16)
    expect(TOOL_NAMES).toContain('bb_render')
    const mcp = createMcpServer({ baseUrl: 'http://127.0.0.1:9', fetch: fakeFetch(), renderer: async () => ONE_PX, cwd: os.tmpdir() })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    const tools = await client.listTools()
    const tool = tools.tools.find(t => t.name === 'bb_render')!
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(['ref', 'size', 'params'])
    const res = await client.callTool({ name: 'bb_render', arguments: { ref: DETAIL.id, size: '2x1', params: { view: 'front' } } }) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
    expect(res.isError).toBeFalsy()
    expect(res.content[0]).toMatchObject({ type: 'text', text: '已出图 2×1：chest.glb' })
    expect(res.content[1]).toEqual({ type: 'image', data: ONE_PX.toString('base64'), mimeType: 'image/png' })
    await client.close()
  })
})

describe('render: finding a browser', () => {
  const files = (...present: string[]) => (p: string) => present.includes(p)

  it('BOWERBIRD_BROWSER first; a path that is not there is an error, not a reason to look elsewhere', () => {
    expect(findBrowser({ env: { BOWERBIRD_BROWSER: '/opt/x/chrome' }, platform: 'linux', homedir: '/home/u', isFile: files('/opt/x/chrome', '/usr/bin/google-chrome') }))
      .toEqual({ executablePath: '/opt/x/chrome', source: 'env', name: 'chrome' })
    expect(() => findBrowser({ env: { BOWERBIRD_BROWSER: '/opt/none' }, platform: 'linux', homedir: '/home/u', isFile: files('/usr/bin/google-chrome') }))
      .toThrow('BOWERBIRD_BROWSER 指向的浏览器不存在：/opt/none')
  })

  it('then Chrome, Edge, Chromium where they are usually installed', () => {
    const mac = (isFile: (p: string) => boolean) => findBrowser({ env: {}, platform: 'darwin', homedir: '/Users/u', isFile, list: () => [] })
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    const chromium = '/Users/u/Applications/Chromium.app/Contents/MacOS/Chromium'
    expect(mac(files(chromium, edge, chrome))).toMatchObject({ executablePath: chrome, name: 'Chrome', source: 'installed' })
    expect(mac(files(chromium, edge))).toMatchObject({ executablePath: edge, name: 'Edge' })
    expect(mac(files(chromium))).toMatchObject({ executablePath: chromium, name: 'Chromium' })
    expect(findBrowser({ env: {}, platform: 'linux', homedir: '/home/u', isFile: files('/usr/bin/chromium', '/usr/bin/microsoft-edge'), list: () => [] }))
      .toMatchObject({ executablePath: '/usr/bin/microsoft-edge', name: 'Edge' })
    const win = findBrowser({ env: { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, platform: 'win32', homedir: 'C:\\Users\\u', isFile: files('C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'), list: () => [] })
    expect(win).toMatchObject({ name: 'Chrome', executablePath: 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe' })
  })

  it('then a Chromium Playwright downloaded, newest first', () => {
    const cache = '/Users/u/Library/Caches/ms-playwright'
    const list = (dir: string) => (dir === cache ? ['ffmpeg-1011', 'chromium-1181', 'chromium-1200', 'chromium_headless_shell-1200'] : [])
    const newest = `${cache}/chromium-1200/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`
    const older = `${cache}/chromium-1181/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`
    const shell = `${cache}/chromium_headless_shell-1200/chrome-headless-shell-mac-arm64/chrome-headless-shell`
    expect(playwrightBrowsers('darwin', cache, list).indexOf(newest)).toBeLessThan(playwrightBrowsers('darwin', cache, list).indexOf(older))
    expect(findBrowser({ env: {}, platform: 'darwin', homedir: '/Users/u', isFile: files(older, newest, shell), list })).toEqual({ executablePath: newest, source: 'playwright', name: 'Chromium (Playwright)' })
    expect(findBrowser({ env: {}, platform: 'darwin', homedir: '/Users/u', isFile: files(shell), list })).toMatchObject({ executablePath: shell })
    // PLAYWRIGHT_BROWSERS_PATH moves the cache
    expect(findBrowser({ env: { PLAYWRIGHT_BROWSERS_PATH: '/pw' }, platform: 'linux', homedir: '/home/u', isFile: files('/pw/chromium-1200/chrome-linux64/chrome'), list: d => (d === '/pw' ? ['chromium-1200'] : []) }))
      .toMatchObject({ executablePath: '/pw/chromium-1200/chrome-linux64/chrome' })
  })

  it('none: unavailable, with the sentence the ADR gives', async () => {
    expect(() => findBrowser({ env: {}, platform: 'linux', homedir: '/home/u', isFile: () => false, list: () => [] })).toThrow(NO_BROWSER)
    const html = (async () => new Response('<!doctype html><script type="module" src="/assets/i.js"></script>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    const renderer = createBrowserRenderer({ env: {}, fetch: html, find: () => findBrowser({ env: {}, platform: 'linux', homedir: '/home/u', isFile: () => false, list: () => [] }) })
    const r = await bb(['render', DETAIL.id], { renderer })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：unavailable: 这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定')
  })

  it('a server without the built shell: unavailable, saying why', async () => {
    const noShell = (async () => new Response('{"error":{"code":"not_found","message":"找不到这个地址"}}', { status: 404, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const renderer = createBrowserRenderer({ env: {}, fetch: noShell, find: () => { throw new Error('not reached') } })
    const r = await bb(['render', DETAIL.id], { renderer })
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/^错误：unavailable: 这个 Bowerbird 服务没有托管构建好的网页外壳/)
  })

  it('the render page address carries the request', () => {
    const u = new URL(renderPageUrl({ baseUrl: 'http://127.0.0.1:7420/', library: 'lib 1', id: 'a', width: 64, height: 32, params: { view: 'front' } }))
    expect(u.pathname).toBe('/render')
    expect(Object.fromEntries(u.searchParams)).toEqual({ library: 'lib 1', id: 'a', width: '64', height: '32', params: '{"view":"front"}' })
  })
})

/* ───────────── one real run (skipped without a browser or a built shell) ───────────── */

const browser = (() => { try { return findBrowser({ env: process.env }) } catch { return null } })()
const webDir = locateAssets().webDir
const real = browser && webDir && fs.existsSync(path.join(webDir, 'index.html'))

describe.skipIf(!real)('render: a real run in a headless browser', () => {
  let tmp: string
  let hub: Hub
  let server: RunningServer

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-render-real-'))
    // a tiny plugin: `.swatch` files hold a CSS colour; render paints the whole picture in it
    const plugin = path.join(tmp, 'plugins', 'swatch')
    fs.mkdirSync(plugin, { recursive: true })
    fs.writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({
      name: 'bowerbird-test-swatch', version: '1.0.0', type: 'module',
      bowerbird: {
        id: 'test.swatch', displayName: 'Swatch', apiVersion: 1, server: './server.js', web: './web.js',
        contributes: { formats: [{ id: 'swatch', displayName: 'Swatch', extensions: ['.swatch'], priority: 100, thumbnail: 'browser' }, { id: 'plain', displayName: 'Plain', extensions: ['.plain'], priority: 100, thumbnail: 'none' }] }
      }
    }))
    fs.writeFileSync(path.join(plugin, 'server.js'), `export default { activate(ctx) {
      ctx.register.format({ id: 'swatch', match: async f => (f.ext === '.swatch' ? { format: 'swatch' } : null) })
      ctx.register.format({ id: 'plain', match: async f => (f.ext === '.plain' ? { format: 'plain' } : null) })
    } }\n`)
    fs.writeFileSync(path.join(plugin, 'web.js'), `const Viewer = () => null
export default { formats: {
  plain: { Viewer },
  swatch: { Viewer, async render(asset, source, o) {
    const colour = new TextDecoder().decode(await source.fetch()).trim()
    if (o.params.fail) throw new Error(asset.name + '：第 1 行不是颜色')
    if (!o.shell || o.shell.library.id === '') throw new Error('no shell')
    const c = document.createElement('canvas')
    c.width = o.width; c.height = o.height
    const g = c.getContext('2d')
    g.fillStyle = o.params.colour || colour
    g.fillRect(0, 0, c.width, c.height)
    return await new Promise(r => c.toBlob(r, 'image/png'))
  } }
} }\n`)
    const root = path.join(tmp, 'lib')
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'red.swatch'), '#ff0000\n')
    fs.writeFileSync(path.join(root, 'note.plain'), 'hello\n')
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(tmp, 'plugins')], watch: false })
    const lib = (await hub.initLibrary(root, '出图')).id
    const svc = await hub.library(lib)
    await svc.ready?.()
    // the pipeline identifies the two files (their thumbnails wait for a page, which never comes here)
    const ctx = { actor: 'user:test', isLocal: true }
    for (let i = 0; i < 300; i++) {
      const found = (await svc.search({ limit: 10 }, ctx)).items
      if (found.length === 2 && found.every(s => s.format !== 'unknown')) break
      await new Promise(r => setTimeout(r, 100))
    }
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, webDir: webDir!, print: () => undefined })
  }, 120_000)
  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  const cli = (args: string[]) => bb(args, { env: { BOWERBIRD_URL: server.url, ...(process.env.BOWERBIRD_BROWSER ? { BOWERBIRD_BROWSER: process.env.BOWERBIRD_BROWSER } : {}) }, fetch: globalThis.fetch.bind(globalThis), cwd: tmp })

  it('paints the picture at the asked size, pixel ratio 1; the same request gives the same image', async () => {
    const r = await cli(['render', 'red.swatch', '--size', '64x32', '--out', 'a.png'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const a = fs.readFileSync(path.join(tmp, 'a.png'))
    expect(pngSize(a)).toEqual({ width: 64, height: 32 })
    expect(firstPixel(a)).toEqual([255, 0, 0, 255])
    const again = await cli(['render', 'red.swatch', '--size', '64x32', '--out', 'b.png'])
    expect(again.code).toBe(0)
    expect(fs.readFileSync(path.join(tmp, 'b.png')).equals(a)).toBe(true)
    // params reach the plugin
    const blue = await cli(['render', 'red.swatch', '--size', '8', '--param', 'colour=#0000ff', '--out', 'c.png'])
    expect(blue.code).toBe(0)
    expect(firstPixel(fs.readFileSync(path.join(tmp, 'c.png')))).toEqual([0, 0, 255, 255])
  }, 120_000)

  it('what render throws comes back as its message; a format without render is unsupported', async () => {
    const failed = await cli(['render', 'red.swatch', '--size', '8', '--param', 'fail=true'])
    expect(failed.code).toBe(1)
    expect(failed.err).toBe('错误：render_failed: red.swatch：第 1 行不是颜色')
    const plain = await cli(['render', 'note.plain', '--size', '8'])
    expect(plain.code).toBe(1)
    expect(plain.err).toBe('错误：unsupported: 插件 test.swatch 不支持出图（格式 plain）')
  }, 120_000)
})
