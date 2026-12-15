/**
 * `bb render` / `bb_render` (ADR-077): argument parsing, how the browser is found, what is said when something is
 * missing, and — when this computer has a browser and the shell is built — one real run over the real kernel, server
 * and built shell, with a tiny test plugin whose `render` paints a solid colour (no dependency on the model plugin).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createHub, type Hub } from '@bowerbird/core'
import { createApiClient } from '@bowerbird/schema'
import { startServer, type RunningServer } from '@bowerbird/server'
import type { Browser } from 'playwright-core'
import {
  createMcpServer, framesJsonPath, parseSize, pngSize, renderFileName, sequenceFilePaths, TOOL_NAMES, type BuildRequest, type BuiltFiles, type RenderRequest, type Renderer,
  type StreamFrameInfo, type StreamResult, type StreamSink
} from '@bowerbird/mcp'
import { run, type CliIO } from './program.js'
import { locateAssets } from './locate.js'
import { buildPageUrl, createBrowserRenderer, findBrowser, NO_BROWSER, outcomeResult, playwrightBrowsers, renderPageUrl } from './render.js'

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
    out: t => out.push(t), err: t => err.push(t), env: { BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_URL: 'http://127.0.0.1:9' }, cwd, fetch: fakeFetch(),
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
    // three digits, or as many as the total frame count has
    expect(sequenceFilePaths('/tmp/x.png', 999).at(-1)).toBe('/tmp/x-998.png')
    expect(sequenceFilePaths('/tmp/x.png', 1000)[0]).toBe('/tmp/x-0000.png')
    expect(sequenceFilePaths('/tmp/x.png', 1000).at(-1)).toBe('/tmp/x-0999.png')
    expect(sequenceFilePaths('/tmp/x.png', 10000).at(-1)).toBe('/tmp/x-09999.png')
    // the frame list sits next to the frames
    expect(framesJsonPath('/tmp/route.png')).toBe('/tmp/route.frames.json')
    expect(framesJsonPath('/tmp/clip')).toBe('/tmp/clip.frames.json')
    expect(framesJsonPath('/tmp/shore-render.PNG')).toBe('/tmp/shore-render.frames.json')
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
    expect(asked).toEqual([{ baseUrl: 'http://127.0.0.1:9', library: 'lib', id: DETAIL.id, width: 320, height: 200, sizeGiven: true, params: { lookdev: 'builtin:studio', view: 'front', time: 1.5 } }])
    const file = path.join(r.cwd, 'chest-front.png')
    expect(r.out).toBe(file)
    expect(fs.readFileSync(file)).toEqual(ONE_PX)
  })

  it('--param name=value: a comma starts the next pair only when name= follows it, so a value may hold commas', async () => {
    const asked: RenderRequest[] = []
    const renderer: Renderer = Object.assign(
      async (r: RenderRequest) => { asked.push(r); return ONE_PX },
      { renderSequence: async (r: RenderRequest) => { asked.push(r); return [ONE_PX, ONE_PX, ONE_PX] } }
    )
    const pick = await bb(['render', DETAIL.id, '--param', 'view=front,pick=512,512'], { renderer })
    expect(pick.err).toBe('')
    expect(pick.code).toBe(0)
    expect(asked.at(-1)!.params).toEqual({ view: 'front', pick: '512,512' })
    const two = await bb(['render', DETAIL.id, '--param', 'frames=3,fps=6'], { renderer })
    expect(two.err).toBe('')
    expect(two.code).toBe(0)
    expect(asked.at(-1)!.params).toEqual({ frames: 3, fps: 6 })
    const n = asked.length
    const bad = await bb(['render', DETAIL.id, '--param', 'a=1', '--param', 'b'], { renderer })
    expect(bad.code).toBe(1)
    expect(bad.err).toContain('参数要写成 名=值：b')
    expect(asked).toHaveLength(n)
  })

  it('--param help: repeatable, several at once with commas, commas allowed in a value; other list options as before', async () => {
    const r = await bb(['render', '--help'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('frames=24（可重复；一次给几项用逗号隔开，值里可以有逗号）')
    const add = await bb(['add', '--help'])
    expect(add.out).toContain('size=1024x1536（可重复；一次给几项用逗号隔开，值里可以有逗号）')
    expect(add.out).toContain('标签，可重复或用逗号分隔（可重复或用逗号分隔）')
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
    expect(seq.json).toMatchObject({ frames: 3, fps: 6, paths: expected, framesJson: path.join(seq.cwd, 'anim', 'x.frames.json'), summary: null })
    for (const p of expected) expect(fs.readFileSync(p)).toEqual(ONE_PX)
  })

  it('a render that throws: 错误：<code>: <the plugin’s message>, exit 1, no file', async () => {
    const r = await bb(['render', DETAIL.id], { renderer: async () => outcomeResult({ ok: false, code: 'render_failed', message: 'looks/project.lookdev.json：shading.default.entry 找不到函数 projectShade', plugin: 'bowerbird.model' }) })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：render_failed: looks/project.lookdev.json：shading.default.entry 找不到函数 projectShade')
    expect(fs.readdirSync(r.cwd)).toEqual([])
  })

  it('a format without render is unsupported, saying which plugin', async () => {
    const r = await bb(['render', DETAIL.id], { renderer: async () => outcomeResult({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model' }) })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：unsupported: 插件 bowerbird.model 不支持出图（格式 model）')
    expect(() => outcomeResult({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model', failed: [{ id: 'bowerbird.model', reason: '404' }] }))
      .toThrow('插件 bowerbird.model 的网页部分没有加载，出不了图：404')
  })

  it('MCP: bb_render is one of the nineteen tools and answers with the picture', async () => {
    expect(TOOL_NAMES).toHaveLength(19)
    expect(TOOL_NAMES).toContain('bb_render')
    const mcp = createMcpServer({ baseUrl: 'http://127.0.0.1:9', fetch: fakeFetch(), renderer: async () => ONE_PX, cwd: os.tmpdir() })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    const tools = await client.listTools()
    const tool = tools.tools.find(t => t.name === 'bb_render')!
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(['ref', 'size', 'out', 'params'])
    const res = await client.callTool({ name: 'bb_render', arguments: { ref: DETAIL.id, size: '2x1', params: { view: 'front' } } }) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
    expect(res.isError).toBeFalsy()
    expect(res.content[0]).toMatchObject({ type: 'text', text: '已出图 2×1：chest.glb' })
    expect(res.content[1]).toEqual({ type: 'image', data: ONE_PX.toString('base64'), mimeType: 'image/png' })
    await client.close()
  })
})

/* ───────────── the render capability over a stream ───────────── */

/** A stream renderer that plays back what the render page would: a plan, the frames in order, the plugin's summary. */
function streamer(o: { frames?: number; fps?: number | null; summary?: StreamResult['summary']; info?: (i: number) => Partial<StreamFrameInfo>; afterFrame?: (i: number) => void } = {}) {
  const asked: RenderRequest[] = []
  const drawn: number[] = []
  const renderer: Renderer = Object.assign(async (): Promise<Uint8Array> => { throw new Error('the stream is used') }, {
    renderStream: async (req: RenderRequest, sink: StreamSink): Promise<StreamResult> => {
      asked.push(req)
      const n = o.frames ?? 1
      await sink.plan({ frames: n, width: 2, height: 1, fps: o.fps === undefined ? (n > 1 ? 12 : null) : o.fps })
      for (let i = 0; i < n; i++) {
        drawn.push(i)
        await sink.frame(ONE_PX, { index: i, time: i / 12, ...o.info?.(i) })
        o.afterFrame?.(i)
      }
      return { summary: o.summary ?? null }
    }
  })
  return { renderer, asked, drawn }
}
const SUMMARY = { lines: ['场景 shore：3 帧，镜头 开场'], data: { shots: ['开场'] }, warnings: ['镜头 far 没有用上'] }

