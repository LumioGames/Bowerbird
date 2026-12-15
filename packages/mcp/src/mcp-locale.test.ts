import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Locale } from '@bowerbird/schema'
import { CAPABILITIES, createMcpServer, inputSchema, localizeCapability, runMcpServer, type Capability } from './index.js'
import { en, instructions } from './capability-text.en.js'

function structure(value: unknown) {
  return JSON.parse(JSON.stringify(value, (key, v) =>
    (key === 'title' || key === 'description') && typeof v === 'string' ? undefined : v))
}

// Walk the public schema independently of the translation code, including CLI-only arguments.
function descriptions(cap: Capability) {
  const schema = inputSchema({ ...cap, args: cap.args.map(a => ({ ...a, only: undefined })) })
  const result: Record<string, string> = {}
  function walk(node: z.core.JSONSchema.JSONSchema, path: string) {
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      if (typeof child === 'object') visit(child, path ? path + '.' + key : key)
    }
    if (node.items && typeof node.items === 'object' && !Array.isArray(node.items)) visit(node.items, path + '[]')
    const extra = node.additionalProperties
    if (typeof extra === 'object' && extra.properties) visit(extra, path + '.*')
    for (const branch of node.anyOf ?? []) if (typeof branch === 'object') walk(branch, path)
  }
  function visit(node: z.core.JSONSchema.JSONSchema, path: string) {
    result[path] = node.description ?? ''
    walk(node, path)
  }
  walk(z.toJSONSchema(z.object(schema), { io: 'input' }), '')
  return result
}

function translation(source: string, english: string) {
  expect(english.trim()).toMatch(/[a-z]/i)
  expect(english).not.toMatch(/\p{Script=Han}/u)
  for (const [token] of source.matchAll(/`[^`]+`/g)) expect(english).toContain(token)
}

it('covers exactly the 22 capabilities and every argument path, preserving quoted identifiers', () => {
  expect(CAPABILITIES).toHaveLength(22)
  expect(Object.keys(en).sort()).toEqual(CAPABILITIES.map(c => c.name).sort())
  for (const cap of CAPABILITIES) {
    expect(localizeCapability(cap, 'zh-CN')).toBe(cap)
    const english = localizeCapability(cap, 'en')
    const args = descriptions(english)
    const original = descriptions(cap)
    expect(Object.keys(args).sort()).toEqual(Object.keys(original).sort())
    expect(en[cap.name]).toEqual({ title: english.title, summary: english.summary, args })
    translation(cap.title, english.title)
    translation(cap.summary, english.summary)
    for (const [path, source] of Object.entries(original)) translation(source, args[path]!)
    expect(structure(english.args.map(({ schema, itemDescription, ...a }) => a))).toEqual(structure(cap.args.map(({ schema, ...a }) => a)))
  }
})

it('keeps review authority, defaults and write limits visible to agents', () => {
  const help = (name: string) => descriptions(localizeCapability(CAPABILITIES.find(c => c.name === name)!, 'en'))
  const add = help('add')
  const apply = help('apply')
  for (const stage of [add.stage, apply['items[].stage'], help('folder').stage]) {
    for (const term of ['reference', 'production', 'runtime', 'Check review status for approval', 'may still be unapproved']) {
      expect(stage).toContain(term)
    }
  }
  expect(add.stage).toContain('folder default')
  for (const review of [add.review, apply['items[].review']]) {
    for (const term of ['exempt', 'pending', 'Only human reviewers', 'approved', 'rejected', 'cannot set']) expect(review).toContain(term)
  }
  expect(en.apply!.summary).toContain('no extra writes')
  expect(en.retarget!.summary).toContain('only when apply=true')
  expect(en.render!.summary).toContain('read-only')
  expect(en.render!.summary).toContain('up to 24 frames')
  expect(en.build!.summary).toContain('Writes to the library')
})

async function start(locale: Locale, seen: string[] = []) {
  const mcp = createMcpServer({
    locale, baseUrl: 'http://localhost', fetch: async (_, init) => {
      seen.push(new Headers(init?.headers).get('Accept-Language')!)
      return Response.json({}, { status: 404 })
    }
  })
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([mcp.connect(a), client.connect(b)])
  return client
}

it('isolates simultaneous servers, preserves Chinese and changes only documentation in all 19 tools', async () => {
  const seen: string[] = []
  const zh = await start('zh-CN', seen)
  const english = await start('en', seen)
  const ja = await start('ja', seen)
  const ko = await start('ko')
  try {
    const original = (await zh.listTools()).tools
    const tools = (await english.listTools()).tools
    expect(tools).toHaveLength(19)
    expect(structure(tools)).toEqual(structure(original))
    expect((await ja.listTools()).tools).toEqual(tools)
    expect((await ko.listTools()).tools).toEqual(tools)
    expect(english.getInstructions()).toBe(instructions)
    expect(zh.getInstructions()).toContain('登记之前先搜索')
    for (const [i, cap] of CAPABILITIES.filter(c => c.mcp !== false).entries()) {
      const text = en[cap.name]!
      expect(original[i]).toMatchObject({ name: 'bb_' + cap.name, title: cap.title, description: cap.summary })
      expect(tools[i]).toMatchObject({ name: 'bb_' + cap.name, title: text.title, description: text.summary })
      expect(JSON.stringify(tools[i])).not.toMatch(/\p{Script=Han}/u)
      for (const arg of cap.args.filter(a => a.only !== 'cli')) {
        expect(original[i]!.inputSchema.properties?.[arg.name]).toMatchObject({ description: arg.description })
        expect(tools[i]!.inputSchema.properties?.[arg.name]).toMatchObject({ description: text.args[arg.name] })
      }
    }
    const items = tools.find(t => t.name === 'bb_apply')!.inputSchema.properties!.items
    expect(JSON.stringify(items)).toContain('Only human reviewers')
    expect(JSON.stringify(items)).toContain('A runtime asset may still be unapproved')
    expect(JSON.stringify(items)).toContain('consulted only, no update alerts')
    for (const client of [english, ja, zh]) await client.callTool({ name: 'bb_vocabulary', arguments: {} })
    expect(seen).toEqual(['en', 'ja', 'zh-CN'])
  } finally {
    await Promise.all([zh, english, ja, ko].map(c => c.close()))
  }
})

it('resolves the stdio language once before serving requests', async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let out = ''
  stdout.on('data', d => { out += String(d) })
  try {
    vi.stubEnv('BOWERBIRD_LANG', 'fr')
    await expect(runMcpServer({ stdin, stdout })).rejects.toThrow(/zh-CN, en, ja, ko/)
    vi.stubEnv('BOWERBIRD_LANG', 'ja')
    const done = runMcpServer({ stdin, stdout })
    vi.stubEnv('BOWERBIRD_LANG', 'zh-CN')
    stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n')
    await done
    expect(JSON.parse(out).result.tools[0].description).toBe(en.search!.summary)
  } finally {
    vi.unstubAllEnvs()
  }
})
