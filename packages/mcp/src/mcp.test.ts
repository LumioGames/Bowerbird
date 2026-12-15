/**
 * MCP tools (generated from the capability table, ADR-071) over the SDK's in-process transport, against a fake HTTP
 * API (node:http) that records requests. Checks each tool's input → HTTP call and its output, and that no tool removes
 * anything.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { AssetDetail, AssetSummary } from '@bowerbird/schema'
import { agentActor, CAPABILITIES, createMcpServer, TOOL_NAMES } from './index.js'
import { issuesText, newTagsText, stageNotesText } from './format.js'
import { resolveAssetId } from './resolve.js'

const LIB = '01936b2a-0000-7000-8000-00000000a001'
const ID1 = '01936b2a-0000-7000-8000-000000000001'
const ID2 = '01936b2a-0000-7000-8000-000000000002'
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')

function summary(over: Partial<AssetSummary> = {}): AssetSummary {
  return {
    id: ID1, name: 'chest.glb', path: 'props/chest.glb', format: 'model', plugin: 'bowerbird.model', stage: 'runtime',
    review: 'approved', tags: ['宝箱'], autoTags: [], description: null, flags: ['stale'], thumbnail: null, thumbState: 'ready',
    aspect: 1, badge: '2,480 面', issueLevel: 'warning', issueCount: 1, size: 10, modified: '2026-11-25T00:00:00.000Z',
    created: '2026-11-25T00:00:00.000Z', createdBy: 'agent:modeler', bundle: false, auxiliary: false, memberCount: 0,
    cellText: null, missingPlugin: null, ...over
  }
}
function detail(over: Partial<AssetDetail> = {}): AssetDetail {
  return {
    ...summary(), hash: 'sha256:00', descriptionFull: '红色的卡通宝箱。', auto: null, fields: {}, reviewVerdict: null, versions: [], views: null,
    thumbnailManual: false, modifiedBy: 'agent:modeler', metaPath: 'props/chest.glb.bmeta', tech: { triangles: 2480 }, analysis: {}, unresolvedRefs: [], checks: [],
    relations: { outgoing: [{ type: 'uses', from: ID1, to: ID2, target: summary({ id: ID2, name: 'tex.png', path: 'props/tex.png', format: 'image' }), targetName: 'tex.png', targetInTrash: false, slot: 'chest_basecolor.png', broken: false, stale: false }], incoming: [] },
    issues: [{ id: 'iss1', type: 'stale-upstream', level: 'warning', assetId: ID1, details: {}, foundAt: '2026-11-25T00:00:00.000Z' }],
    provenance: { method: 'ai-generate', tool: 'meshy', prompt: '红色的卡通宝箱', by: 'agent:modeler', at: '2026-11-25T00:00:00.000Z' },
    bundleFiles: null, targetSize: { w: 1.26, h: 0.95, d: 0.87, from: ID2 }, stages: [], ...over
  }
}

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: unknown; form?: Record<string, unknown> }
let seen: Seen[] = []
let isLocal = false
let root = ''
let summaryImage: string | null = null
/** Summary without image: 'pending' (format renders, not yet), 'none' (format has no overview image). */
let summaryMissing: 'pending' | 'none' = 'pending'
const BAD = '01936b2a-0000-7000-8000-000000000099'
/** A bundle asset (folder as one asset): `ui/proto`, three files, two of them named index.html. */
const BUNDLE = '01936b2a-0000-7000-8000-000000000003'
const BUNDLE_FILES = [{ path: 'index.html', size: 1, entry: true }, { path: 'js/app.js', size: 1, entry: false }, { path: 'js/index.html', size: 1, entry: false }]
/** How the fake plans a bundle export: by layout (keep/flat), with the future `inner` field, or as an unplaceable dependency. */
let bundlePlan: 'normal' | 'inner' | 'unplaceable' = 'normal'
/** The server speaks of conventions (ADR-090): vocabulary with meanings and folder defaults. Off = a server from before. */
let conventions = false
/** Assets whose stage is not their folder's default, as `GET /folders/differing` answers; null = a server without it. */
let differing: null | { total: number; groups: Array<{ from: string; stage: string; count: number; stages: Record<string, number>; assets: Array<{ id: string; path: string; stage: string }> }>; truncated: boolean } = null
const NOTE_LIBRARY = { value: 'production', given: false, fresh: true, default: { stage: 'production', from: 'library' } }
const NOTE_FOLDER = { value: 'runtime', given: false, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } }
const NOTE_DIFFERS = { value: 'production', given: true, fresh: false, default: { stage: 'runtime', from: 'folder', folder: 'assets' } }
let server: http.Server
let baseUrl = ''
const NO_STORE = { store: null, unused: [], status: null, failed: null, canSync: false }
let versionStore: Record<string, unknown> = NO_STORE
let syncAnswer = { pushed: 0, pulled: 0, conflicts: [] as string[] }

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url!, 'http://x')
  const p = url.pathname.replace('/api/v1', '')
  const s: Seen = { method: req.method!, url: p + url.search, headers: req.headers, body: undefined }
  const ct = req.headers['content-type'] ?? ''
  if (ct.startsWith('multipart/form-data')) {
    const fd = await new Response(Readable.toWeb(req) as ReadableStream, { headers: { 'content-type': ct } }).formData()
    s.form = {}
    for (const [k, v] of fd.entries()) s.form[k] = typeof v === 'string' ? JSON.parse(v) : { name: (v as File).name, text: await (v as File).text() }
  } else {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    if (chunks.length) s.body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  seen.push(s)
  const L = `/libraries/${LIB}`
  const route = `${req.method} ${p}`
  if (route === 'GET /libraries') return send(res, 200, { libraries: [{ id: LIB, name: '星落', root, state: 'ready' }], defaultId: LIB })
  if (route === `GET ${L}`) return send(res, 200, { id: LIB, name: '星落', root, state: 'ready', isLocal })
  if (route === `POST ${L}/search`) {
    const body = s.body as { filter?: { folder?: string; ids?: string[]; modifiedBy?: string } }
    if (body.filter?.modifiedBy) return send(res, 200, { items: [summary({ metaPath: 'props/chest.glb.bmeta' })], total: 1, cursor: null })
    if (body.filter?.ids) return send(res, 200, { items: body.filter.ids.map(id => summary({ id, path: id === ID2 ? 'props/tex.png' : 'props/chest.glb' })), total: 1, cursor: null })
    if (body.filter?.folder === 'props') return send(res, 200, { items: [summary(), summary({ id: ID2, path: 'props/tex.png' })], total: 2, cursor: null })
    return send(res, 200, { items: [summary()], total: 41, cursor: 'c2', scopedToApproved: true })
  }
  if (route === `GET ${L}/assets/${ID1}`) return send(res, 200, detail())
  if (route === `GET ${L}/assets/${ID2}`) return send(res, 200, detail({ id: ID2, name: 'tex.png', path: 'props/tex.png' }))
  if (route.startsWith(`GET ${L}/assets/`) && route.endsWith('/summary')) return send(res, 200, { text: '2,480 面，1 个材质', image: summaryImage, ...(summaryImage || summaryMissing === 'none' ? {} : { imageMissingReason: '概览图还没有渲染，有人打开页面后才会生成' }) })
  if (route === `GET ${L}/assets/${ID1}/thumbnail`) { res.writeHead(200, { 'content-type': 'image/webp' }); return res.end(PNG) }
  if (route === `GET ${L}/assets/${BUNDLE}`) return send(res, 200, detail({ id: BUNDLE, name: 'proto', path: 'ui/proto', format: 'doc', bundle: true, bundleFiles: BUNDLE_FILES, relations: { outgoing: [], incoming: [] } }))
  if (route === `GET ${L}/assets/${BUNDLE}/file`) { res.writeHead(200); return res.end('B:index.html') } // the entry file, whatever was asked
  if (route.startsWith(`GET ${L}/assets/${BUNDLE}/bundle/`)) {
    const inner = decodeURIComponent(p.slice(`${L}/assets/${BUNDLE}/bundle/`.length))
    if (!BUNDLE_FILES.some(f => f.path === inner)) return send(res, 404, { error: { code: 'not_found', message: 'no such file' } })
    res.writeHead(200); return res.end(`B:${inner}`)
  }
  if (route === `GET ${L}/assets/${ID1}/file` || route === `GET ${L}/assets/${ID2}/file`) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.from(p.includes(ID2) ? 'TEX' : 'GLB')) }
  if (route === `GET ${L}/assets/${ID1}/lineage`) {
    return send(res, 200, {
      center: ID1, nodes: [summary(), summary({ id: ID2, path: 'concept/chest.png', format: 'image' })], missing: [],
      edges: [{ type: 'source', from: ID1, to: ID2, broken: false, stale: true, role: '四视图' }],
      provenance: { [ID1]: { method: 'ai-generate', tool: 'meshy', prompt: '由四视图生成模型', by: 'agent:modeler', at: '2026-11-25T00:00:00.000Z' } }
    })
  }
  if (route === `POST ${L}/assets/apply`) {
    const b = s.body as { items: Array<{ id?: string; path?: string; tags?: unknown }>; dryRun?: boolean }
    return send(res, 200, {
      dryRun: !!b.dryRun, newTags: b.dryRun ? [] : [{ tag: '道具', similar: [] }],
      results: b.items.map((it, index) => ({
        index, id: it.id ?? ID1, path: it.path ?? 'props/chest.glb', changed: index === 0, changes: index === 0 ? [{ field: 'tags', before: ['宝箱'], after: ['宝箱', '道具'] }] : [],
        // what the kernel says about the stage: a first write under assets/ took the folder's default, under gen/ the
        // library's; a stage said for a file under assets/ that is not the folder's default is mentioned
        ...(it.path?.startsWith('gen/') ? { stage: NOTE_LIBRARY } : it.path?.startsWith('assets/') ? { stage: (it as { stage?: string }).stage ? NOTE_DIFFERS : NOTE_FOLDER } : {})
      }))
    })
  }
  if (route === `POST ${L}/assets`) {
    const meta = (s.form?.meta ?? s.body) as { path?: string; folder?: string; stage?: string }
    const file = s.form?.file as { name: string } | undefined
    if (file?.name === 'conflict.png') return send(res, 409, { error: { code: 'conflict', message: '目标位置已有同名文件' } })
    const under = meta.folder === 'assets'
    const stage = meta.stage ? (under && meta.stage !== 'runtime' ? { ...NOTE_DIFFERS, fresh: true } : undefined) : under ? NOTE_FOLDER : meta.folder === 'gen' ? NOTE_LIBRARY : undefined
    return send(res, 201, { asset: detail({ id: ID2, name: file?.name ?? 'x', path: meta.path ?? `${meta.folder ?? 'props'}/${file?.name}`, ...(stage ? { stage: stage.value as 'runtime' } : {}) }), skipped: false, newTags: [{ tag: '箱子', similar: ['宝箱'] }], ...(stage ? { stage } : {}) })
  }
  if (route === `PATCH ${L}/assets/${ID1}`) return send(res, 200, { asset: detail(), newTags: [{ tag: '道具', similar: [] }] })
  if (route === `POST ${L}/assets/${ID1}/relations/replace` && (s.body as { newTo: string }).newTo === BAD) return send(res, 409, { error: { code: 'cycle', message: '来源关系会成环' } })
  if (route.startsWith(`POST ${L}/assets/${ID1}/relations`) || route === `DELETE ${L}/assets/${ID1}/relations`) return send(res, 200, detail())
  if (route === `POST ${L}/relations/retarget`) {
    const b = s.body as { dryRun: boolean }
    return send(res, 200, { affected: [{ assetId: ID1, assetName: 'chest.glb', type: 'uses', slot: 'a.png' }], applied: !b.dryRun })
  }
  if (route === `POST ${L}/export/plan` && (s.body as { ids: string[] }).ids[0] === BUNDLE) {
    const flat = (s.body as { layout?: string }).layout === 'flat'
    const base = flat ? 'proto' : 'ui/proto'
    const files = bundlePlan === 'unplaceable'
      // a bundle reached as a dependency under a slot name that matches none of its files
      ? [{ path: 'scene/textures/atlas.png', size: 1, assetId: BUNDLE, dependency: true }]
      : BUNDLE_FILES.map(f => ({ path: bundlePlan === 'inner' ? `x/${f.path.replace(/\//g, '_')}` : `${base}/${f.path}`, size: 1, assetId: BUNDLE, dependency: false, ...(bundlePlan === 'inner' ? { inner: f.path } : {}) }))
    return send(res, 200, { files, bytes: files.length, dependencies: 0, duplicateNames: false })
  }
  if (route === `POST ${L}/export/plan`) return send(res, 200, { files: [{ path: 'chest.glb', size: 3, assetId: ID1, dependency: false }, { path: 'chest_basecolor.png', size: 3, assetId: ID2, dependency: true, fromFile: 'tex.png' }], bytes: 6, dependencies: 1, duplicateNames: false })
  if (route === `POST ${L}/export`) return send(res, 200, { written: 2, dir: (s.body as { dir: string }).dir, bytes: 6 })
  if (route === `GET ${L}/creators`) return send(res, 200, { creators: [] })
  if (route === `POST ${L}/creators/gen.image/runs`) return send(res, 202, { id: 'job_1', kind: 'create', status: 'queued', attempts: 0, outputs: [], createdAt: 'x', updatedAt: 'x', creator: 'gen.image' })
  if (route === `GET ${L}/jobs/job_1`) return send(res, 200, { id: 'job_1', kind: 'create', status: 'done', progress: 1, attempts: 1, outputs: [ID2], createdAt: 'x', updatedAt: 'x' })
  if (route === `GET ${L}/vocabulary`) {
    // the conventions are sent only when asked for, and only by a server that knows them
    const asked = url.searchParams.get('conventions') === '1'
    return send(res, 200, {
      stages: [{ id: 'reference', name: '参考素材' }, { id: 'production', name: '生产物料' }, { id: 'runtime', name: '运行时物料' }],
      reviews: [{ id: 'pending', name: '待审' }], formats: [{ id: 'model', displayName: '3D 模型', plugin: 'bowerbird.model', count: 3 }],
      relationTypes: [{ id: 'source', name: '来源', inverseName: '产出', tracksVersion: true, plugin: null }],
      tags: [{ name: '宝箱', count: 12 }, { name: '道具', count: 3 }], methods: [], actors: [], templates: [], designObjects: [],
      ...(conventions && asked ? {
        stages: [{ id: 'reference', name: '参考素材', description: '收集来的灵感与参考' }, { id: 'production', name: '生产物料', description: '中间产物与源文件' }, { id: 'runtime', name: '运行时物料', description: '游戏里实际使用的成品' }],
        reviews: [{ id: 'pending', name: '待审', description: '尚未校验' }, { id: 'exempt', name: '免审', description: '不需要校验' }],
        conventions: {
          defaultStage: 'production',
          folders: [
            { path: 'assets', description: '游戏里用的成品', defaults: { stage: 'runtime' }, effective: { stage: 'runtime', from: { stage: 'assets' } }, count: 477 },
            { path: 'assets/ui', defaults: { review: 'exempt', tags: ['界面'] }, effective: { stage: 'runtime', review: 'exempt', tags: ['界面'], from: { stage: 'assets', review: 'assets/ui', tags: 'assets/ui' } }, count: 120 },
            { path: 'concept', description: '原画，不进游戏', effective: { from: {} }, count: 30 }
          ],
          ignore: { builtin: ['.bowerbird/', '*.bmeta'], rules: ['*.bak', 'scratch/'] }
        }
      } : {})
    })
  }
  if (route === `POST ${L}/folders/defaults`) {
    const b = s.body as { path: string; set?: Record<string, unknown>; applyToExisting?: boolean; dryRun?: boolean }
    const changes = Object.entries(b.set ?? {}).map(([field, after]) => ({ field, before: field === 'stage' ? null : field === 'tags' ? ['旧'] : 'exempt', after }))
    return send(res, 200, {
      path: b.path, dryRun: !!b.dryRun, defaults: b.path === '' ? null : { stage: 'runtime' }, libraryStage: 'production', changes,
      effective: b.path === '' ? { from: {} } : { stage: 'runtime', tags: ['成品'], from: { stage: 'assets', tags: '' } }, assets: 477, differing: b.applyToExisting && !b.dryRun ? 0 : 462,
      ...(b.applyToExisting ? {
        existing: {
          total: 477, changed: 462, failed: 1,
          results: [
            ...Array.from({ length: 12 }, (_x, i) => ({ id: ID1, path: `assets/ui/icon_${i}.png`, changes: [{ field: 'stage', before: 'production', after: 'runtime' }, ...(i < 3 ? [{ field: 'tags', before: ['图标'], after: ['图标', '成品'] }] : [])] })),
            { id: ID2, path: 'assets/gone.png', changes: [], error: { code: 'conflict', message: 'gone.png 的记录刚被别处改过，请再试一次' } }
          ]
        }
      } : {})
    })
  }
  if (route === `GET ${L}/folders/differing` && differing) return send(res, 200, differing)
  if (route === `GET ${L}/issues`) {
    return send(res, 200, { issues: [{ id: 'iss1', type: 'missing-file', level: 'error', assetId: ID1, details: {}, foundAt: 'x' }], assets: { [ID1]: summary() }, assetCount: 1, total: 1 })
  }
  if (route === `GET ${L}/version-store`) return send(res, 200, versionStore)
  if (route === `POST ${L}/version-store/sync`) {
    if (!versionStore.canSync) return send(res, 409, { error: { code: 'conflict', message: '这个工作区是离线建的，没有服务器可以同步' } })
    return send(res, 200, syncAnswer)
  }
  return send(res, 404, { error: { code: 'not_found', message: `fake: no route ${route}` } })
}