describe('render: a stream', () => {
  it('a single picture is a one-frame stream: the same file name, the summary and its reminders before the path; no --size: sizeGiven false at 1024', async () => {
    const s = streamer({ summary: { lines: ['模型 chest：1 帧'], data: {}, warnings: ['没有灯光，用了默认灯'] } })
    const r = await bb(['render', DETAIL.id, '--param', 'view=front'], { renderer: s.renderer })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const file = path.join(r.cwd, 'chest-front.png')
    expect(r.out).toBe(`模型 chest：1 帧\n提醒：没有灯光，用了默认灯\n${file}`)
    expect(fs.readFileSync(file)).toEqual(ONE_PX)
    expect(fs.readdirSync(r.cwd)).toEqual(['chest-front.png'])
    expect(s.asked[0]).toMatchObject({ width: 1024, height: 1024, sizeGiven: false, params: { view: 'front' } })

    const sized = streamer()
    expect((await bb(['render', DETAIL.id, '--size', '320x200'], { renderer: sized.renderer })).code).toBe(0)
    expect(sized.asked[0]).toMatchObject({ width: 320, height: 200, sizeGiven: true })
  })

  it('--out of a single picture writes exactly there; --json keeps the single-picture keys', async () => {
    const r = await bb(['render', DETAIL.id, '--out', 'shots/a.png', '--json'], { renderer: streamer().renderer })
    expect(r.code).toBe(0)
    const file = path.join(r.cwd, 'shots', 'a.png')
    expect(fs.readFileSync(file)).toEqual(ONE_PX)
    expect(fs.readdirSync(path.join(r.cwd, 'shots'))).toEqual(['a.png'])
    expect(r.json).toEqual({ id: DETAIL.id, name: 'chest.glb', width: 2, height: 1, frames: 1, fps: null, bytes: ONE_PX.length, params: {}, path: file, summary: null })
  })

  it('a sequence: each frame is written as it arrives, numbered by the total count, then <name>.frames.json; the text names the folder, not every file', async () => {
    let r: Awaited<ReturnType<typeof bb>> | undefined
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-render-'))
    const onDisk: boolean[] = []
    const s = streamer({
      frames: 3, summary: SUMMARY,
      info: i => (i < 2 ? { shot: '开场', camera: 'wide' } : { shot: '跟拍' }),
      afterFrame: i => { onDisk.push(fs.existsSync(path.join(cwd, 'anim', `x-00${i}.png`))) }
    })
    r = await bb(['render', DETAIL.id, '--param', 'range=all', '--out', 'anim/x.png'], { renderer: s.renderer, cwd })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(onDisk).toEqual([true, true, true])
    const dir = path.join(cwd, 'anim')
    expect(fs.readdirSync(dir).sort()).toEqual(['x-000.png', 'x-001.png', 'x-002.png', 'x.frames.json'])
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'x.frames.json'), 'utf8'))).toEqual({
      asset: 'chest.glb', width: 2, height: 1, fps: 12,
      frames: [
        { file: 'x-000.png', index: 0, time: 0, shot: '开场', camera: 'wide' },
        { file: 'x-001.png', index: 1, time: 1 / 12, shot: '开场', camera: 'wide' },
        { file: 'x-002.png', index: 2, time: 2 / 12, shot: '跟拍' }
      ],
      summary: SUMMARY
    })
    expect(r.out).toBe(['场景 shore：3 帧，镜头 开场', '提醒：镜头 far 没有用上', `3 帧写到 ${dir}（x-000.png … x-002.png），帧清单：${path.join(dir, 'x.frames.json')}`].join('\n'))

    const j = await bb(['render', DETAIL.id, '--param', 'range=all', '--json'], { renderer: streamer({ frames: 3, summary: SUMMARY }).renderer })
    const paths = [0, 1, 2].map(i => path.join(j.cwd, `chest-render-00${i}.png`))
    expect(j.json).toEqual({
      id: DETAIL.id, name: 'chest.glb', width: 2, height: 1, frames: 3, fps: 12, bytes: 3 * ONE_PX.length, params: { range: 'all' },
      paths, framesJson: path.join(j.cwd, 'chest-render.frames.json'), summary: SUMMARY
    })
  })

  it('frames is an integer 1..10000, checked before anything is drawn; fps and time are the plugin’s to check', async () => {
    for (const bad of ['0', '10001', '1.5', 'many']) {
      const s = streamer()
      const r = await bb(['render', DETAIL.id, '--param', `frames=${bad}`], { renderer: s.renderer })
      expect(r.code).toBe(1)
      expect(r.err).toBe('错误：render_failed: 参数 frames 只能是 1..10000 的整数')
      expect(s.asked).toEqual([])
    }
    const s = streamer({ frames: 2 })
    const r = await bb(['render', DETAIL.id, '--param', 'frames=2', '--param', 'fps=-1', '--param', 'time=soon'], { renderer: s.renderer })
    expect(r.code).toBe(0)
    expect(s.asked[0]!.params).toEqual({ frames: 2, fps: -1, time: 'soon' })
  })

  it('a plan of more than 10000 frames stops at the plan: nothing drawn, nothing written', async () => {
    const s = streamer({ frames: 10001 })
    const r = await bb(['render', DETAIL.id, '--param', 'range=all'], { renderer: s.renderer })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：render_failed: 一次最多 10000 帧，这次要 10001 帧')
    expect(s.drawn).toEqual([])
    expect(fs.readdirSync(r.cwd)).toEqual([])
  })

  it('frames that do not match the plan are refused: not a PNG, another size, fewer than planned', async () => {
    const wrong = (frame: (sink: StreamSink) => Promise<void>): Renderer => Object.assign(async (): Promise<Uint8Array> => ONE_PX, {
      renderStream: async (_req: RenderRequest, sink: StreamSink): Promise<StreamResult> => { await frame(sink); return { summary: null } }
    })
    const notPng = await bb(['render', DETAIL.id], { renderer: wrong(async sink => { await sink.plan({ frames: 1, width: 2, height: 1, fps: null }); await sink.frame(new Uint8Array([1, 2, 3]), { index: 0, time: 0 }) }) })
    expect(notPng.err).toBe('错误：render_failed: 插件 bowerbird.model 给出的不是 PNG')
    const size = await bb(['render', DETAIL.id], { renderer: wrong(async sink => { await sink.plan({ frames: 1, width: 4, height: 4, fps: null }); await sink.frame(ONE_PX, { index: 0, time: 0 }) }) })
    expect(size.err).toBe('错误：render_failed: 插件 bowerbird.model 交回的第 1 帧是 2×1，出图计划是 4×4')
    const fewer = await bb(['render', DETAIL.id, '--param', 'range=all'], { renderer: wrong(async sink => { await sink.plan({ frames: 3, width: 2, height: 1, fps: 12 }); await sink.frame(ONE_PX, { index: 0, time: 0 }) }) })
    expect(fewer.err).toBe('错误：render_failed: 插件 bowerbird.model 只交回了 1 帧，出图计划是 3 帧')
    const none = await bb(['render', DETAIL.id], { renderer: wrong(async () => {}) })
    expect(none.err).toBe('错误：render_failed: 插件 bowerbird.model 没有给出图片')
  })
})

