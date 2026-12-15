import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { BowerbirdApiError, type ApiClient } from '@bowerbird/schema'
import { expect, it } from 'vitest'
import { capability, type CapContext } from './capabilities.js'
import { errorText } from './resolve.js'
import { capContext, createMcpServer } from './tools.js'

const id = '00000000-0000-7000-8000-000000000001'
const asset = {
  id, name: '红色宝箱.png', path: '道具/红色宝箱.png', format: 'image', stage: 'runtime', review: 'pending',
  tags: ['金色'], flags: [], autoTags: [], size: 123, hash: 'abc', tech: {}, issues: [], checks: [],
  relations: { outgoing: [], incoming: [] }, unresolvedRefs: []
}
const baseUrl = 'http://localhost'
const job = { id: 'j1', kind: 'create', status: 'running', progress: 0.5, outputs: [] }

function context(local = false): CapContext {
  const client = {
    search: async () => ({ items: [asset], total: 1 }),
    assets: {
      get: async () => asset,
      summary: async () => ({ image: '/preview' }),
      lineage: async () => ({ center: id, nodes: [asset], edges: [], missing: [], provenance: {} }),
      register: async () => ({ asset, newTags: [] }),
      apply: async () => ({ results: [{ index: 0, id, changed: false, changes: [] }], newTags: [] }),
      fileUrl: () => '/file',
      remove: async () => { throw new BowerbirdApiError(409, 'referenced', '插件原文') },
      untrack: async () => ({ trashId: 't', referrers: [] })
    },
    libraries: {
      get: async () => ({ root: process.cwd(), isLocal: local }),
      rescan: async () => ({}),
      versionStore: async () => ({ store: { displayName: '版本库', id: 'v' }, unused: [], status: { ready: true, dirty: true } }),
      syncVersionStore: async () => ({ conflicts: [], pulled: 2, pushed: 1 }),
      vocabulary: async () => ({ stages: [], reviews: [], formats: [], relationTypes: [], tags: [], methods: [], actors: [], templates: [], designObjects: [] })
    },
    relations: { retarget: async () => ({ applied: false, affected: [] }) },
    issues: {
      list: async () => ({ assetCount: 0, total: 0, issues: [] }),
      resolveMany: async () => ({ resolved: ['a'], failed: [{ id: 'b', message: '插件原文' }] })
    },
    folders: {
      differing: async () => ({ total: 0 }),
      defaults: async () => ({ path: '道具', changes: [], assets: 1, effective: { from: {} }, libraryStage: 'production' })
    },
    creators: { run: async () => job, list: async () => ({ creators: [] }) },
    plugins: { list: async () => ({ plugins: [] }) },
    actions: { forSelection: async () => ({ actions: [] }), run: async () => job }
  } as unknown as ApiClient
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000003', 'hex')
  return {
    client, locale: 'en', library: async () => id, surface: 'mcp', baseUrl, cwd: process.cwd(),
    actor: 'agent:test', actorHeader: 'test',
    fetch: async (_, init) => new Response(new Headers(init?.headers).get('Accept-Language'), { headers: { 'Content-Type': 'image/png' } }),
    renderer: Object.assign(async () => png, {
      build: async () => ({ files: [{ name: asset.name, data: png }], summary: { lines: [], data: {}, warnings: ['插件原文'] } })
    })
  }
}

const cases: [string, Record<string, unknown>, string][] = [
  ['search', {}, 'Showing 1 of about 1'],
  ['get', { ref: id }, 'Path=道具/红色宝箱.png'],
  ['trace', { ref: id }, 'Centre ' + id],
  ['add', { files: ['不存在.png'] }, 'File not found:'],
  ['apply', { items: [{ id }], dryRun: true }, 'Dry run, nothing written: Items: 1'],
  ['tag', { refs: [id], add: ['金色'] }, 'Items: 1'],
  ['retarget', { from: id, to: id }, 'Preview only. No changes made. Set apply=true to proceed'],
  ['export', { refs: [id] }, 'URL: http://localhost/file'],
  ['render', { ref: id }, 'Rendered at 2×3: 红色宝箱.png'],
  ['build', { ref: id }, 'Warning: 插件原文\nDid not write 道具/红色宝箱.png'],
  ['health', {}, 'Affected assets: 0. Total issues: 0'],
  ['resolve', { ids: ['a', 'b'], action: 'ignore' }, 'Resolved: 1. Unresolved: 1\n  × b: 插件原文'],
  ['changes', {}, 'Files to commit:\n  道具/红色宝箱.png'],
  ['rescan', { path: '道具' }, 'Scan started 道具'],
  ['version-store', {}, 'Status: Ready (uncommitted changes)'],
  ['sync', {}, 'Sync complete. Versions pulled: 2, pushed: 1'],
  ['rm', { refs: [id] }, '插件原文 (add --force to confirm deletion)'],
  ['untrack', { refs: [id] }, 'from the library. The .bmeta file is in the trash'],
  ['create', {}, 'No creators available'],
  ['create', { creator: 'test' }, 'Progress=50%\nCheck progress: create --job j1'],
  ['action', { refs: [id] }, 'No actions are available'],
  ['action', { refs: [id], action: 'test' }, 'Job j1'],
  ['vocabulary', {}, 'Stages:'],
  ['folder', { path: '道具' }, 'Defaults set here:']
]