beforeAll(async () => {
  server = http.createServer((req, res) => { handle(req, res).catch(e => send(res, 500, { error: { code: 'internal', message: String(e) } })) })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-lib-'))
  fs.mkdirSync(path.join(root, 'props'))
  fs.writeFileSync(path.join(root, 'props', 'chest.glb'), 'GLB')
  fs.writeFileSync(path.join(root, 'props', 'tex.png'), 'TEX')
})
afterAll(async () => {
  await new Promise(r => server.close(r))
  fs.rmSync(root, { recursive: true, force: true })
})
beforeEach(() => { seen = []; isLocal = false; summaryImage = null; summaryMissing = 'pending'; bundlePlan = 'normal'; conventions = false; differing = null; versionStore = NO_STORE; syncAnswer = { pushed: 0, pulled: 0, conflicts: [] } })

async function connect(actor = 'modeler') {
  const mcp = createMcpServer({ locale: 'zh-CN', baseUrl, actor })
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([mcp.connect(a), client.connect(b)])
  return client
}

type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>
async function call(name: string, args: Record<string, unknown> = {}) {
  const client = await connect()
  const r = await client.callTool({ name, arguments: args }) as { content: Content; isError?: boolean }
  await client.close()
  return { ...r, text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n') }
}

describe('tool list', () => {
  it('is generated from the capability table; no tool removes anything', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name)).toEqual([...TOOL_NAMES])
    expect(TOOL_NAMES).toEqual(CAPABILITIES.filter(c => c.mcp !== false).map(c => `bb_${c.name}`))
    expect(TOOL_NAMES).toEqual(expect.arrayContaining(['bb_search', 'bb_get', 'bb_trace', 'bb_add', 'bb_apply', 'bb_tag', 'bb_retarget', 'bb_export', 'bb_health', 'bb_changes', 'bb_create', 'bb_action', 'bb_vocabulary', 'bb_folder']))
    expect(tools.some(t => /delete|remove|trash|purge|untrack|resolve|rm\b/i.test(t.name))).toBe(false)
    for (const t of tools) expect(t.inputSchema.type).toBe('object')
    // command-line-only parameters are not offered (apply reads a manifest file only on the command line)
    const apply = tools.find(t => t.name === 'bb_apply')!
    expect(Object.keys(apply.inputSchema.properties ?? {}).sort()).toEqual(['dryRun', 'items'])
    await client.close()
  })
})