describe('render: MCP over a stream', () => {
  const mcpCall = async (renderer: Renderer, args: Record<string, unknown>, cwd = os.tmpdir()) => {
    const mcp = createMcpServer({ baseUrl: 'http://127.0.0.1:9', fetch: fakeFetch(), renderer, cwd })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    const res = await client.callTool({ name: 'bb_render', arguments: { ref: DETAIL.id, ...args } }) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
    await client.close()
    return res
  }

  it('up to 24 frames without out come back as pictures, with the summary', async () => {
    const res = await mcpCall(streamer({ frames: 3, summary: SUMMARY }).renderer, { params: { range: 'all' } })
    expect(res.isError).toBeFalsy()
    expect(res.content[0]).toEqual({ type: 'text', text: '已出图 3 帧（2×1，12 fps）：chest.glb\n场景 shore：3 帧，镜头 开场\n提醒：镜头 far 没有用上' })
    expect(res.content.slice(1)).toEqual([0, 1, 2].map(() => ({ type: 'image', data: ONE_PX.toString('base64'), mimeType: 'image/png' })))
    const one = await mcpCall(streamer().renderer, {})
    expect(one.content).toEqual([{ type: 'text', text: '已出图 2×1：chest.glb' }, { type: 'image', data: ONE_PX.toString('base64'), mimeType: 'image/png' }])
  })

  it('more than 24 frames without out: refused as soon as it is known, before a frame is drawn', async () => {
    const asked = streamer({ frames: 25 })
    const byParam = await mcpCall(asked.renderer, { params: { frames: 25 } })
    expect(byParam.isError).toBe(true)
    expect(byParam.content).toEqual([{ type: 'text', text: '错误：validation_failed: 超过 24 帧要给 out（输出目录）' }])
    expect(asked.asked).toEqual([])
    const planned = streamer({ frames: 30 })
    const byPlan = await mcpCall(planned.renderer, { params: { range: 'all' } })
    expect(byPlan.content).toEqual([{ type: 'text', text: '错误：validation_failed: 超过 24 帧要给 out（输出目录）' }])
    expect(planned.drawn).toEqual([])
  })

  it('with out (a path on this computer) the frames are written and the answer is the paths and the summary, no pictures', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-render-mcp-'))
    const res = await mcpCall(streamer({ frames: 30, summary: SUMMARY }).renderer, { params: { range: 'all' }, out: 'clips/route.png' }, cwd)
    expect(res.isError).toBeFalsy()
    expect(res.content.every(c => c.type === 'text')).toBe(true)
    const dir = path.join(cwd, 'clips')
    expect(res.content[0]!.text).toBe(['场景 shore：3 帧，镜头 开场', '提醒：镜头 far 没有用上', `30 帧写到 ${dir}（route-000.png … route-029.png），帧清单：${path.join(dir, 'route.frames.json')}`].join('\n'))
    expect(fs.readdirSync(dir)).toHaveLength(31)
    // a folder (one that exists, or a path ending in /) takes the default names
    const folder = await mcpCall(streamer().renderer, { params: { view: 'front' }, out: `${dir}/` })
    expect(folder.content).toEqual([{ type: 'text', text: path.join(dir, 'chest-front.png') }])
    const existing = await mcpCall(streamer({ frames: 2 }).renderer, { params: { frames: 2 }, out: dir })
    expect(existing.content[0]!.text).toContain(path.join(dir, 'chest-render.frames.json'))
    expect(fs.existsSync(path.join(dir, 'chest-render-001.png'))).toBe(true)
  })
})

/* ───────────── driving the browser (a fake one through the launch seam) ───────────── */