it.each(cases)('renders %s in English with %j', async (name, args, expected) => {
  const result = await capability(name)!.run(context(), args)
  expect(result.text).toContain(expected)
})

it('keeps asset names, paths and tags intact and sends the locale when fetching an overview', async () => {
  const result = await capability('get')!.run(context(), { ref: id, image: true })
  expect(result.text).toContain('红色宝箱.png  ' + id)
  expect(result.text).toContain('Path=道具/红色宝箱.png')
  expect(result.text).toContain('Tags=金色')
  expect(result.images?.[0]?.data).toBe(Buffer.from('en').toString('base64'))
})

it('bb_get requests an English summary and uses the text returned by the summary endpoint', async () => {
  const en = 'The image measures 40×40.'
  const seen: string[] = []
  const server = createMcpServer({ baseUrl, library: id, locale: 'en', fetch: async (url, init) => {
    seen.push(new Headers(init?.headers).get('Accept-Language')!)
    return Response.json(String(url).endsWith('/summary') ? { text: en, image: null } : {
      ...asset, provenance: { method: 'manual', by: 'user:test', at: '2026-01-01T00:00:00Z',
        note: '新版本', noteI18n: { source: '新版本', translations: { en: 'New version' } } }
    })
  } })
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  try {
    const result = await client.callTool({ name: 'bb_get', arguments: { ref: id } })
    expect(JSON.stringify(result.content)).toContain('New version')
    expect(JSON.stringify(result.content)).not.toContain('新版本')
    expect(seen).toEqual(['en', 'en'])
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(`Summary: ${en}`) }])
  } finally { await client.close() }
})

it('reports registered, failed and unprocessed files separately', async () => {
  const ctx = context(true)
  const files = [asset.path, '../不存在.png', '后续.png', '末尾.png']
  const result = await capability('add')!.run(ctx, { files })
  expect(result.failed).toBe(true)
  expect(result.text).toContain('Registered ' + id)
  expect(result.text).toContain('Could not register ../不存在.png: File not found:')
  expect(result.text).toContain('Not processed: 后续.png, 末尾.png\nAlready registered and still in the library: 1')
})

it('keeps the Chinese error message and renders the validation error in the caller’s language', async () => {
  const error = await capability('render')!.run(context(), { ref: id, size: '坏' }).catch(e => e)
  expect(error).toMatchObject({ code: 'validation_failed', message: '尺寸要写成 宽x高 或一个数（1 到 8192）：坏' })
  expect(errorText(error)).toContain('Specify the size as widthxheight or a single number (1 to 8192)')
})

it.each([['en', 'Error: validation_failed: Specify tags with --add or --remove.'], ['zh-CN', '错误：validation_failed: 用 --add 或 --remove 给出标签']] as const)(
  'wraps MCP errors in %s', async (locale, text) => {
    const server = createMcpServer({ baseUrl, library: id, locale, fetch: async () => Response.json({}) })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    try {
      const result = await client.callTool({ name: 'bb_tag', arguments: { refs: [id] } })
      expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text }] })
    } finally { await client.close() }
  }
)

it('preserves the original Chinese preview and sync text with or without an explicit locale', async () => {
  for (const locale of [undefined, 'zh-CN'] as const) {
    const ctx = { ...context(), locale }
    const preview = await capability('retarget')!.run(ctx, { from: id, to: id })
    expect(preview.text).toBe('预览（没有执行；加上 apply 执行）：0 条关系')
    const sync = await capability('sync')!.run(ctx, {})
    expect(sync.text).toBe('已同步：拉下 2 个版本，推上 1 个版本')
    expect(sync.data).toEqual((await capability('sync')!.run(context(), {})).data)
  }
})