describe('bb_search', () => {
  it('parses the text syntax, sends the agent actor, and lists stage/review/issue markers', async () => {
    const r = await call('bb_search', { query: ['stage:runtime tag:宝箱 红色'] })
    const req = seen.find(s => s.url.endsWith('/search'))!
    expect(req.body).toEqual({ q: '红色', filter: { stage: ['runtime'], tags: { all: ['宝箱'] } }, limit: 50 })
    expect(req.headers['x-bowerbird-actor']).toBe('agent:modeler')
    expect(r.text).toContain(`${ID1} props/chest.glb model 阶段=runtime 校验=approved 问题=warning×1 标记=stale 标签=宝箱 角标="2,480 面"`)
    expect(r.text).toContain('1 个，共约 41 个')
    expect(r.text).toContain('下一页：--cursor c2')
    expect(r.text).toContain('Agent 只看到通过和免审的资产')
  })
  it('merges a structured filter and paging', async () => {
    await call('bb_search', { query: ['format:model'], filter: { review: ['approved'] }, limit: 5, cursor: 'c2', sort: 'name' })
    expect(seen.find(s => s.url.endsWith('/search'))!.body).toEqual({ filter: { format: ['model'], review: ['approved'] }, sort: 'name', limit: 5, cursor: 'c2' })
  })
})