const HTML = (async () => new Response('<!doctype html><script type="module" src="/assets/i.js"></script>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
const FOUND = () => ({ executablePath: '/x/chrome', source: 'env' as const, name: 'chrome' })
type Send = (msg: unknown) => Promise<unknown>

/** A browser whose render page runs `script`: it gets the frame channel the controller exposed and answers the outcome. */
function fakeBrowser(script: (send: Send) => Promise<unknown>, o: { webgl?: boolean[] } = {}) {
  const state = { launches: [] as Array<{ exe: string; args: string[] }>, pages: 0, closed: 0, urls: [] as string[], viewport: null as unknown, bindings: [] as string[], contexts: [] as Array<Record<string, unknown>>, evaluated: [] as string[] }
  const launch = async (exe: string, args: string[]): Promise<Browser> => {
    const webgl = o.webgl?.[state.launches.length] ?? true
    state.launches.push({ exe, args })
    let binding: ((src: unknown, msg: unknown) => Promise<unknown>) | null = null
    let outcome: Promise<unknown> | null = null
    const page = {
      on: () => page,
      exposeBinding: async (name: string, fn: (src: unknown, msg: unknown) => Promise<unknown>) => { state.bindings.push(name); binding = fn },
      goto: async (url: string) => { state.urls.push(url); outcome = script(msg => binding!({}, msg)); outcome.catch(() => {}) },
      // no waitForFunction: under the page's own policy it fails on its second poll (ADR-127); a call to it is a test failure
      evaluate: async (expr: unknown) => { state.evaluated.push(String(expr)); return String(expr).includes('webgl') ? webgl : outcome },
      close: async () => {}
    }
    return {
      newPage: async () => page,
      newContext: async (opts: { viewport: unknown }) => { state.contexts.push(opts as Record<string, unknown>); state.viewport = opts.viewport; return { newPage: async () => { state.pages++; return page } } },
      close: async () => { state.closed++ }
    } as unknown as Browser
  }
  return { launch, state }
}
const REQ: RenderRequest = { baseUrl: 'http://127.0.0.1:9', library: 'lib', id: 'a', width: 1024, height: 1024, params: { range: 'all' }, sizeGiven: false }
const B64 = ONE_PX.toString('base64')
const plays = (n: number, o: { fps?: number | null; summary?: unknown } = {}) => async (send: Send) => {
  await send({ kind: 'plan', frames: n, width: 2, height: 1, fps: o.fps === undefined ? 12 : o.fps })
  for (let i = 0; i < n; i++) await send({ kind: 'frame', index: i, png: B64, info: { time: i / 12, shot: '开场' } })
  await send({ kind: 'done', summary: o.summary ?? SUMMARY })
  return { ok: true, streamed: true }
}
const recorder = (log: unknown[] = [], delay = 0): StreamSink => ({
  plan: async p => { log.push(['plan', p]) },
  frame: async (png, info) => { if (delay) await new Promise(r => setTimeout(r, delay)); log.push(['frame', Buffer.from(png).equals(ONE_PX), info]) }
})

describe('render: the stream in one browser page', () => {
  it('one browser, one page for a three-frame stream; the frames reach the sink in order and the summary comes back', async () => {
    const fb = fakeBrowser(plays(3))
    const renderer = createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch })
    const log: unknown[] = []
    const res = await renderer.renderStream!(REQ, recorder(log))
    expect(fb.state.launches).toHaveLength(1)
    expect(fb.state.launches[0]!.exe).toBe('/x/chrome')
    expect(fb.state.pages).toBe(1)
    expect(fb.state.bindings).toEqual(['__bowerbirdFrame'])
    expect(fb.state.closed).toBe(1)
    // the viewport is the requested (or default) size; the frames' own size comes from the plan
    expect(fb.state.viewport).toEqual({ width: 1024, height: 1024 })
    expect(new URL(fb.state.urls[0]!).searchParams.get('sized')).toBe('0')
    expect(log).toEqual([
      ['plan', { frames: 3, width: 2, height: 1, fps: 12 }],
      ...[0, 1, 2].map(i => ['frame', true, { index: i, time: i / 12, shot: '开场' }])
    ])
    expect(res).toEqual({ summary: SUMMARY })
  })

  it('the page keeps its content security policy (ADR-127): no bypassCSP, and the outcome is waited for in one evaluation', async () => {
    const fb = fakeBrowser(plays(1))
    await createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch }).renderStream!(REQ, recorder())
    expect(fb.state.contexts).toHaveLength(1)
    expect(Object.keys(fb.state.contexts[0]!)).not.toContain('bypassCSP')
    const onPage = fb.state.evaluated.filter(text => !text.includes('webgl'))
    expect(fb.state.evaluated.length - onPage.length).toBe(1)
    expect(onPage).toHaveLength(1)
    expect(onPage[0]).toContain('__bowerbirdRender')
  })

  it('the page waits for each frame to be stored; storing time does not count against the page', async () => {
    const order: string[] = []
    const fb = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 2, width: 2, height: 1, fps: 12 })
      for (let i = 0; i < 2; i++) { await send({ kind: 'frame', index: i, png: B64, info: { time: i / 12 } }); order.push(`page: ${i} stored`) }
      await send({ kind: 'done', summary: null })
      return { ok: true, streamed: true }
    })
    const renderer = createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch, timeoutMs: 200 })
    const sink: StreamSink = { plan: async () => {}, frame: async (_png, info) => { await new Promise(r => setTimeout(r, 300)); order.push(`sink: ${info.index}`) } }
    expect(await renderer.renderStream!(REQ, sink)).toEqual({ summary: null })
    expect(order).toEqual(['sink: 0', 'page: 0 stored', 'sink: 1', 'page: 1 stored'])
  })

  it('times out: T until the plan (today’s words), then T between frames, naming the frame waited for', async () => {
    const never = () => new Promise<never>(() => {})
    const before = fakeBrowser(never)
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: before.launch, timeoutMs: 200 }).renderStream!(REQ, recorder()))
      .rejects.toThrow('出图页没有交回图片：超时（0.2 秒）')
    expect(before.state.closed).toBe(1)

    const log: unknown[] = []
    const stalls = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 3, width: 2, height: 1, fps: 12 })
      for (let i = 0; i < 2; i++) await send({ kind: 'frame', index: i, png: B64, info: { time: i / 12 } })
      return never()
    })
    // BOWERBIRD_RENDER_TIMEOUT is in seconds
    const err = await createBrowserRenderer({ env: { BOWERBIRD_RENDER_TIMEOUT: '0.2' }, fetch: HTML, find: FOUND, launch: stalls.launch }).renderStream!(REQ, recorder(log)).catch(e => e)
    expect(err).toMatchObject({ code: 'render_failed', message: '出图页没有交回第 3 帧：超时（0.2 秒）' })
    expect(log).toHaveLength(3)
    expect(stalls.state.closed).toBe(1)

    const noDone = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 1, width: 2, height: 1, fps: null })
      await send({ kind: 'frame', index: 0, png: B64, info: { time: 0 } })
      return never()
    })
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: noDone.launch, timeoutMs: 200 }).renderStream!(REQ, recorder()))
      .rejects.toThrow('出图页交回 1 帧后没有收尾：超时（0.2 秒）')
  })

  it('when the sink refuses (a plan of too many frames, a full disk) the page stops at once with that error', async () => {
    let pageSaw: unknown = null
    const fb = fakeBrowser(async send => {
      try { await send({ kind: 'plan', frames: 10001, width: 2, height: 1, fps: 12 }) } catch (e) { pageSaw = e; throw e }
      return { ok: true, streamed: true }
    })
    const refuse: StreamSink = { plan: async p => { throw new Error(`一次最多 10000 帧，这次要 ${p.frames} 帧`) }, frame: async () => {} }
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch }).renderStream!(REQ, refuse)).rejects.toThrow('一次最多 10000 帧，这次要 10001 帧')
    expect(pageSaw).not.toBeNull()
    expect(fb.state.closed).toBe(1)
  })

  it('the page’s own error is said as before; a stream that ends short of its plan is refused', async () => {
    const failed = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 3, width: 2, height: 1, fps: 12 })
      return { ok: false, code: 'render_failed', message: 'stage/route.scene.json：members[2].asset 找不到', plugin: 'bowerbird.model' }
    })
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: failed.launch }).renderStream!(REQ, recorder()))
      .rejects.toMatchObject({ code: 'render_failed', message: 'stage/route.scene.json：members[2].asset 找不到' })
    const short = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 3, width: 2, height: 1, fps: 12 })
      await send({ kind: 'frame', index: 0, png: B64, info: { time: 0 } })
      await send({ kind: 'done', summary: null })
      return { ok: true, streamed: true }
    })
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: short.launch }).renderStream!(REQ, recorder()))
      .rejects.toThrow('出图页只交回了 1 帧，出图计划是 3 帧')
    const skipped = fakeBrowser(async send => {
      await send({ kind: 'plan', frames: 3, width: 2, height: 1, fps: 12 })
      await send({ kind: 'frame', index: 1, png: B64, info: { time: 0 } })
      return { ok: true, streamed: true }
    })
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: skipped.launch }).renderStream!(REQ, recorder()))
      .rejects.toThrow('出图页交回的帧序号不对：该是第 1 帧，来的是第 2 帧')
  })

  it('a page from before the stream answers its pictures at once: they still reach the sink as a plan and frames', async () => {
    const fb = fakeBrowser(async () => ({ ok: true, pngs: [B64, B64], type: 'image/png', bytes: 2 * ONE_PX.length }))
    const log: unknown[] = []
    await createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch }).renderStream!({ ...REQ, params: { frames: 2, fps: 6, time: 1 } }, recorder(log))
    expect(log).toEqual([['plan', { frames: 2, width: 2, height: 1, fps: 6 }], ['frame', true, { index: 0, time: 1 }], ['frame', true, { index: 1, time: 1 + 1 / 6 }]])
  })

  it('no WebGL from the GPU: the browser is started again with software GL; the single-picture call uses the same stream', async () => {
    const fb = fakeBrowser(plays(1, { fps: null, summary: null }), { webgl: [false, true] })
    const renderer = createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch })
    expect(Buffer.from(await renderer({ ...REQ, params: {} })).equals(ONE_PX)).toBe(true)
    expect(fb.state.launches).toHaveLength(2)
    expect(fb.state.launches[0]!.args).not.toContain('--use-angle=swiftshader')
    expect(fb.state.launches[1]!.args).toEqual(expect.arrayContaining(['--hide-scrollbars', '--use-angle=swiftshader']))
    expect(fb.state.closed).toBe(2)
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

  it('the render page address carries the request, and whether the size was given', () => {
    const u = new URL(renderPageUrl({ baseUrl: 'http://127.0.0.1:7420/', library: 'lib 1', id: 'a', width: 64, height: 32, params: { view: 'front' } }))
    expect(u.pathname).toBe('/render')
    expect(Object.fromEntries(u.searchParams)).toEqual({ library: 'lib 1', id: 'a', width: '64', height: '32', sized: '1', params: '{"view":"front"}' })
    const d = new URL(renderPageUrl({ baseUrl: 'http://127.0.0.1:7420', library: 'lib', id: 'a', width: 1024, height: 1024, params: {}, sizeGiven: false }))
    expect(d.searchParams.get('sized')).toBe('0')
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

  const cli = (args: string[]) => bb(args, { env: { BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_URL: server.url, ...(process.env.BOWERBIRD_BROWSER ? { BOWERBIRD_BROWSER: process.env.BOWERBIRD_BROWSER } : {}) }, fetch: globalThis.fetch.bind(globalThis), cwd: tmp })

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

/* ───────────── bb build / bb_build (ADR-123) ───────────── */

const STOOL = '0192f3a4-7c1e-7b52-9d06-4e8a51c0d301'
const CHAIR = '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3c1'
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])
const BUILD_SUMMARY = { lines: ['模型 stool：3 个部件'], data: { parts: 3 }, warnings: ['材质 wood 只给了名字'] }

