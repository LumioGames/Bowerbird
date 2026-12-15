import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { buildApp, lanWarning } from '@bowerbird/server'
import { VersionStoreInfo, LocalizedMessage, localizeMessage, type JobInfo, type IssuesResponse, type VersionView } from '@bowerbird/schema'
import { makeGlb, makeWav } from '@bowerbird/plugin-sdk/testing'
import { jobMessage } from '@bowerbird/plugin-sdk'
import { createMcpServer } from '@bowerbird/mcp'
import { writePlugin, libraryJson } from '../../packages/core/src/plugins/__tests__/helpers.js'
import { run } from '../../packages/cli/src/program.js'

// Resolve the SDK from its consumer. The workspace root doesn't depend on it.
const requireMcp = createRequire(new URL('../../packages/mcp/package.json', import.meta.url))
const { Client } = requireMcp('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = requireMcp('@modelcontextprotocol/sdk/inMemory.js')

function english(where: string, value: string) {
  const label = `${where} [en] ${value}`
  expect(value, label).toMatch(/[a-z]/i)
  expect(value, label).not.toMatch(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u)
}
function pair(where: string, en: string, zh: string) {
  english(where, en)
  expect(zh, `${where} [zh-CN] ${zh}`).toMatch(/\p{sc=Han}/u)
  expect(en).not.toBe(zh)
}

const repo = path.resolve(import.meta.dirname, '../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-messages-'))
const root = path.join(tmp, 'library')
const missing = '01900000-0000-7000-8000-000000000001'
const ctx = { actor: 'user:test', isLocal: true } as const
let hub: Hub
let app: Awaited<ReturnType<typeof buildApp>>
let lib: string, base: string, trash: string
const ids: Record<string, string> = {}
const get = async (route: string, lang: string) => {
  const res = await app.inject({ url: base + route, headers: { 'accept-language': lang } })
  expect(res.statusCode, res.body).toBe(200)
  return res.json()
}