describe('bb_get', () => {
  it('returns compact details plus the overview image as MCP image content', async () => {
    summaryImage = `/api/v1/libraries/${LIB}/assets/${ID1}/thumbnail?variant=thumb&v=k1`
    const r = await call('bb_get', { ref: ID1, image: true })
    expect(r.text).toContain('阶段=runtime 校验=approved')
    expect(r.text).toContain('元数据文件=props/chest.glb.bmeta 最后修改者=agent:modeler')
    expect(r.text).toContain('→ 引用(chest_basecolor.png)')
    expect(r.text).toContain('出处：方式=ai-generate 工具=meshy')
    expect(r.text).toContain('目标尺寸：1.26×0.95×0.87 米')
    expect(r.text).toContain('摘要：2,480 面')
    const img = r.content.find(c => c.type === 'image')!
    expect(img.mimeType).toBe('image/webp')
    expect(Buffer.from(img.data!, 'base64').equals(PNG)).toBe(true)
  })
  it('explains a missing overview image instead of sending one — one sentence for each case', async () => {
    const count = (t: string, re: RegExp) => (t.match(re) ?? []).length
    const pending = await call('bb_get', { ref: ID1, image: true })
    expect(pending.content.some(c => c.type === 'image')).toBe(false)
    expect(pending.text).toContain('概览图：概览图还没有渲染，有人打开页面后才会生成')
    summaryMissing = 'none'
    const none = await call('bb_get', { ref: ID1, image: true })
    expect(none.text).toContain('概览图：这种格式没有概览图')
    expect(none.text).not.toContain('还没有渲染')
    summaryImage = `/api/v1/libraries/${LIB}/assets/${ID1}/thumbnail-broken`
    const broken = await call('bb_get', { ref: ID1, image: true })
    expect(broken.text).toContain('概览图：概览图读取失败')
    expect(count(broken.text, /读取失败/g)).toBe(1)
    expect(broken.content.some(c => c.type === 'image')).toBe(false)
  })
  it('without image: true it still says once whether there is one', async () => {
    summaryImage = `/api/v1/libraries/${LIB}/assets/${ID1}/thumbnail?variant=thumb`
    const r = await call('bb_get', { ref: ID1 })
    expect(r.text).toContain('概览图：有')
    expect(r.content.some(c => c.type === 'image')).toBe(false)
    expect(seen.some(x => x.url.includes('/thumbnail'))).toBe(false)
  })
  it('accepts a library path, looking it up in every review state (agent scope does not hide it)', async () => {
    const r = await call('bb_get', { ref: 'props/tex.png' })
    expect((seen.find(s => s.url.endsWith('/search'))!.body as { filter: unknown }).filter).toEqual({ folder: 'props', folderExact: true, includeAuxiliary: true, discarded: 'include', review: ['pending', 'approved', 'rejected', 'exempt'] })
    expect(seen.some(s => s.url === `/libraries/${LIB}/assets/${ID2}`)).toBe(true)
    expect(r.text).toContain(ID2)
  })
  it('reports API errors as tool errors', async () => {
    const r = await call('bb_get', { ref: 'props/none.png' })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^错误：not_found/)
  })
})

describe('bb_trace', () => {
  it('passes direction, types, depth and prints edges with roles and each asset with its provenance', async () => {
    const r = await call('bb_trace', { ref: ID1, direction: 'down', types: ['source', 'uses'], depth: 2 })
    expect(seen.find(s => s.url.includes('/lineage'))!.url).toBe(`/libraries/${LIB}/assets/${ID1}/lineage?direction=down&types=source%2Cuses&depth=2`)
    expect(r.text).toContain('props/chest.glb --来源[四视图]--> concept/chest.png [上游已更新]')
    expect(r.text).toContain('提示词="由四视图生成模型"')
  })
})

describe('bb_add', () => {
  it('uploads several files with one provenance and one batch id, with source / reference relations and views', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-up-'))
    fs.writeFileSync(path.join(dir, 'a.png'), 'AAA')
    fs.writeFileSync(path.join(dir, '红色宝箱.png'), 'BBB')
    const r = await call('bb_add', {
      files: [path.join(dir, 'a.png'), path.join(dir, '红色宝箱.png')], folder: 'props', stage: 'production', tags: ['箱子'],
      reference: [ID2], role: '参考图', relations: [{ type: 'belongs', to: ID2 }],
      method: 'ai-generate', tool: 'sdxl', prompt: '红色宝箱四视图', params: { seed: 42 },
      views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
    })
    expect(seen.some(s => s.url.endsWith('/records'))).toBe(false)
    const ups = seen.filter(s => s.method === 'POST' && s.url === `/libraries/${LIB}/assets`)
    expect(ups.length).toBe(2)
    const meta = ups[0]!.form!.meta as { provenance: { batch: string } }
    expect(meta).toEqual({
      folder: 'props', stage: 'production', tags: ['箱子'],
      relations: [{ type: 'reference', to: ID2, role: '参考图' }, { type: 'belongs', to: ID2 }],
      provenance: { method: 'ai-generate', tool: 'sdxl', prompt: '红色宝箱四视图', params: { seed: 42 }, batch: expect.stringMatching(/^bat_/) },
      views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
    })
    expect((ups[1]!.form!.meta as { provenance: { batch: string } }).provenance.batch).toBe(meta.provenance.batch)
    // the same command again names the same batch: nothing new to write (ADR-068)
    seen = []
    await call('bb_add', {
      files: [path.join(dir, 'a.png'), path.join(dir, '红色宝箱.png')], folder: 'props', stage: 'production', tags: ['箱子'],
      reference: [ID2], role: '参考图', relations: [{ type: 'belongs', to: ID2 }],
      method: 'ai-generate', tool: 'sdxl', prompt: '红色宝箱四视图', params: { seed: 42 },
      views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] }
    })
    expect((seen.find(s => s.method === 'POST' && s.url === `/libraries/${LIB}/assets`)!.form!.meta as { provenance: { batch: string } }).provenance.batch).toBe(meta.provenance.batch)
    expect(ups[1]!.form!.file).toEqual({ name: '红色宝箱.png', text: 'BBB' })
    expect(r.text).toContain('已登记')
    expect(r.text).toContain(`批次 ${meta.provenance.batch}`)
    expect(r.text).toContain('新标签 "箱子"，已有相近的：宝箱')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  it('registers files already inside the library in place when on the server machine', async () => {
    isLocal = true
    await call('bb_add', { files: [path.join(root, 'props', 'chest.glb')], method: 'manual' })
    const up = seen.find(s => s.method === 'POST' && s.url === `/libraries/${LIB}/assets`)!
    expect(up.form?.file).toBeUndefined()
    expect(up.form!.meta).toEqual({ path: 'props/chest.glb', provenance: { method: 'manual' } })
  })
  it('reports what was registered when a later file fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-up-'))
    for (const n of ['one.png', 'conflict.png', 'three.png']) fs.writeFileSync(path.join(dir, n), n)
    const r = await call('bb_add', { files: ['one.png', 'conflict.png', 'three.png'].map(n => path.join(dir, n)), folder: 'props', method: 'manual' })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(new RegExp(`已登记 ${ID2} props/one\\.png`))
    expect(r.text).toContain(`没有登记 ${path.join(dir, 'conflict.png')}：目标位置已有同名文件`)
    expect(r.text).toContain(`没有处理：${path.join(dir, 'three.png')}`)
    expect(seen.filter(s => s.method === 'POST' && s.url === `/libraries/${LIB}/assets`).length).toBe(2)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  it('needs files', async () => {
    const r = await call('bb_add', { tags: ['x'] })
    expect(r.isError).toBe(true)
  })
})