interface FakeAsset { id: string; path: string; hash: string; format?: string; plugin?: string | null; outgoing: Array<{ type: string; to: string; role?: string }>; provenance?: unknown }
const SOURCE: FakeAsset = { id: STOOL, path: 'props/stool.model.ts', hash: 'sha256:src', format: 'model-source', plugin: 'bowerbird.modeling', outgoing: [{ type: 'belongs', to: CHAIR }] }
const sha = (b: Uint8Array) => `sha256:${createHash('sha256').update(b).digest('hex')}`

/** The HTTP API over assets in memory, as far as `bb build` uses it; every request is recorded with its actor. */
function buildApi(list: FakeAsset[]) {
  const all = new Map(list.map(a => [a.id, structuredClone(a)]))
  const calls: Array<{ call: string; body?: unknown; actor: string | null }> = []
  let n = 0
  const dir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const detail = (a: FakeAsset) => ({
    id: a.id, name: nameOf(a.path), path: a.path, format: a.format ?? 'model', plugin: a.plugin === undefined ? 'bowerbird.model' : a.plugin, hash: a.hash,
    provenance: a.provenance ?? null, versions: [], relations: { outgoing: a.outgoing.map(r => ({ ...r, from: a.id })), incoming: [] }
  })
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  const bytes = async (form: FormData) => new Uint8Array(await (form.get('file') as Blob).arrayBuffer())
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const p = url.pathname.replace(/^\/api\/v1\/libraries\/lib/, '')
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ call: `${init.method ?? 'GET'} ${p}`, ...(body ? { body } : {}), actor: new Headers(init.headers).get('x-bowerbird-actor') })
    if (url.pathname === '/api/v1/libraries') return json({ libraries: [{ id: 'lib', name: '星落', root: '/nowhere', state: 'ready', isLocal: false }], defaultId: 'lib' })
    if (p === '') return json({ id: 'lib', name: '星落', root: '/nowhere', isLocal: false })
    if (p === '/rescan') return json({ started: true }, 202)
    if (p === '/search') return json({ items: [...all.values()].filter(a => dir(a.path) === body.filter.folder).map(a => ({ id: a.id, path: a.path, name: nameOf(a.path) })), total: 0, cursor: null })
    if (p === '/assets/apply') {
      const it = body.items[0]
      const a = all.get(it.id)!
      a.outgoing = [...a.outgoing.filter(r => !(it.relations.remove ?? []).some((x: { type: string; to: string }) => x.type === r.type && x.to === r.to)), ...(it.relations.add ?? [])]
      return json({ results: [{ index: 0, id: a.id, path: a.path, changed: true, changes: [] }], dryRun: false, newTags: [] })
    }
    if (p === '/assets' && init.method === 'POST') {
      const form = init.body as FormData
      const meta = JSON.parse(String(form.get('meta')))
      const a: FakeAsset = { id: `0192f3a4-7c1e-7b52-9d06-00000000f00${++n}`, path: meta.folder ? `${meta.folder}/${meta.name}` : meta.name, hash: sha(await bytes(form)), outgoing: meta.relations, provenance: meta.provenance }
      all.set(a.id, a)
      return json({ asset: detail(a), skipped: false, newTags: [] })
    }
    const m = /^\/assets\/([^/]+)(\/.*)?$/.exec(p)
    const a = m ? all.get(decodeURIComponent(m[1]!)) : undefined
    if (a && m![2] === '/content') { a.hash = sha(await bytes(init.body as FormData)); return json(detail(a)) }
    if (a && (m![2] === '/relations/acknowledge' || !m![2])) return json(detail(a))
    return json({ error: { code: 'not_found', message: '找不到' } }, 404)
  }) as typeof fetch
  const at = (p: string) => [...all.values()].find(a => a.path === p)
  return { fetch, all, calls, at }
}

/** A renderer that builds: hands back `files` and the summary, recording each request and the API calls made before it. */
function builds(files: BuiltFiles['files'], o: { summary?: BuiltFiles['summary']; api?: { calls: Array<{ call: string }> } } = {}) {
  const asked: BuildRequest[] = []
  const callsBefore: string[][] = []
  const renderer: Renderer = Object.assign(async (): Promise<Uint8Array> => { throw new Error('nothing is drawn') }, {
    build: async (req: BuildRequest): Promise<BuiltFiles> => {
      asked.push(req)
      callsBefore.push((o.api?.calls ?? []).map(c => c.call))
      return { files, summary: o.summary === undefined ? BUILD_SUMMARY : o.summary }
    }
  })
  return { renderer, asked, callsBefore }
}

const glbFile = (data: Uint8Array = GLB) => ({ name: 'stool.glb', role: 'model-source', data })