beforeAll(async () => {
  // Keep the sample library metadata and UI assets. Unrelated media (notably
  // the 16K map) need not compete with the jobs under test during the first scan.
  const fixture = path.join(repo, 'fixtures/xingluo')
  fs.cpSync(fixture, root, {
    recursive: true,
    filter: file => ['', '.bowerbird', 'ui'].includes(path.relative(fixture, file).split(path.sep)[0]!)
  })
  const config = path.join(root, '.bowerbird/library.json')
  const library = JSON.parse(fs.readFileSync(config, 'utf8'))
  // The older fixture predates the scene plugin.
  const scene = JSON.parse(fs.readFileSync(path.join(repo, 'plugins/scene/package.json'), 'utf8'))
  library.plugins['bowerbird.scene'] = '^' + scene.version
  fs.writeFileSync(config, JSON.stringify(library))
  hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(repo, 'plugins')], watch: false })
  lib = (await hub.addLibrary(root)).id
  base = '/api/v1/libraries/' + lib
  const svc = await hub.library(lib)
  app = await buildApp({ hub, host: '127.0.0.1' })
  // light-my-request omits the writable flag checked by the SSE disconnect guard.
  app.addHook('onRequest', async request => { Object.assign(request.raw.socket, { writable: true }) })
  await svc.ready?.()
  async function add(name: string, data: Uint8Array | string = name) {
    const res = await svc.register({ fields: {}, file: { name, data: Buffer.from(data) } }, ctx)
    return ids[name] = res.asset!.id
  }
  const a = await add('alpha.txt')
  await add('beta.txt')
  await svc.apply({ items: [{ id: a, tags: { add: ['blue', 'green'] } }] }, ctx)
  trash = (await svc.trash(await add('old.txt'), { force: false }, ctx)).trashId
  await add('old.txt', 'replacement')
  for (const kind of ['uses', 'cycle']) {
    const draft = await add(kind + '/draft.txt')
    const output = await add(kind + '.txt')
    await svc.addRelation(output, { type: kind === 'uses' ? 'uses' : 'source', to: draft }, ctx)
    await svc.apply({ items: [{ id: draft, discarded: true }] }, ctx)
    if (kind === 'cycle') {
      // Simulate a sidecar edited outside the app, as in the kernel discard tests.
      const file = path.join(root, 'cycle/draft.txt.bmeta')
      const meta = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.writeFileSync(file, JSON.stringify({ ...meta, relations: [{ type: 'source', to: output }] }))
      await svc.rescan(undefined, ctx)
    }
  }
  await add('sound.wav', makeWav({ sampleRate: 44100, frames: 8820 }))
  await add('box.glb', makeGlb())
  await add('lake.scene.json', JSON.stringify({ bowerbird: 'scene', version: 1, name: 'Lake', coordinates: 'gltf', items: [] }))
  await add('dot.png', fs.readFileSync(path.join(root, 'ui/icons/icon_coin.png')))
}, 180_000)
afterAll(async () => {
  app?.sse.closeAll()
  await app?.close()
  await hub?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const statusFor = { not_found: 404, conflict: 409, validation_failed: 400, referenced: 409, cycle: 409, unsupported: 501 }
type Case = [string, 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', string, keyof typeof statusFor, object?]
const cases: Case[] = [
  ['missing asset', 'GET', '/assets/' + missing, 'not_found'],
  ['bad stage', 'PATCH', '/assets/:a', 'validation_failed', { stage: 'invalid' }],
  ['rename collision', 'POST', '/assets/:a/move', 'conflict', { name: 'beta.txt' }],
  ['recursive move', 'PATCH', '/folders', 'validation_failed', { path: 'uses', moveTo: 'uses' }],
  ['restore collision', 'POST', '/trash/:trash/restore', 'conflict', { rename: false }],
  ['empty tag', 'PATCH', '/tags', 'validation_failed', { rename: { from: 'blue', to: ' ' } }],
  ['bad filter', 'POST', '/search', 'validation_failed', { filter: { stage: ['bad'] } }],
  ['missing plugin', 'GET', '@/plugins/test.absent/web', 'not_found'],
  ['invalid enum', 'PUT', '@/plugins/bowerbird.scene/settings', 'validation_failed', { values: { timeDisplay: 'bad' } }],
  ['bad settings', 'PUT', '@/plugins/bowerbird.scene/settings', 'validation_failed', { values: { unknown: 'bad' } }],
  ['inapplicable action', 'POST', '/actions/bowerbird.scene:upgrade/runs', 'validation_failed'],
  ['no version store', 'POST', '/version-store/sync', 'unsupported'],
  ['discard in use', 'DELETE', '/assets/:uses', 'referenced'],
  ['discard folder in use', 'DELETE', '/folders', 'referenced', { path: 'uses' }],
  ['discard cycle', 'DELETE', '/assets/:cycle', 'cycle'],
  ['discard folder cycle', 'DELETE', '/folders', 'cycle', { path: 'cycle' }],
  ['missing canvas', 'DELETE', '/canvases/' + missing, 'not_found'],
  ['upload collision', 'POST', '/assets', 'conflict'],
  ['unknown library', 'GET', '@/libraries/' + missing, 'not_found'],
  ['relative library path', 'GET', '@/fs/folders?path=relative', 'validation_failed'],
  ['bad root', 'POST', '@/libraries', 'conflict', { create: true, root }],
  ['missing job', 'GET', '/jobs/absent', 'not_found'],
  ['missing file', 'GET', '/assets/' + missing + '/file', 'not_found'],
  ['bad id', 'GET', '/assets/invalid', 'validation_failed'],
  ['empty registration', 'POST', '/assets', 'validation_failed', {}],
  ['missing action', 'POST', '/actions/absent/runs', 'not_found']
]
for (const [name, method, route, code, body] of cases) {
  it(name, async () => {
    const url = (route.startsWith('@') ? route.replace('@', '/api/v1') : base + route)
      .replace(':a', ids['alpha.txt']!).replace(':trash', trash)
      .replace(':uses', ids['uses/draft.txt']!).replace(':cycle', ids['cycle/draft.txt']!)
    const upload = name === 'upload collision'
    const payload = upload ? '--bb\r\nContent-Disposition: form-data; name="file"; filename="alpha.txt"\r\n\r\nnew\r\n--bb--\r\n'
      : route.startsWith('/actions/') ? { ids: [ids['alpha.txt']!] } : body
    const messages: string[] = []
    for (const lang of ['en', 'zh-CN', 'ja', '']) {
      const res = await app.inject({ method, url, payload, headers: {
        ...(upload && { 'content-type': 'multipart/form-data; boundary=bb' }),
        ...(lang && { 'accept-language': lang })
      } })
      const label = `${method} ${url} [${lang || 'default'}] ${res.body}`
      expect.soft(res.statusCode, label).toBeGreaterThanOrEqual(400)
      expect.soft(res.statusCode, label).toBe(statusFor[code])
      if (res.statusCode < 400) continue
      expect(res.json().error.code, label).toBe(code)
      expect(res.headers['content-language'], label).toBe(lang === 'en' || lang === 'ja' ? 'en' : 'zh-CN')
      expect(res.headers.vary, label).toContain('Accept-Language')
      messages.push(res.json().error.message)
    }
    expect(messages).toHaveLength(4)
    pair(method + ' ' + url, messages[0]!, messages[1]!)
    if (name === 'bad settings') {
      expect(messages[0]).toContain('3D scene')
      expect(messages[1]).toContain('3D 场景')
    }
    if (name === 'invalid enum') for (const message of messages) {
      for (const value of ['timeDisplay', 'seconds', 'timecode', 'frames']) expect(message).toContain(value)
    }
    expect(messages[2], url + ' [ja]').toBe(messages[0])
    expect(messages[3], url + ' [default]').toBe(messages[1])
  })
}

it('localizes the format and supplies both store labels in the version list', async () => {
  const sceneName = async (lang: string) => (await get('/vocabulary', lang)).formats.find((f: { id: string }) => f.id === 'scene').displayName
  expect(await sceneName('en')).toBe('3D scene')
  expect(await sceneName('zh-CN')).toBe('3D 场景')
  const { store } = await get('/assets/' + ids['alpha.txt'] + '/versions', 'en')
  expect(store.displayName).toBe('版本快照')
  expect(localizeMessage(store.displayNameI18n, 'en')).toBe('Version snapshots')
})

it('uses the system language for a blank LAN warning override', () => {
  try {
    vi.stubEnv('LC_ALL', 'en_US.UTF-8')
    for (const lang of [undefined, '', '  ']) {
      vi.stubEnv('BOWERBIRD_LANG', lang)
      expect(lanWarning('localhost')).toBe(lanWarning('localhost', 'en'))
    }
  } finally { vi.unstubAllEnvs() }
})

it('rejects the whole library settings patch through both write paths', async () => {
  const svc = await hub.library(lib)
  const id = 'bowerbird.model'
  const values = { lookdev: 'changed', thumbnails: 'invalid' }
  const before = fs.readFileSync(path.join(root, '.bowerbird/library.json'), 'utf8')
  await expect(svc.setPluginLibrarySettings(id, values, ctx)).rejects.toMatchObject({ code: 'validation_failed' })
  await expect(svc.patchLibrary({ settings: { plugins: { [id]: values } } }, ctx)).rejects.toMatchObject({ code: 'validation_failed' })
  expect(fs.readFileSync(path.join(root, '.bowerbird/library.json'), 'utf8')).toBe(before)
})

it('merges a tag renamed to an existing tag', async () => {
  const res = await app.inject({ method: 'PATCH', url: base + '/tags', headers: { 'accept-language': 'en' },
    payload: { rename: { from: 'blue', to: 'green' } } })
  expect(res.statusCode, res.body).toBe(200)
  expect(res.json().affected).toBeGreaterThan(0)
  if (res.json().message) english('tag merge', res.json().message)
  const { tags } = await get('/assets/' + ids['alpha.txt'], 'en')
  expect(tags).not.toContain('blue')
  expect(tags.filter((t: string) => t === 'green')).toHaveLength(1)
})

it('stores both languages for conflicting stores and setup failures', async () => {
  const dir = path.join(tmp, 'stores'), folder = path.join(tmp, 'versioned')
  for (const id of ['test.one', 'test.two']) writePlugin(dir, id, {
    id, manifest: { contributes: { versionStore: { id: 'vs', displayName: '测试存储' } }, l10n: { en: { 测试存储: 'Test store', 同步完成: 'Sync complete' } } },
    server: `export default { activate(ctx) { ctx.register.versionStore({ id: 'vs', async status() { return { ready: false, dirty: false, message: '同步完成' } }, async init() {
      throw Object.assign(new Error('初始化失败'), { errorI18n: { source: '初始化失败', translations: { en: 'Setup failed' } } })
    } }) } }`
  })
  fs.mkdirSync(path.join(folder, '.bowerbird'), { recursive: true })
  fs.writeFileSync(path.join(folder, '.bowerbird/library.json'), JSON.stringify(libraryJson({ 'test.one': '*', 'test.two': '*' })))
  const other = await createHub({ home: path.join(tmp, 'stores-home'), builtinPluginDirs: [dir], watch: false })
  try {
    const id = (await other.addLibrary(folder)).id
    const svc = await other.library(id)
    await svc.ready?.()
    await vi.waitFor(async () => {
      const { issues } = await svc.issues({})
      const conflict = issues.find(i => i.details.kind === 'version-store-conflict')!.details
      const failure = issues.find(i => i.type === 'version-commit-failed')!.details
      expect(failure.errorI18n).toEqual(jobMessage('初始化失败', { en: 'Setup failed' }))
      for (const message of [conflict.messageI18n, failure.storeI18n]) {
        const record = LocalizedMessage.parse(message)
        const en = localizeMessage(record, 'en'), zh = localizeMessage(record, 'zh-CN')
        pair('version store', en, zh)
        expect(en).toContain('Test store')
        expect(zh).toContain('测试存储')
      }
    })
    const server = await buildApp({ hub: other, host: '127.0.0.1' })
    try {
      const response = await server.inject({ url: `/api/v1/libraries/${id}/version-store`, headers: { 'accept-language': 'en' } })
      expect(response.statusCode).toBe(200)
      const info = VersionStoreInfo.parse(response.json())
      expect(localizeMessage(info.failed!.errorI18n!, 'en')).toBe('Setup failed')
      expect(localizeMessage(info.status!.messageI18n!, 'en')).toBe('Sync complete')
    } finally { await server.close() }
  } finally { await other.close() }
})

it('negotiates weights, wildcard, Korean and unsupported languages', async () => {
  const url = base + '/assets/' + missing
  const read = async (lang: string) => {
    const res = await app.inject({ url, headers: { 'accept-language': lang } })
    expect(res.statusCode).toBe(404)
    return res.json().error.message
  }
  const en = await read('en'), zh = await read('zh-CN')
  expect(await read('*')).toBe(zh)
  expect(await read('ko-KR')).toBe(en)
  expect(await read('fr')).toBe(en)
  expect(await read('en;q=0.2, zh-CN;q=0.9')).toBe(zh)
})

it.each([
  ['dot.png', 'image'], ['sound.wav', 'audio'], ['alpha.txt', 'doc'], ['box.glb', 'model'], ['lake.scene.json', 'scene']
] as const)('summary %s', async (name, plugin) => {
  const route = '/assets/' + ids[name] + '/summary'
  await vi.waitFor(async () => {
    expect((await get('/assets/' + ids[name], 'en')).plugin).toBe('bowerbird.' + plugin)
    pair(name, (await get(route, 'en')).text, (await get(route, 'zh-CN')).text)
  }, { timeout: 15000 })
})

function failure(where: string, en: Pick<JobInfo, 'error' | 'errorI18n'>, zh: Pick<JobInfo, 'error' | 'errorI18n'>) {
  expect(en.errorI18n).toEqual(zh.errorI18n)
  expect(en.error).toBe(zh.error)
  pair(where, localizeMessage(en.errorI18n ?? en.error!, 'en'), localizeMessage(zh.errorI18n ?? zh.error!, 'zh-CN'))
}

it('reads a failed render from jobs, integrity and both live event streams', async () => {
  const svc = await hub.library(lib)
  const streams = ['en', 'zh-CN'].map(lang => app.inject({
    url: base + '/events', headers: { 'accept-language': lang }
  }).then(res => res.body))
  try {
    await vi.waitFor(() => expect(app.sse.size).toBe(2), { timeout: 5000 })
    await vi.waitFor(async () => {
      expect((await svc.get(ids['box.glb']!, ctx)).thumbState).toBe('render')
    }, { timeout: 10000 })
    const task = await svc.renderNext([ids['box.glb']!])
    expect(task?.assetId).toBe(ids['box.glb'])
    const { job, assetId } = task!
    const errorI18n = jobMessage('无法绘制预览', { en: 'Could not render preview' })
    await svc.renderSubmit(job, {}, { error: errorI18n.source, errorI18n, retryable: false })
    const read = async (lang: string) => {
      const record: JobInfo = await get('/jobs/' + job, lang)
      expect(record).toMatchObject({ id: job, status: 'failed', errorI18n })
      const { issues }: IssuesResponse = await get('/issues', lang)
      const issue = issues.find(i => i.assetId === assetId && i.type === 'pipeline-failed' && i.details.stage === task!.kind)
      expect(issue?.details).toMatchObject({ errorI18n })
      return { record, issue: issue! }
    }
    const en = await read('en'), zh = await read('zh-CN')
    failure('jobs', en.record, zh.record)
    expect(en.issue.id).toBe(zh.issue.id)
    failure('issues', en.issue.details, zh.issue.details)
    app.sse.closeAll()
    const events = (await Promise.all(streams)).map(body => {
      const jobs = [...body.matchAll(/event: job\.updated\ndata: (.+)/g)].map(m => JSON.parse(m[1]!) as JobInfo)
      const found = jobs.find(j => j.id === job && j.status === 'failed')
      expect(found).toMatchObject({ errorI18n })
      return found!
    })
    failure('job.updated', events[0]!, events[1]!)
  } finally {
    app.sse.closeAll()
    await Promise.all(streams)
  }
})

async function upgrade(name: string, data: string, status: string) {
  const svc = await hub.library(lib)
  const { asset } = await svc.register({ fields: {}, file: { name, data: Buffer.from(data) } }, ctx)
  const id = asset!.id
  await vi.waitFor(async () => expect((await svc.get(id, ctx)).format).toBe('scene'), { timeout: 10000 })
  const res = await app.inject({ method: 'POST', url: base + '/actions/bowerbird.scene:upgrade/runs',
    payload: { ids: [id], params: { confirm: true } } })
  expect(res.statusCode, res.body).toBe(202)
  const route = '/jobs/' + res.json().id
  await vi.waitFor(async () => expect((await get(route, 'en')).status).toBe(status), { timeout: 10000 })
  return { id, en: await get(route, 'en') as JobInfo, zh: await get(route, 'zh-CN') as JobInfo }
}

describe('scene action records', () => {
  let notes: string[]
  let failed: Awaited<ReturnType<typeof upgrade>>, written: typeof failed
  beforeAll(async () => {
    failed = await upgrade('broken.scene.json', '{bad', 'failed')
    written = await upgrade('write.scene.json', JSON.stringify({
      bowerbird: 'scene', version: 1, name: 'Write', coordinates: 'gltf', items: []
    }), 'done')
    notes = await Promise.all(['en', 'zh-CN'].map(async lang => {
      const { versions }: { versions: VersionView[] } = await get('/assets/' + written.id + '/versions', lang)
      expect(versions.length).toBeGreaterThan(1)
      const current = versions.find(v => v.current)
      expect(current?.note).toBe('升级到 version 3（原来是 version 1）')
      return localizeMessage(LocalizedMessage.parse(current!.noteI18n), lang)
    }))
  })
  it('scene version note', () => pair('upgrade version note', notes[0]!, notes[1]!))
  it('scene action failure', () => failure('upgrade error', failed.en, failed.zh))
  it('scene action write report', () => {
    const { en, zh } = written
    pair('upgrade report', localizeMessage(en.messageI18n ?? en.message!, 'en'), localizeMessage(zh.messageI18n ?? zh.message!, 'zh-CN'))
  })
})
async function cli(args: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [], err: string[] = []
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected server start') }
  const code = await run(args, {
    cwd: path.join(tmp, 'cli'), env: { BOWERBIRD_HOME: path.join(tmp, 'cli-home'), ...env },
    createHub, startServer: unexpected, runMcpServer: unexpected, defaultUrl: null,
    locate: () => ({ pluginsDir: null, webDir: null }), out: t => out.push(t), err: t => err.push(t)
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

it('CLI flag > environment > LC_ALL > LANG', async () => {
  fs.mkdirSync(path.join(tmp, 'cli'))
  const help = async (env: NodeJS.ProcessEnv, ...flags: string[]) => {
    const result = await cli([...flags, '--help'], env)
    expect(result.code).toBe(0)
    expect(result.out).toContain('--lang')
    return result.out
  }
  const en = await help({ BOWERBIRD_LANG: 'zh-CN', LC_ALL: 'zh_CN.UTF-8' }, '--lang', 'en')
  const zh = await help({ BOWERBIRD_LANG: 'zh-CN', LC_ALL: 'en_US.UTF-8' })
  pair('bb --help', en, zh)
  expect(await help({ LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' })).toBe(zh)
  expect(await help({ LANG: 'en_US.UTF-8' })).toBe(en)
  const init = async (lang: string) => {
    const result = await cli(['init', '.'], { BOWERBIRD_LANG: lang })
    expect(result.code).toBe(0)
    return result.out
  }
  pair('bb init', await init('en'), await init('zh-CN'))
  const error = async (lang: string) => {
    const result = await cli(['plugin', 'remove', 'test.absent', '--lang', lang], {})
    expect(result.code).toBe(1)
    expect(result.err).toContain('test.absent')
    return result.err
  }
  pair('bb plugin remove test.absent', await error('en'), await error('zh-CN'))
})

it('MCP tools and bb_get through the in-process HTTP API', async () => {
  async function read(locale: 'en' | 'zh-CN') {
    const mcp = createMcpServer({ locale, library: lib, baseUrl: 'http://localhost',
      fetch: async (input, init) => {
        const req = new Request(input, init)
        const url = new URL(req.url)
        expect(req.method).toBe('GET')
        expect(req.headers.get('accept-language')).toBe(locale)
        const res = await app.inject({ url: url.pathname + url.search, method: 'GET', headers: Object.fromEntries(req.headers) })
        return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } })
      }
    })
    const client = new Client({ name: 'contract', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    try {
      const { tools } = await client.listTools()
      const descriptions = new Map<string, string>(tools.map((t: { name: string; description: string }) => [t.name, t.description]))
      const result = await client.callTool({ name: 'bb_get', arguments: { ref: missing } })
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain(missing)
      return { descriptions, error: result.content[0].text }
    } finally { await client.close(); await mcp.close() }
  }
  const en = await read('en'), zh = await read('zh-CN')
  expect(en.descriptions.has('bb_get')).toBe(true)
  expect([...en.descriptions.keys()]).toEqual([...zh.descriptions.keys()])
  for (const [name, description] of en.descriptions) pair(name, description, zh.descriptions.get(name)!)
  pair('bb_get', en.error, zh.error)
})