describe('bb_apply / bb_tag / bb_retarget', () => {
  it('sends wanted states, resolving paths given as relation counterparts; a dry run says so', async () => {
    const r = await call('bb_apply', { items: [{ path: 'props/chest.glb', tags: { add: ['道具'] }, relations: { add: [{ type: 'reference', to: 'props/tex.png', role: '贴图样板' }] } }, { id: ID2, stage: 'runtime' }], dryRun: true })
    const req = seen.find(s => s.url.endsWith('/assets/apply'))!
    expect(req.body).toEqual({ dryRun: true, items: [{ path: 'props/chest.glb', tags: { add: ['道具'] }, relations: { add: [{ type: 'reference', to: ID2, role: '贴图样板' }] } }, { id: ID2, stage: 'runtime' }] })
    expect(r.text).toContain('试运行，没有写入：2 项，会改 1 项，1 项没有差别')
    expect(r.text).toContain('标签：["宝箱"] → ["宝箱","道具"]')
  })
  it('an item that cannot be resolved is answered on its own; the others still go', async () => {
    const r = await call('bb_apply', { items: [{ path: 'props/chest.glb', relations: { add: [{ type: 'source', to: 'props/none.png' }] } }, { path: 'props/chest.glb', tags: { add: ['道具'] } }] })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('× 第 1 项')
    expect((seen.find(s => s.url.endsWith('/assets/apply'))!.body as { items: unknown[] }).items).toHaveLength(1)
  })
  it('tag is a wanted state too', async () => {
    const r = await call('bb_tag', { refs: [ID1], add: ['道具'], remove: ['废弃'] })
    expect(seen.find(s => s.url.endsWith('/assets/apply'))!.body).toEqual({ items: [{ id: ID1, tags: { add: ['道具'], remove: ['废弃'] } }] })
    expect(r.text).toContain('新标签 "道具"')
  })
  it('retarget previews unless apply is set', async () => {
    const p = await call('bb_retarget', { from: ID1, to: ID2 })
    expect(seen.at(-1)!.body).toEqual({ from: ID1, to: ID2, dryRun: true })
    expect(p.text).toContain('预览（没有执行')
    const a = await call('bb_retarget', { from: ID1, to: ID2, apply: true })
    expect(seen.at(-1)!.body).toEqual({ from: ID1, to: ID2, dryRun: false })
    expect(a.text).toContain('已更换：1 条关系')
  })
})

describe('bb_changes', () => {
  it('lists what the actor last changed and the files to commit', async () => {
    const r = await call('bb_changes', { since: '2026-11-20T00:00:00Z' })
    const body = seen.find(s => s.url.endsWith('/search'))!.body as { filter: Record<string, unknown> }
    expect(body.filter).toMatchObject({ modifiedBy: 'agent:modeler', modified: { after: '2026-11-20T00:00:00Z' }, includeAuxiliary: true })
    expect(r.text).toContain('agent:modeler 改过 1 个资产')
    expect(r.text).toContain('要提交的文件：\n  props/chest.glb\n  props/chest.glb.bmeta')
  })
})

describe('bb_export', () => {
  it('returns the local path on the server machine', async () => {
    isLocal = true
    const r = await call('bb_export', { refs: [ID1], withDeps: true })
    expect(r.text).toContain(`路径：${path.join(root, 'props', 'chest.glb')}`)
    expect(r.text).toContain(`依赖 chest_basecolor.png ← ${ID2}：${path.join(root, 'props', 'tex.png')}`)
  })
  it('returns a download URL elsewhere', async () => {
    const r = await call('bb_export', { refs: [ID1] })
    expect(r.text).toContain(`地址：${baseUrl}/api/v1/libraries/${LIB}/assets/${ID1}/file?download=1`)
  })
  it('exports with dependencies under slot names: server-side when local, download otherwise', async () => {
    isLocal = true
    const out1 = path.join(os.tmpdir(), `bb-mcp-out-${Date.now()}`)
    const a = await call('bb_export', { refs: [ID1], withDeps: true, to: out1 })
    expect(seen.find(s => s.url === `/libraries/${LIB}/export`)!.body).toEqual({ ids: [ID1], withDeps: true, layout: 'keep', dir: out1 })
    expect(a.text).toContain('已导出 2 个文件')
    isLocal = false
    seen = []
    const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-dl-'))
    const b = await call('bb_export', { refs: [ID1], withDeps: true, to: out2 })
    expect(seen.some(s => s.url === `/libraries/${LIB}/export`)).toBe(false)
    expect(fs.readFileSync(path.join(out2, 'chest_basecolor.png'), 'utf8')).toBe('TEX')
    expect(fs.readFileSync(path.join(out2, 'chest.glb'), 'utf8')).toBe('GLB')
    expect(b.text).toContain('已下载 2 个文件')
    fs.rmSync(out2, { recursive: true, force: true })
  })
})

describe('bb_export of a bundle asset from another machine', () => {
  const read = (dir: string) => Object.fromEntries(
    (fs.readdirSync(dir, { recursive: true }) as string[]).filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => [f.split(path.sep).join('/'), fs.readFileSync(path.join(dir, f), 'utf8')])
  )
  it('downloads every file inside the bundle, not the entry file each time (keep and flat layouts)', async () => {
    const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-bundle-'))
    const r = await call('bb_export', { refs: [BUNDLE], to: keep })
    expect(r.isError).toBeFalsy()
    expect(read(keep)).toEqual({ 'ui/proto/index.html': 'B:index.html', 'ui/proto/js/app.js': 'B:js/app.js', 'ui/proto/js/index.html': 'B:js/index.html' })
    expect(seen.some(s => s.url.endsWith(`/assets/${BUNDLE}/file`))).toBe(false)
    const flat = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-bundle-'))
    await call('bb_export', { refs: [BUNDLE], to: flat, flat: true })
    expect(read(flat)).toEqual({ 'proto/index.html': 'B:index.html', 'proto/js/app.js': 'B:js/app.js', 'proto/js/index.html': 'B:js/index.html' })
    fs.rmSync(keep, { recursive: true, force: true }); fs.rmSync(flat, { recursive: true, force: true })
  })
  it('uses the plan\'s path inside the bundle when the server gives it', async () => {
    bundlePlan = 'inner'
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-bundle-'))
    await call('bb_export', { refs: [BUNDLE], to: out })
    expect(read(out)).toEqual({ 'x/index.html': 'B:index.html', 'x/js_app.js': 'B:js/app.js', 'x/js_index.html': 'B:js/index.html' })
    fs.rmSync(out, { recursive: true, force: true })
  })
  it('refuses rather than write a wrong file when the place inside the bundle cannot be told', async () => {
    bundlePlan = 'unplaceable'
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-bundle-'))
    const r = await call('bb_export', { refs: [BUNDLE], to: out })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('scene/textures/atlas.png')
    expect(read(out)).toEqual({})
    fs.rmSync(out, { recursive: true, force: true })
  })
})

describe('bb_create', () => {
  it('lists creators without a creator (none in phase one)', async () => {
    const r = await call('bb_create')
    expect(r.text).toContain('没有可用的创建方式')
  })
  it('starts a run and checks a job', async () => {
    const s = await call('bb_create', { creator: 'gen.image', params: { prompt: '宝箱' }, input: [`reference=${ID2}`] })
    expect(seen.find(x => x.url.endsWith('/runs'))!.body).toEqual({ params: { prompt: '宝箱' }, inputs: [{ role: 'reference', id: ID2 }] })
    expect(s.text).toContain('任务 job_1 类别=create 状态=queued')
    const j = await call('bb_create', { job: 'job_1' })
    expect(j.text).toContain(`状态=done 进度=100% 产出=${ID2}`)
  })
})