describe('build: the capability', () => {
  it('scans the source’s folder, builds with the params and the actor, registers the product next to the source; the summary first, then the file', async () => {
    const api = buildApi([SOURCE])
    const b = builds([glbFile()], { api })
    const r = await bb(['build', 'props/stool.model.ts', '--param', 'p.legs=4', '--params', '{"p.width":0.4}'], {
      renderer: b.renderer, fetch: api.fetch, env: { BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_URL: 'http://127.0.0.1:9', BOWERBIRD_ACTOR: 'agent:builder' }
    })
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toBe('模型 stool：3 个部件\n提醒：材质 wood 只给了名字\n已登记 props/stool.glb')
    expect(b.asked).toEqual([{ baseUrl: 'http://127.0.0.1:9', library: 'lib', id: STOOL, params: { 'p.width': 0.4, 'p.legs': 4 }, actorHeader: 'agent:builder' }])
    // the scan of the source's path comes before the build
    expect(api.calls.find(c => c.call === 'POST /rescan')).toMatchObject({ body: { path: 'props/stool.model.ts' } })
    expect(b.callsBefore[0]).toContain('POST /rescan')
    const product = api.at('props/stool.glb')!
    expect(product.outgoing).toEqual([{ type: 'source', to: STOOL, role: 'model-source' }, { type: 'belongs', to: CHAIR }])
    expect(product.provenance).toEqual({ method: 'bowerbird.modeling/build' })
    expect(product.hash).toBe(sha(GLB))
    // every write is the command's actor
    expect(api.calls.filter(c => c.call.startsWith('POST')).every(c => c.actor === 'agent:builder')).toBe(true)
  })

  it('one line per file: 已登记, 已替换, 没变, 没写 …：同名的文件不是这份源生成的; a refusal fails the command; --json gives id, name, params, summary, products', async () => {
    const parts = new TextEncoder().encode('{"parts":3}')
    const lib = () => buildApi([
      SOURCE,
      { id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a1', path: 'props/stool.glb', hash: sha(GLB), outgoing: [{ type: 'source', to: STOOL }, { type: 'belongs', to: CHAIR }] },
      { id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a2', path: 'props/stool.parts.json', hash: 'sha256:old', outgoing: [{ type: 'source', to: STOOL }, { type: 'belongs', to: CHAIR }] },
      { id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a3', path: 'props/stool.png', hash: 'sha256:png', outgoing: [] }
    ])
    const files = [glbFile(), { name: 'stool.parts.json', data: parts }, { name: 'stool.png', data: ONE_PX }, { name: 'stool.lod1.glb', role: 'model-source', data: GLB }]
    const api = lib()
    const r = await bb(['build', STOOL], { renderer: builds(files).renderer, fetch: api.fetch })
    expect(r.code).toBe(1)
    expect(r.out).toBe([
      '模型 stool：3 个部件', '提醒：材质 wood 只给了名字',
      '没变 props/stool.glb', '已替换 props/stool.parts.json', '没写 props/stool.png：同名的文件不是这份源生成的', '已登记 props/stool.lod1.glb'
    ].join('\n'))
    expect(api.at('props/stool.png')!.hash).toBe('sha256:png')

    const j = await bb(['build', STOOL, '--param', 'p.legs=3', '--json'], { renderer: builds(files).renderer, fetch: lib().fetch })
    expect(j.code).toBe(1)
    expect(j.json).toEqual({
      id: STOOL, name: 'stool.model.ts', params: { 'p.legs': 3 }, summary: BUILD_SUMMARY,
      products: [
        { name: 'stool.glb', path: 'props/stool.glb', id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a1', outcome: 'unchanged' },
        { name: 'stool.parts.json', path: 'props/stool.parts.json', id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a2', outcome: 'replaced' },
        { name: 'stool.png', path: 'props/stool.png', outcome: 'refused', reason: 'not-a-product' },
        { name: 'stool.lod1.glb', path: 'props/stool.lod1.glb', id: expect.any(String), outcome: 'registered' }
      ]
    })
    // without a summary only the file lines
    const quiet = await bb(['build', STOOL], { renderer: builds([glbFile()], { summary: null }).renderer, fetch: lib().fetch })
    expect(quiet.code).toBe(0)
    expect(quiet.out).toBe('没变 props/stool.glb')
  })

  it('no browser to build with: unavailable, nothing scanned; none on this computer: the sentence of render', async () => {
    const api = buildApi([SOURCE])
    const r = await bb(['build', STOOL], { renderer: async () => ONE_PX, fetch: api.fetch })
    expect(r.code).toBe(1)
    expect(r.err).toBe('错误：unavailable: 这里不能生成成品：没有接上这台电脑的浏览器')
    expect(api.calls.map(c => c.call)).not.toContain('POST /rescan')

    const html = (async () => new Response('<!doctype html><script type="module" src="/assets/i.js"></script>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    const none = createBrowserRenderer({ env: {}, fetch: html, find: () => findBrowser({ env: {}, platform: 'linux', homedir: '/home/u', isFile: () => false, list: () => [] }) })
    const n = await bb(['build', STOOL], { renderer: none, fetch: buildApi([SOURCE]).fetch })
    expect(n.code).toBe(1)
    expect(n.err).toBe('错误：unavailable: 这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定')
  })

  it('a file no plugin has recognised (the command opened the library itself): unsupported, as render says it; the plugin’s own sentence as build_failed', async () => {
    const page = (outcome: unknown) => createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fakeBrowser(async () => outcome).launch })
    const unknown = await bb(['build', STOOL], { renderer: page({ ok: false, code: 'unsupported', message: '', format: 'unknown' }), fetch: buildApi([SOURCE]).fetch })
    expect(unknown.err).toBe('错误：unsupported: 没有插件能给这种格式生成成品（格式 unknown）')
    const thrown = await bb(['build', STOOL], { renderer: page({ ok: false, code: 'build_failed', message: 'props/stool.model.ts:12:5 没有叫 top 的面', plugin: 'bowerbird.modeling' }), fetch: buildApi([SOURCE]).fetch })
    expect(thrown.code).toBe(1)
    expect(thrown.err).toBe('错误：build_failed: props/stool.model.ts:12:5 没有叫 top 的面')
  })

  it('MCP: bb_build takes ref and params, answers the same text, and is an error when a file was refused', async () => {
    expect(TOOL_NAMES).toContain('bb_build')
    const call = async (api: ReturnType<typeof buildApi>, files: BuiltFiles['files'], args: Record<string, unknown>) => {
      const b = builds(files)
      const mcp = createMcpServer({ baseUrl: 'http://127.0.0.1:9', fetch: api.fetch, renderer: b.renderer, cwd: os.tmpdir(), actor: 'modeler' })
      const client = new Client({ name: 'test', version: '1' })
      const [x, y] = InMemoryTransport.createLinkedPair()
      await Promise.all([mcp.connect(x), client.connect(y)])
      const tool = (await client.listTools()).tools.find(t => t.name === 'bb_build')!
      const res = await client.callTool({ name: 'bb_build', arguments: args }) as { isError?: boolean; content: Array<{ type: string; text?: string }> }
      await client.close()
      return { tool, res, asked: b.asked }
    }
    const ok = await call(buildApi([SOURCE]), [glbFile()], { ref: STOOL, params: { 'p.legs': 4 } })
    expect(Object.keys(ok.tool.inputSchema.properties ?? {})).toEqual(['ref', 'params'])
    expect(ok.tool.description).toContain('不删任何东西')
    expect(ok.res.isError).toBeFalsy()
    expect(ok.res.content).toEqual([{ type: 'text', text: '模型 stool：3 个部件\n提醒：材质 wood 只给了名字\n已登记 props/stool.glb' }])
    expect(ok.asked[0]).toMatchObject({ params: { 'p.legs': 4 }, actorHeader: 'agent:modeler' })
    const taken = buildApi([SOURCE, { id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d3a3', path: 'props/stool.glb', hash: 'sha256:x', outgoing: [] }])
    const refused = await call(taken, [glbFile()], { ref: STOOL })
    expect(refused.res.isError).toBe(true)
    expect(refused.res.content).toEqual([{ type: 'text', text: '模型 stool：3 个部件\n提醒：材质 wood 只给了名字\n没写 props/stool.glb：同名的文件不是这份源生成的' }])
  })
})

/* ───────────── build in one browser page (a fake one through the launch seam) ───────────── */

const BREQ: BuildRequest = { baseUrl: 'http://127.0.0.1:9', library: 'lib', id: 'a', params: { 'p.legs': 4 } }
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
/** The fake browser of the render tests, whose contexts also take routes. */
function withRoutes(fb: ReturnType<typeof fakeBrowser>) {
  const routes: Array<{ match: (u: URL) => boolean; handler: (route: unknown) => Promise<void> }> = []
  const launch = async (exe: string, args: string[]): Promise<Browser> => {
    const b = await fb.launch(exe, args) as unknown as { newContext: (o: unknown) => Promise<object> }
    const newContext = b.newContext.bind(b)
    b.newContext = async (o: unknown) => Object.assign(await newContext(o), { route: async (match: (u: URL) => boolean, handler: (route: unknown) => Promise<void>) => { routes.push({ match, handler }) } })
    return b as unknown as Browser
  }
  return { ...fb, launch, routes }
}

describe('build: the files in one browser page', () => {
  it('one browser, one page at mode=build: the files in order with their names, roles and bytes, then the summary', async () => {
    const fb = fakeBrowser(async send => {
      await send({ kind: 'file', index: 0, name: 'stool.glb', role: 'model-source', data: b64(GLB) })
      await send({ kind: 'file', index: 1, name: 'stool.parts.json', data: b64(new TextEncoder().encode('{}')) })
      await send({ kind: 'done', summary: SUMMARY })
      return { ok: true, streamed: true }
    })
    const res = await createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch }).build!(BREQ)
    expect(res).toEqual({ files: [{ name: 'stool.glb', role: 'model-source', data: GLB }, { name: 'stool.parts.json', data: new TextEncoder().encode('{}') }], summary: SUMMARY })
    expect(fb.state.launches).toHaveLength(1)
    expect(fb.state.pages).toBe(1)
    expect(fb.state.bindings).toEqual(['__bowerbirdFrame'])
    expect(fb.state.closed).toBe(1)
    expect(fb.state.viewport).toEqual({ width: 1024, height: 1024 })
    expect(fb.state.urls).toEqual([buildPageUrl(BREQ)])
    const u = new URL(fb.state.urls[0]!)
    expect(u.pathname).toBe('/render')
    expect(Object.fromEntries(u.searchParams)).toEqual({ library: 'lib', id: 'a', width: '1024', height: '1024', sized: '0', mode: 'build', params: '{"p.legs":4}' })
    expect(new URL(buildPageUrl({ ...BREQ, params: {} })).searchParams.has('params')).toBe(false)
  })

  it('the page reads the library as the one who asked: its API requests carry the actor of the command', async () => {
    const fb = withRoutes(fakeBrowser(async send => { await send({ kind: 'file', index: 0, name: 'stool.glb', data: b64(GLB) }); await send({ kind: 'done', summary: null }); return { ok: true, streamed: true } }))
    await createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fb.launch }).build!({ ...BREQ, actorHeader: 'agent:modeler' })
    expect(fb.routes).toHaveLength(1)
    const { match, handler } = fb.routes[0]!
    expect(match(new URL('http://127.0.0.1:9/api/v1/libraries/lib/assets/a'))).toBe(true)
    expect(match(new URL('http://127.0.0.1:9/assets/index.js'))).toBe(false)
    expect(match(new URL('http://elsewhere:9/api/v1/libraries'))).toBe(false)
    let sent: unknown = null
    await handler({ request: () => ({ headers: () => ({ accept: '*/*', 'x-bowerbird-actor': 'user:unnamed' }) }), continue: async (o: unknown) => { sent = o } })
    expect(sent).toEqual({ headers: { accept: '*/*', 'x-bowerbird-actor': 'agent:modeler' } })
    // without an actor the page is left as it is
    const plain = withRoutes(fakeBrowser(async send => { await send({ kind: 'file', index: 0, name: 'stool.glb', data: b64(GLB) }); await send({ kind: 'done', summary: null }); return { ok: true, streamed: true } }))
    await createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: plain.launch }).build!(BREQ)
    expect(plain.routes).toEqual([])
  })

  it('what the page answers instead of files: unsupported, the plugin’s sentence, a wrong name, nothing at all', async () => {
    const fails = (outcome: unknown) => createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fakeBrowser(async () => outcome).launch }).build!(BREQ)
    await expect(fails({ ok: false, code: 'unsupported', message: '', format: 'model', plugin: 'bowerbird.model' })).rejects.toMatchObject({ code: 'unsupported', message: '插件 bowerbird.model 不支持生成成品（格式 model）' })
    await expect(fails({ ok: false, code: 'unsupported', message: '', format: 'model-source', plugin: 'bowerbird.modeling', failed: [{ id: 'bowerbird.modeling', reason: '404' }] }))
      .rejects.toMatchObject({ code: 'unsupported', message: '插件 bowerbird.modeling 的网页部分没有加载，生成不了成品：404' })
    await expect(fails({ ok: false, code: 'build_failed', message: 'props/stool.model.ts:3:1 语法错误', plugin: 'bowerbird.modeling' })).rejects.toMatchObject({ code: 'build_failed', message: 'props/stool.model.ts:3:1 语法错误' })
    await expect(fails({ ok: false, code: 'build_failed', message: '', name: 'parts/leg.glb', plugin: 'bowerbird.modeling' }))
      .rejects.toMatchObject({ code: 'build_failed', message: '插件 bowerbird.modeling 给出的文件名「parts/leg.glb」不对：只能是一个文件名，不能为空，不能有 /、\\ 或 ..' })
    await expect(fails({ ok: false, code: 'build_failed', message: '', plugin: 'bowerbird.modeling' })).rejects.toMatchObject({ code: 'build_failed', message: '插件 bowerbird.modeling 没有给出成品' })
    await expect(fails({ ok: false, code: 'not_found', message: '没有这个资产' })).rejects.toMatchObject({ code: 'not_found', message: '没有这个资产' })
    await expect(fails({ ok: true, streamed: true })).rejects.toMatchObject({ code: 'build_failed', message: '出图页没有交回成品' })
  })

  it('files out of order or incomplete, and a page that draws instead, stop the build', async () => {
    const run = (script: (send: Send) => Promise<unknown>) => createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: fakeBrowser(script).launch }).build!(BREQ)
    await expect(run(async send => { await send({ kind: 'file', index: 1, name: 'stool.glb', data: b64(GLB) }); return { ok: true, streamed: true } }))
      .rejects.toThrow('出图页交回的文件序号不对：该是第 1 个，来的是第 2 个')
    await expect(run(async send => { await send({ kind: 'file', index: 0, name: 'stool.glb' }); return { ok: true, streamed: true } }))
      .rejects.toThrow('出图页交回的第 1 个文件不完整：要有 name 和 data')
    // a server whose render page predates mode=build draws a picture instead
    await expect(run(async send => { await send({ kind: 'plan', frames: 1, width: 2, height: 1, fps: null }); return { ok: true, streamed: true } }))
      .rejects.toMatchObject({ code: 'build_failed', message: '这个服务的出图页还不会生成成品（更新 Bowerbird 后重启服务）' })
  })

  it('times out: T until the first file, then T between files, saying how many came', async () => {
    const never = () => new Promise<never>(() => {})
    const before = fakeBrowser(never)
    await expect(createBrowserRenderer({ env: {}, fetch: HTML, find: FOUND, launch: before.launch, timeoutMs: 200 }).build!(BREQ)).rejects.toMatchObject({ code: 'build_failed', message: '出图页没有交回成品：超时（0.2 秒）' })
    expect(before.state.closed).toBe(1)
    const stalls = fakeBrowser(async send => { await send({ kind: 'file', index: 0, name: 'stool.glb', data: b64(GLB) }); return never() })
    await expect(createBrowserRenderer({ env: { BOWERBIRD_RENDER_TIMEOUT: '0.2' }, fetch: HTML, find: FOUND, launch: stalls.launch }).build!(BREQ))
      .rejects.toMatchObject({ code: 'build_failed', message: '出图页交回 1 个文件后没有收尾：超时（0.2 秒）' })
    expect(stalls.state.closed).toBe(1)
  })

  it('a server without the built shell: unavailable, saying why', async () => {
    const noShell = (async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    await expect(createBrowserRenderer({ env: {}, fetch: noShell, find: () => { throw new Error('not reached') } }).build!(BREQ))
      .rejects.toMatchObject({ code: 'unavailable', message: '这个 Bowerbird 服务没有托管构建好的网页外壳，生成不了成品（先运行 pnpm build，再重启服务）' })
  })
})