it.each(['en', undefined] as const)('requests vocabulary and summary in the capability language (%s)', async locale => {
  const ctx = capContext({ baseUrl, surface: 'mcp', library: id, locale, fetch: async (url, init) => {
    const en = new Headers(init?.headers).get('Accept-Language') === 'en'
    if (String(url).includes('/vocabulary')) return Response.json({
      stages: [{ id: 'reference', name: 'Reference', description: en ? 'Collected inspiration' : '收集来的灵感' }],
      reviews: [{ id: 'pending', name: 'Pending', description: en ? 'Awaiting review' : '尚未校验' }],
      formats: [], relationTypes: [], tags: [], methods: [], actors: [], templates: [], designObjects: []
    })
    if (String(url).endsWith('/summary')) return Response.json({ image: null, imageMissingReason: en ? 'The summary image has not been rendered yet.' : '概览图还没有渲染，有人打开页面后才会生成' })
    return Response.json(asset)
  } })
  const vocabulary = await capability('vocabulary')!.run(ctx, {})
  expect(vocabulary.text).toContain(locale ? 'Collected inspiration' : '收集来的灵感')
  expect(vocabulary.text).toContain(locale ? 'Awaiting review' : '尚未校验')
  expect((await capability('get')!.run(ctx, { ref: id })).text).toContain(locale ? 'The summary image has not been rendered yet.' : '概览图还没有渲染，有人打开页面后才会生成')
})

it('uses each plugin’s own translations for lists and forms, preserving original data and untranslated plugins', async () => {
  const ctx = context()
  const params = { properties: { size: { title: '尺寸', description: '大小', default: '尺寸' } } }
  const common = { id: 'test', pluginId: 'scene', pluginName: '场景', params }
  const creator = { ...common, displayName: '新建场景', inputs: [] }
  const action = { ...common, title: '裁掉透明边' }
  Object.assign(ctx.client, {
    plugins: { list: async () => ({ plugins: [{ id: 'scene', l10n: { en: { 新建场景: 'New scene', 裁掉透明边: 'Trim transparent edges', 尺寸: 'Size', 大小: 'Dimensions' } } }] }) },
    creators: { list: async () => ({ creators: [creator, { ...creator, pluginId: 'other' }] }) },
    actions: { forSelection: async () => ({ actions: [action, { ...action, pluginId: 'other' }] }) }
  })
  for (const [name, original, translated] of [['create', creator, 'New scene'], ['action', action, 'Trim transparent edges']] as const) {
    const run = () => capability(name)!.run(ctx, { refs: [id] })
    ctx.locale = 'en'
    const result = await run()
    expect(result.text).toContain(translated)
    expect(result.data).toMatchObject([
      { params: { properties: { size: { title: 'Size', description: 'Dimensions', default: '尺寸' } } } },
      { ...original, pluginId: 'other' }
    ])
    ctx.locale = 'zh-CN'
    expect((await run()).data).toEqual([original, { ...original, pluginId: 'other' }])
  }
})

it.each([['zh-CN', '目标=', '查看进度'], ['en', 'Target=', 'Check progress']] as const)('resolves the action target in %s', async (locale, label, progress) => {
  const ctx = context()
  const selected = '00000000-0000-7000-8000-000000000002'
  const item = { id: 'test:place', title: 'Place', pluginId: 'test', pluginName: 'Test' }
  ctx.client.actions.forSelection = async () => ({ actions: [{ ...item, target: { formats: ['scene', 'doc'] } }] })
  const list = await capability('action')!.run({ ...ctx, locale }, { refs: [selected] })
  expect(list.text).toContain(locale === 'en' ? 'Target required: scene|doc' : '需要目标：scene|doc')
  ctx.client.actions.run = async (_, action, body) => {
    expect(action).toBe('test:place')
    expect(body).toEqual({ ids: [selected], target: id })
    return job as never
  }
  const result = await capability('action')!.run({ ...ctx, locale }, { action: 'test:place', refs: [selected], target: locale === 'en' ? asset.path : id })
  expect(result.text).toContain(label + id)
  ctx.client.actions.forSelection = async () => ({ actions: [item] })
  ctx.client.actions.run = async (_, __, body) => {
    expect(body).toEqual({ ids: [selected] })
    return job as never
  }
  const plain = await capability('action')!.run({ ...ctx, locale }, { action: item.id, refs: [selected], target: id })
  expect(plain.text).not.toContain(label)
  expect(result.text).toContain(progress)
})