describe('bb_version-store / bb_sync (versioning.md「状态与同步」)', () => {
  it('without a version plugin it says what that means', async () => {
    const r = await call('bb_version-store')
    expect(r.text).toBe('没有启用版本插件：只有资产里的版本记录，旧版本的内容看不了')
    expect(r.isError).toBeFalsy()
  })

  it('names the store, what is not used, the status, the last failure with how to retry, and that it can sync', async () => {
    versionStore = {
      store: { id: 'bowerbird.version-lore', displayName: 'Lore' }, unused: ['Git LFS'],
      status: { ready: true, dirty: true, message: '合并还没完成：props/boot.png 还在冲突里' },
      failed: { at: '2026-12-10T08:00:00.000Z', error: 'Unable to commit when props/boot.png is still in conflict', paths: 3 }, canSync: true
    }
    const r = await call('bb_version-store')
    expect(r.text).toBe([
      '版本插件：Lore（bowerbird.version-lore）；同时启用了 Git LFS，没有生效',
      '状态：合并还没完成：props/boot.png 还在冲突里（有还没提交的改动）',
      '最近一次没能存成版本（2026-12-10T08:00:00.000Z）：Unable to commit when props/boot.png is still in conflict',
      '  3 个文件等着；解决以后用 bb resolve version-commit-failed --action retry 再试，下一次改动也会再试',
      '可以同步：bb sync'
    ].join('\n'))
    expect(r.isError).toBe(true)
  })

  it('sync says what moved; both sides ahead is a failure with the store\'s reasons; a refusal is the store\'s reason', async () => {
    versionStore = { ...NO_STORE, store: { id: 'bowerbird.version-lore', displayName: 'Lore' }, canSync: true }
    syncAnswer = { pushed: 2, pulled: 1, conflicts: [] }
    expect((await call('bb_sync')).text).toBe('已同步：拉下 1 个版本，推上 2 个版本')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: `/libraries/${LIB}/version-store/sync` })
    syncAnswer = { pushed: 0, pulled: 0, conflicts: [] }
    expect((await call('bb_sync')).text).toBe('已经是最新的，没有要同步的')
    syncAnswer = { pushed: 0, pulled: 0, conflicts: ['服务器和这台电脑都有对方没有的版本，没有同步。'] }
    const both = await call('bb_sync')
    expect(both).toMatchObject({ isError: true, text: '没有同步：\n  服务器和这台电脑都有对方没有的版本，没有同步。' })
    versionStore = NO_STORE
    expect((await call('bb_sync')).text).toContain('这个工作区是离线建的')
  })
})

describe('bb_vocabulary / bb_health', () => {
  it('vocabulary lists tags with counts', async () => {
    const r = await call('bb_vocabulary')
    expect(r.text).toContain('宝箱×12')
    expect(r.text).toContain('runtime(运行时物料)')
  })
  it('health lists issues with filters', async () => {
    const r = await call('bb_health', { type: ['missing-file'], level: ['error'] })
    expect(seen.find(s => s.url.includes('/issues'))!.url).toBe(`/libraries/${LIB}/issues?type=missing-file&level=error`)
    expect(r.text).toContain(`[error] missing-file ${ID1} props/chest.glb`)
    expect(r.text).toContain('标识：iss1')
  })
  it('issuesText explains unpulled Git LFS pointers and sidecar-only missing files (ADR-099)', () => {
    const out = issuesText({
      issues: [
        { id: `lfs-pointer:${ID1}`, type: 'lfs-pointer', level: 'error', assetId: ID1, path: 'ui/btn.png', details: { name: 'btn.png', oid: 'sha256:' + 'a'.repeat(64), expectedSize: 20480 }, foundAt: '2026-12-03T00:00:00Z' },
        { id: `missing-file:${ID2}`, type: 'missing-file', level: 'error', assetId: ID2, path: 'ui/gone.png', details: { name: 'gone.png', reason: 'sidecar-only' }, foundAt: '2026-12-03T00:00:00Z' }
      ],
      assets: { [ID1]: summary({ id: ID1, path: 'ui/btn.png' }), [ID2]: summary({ id: ID2, path: 'ui/gone.png' }) },
      assetCount: 2,
      total: 2
    })
    expect(out).toContain('git-lfs')
    expect(out).toContain('git lfs pull')
    expect(out).toContain('只有 .bmeta')
  })
  it('issuesText says what a failed version commit and a record a merge left both sides in mean, and how to settle them', () => {
    const out = issuesText({
      issues: [
        { id: 'version-commit-failed', type: 'version-commit-failed', level: 'warning', assetId: null, path: null, details: { plugin: 'bowerbird.version-lore', store: 'Lore', error: '合并还没完成：props/boot.png 还在冲突里', paths: 3, at: '2026-12-10T00:00:00Z' }, foundAt: '2026-12-10T00:00:00Z' },
        { id: `metadata-conflict:${ID1}`, type: 'metadata-conflict', level: 'error', assetId: ID1, path: 'props/chest.glb', details: { kind: 'merge', conflictPath: 'props/chest.glb.bmeta', localTags: ['定稿', '甲'], conflictTags: ['定稿', '乙'], fields: ['tags'], hasBase: true }, foundAt: '2026-12-10T00:00:00Z' }
      ],
      assets: { [ID1]: summary() }, assetCount: 1, total: 2
    } as never)
    expect(out).toContain('  说明：版本插件「Lore」没能把改动存成版本：合并还没完成：props/boot.png 还在冲突里\n  3 个文件等着，下一次改动时会再交；解决以后用 bb resolve version-commit-failed --action retry 马上再试')
    expect(out).toContain('  说明：版本工具合并时把两边都写进了这份 .bmeta（不同的字段：tags）；这台电脑的标签 定稿,甲，另一边 定稿,乙')
    expect(out).toContain(`  处理：bb resolve metadata-conflict:${ID1} --action keep-local（留这台电脑的）、keep-conflict（留另一边的）或 merge（合并两份）`)
  })
  it('newTagsText includes review and stage field hints (ADR-103)', () => {
    const lines = newTagsText([
      { tag: '3D 设定图', similar: ['3D设定图'] },
      { tag: '待验收', similar: [], hint: 'review' },
      { tag: '运行时', similar: [], hint: 'stage' }
    ])
    expect(lines[0]).toContain('3D设定图')
    expect(lines[1]).toContain('校验状态')
    expect(lines[2]).toContain('阶段')
  })
})

describe('the tools say what the words mean (ADR-090)', () => {
  it('stage and review parameters carry the definitions, and that passing is the review status, not the stage', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    await client.close()
    const props = (name: string) => tools.find(t => t.name === name)!.inputSchema.properties as Record<string, { description?: string; items?: { properties?: Record<string, { description?: string }> } }>
    for (const d of [props('bb_add').stage!.description!, props('bb_apply').items!.items!.properties!.stage!.description!, props('bb_folder').stage!.description!]) {
      expect(d).toContain('reference 参考素材')
      expect(d).toContain('production 生产物料')
      expect(d).toContain('runtime 运行时物料（游戏里实际使用的成品')
      expect(d).toContain('通过与否看校验状态，不看阶段；运行时物料可以还没通过')
    }
    expect(props('bb_add').stage!.description).toContain('不给时取所在文件夹的默认值')
    for (const d of [props('bb_add').review!.description!, props('bb_apply').items!.items!.properties!.review!.description!]) {
      expect(d).toContain('exempt 免审')
      expect(d).toContain('通过、打回只由人在校验里给出')
      expect(d).toContain('通过与否看校验状态，不看阶段')
    }
  })
})