/* ───────────── one real build (skipped without a browser or a built shell) ───────────── */

describe.skipIf(!real)('build: a real run in a headless browser', () => {
  let tmp: string
  let root: string
  let hub: Hub
  let server: RunningServer
  let lib: string

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-build-real-'))
    // a tiny plugin: `.recipe` files hold lines of text; build writes them in capitals to <name>.out.txt
    const plugin = path.join(tmp, 'plugins', 'recipe')
    fs.mkdirSync(plugin, { recursive: true })
    fs.writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({
      name: 'bowerbird-test-recipe', version: '1.0.0', type: 'module',
      bowerbird: {
        id: 'test.recipe', displayName: 'Recipe', apiVersion: 1, server: './server.js', web: './web.js',
        contributes: { formats: [{ id: 'recipe', displayName: 'Recipe', extensions: ['.recipe'], priority: 100, thumbnail: 'none' }, { id: 'plain', displayName: 'Plain', extensions: ['.plain'], priority: 100, thumbnail: 'none' }] }
      }
    }))
    fs.writeFileSync(path.join(plugin, 'server.js'), `export default { activate(ctx) {
      ctx.register.format({ id: 'recipe', match: async f => (f.ext === '.recipe' ? { format: 'recipe' } : null) })
      ctx.register.format({ id: 'plain', match: async f => (f.ext === '.plain' ? { format: 'plain' } : null) })
    } }\n`)
    fs.writeFileSync(path.join(plugin, 'web.js'), `const Viewer = () => null
export default { formats: {
  plain: { Viewer },
  recipe: { Viewer, async build(asset, source, o) {
    const text = new TextDecoder().decode(await source.fetch())
    if (o.params.fail) throw new Error(asset.name + '：第 1 行不是配方')
    if (!o.shell || o.shell.library.id === '') throw new Error('no shell')
    const stem = asset.name.replace(/\\.recipe$/, '')
    return {
      outputs: [{ name: stem + '.out.txt', role: 'recipe', data: new Blob([text.toUpperCase()], { type: 'text/plain' }) }],
      summary: { lines: ['配方 ' + stem + '：' + text.trim().split('\\n').length + ' 行'], data: {}, warnings: [] }
    }
  } }
} }\n`)
    root = path.join(tmp, 'lib')
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'soup.recipe'), 'salt\nwater\n')
    fs.writeFileSync(path.join(root, 'taken.recipe'), 'bread\n')
    fs.writeFileSync(path.join(root, 'taken.out.txt'), 'by hand\n')
    fs.writeFileSync(path.join(root, 'note.plain'), 'hello\n')
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(tmp, 'plugins')], watch: false })
    lib = (await hub.initLibrary(root, '成品')).id
    const svc = await hub.library(lib)
    await svc.ready?.()
    const ctx = { actor: 'user:test', isLocal: true }
    for (let i = 0; i < 300; i++) {
      const found = (await svc.search({ limit: 10 }, ctx)).items
      if (found.filter(s => s.format === 'recipe').length === 2 && found.some(s => s.format === 'plain') && found.some(s => s.path === 'taken.out.txt')) break
      await new Promise(r => setTimeout(r, 100))
    }
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, webDir: webDir!, print: () => undefined })
  }, 120_000)
  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  const cli = (args: string[]) => bb(args, { env: { BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_URL: server.url, BOWERBIRD_ACTOR: 'agent:builder', ...(process.env.BOWERBIRD_BROWSER ? { BOWERBIRD_BROWSER: process.env.BOWERBIRD_BROWSER } : {}) }, fetch: globalThis.fetch.bind(globalThis), cwd: tmp })
  const find = async (p: string) => {
    const api = createApiClient({ baseUrl: server.url, actor: 'user:test' })
    const hit = (await api.search(lib, { filter: { folder: '', folderExact: true }, limit: 100 })).items.find(a => a.path === p)!
    return api.assets.get(lib, hit.id)
  }

  it('registers the product next to the source as the one who asked; the same build again is unchanged; after an edit it is replaced and acknowledged', async () => {
    const r = await cli(['build', 'soup.recipe'])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toBe('配方 soup：2 行\n已登记 soup.out.txt')
    expect(fs.readFileSync(path.join(root, 'soup.out.txt'), 'utf8')).toBe('SALT\nWATER\n')
    const soup = await find('soup.recipe')
    const product = await find('soup.out.txt')
    expect(product.relations.outgoing).toEqual([expect.objectContaining({ type: 'source', to: soup.id, role: 'recipe', stale: false })])
    expect(product.provenance).toMatchObject({ method: 'test.recipe/build', by: 'agent:builder' })
    expect(product.createdBy).toBe('agent:builder')

    const again = await cli(['build', 'soup.recipe'])
    expect(again.out).toBe('配方 soup：2 行\n没变 soup.out.txt')

    fs.writeFileSync(path.join(root, 'soup.recipe'), 'salt\nwater\nbeans\n')
    const edited = await cli(['build', 'soup.recipe', '--json'])
    expect(edited.err).toBe('')
    expect(edited.json).toMatchObject({ name: 'soup.recipe', summary: { lines: ['配方 soup：3 行'] }, products: [{ name: 'soup.out.txt', path: 'soup.out.txt', id: product.id, outcome: 'replaced' }] })
    expect(fs.readFileSync(path.join(root, 'soup.out.txt'), 'utf8')).toBe('SALT\nWATER\nBEANS\n')
    expect((await find('soup.out.txt')).relations.outgoing[0]).toMatchObject({ to: soup.id, stale: false })
  }, 120_000)

  it('a file of that name the source did not make is left alone and the command fails', async () => {
    const r = await cli(['build', 'taken.recipe'])
    expect(r.code).toBe(1)
    expect(r.out).toBe('配方 taken：1 行\n没写 taken.out.txt：同名的文件不是这份源生成的')
    expect(fs.readFileSync(path.join(root, 'taken.out.txt'), 'utf8')).toBe('by hand\n')
  }, 120_000)

  it('what build throws comes back as its message; a format without build is unsupported', async () => {
    const failed = await cli(['build', 'soup.recipe', '--param', 'fail=true'])
    expect(failed.code).toBe(1)
    expect(failed.err).toBe('错误：build_failed: soup.recipe：第 1 行不是配方')
    const plain = await cli(['build', 'note.plain'])
    expect(plain.code).toBe(1)
    expect(plain.err).toBe('错误：unsupported: 插件 test.recipe 不支持生成成品（格式 plain）')
  }, 120_000)
})

