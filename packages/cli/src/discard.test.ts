/** Exercise both clients through Fastify's in-process HTTP transport, including the real disk/index. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createHub, type Hub } from '@bowerbird/core'
import { buildApp, startServer } from '@bowerbird/server'
import { AssetResponse, AssetSummaryResponse, CleanDiscardedResponse, createApiClient, LibraryResponse, LineageResponse, SearchResponse } from '@bowerbird/schema'
import { createMcpServer, runMcpServer } from '@bowerbird/mcp'
import { run } from './program.js'

let dir: string, root: string, lib: string, id: string, other: string
let hub: Hub, app: Awaited<ReturnType<typeof buildApp>>
const baseUrl = 'http://localhost'
const transport: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  const res = await app.inject({
    method: request.method as 'GET' | 'POST' | 'DELETE', url: url.pathname + url.search,
    headers: Object.fromEntries(request.headers), payload: request.body ? await request.text() : undefined
  })
  return new Response(res.body, { status: res.statusCode })
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-discard-'))
  root = path.join(dir, 'lib')
  fs.mkdirSync(root)
  hub = await createHub({ home: path.join(dir, 'home'), watch: false, processing: false, builtinPluginDirs: [] })
  lib = (await hub.addLibrary(root)).id
  const svc = await hub.library(lib)
  await svc.ready?.()
  for (const name of ['a.png', 'b.png']) {
    const res = await svc.register({ fields: {}, file: { name, data: Buffer.from(name) } }, { actor: 'user:tester', isLocal: true })
    if (name === 'a.png') id = res.asset!.id
    else other = res.asset!.id
  }
  app = await buildApp({ hub, host: '127.0.0.1' })
})
afterEach(async () => { await app?.close(); await hub?.close(); fs.rmSync(dir, { recursive: true, force: true }) })

async function bb(...args: string[]) {
  const lines: string[] = []
  const code = await run([...args, '--library', lib], {
    out: s => lines.push(s), err: s => lines.push(s), cwd: root, fetch: transport,
    env: { BOWERBIRD_URL: baseUrl, BOWERBIRD_LANG: 'zh-CN' }, createHub, startServer, runMcpServer
  })
  return { code, text: lines.join('\n') }
}

it('CLI applies a JSONL mark, resolves discarded paths, previews all and cleans a restricted selection', async () => {
  const file = path.join(dir, 'items.jsonl')
  fs.writeFileSync(file, ['a.png', 'b.png'].map(path => JSON.stringify({ path, discarded: true })).join('\n'))
  expect((await bb('apply', file, '--dry-run')).text).toContain('废弃')
  expect((await bb('apply', file)).code).toBe(0)
  expect((await bb('get', 'a.png')).text).toContain('已废弃')
  const empty = await bb('rm', '--discarded')
  expect(empty.code).not.toBe(0)
  expect(empty.text).toContain('--all')
  expect((await bb('rm', '--all', '--discarded', 'a.png')).code).not.toBe(0)
  expect((await bb('rm', '--all', 'a.png')).code).not.toBe(0)
  expect((await bb('rm', '--discarded', '--all', '--dry-run')).text).toContain('会移入回收站 2 个')
  expect((await bb('rm', '--discarded', 'a.png', '--dry-run', '--lang', 'en')).text).toContain('Would move 1')
  expect(fs.existsSync(path.join(root, 'a.png'))).toBe(true)
  const done = await bb('rm', '--discarded', 'a.png', '--json')
  expect(CleanDiscardedResponse.parse(JSON.parse(done.text))).toMatchObject({ dryRun: false, trashed: 1, skipped: 0 })
  expect(fs.existsSync(path.join(root, 'a.png'))).toBe(false)
  expect(fs.existsSync(path.join(root, 'b.png'))).toBe(true)
  expect((await bb('rm')).code).not.toBe(0)
  expect((await bb('rm', 'b.png', '--dry-run')).code).not.toBe(0)
  expect(fs.existsSync(path.join(root, 'b.png'))).toBe(true)
})

it.each(['zh-CN', 'en'] as const)('MCP %s marks, looks up and traces, but has no cleanup tool', async locale => {
  const server = createMcpServer({ baseUrl, library: lib, actor: 'modeler', locale, fetch: transport })
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'bb_' + name, arguments: args })
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    return (result.content as Array<{ text: string }>)[0]!.text
  }
  try {
    const names = (await client.listTools()).tools.map(tool => tool.name)
    expect(names.filter(n => /clean|rm$|trash|delete/.test(n))).toEqual([])
    const items = [{ id, discarded: { note: 'draft' } }]
    const label = locale === 'en' ? 'Discarded' : '已废弃'
    await call('apply', { items, dryRun: true })
    expect(await call('apply', { items })).toContain(locale === 'en' ? 'Discarded' : '废弃')
    expect(await call('search', {})).not.toContain('a.png')
    expect(await call('search', { query: ['is:discarded'] })).toContain(label)
    expect(await call('get', { ref: 'a.png' })).toContain('agent:modeler')
    expect(await call('get', { ref: id })).toContain(label)
    expect(await call('trace', { ref: id })).toContain(label)
    await call('apply', { items: [{ id, discarded: false }] })
    expect(await call('search', {})).toContain('a.png')
  } finally { await client.close() }
})

it('HTTP validates cleanup scope, passes the actor and exposes hidden issues without opening a port', async () => {
  const api = createApiClient({ baseUrl, actor: 'agent:test', fetch: transport })
  await api.assets.apply(lib, { items: [{ id, discarded: true }] })
  const detail = AssetResponse.parse(await api.assets.get(lib, id))
  expect(detail.discarded?.by).toBe('agent:test')
  expect(AssetResponse.parse(await api.assets.get(lib, other)).discarded).toBeNull()
  expect(AssetSummaryResponse.safeParse(detail).success).toBe(false)
  const hits = SearchResponse.parse(await api.search(lib, { q: 'is:discarded' }))
  expect(hits.items.map(s => s.discarded)).toEqual([true])
  expect(LineageResponse.parse(await api.assets.lineage(lib, id)).nodes[0]?.discarded).toBe(true)
  expect(LibraryResponse.parse(await api.libraries.get(lib)).counts.discarded).toBe(1)
  expect((await api.issues.list(lib, { includeDiscarded: true })).hiddenDiscarded).toBe(0)
  const preview = await api.discarded.clean(lib, { ids: [id], dryRun: true, force: true })
  expect(CleanDiscardedResponse.parse(preview)).toMatchObject({ trashed: 1, dryRun: true, batch: null })
  for (const payload of [{ ids: ['no'] }, { id }, { dryRun: 'false' }]) {
    expect((await app.inject({ method: 'POST', url: '/api/v1/libraries/' + lib + '/discarded/clean', payload })).statusCode).toBe(400)
  }
  expect(fs.existsSync(path.join(root, 'a.png'))).toBe(true)
})

it('HTTP and CLI report blockers, force only on request, and show the hidden issue count', async () => {
  const api = createApiClient({ baseUrl, actor: 'user:tester', fetch: transport })
  await api.relations.add(lib, other, { type: 'uses', to: id, slot: 'map.png' })
  await api.assets.apply(lib, { items: [{ id, discarded: true }] })
  const preview = CleanDiscardedResponse.parse(await api.discarded.clean(lib, { dryRun: true }))
  expect(preview).toEqual({
    dryRun: true, trashed: 0, rewired: 0, skipped: 1, batch: null,
    reasons: [{ id, path: 'a.png', reason: 'in_use', usedBy: [{ id: other, path: 'b.png', type: 'uses', slot: 'map.png' }] }]
  })
  await expect(api.assets.remove(lib, id)).rejects.toMatchObject({ code: 'referenced', details: { referrers: [other] } })
  expect((await bb('rm', '--discarded', '--all', '--dry-run')).text).toContain('b.png (uses, ' + other + ')')
  expect((await bb('rm', '--discarded', '--all', '--force', '--lang=en')).text).toContain('Moved 1 to trash')
  expect((await api.issues.list(lib, { type: ['broken-reference'] })).total).toBe(1)
  await api.assets.apply(lib, { items: [{ id: other, discarded: true }] })
  expect(await api.issues.list(lib, { type: ['broken-reference'] })).toMatchObject({ total: 0, hiddenDiscarded: 1 })
  expect((await bb('health', '--type', 'broken-reference')).text).toContain('已隐藏废弃资产上的 1 条问题')
  const full = await bb('health', '--type', 'broken-reference', '--include-discarded', '--json')
  expect(JSON.parse(full.text)).toMatchObject({ total: 1, hiddenDiscarded: 0 })
  expect(JSON.parse((await bb('health', '--ref', other, '--json')).text)).toMatchObject({ total: 1, hiddenDiscarded: 0 })
  const resolve = ['resolve', '--type', 'broken-reference', '--action', 'remove-relation', '--json']
  expect(JSON.parse((await bb(...resolve)).text).resolved).toHaveLength(0)
  expect(JSON.parse((await bb(...resolve, '--include-discarded')).text).resolved).toHaveLength(1)
})