describe('writes say what they assumed about the stage (ADR-090)', () => {
  const up = (names: string[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-stage-'))
    for (const n of names) fs.writeFileSync(path.join(dir, n), n)
    return { dir, files: names.map(n => path.join(dir, n)) }
  }
  it('add without a stage: which default it was taken from — the folder\'s, or the library\'s', async () => {
    const a = up(['one.png'])
    const folder = await call('bb_add', { files: a.files, folder: 'assets' })
    expect(folder.text).toContain('已登记')
    expect(folder.text).toContain('没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）')
    const library = await call('bb_add', { files: a.files, folder: 'gen' })
    expect(library.text).toContain('没有指定阶段，所在文件夹也没有设默认阶段，按资产库的默认值记为 production（生产物料）')
    fs.rmSync(a.dir, { recursive: true, force: true })
  })
  it('add with a stage: silent when it is the folder\'s default, one line when it is not', async () => {
    const a = up(['one.png'])
    const same = await call('bb_add', { files: a.files, folder: 'assets', stage: 'runtime' })
    expect(same.text).not.toContain('阶段 ')
    expect(same.text).not.toContain('没有指定阶段')
    const other = await call('bb_add', { files: a.files, folder: 'assets', stage: 'production' })
    expect(other.text).toContain('提示：阶段 production 和文件夹 assets/ 的默认值 runtime 不同（默认值不是强制的，有意的就不用管）')
    expect(other.isError).toBeFalsy()
    fs.rmSync(a.dir, { recursive: true, force: true })
  })
  it('several files that say the same thing are one line, with a count and the paths', async () => {
    const a = up(['one.png', 'two.png', 'three.png'])
    const r = await call('bb_add', { files: a.files, folder: 'assets' })
    expect(r.text.match(/没有指定阶段/g)).toHaveLength(1)
    expect(r.text).toContain('3 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/one.png、assets/two.png、assets/three.png')
    fs.rmSync(a.dir, { recursive: true, force: true })
  })
  it('apply: grouped by what was assumed; the reply does not grow with the manifest', async () => {
    const items = [
      ...Array.from({ length: 8 }, (_x, i) => ({ path: `gen/shot_${i}.png`, tags: { add: ['道具'] } })),
      { path: 'assets/a.png', description: '甲' },
      { path: 'assets/b.png', stage: 'production' },
      { path: 'props/chest.glb', description: '宝箱' }
    ]
    const r = await call('bb_apply', { items })
    expect(r.text).toContain('8 项没有指定阶段，所在文件夹也没有设默认阶段，按资产库的默认值记为 production（生产物料）：gen/shot_0.png、gen/shot_1.png、gen/shot_2.png、gen/shot_3.png、gen/shot_4.png 等')
    expect(r.text).toContain('1 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/a.png')
    expect(r.text).toContain('提示：1 项的阶段 production 和文件夹 assets/ 的默认值 runtime 不同（默认值不是强制的，有意的就不用管）：assets/b.png')
    expect(r.text.match(/没有指定阶段/g)).toHaveLength(2)
    const dry = await call('bb_apply', { items: items.slice(0, 2), dryRun: true })
    expect(dry.text).toContain('按资产库的默认值会记为 production')
  })
  it('a batch where only one item has something to say: the line still names that item', async () => {
    const r = await call('bb_apply', { items: [{ path: 'props/chest.glb', description: '宝箱' }, { path: 'props/tex.png', description: '贴图' }, { path: 'assets/b.png', stage: 'production' }] })
    expect(r.text).toContain('提示：1 项的阶段 production 和文件夹 assets/ 的默认值 runtime 不同（默认值不是强制的，有意的就不用管）：assets/b.png')
    // the same for files registered together: three were given, one is new to the library
    const note = { value: 'runtime' as const, given: false, fresh: true, default: { stage: 'runtime' as const, from: 'folder' as const, folder: 'assets' } }
    expect(stageNotesText([{ path: 'assets/new.png', note }], 3)).toEqual(['1 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/new.png'])
    // one file, one note: no count, no path — there is nothing else it could be about
    expect(stageNotesText([{ path: 'assets/new.png', note }], 1)).toEqual(['没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）'])
  })
})

describe('bb_vocabulary gives the library\'s conventions (ADR-090)', () => {
  it('what the stages and review values mean, the fallback stage, folder defaults with where they come from, ignore rules', async () => {
    conventions = true
    const r = await call('bb_vocabulary')
    expect(seen.find(s => s.url.includes('/vocabulary'))!.url).toBe(`/libraries/${LIB}/vocabulary?conventions=1`)
    expect(r.text).toContain('物料阶段（说的是用途，不是验收结果；通过与否看校验状态，运行时物料可以还没通过）：')
    expect(r.text).toContain('  runtime 运行时物料：游戏里实际使用的成品')
    expect(r.text).toContain('校验状态（通过、打回只由人给出）：')
    expect(r.text).toContain('  exempt 免审：不需要校验')
    expect(r.text).toContain('这个资产库的规范：')
    expect(r.text).toContain('  资产库默认阶段：production（生产物料）。没有文件夹设默认阶段的地方，新文件记为它')
    expect(r.text).toContain('    assets/ 阶段=runtime 资产=477 备注="游戏里用的成品"')
    expect(r.text).toContain('    assets/ui/ 阶段=runtime（继承自 assets/） 校验=免审 标签=界面 资产=120')
    expect(r.text).toContain('    concept/ 没有默认值 资产=30 备注="原画，不进游戏"')
    expect(r.text).toContain('  忽略规则（.bbignore）：*.bak scratch/；内置：.bowerbird/ *.bmeta')
    expect(r.text).toContain('宝箱×12')
  })
})

describe('bb_folder (ADR-091)', () => {
  const sent = () => seen.find(s => s.url.endsWith('/folders/defaults'))!.body
  it('only a folder: reads — own and effective defaults, where each comes from, how many assets differ, what to do next', async () => {
    const r = await call('bb_folder', { path: 'assets/ui/' })
    expect(sent()).toEqual({ path: 'assets/ui' })
    expect(r.text).toContain('文件夹 assets/ui/（里面 477 个资产）')
    expect(r.text).toContain('  自己设的默认值：阶段=runtime')
    expect(r.text).toContain('  生效的默认值：阶段=runtime（继承自 assets/） 标签=成品（继承自根文件夹）')
    expect(r.text).toContain('462 个资产的阶段和所在文件夹的默认值不同（默认值不是强制的，有意的就不用管）')
    expect(r.text).toContain('要把它们全部改成默认值（有意不同的也会被改）：folder assets/ui，加上 applyToExisting、only=stage；先加 dryRun 看会改什么。只改其中几个：用 apply 逐个写阶段')
    const rootR = await call('bb_folder', { path: '.' })
    expect(seen.filter(s => s.url.endsWith('/folders/defaults')).at(-1)!.body).toEqual({ path: '' })
    expect(rootR.text).toContain('资产库根文件夹（里面 477 个资产）')
    expect(rootR.text).toContain('生效的默认值：没有；没有文件夹设默认阶段，新文件按资产库的默认值记为 production（生产物料）')
  })
  it('sets what is said and clears what is named; a dry run says so and writes nothing', async () => {
    const r = await call('bb_folder', { path: 'assets', stage: 'runtime', tags: ['成品', '界面'], clear: ['review'], dryRun: true })
    expect(sent()).toEqual({ path: 'assets', set: { stage: 'runtime', review: null, tags: ['成品', '界面'] }, dryRun: true })
    expect(r.text).toContain('试运行，没有写入：')
    expect(r.text).toContain('会改文件夹 assets/ 的默认值')
    expect(r.text).toContain('  阶段：（空） → runtime')
    expect(r.text).toContain('  校验：exempt → （空）')
    seen = []
    const done = await call('bb_folder', { path: 'assets', review: 'exempt' })
    expect(sent()).toEqual({ path: 'assets', set: { review: 'exempt' } })
    expect(done.text).toContain('已改文件夹 assets/ 的默认值')
    expect(done.text).not.toContain('试运行')
  })
  it('applyToExisting: says how many were changed, what changed counted by kind, the first few, and the failures', async () => {
    const dry = await call('bb_folder', { path: 'assets', applyToExisting: true, only: ['stage'], dryRun: true })
    expect(sent()).toEqual({ path: 'assets', applyToExisting: true, only: ['stage'], dryRun: true })
    expect(dry.text).toContain('已有的 477 个资产：会改 462 个，14 个没有差别，1 个失败')
    expect(dry.text).toContain('  阶段：production → runtime ×12')
    expect(dry.text).toContain('  标签：加上 成品 ×3')
    expect(dry.text).toContain('  会改 assets/ui/icon_0.png')
    expect(dry.text.match(/  会改 assets/g)).toHaveLength(10)
    expect(dry.text).toContain('… 还有 2 个（--json 给出全部，带每处改之前的值）')
    expect(dry.text).toContain('× assets/gone.png：gone.png 的记录刚被别处改过，请再试一次')
    expect(dry.isError).toBe(true)
    seen = []
    const done = await call('bb_folder', { path: 'assets', applyToExisting: true })
    expect(sent()).toEqual({ path: 'assets', applyToExisting: true })
    expect(done.text).toContain('已有的 477 个资产：改了 462 个')
    expect(done.text).not.toContain('的阶段和所在文件夹的默认值不同')
  })
  it('refuses a request that contradicts itself before sending anything', async () => {
    for (const args of [{ path: 'assets', stage: 'runtime', clear: ['stage'] }, { path: 'assets', only: ['stage'] }]) {
      seen = []
      const r = await call('bb_folder', args)
      expect(r.isError).toBe(true)
      expect(seen.some(s => s.url.endsWith('/folders/defaults'))).toBe(false)
    }
  })
})

describe('bb_health adds the stage hint (ADR-092)', () => {
  const group = { from: 'assets', stage: 'runtime', count: 462, stages: { production: 460, reference: 2 }, assets: Array.from({ length: 20 }, (_x, i) => ({ id: ID1, path: `assets/ui/icon_${i}.png`, stage: 'production' })) }
  it('after the issues: how many differ, grouped by the folder that sets the default, a few of them, what to do', async () => {
    differing = { total: 462, groups: [group], truncated: true }
    const r = await call('bb_health')
    expect(r.text).toContain(`[error] missing-file ${ID1} props/chest.glb`)
    expect(r.text).toContain('提示：462 个资产的阶段和所在文件夹的默认值不同（默认值不是强制的，有意的就不用管）')
    expect(r.text).toContain('  文件夹 assets/ 默认 runtime：462 个不同（production×460 reference×2）')
    expect(r.text.match(/ 阶段=production/g)).toHaveLength(10)
    expect(r.text).toContain('    … 还有 452 个')
    expect(r.text).toContain('  要把它们全部改成默认值（有意不同的也会被改）：folder assets，加上 applyToExisting、only=stage；先加 dryRun 看会改什么。只改其中几个：用 apply 逐个写阶段')
    expect(r.isError).toBeFalsy()
  })
  it('nothing differs, or the server is one from before: just the issues', async () => {
    differing = { total: 0, groups: [], truncated: false }
    expect((await call('bb_health')).text).not.toContain('提示')
    differing = null // 404 from the fake
    const old = await call('bb_health')
    expect(old.isError).toBeFalsy()
    expect(old.text).toContain('1 个资产上共 1 条问题')
  })
  it('a type filter, or levels without the hint level, leave the hint out; one asset can be asked about', async () => {
    differing = { total: 462, groups: [group], truncated: true }
    for (const args of [{ type: ['missing-file'] }, { level: ['error', 'warning'] }]) {
      seen = []
      expect((await call('bb_health', args)).text).not.toContain('提示')
      expect(seen.some(s => s.url.includes('/folders/differing'))).toBe(false)
    }
    seen = []
    expect((await call('bb_health', { level: ['info'] })).text).toContain('提示：462 个资产')
    seen = []
    await call('bb_health', { ref: ID1 })
    expect(seen.find(s => s.url.includes('/folders/differing'))!.url).toBe(`/libraries/${LIB}/folders/differing?assetId=${ID1}`)
  })
})

describe('resolveAssetId parked missing safety (ADR-100)', () => {
  it('refuses with 409 conflict when a path matches both a live asset and a parked missing asset, and resolves parked-only paths', async () => {
    const fakeClient = {
      search: async () => ({ items: [summary({ id: ID1, path: 'ui/icon.png' })], total: 1, cursor: null }),
      issues: {
        list: async () => ({
          issues: [{ id: `missing-file:${ID2}`, type: 'missing-file', level: 'error', assetId: ID2, path: 'ui/icon.png', details: { originalPath: 'ui/icon.png', pathTaken: true }, foundAt: '2026-12-03T00:00:00Z' }],
          assets: {}, assetCount: 1, total: 1
        })
      }
    } as unknown as import('@bowerbird/schema').ApiClient
    await expect(resolveAssetId(fakeClient, LIB, 'ui/icon.png')).rejects.toMatchObject({ status: 409, code: 'conflict' })

    const parkedOnlyClient = {
      search: async () => ({ items: [], total: 0, cursor: null }),
      issues: fakeClient.issues
    } as unknown as import('@bowerbird/schema').ApiClient
    expect(await resolveAssetId(parkedOnlyClient, LIB, 'ui/icon.png')).toBe(ID2)
  })
})

describe('stdio', () => {
  it('answers the calls it already received when stdin ends, then stops', async () => {
    const { PassThrough } = await import('node:stream')
    const { runMcpServer } = await import('./index.js')
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let out = ''
    stdout.on('data', d => { out += String(d) })
    const done = runMcpServer({ locale: 'zh-CN', baseUrl, actor: 'smoke', stdin, stdout })
    const send = (m: object) => stdin.write(JSON.stringify(m) + '\n')
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bb_vocabulary', arguments: {} } })
    stdin.end()
    await done
    const replies = out.trim().split('\n').map(l => JSON.parse(l) as { id?: number; result?: { content?: Array<{ text: string }> } })
    const call = replies.find(r => r.id === 2)
    expect(call, out).toBeDefined()
    expect(call!.result!.content![0]!.text).toContain('宝箱×12')
  })
})

describe('actor', () => {
  it('prefixes agent: and percent-encodes non-ASCII names', () => {
    expect(agentActor('modeler')).toBe('agent:modeler')
    expect(agentActor('agent:cutter')).toBe('agent:cutter')
    expect(agentActor(undefined)).toBe('agent:unnamed')
    expect(agentActor('建模')).toBe('agent:%E5%BB%BA%E6%A8%A1')
  })
})