it('reports render progress failures in English and opens the page in that locale', async () => {
  const fb = fakeBrowser(async send => {
    await send({ kind: 'plan', frames: 2, width: 2, height: 1, fps: 12 })
    await send({ kind: 'frame', index: 0, png: B64, info: { time: 0 } })
    return { ok: true, streamed: true }
  })
  const renderer = createBrowserRenderer({ locale: 'en', env: {}, fetch: HTML, find: FOUND, launch: fb.launch })
  const result = await bb(['render', DETAIL.id, '--lang=en', '--param', 'frames=2'], { renderer })
  expect(fb.state.contexts[0]).toMatchObject({ locale: 'en' })
  expect(result.code).toBe(1)
  expect(result.err).toBe('Error: render_failed: The render page returned only 1 of 2 planned frames.')
})

it('prints the English render page summary before the output path', async () => {
  const fb = fakeBrowser(plays(1, { summary: { lines: ['Rendered frame 1.'], data: {}, warnings: [] } }))
  const renderer = createBrowserRenderer({ locale: 'en', env: {}, fetch: HTML, find: FOUND, launch: fb.launch })
  const result = await bb(['--lang', 'en', 'render', DETAIL.id, '--out', 'shot.png'], { renderer })
  expect(result.code, result.err).toBe(0)
  expect(result.out).toBe('Rendered frame 1.\n' + path.join(result.cwd, 'shot.png'))
})
