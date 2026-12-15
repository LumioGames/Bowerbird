import { describe, expect, it, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHub, CoreError, type CallContext } from '@bowerbird/core'
import { createMessageTag, formatMessage, type JobInfo } from '@bowerbird/schema'
import { buildApp, HttpError, lanWarning, toHttpError } from '../index.js'
import { createFakeHub, ID1, LIB, type FakeOptions } from './fake-hub.js'

const L = `/api/v1/libraries/${LIB}`
const english = { 'accept-language': 'en-US' }
const origin = 'https://tools.example'
const t = createMessageTag({ '无法移动 {0}：{1}': 'Could not move {0}. {1}', '文件夹 {0} 已存在': 'Folder {0} already exists.' })

async function setup(options: FakeOptions = {}) {
  const fake = createFakeHub(options)
  onTestFinished(() => fake.cleanup())
  const app = await buildApp({ hub: fake.hub, host: '127.0.0.1', allowedOrigins: [origin] })
  onTestFinished(async () => { app.sse.closeAll(); await app.close() })
  return { app, fake }
}

describe('HTTP response language', () => {
  it('passes the request language to the real library vocabulary and summary', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-language-'))
    const plugins = path.join(tmp, 'plugins')
    fs.mkdirSync(path.join(plugins, 'preview'), { recursive: true })
    fs.writeFileSync(path.join(plugins, 'preview/server.mjs'), `
      export default { activate(ctx) {
        ctx.register.format({ id: 'preview', async match() { return { format: 'preview' } }, async probe() { return { tech: {} } } })
      } }
    `)
    fs.writeFileSync(path.join(plugins, 'preview/package.json'), JSON.stringify({
      name: 'preview', version: '1.0.0', bowerbird: {
        id: 'test.preview', displayName: 'Preview', apiVersion: 1, server: './server.mjs',
        contributes: { formats: [{ id: 'preview', displayName: 'Preview', extensions: ['.preview'], thumbnail: 'browser' }] }
      }
    }))
    const hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [plugins], watch: false })
    onTestFinished(async () => { await hub.close(); fs.rmSync(tmp, { recursive: true, force: true }) })
    const { id } = await hub.initLibrary(path.join(tmp, 'library'))
    const svc = await hub.library(id)
    const result = await svc.register({ fields: {}, file: { name: 'a.preview', data: Buffer.from('a') } }, { actor: 'user:test', isLocal: true })
    await vi.waitFor(async () => {
      expect((await svc.get(result.asset!.id, { actor: 'user:test', isLocal: true })).format).toBe('preview')
    })
    const app = await buildApp({ hub, host: '127.0.0.1' })
    onTestFinished(async () => { app.sse.closeAll(); await app.close() })
    for (const en of [true, false]) {
      const get = async (route: string) => (await app.inject({ url: `/api/v1/libraries/${id}/${route}`, headers: en ? english : {} })).json()
      const v = await get('vocabulary')
      expect(v.stages[0].description).toBe(en ? 'Collected inspiration and references outside the project’s own output, such as photos, work by others and mood boards.' : '收集来的灵感与参考，不属于项目产出，例如摄影、他人作品、情绪板')
      expect(v.reviews[0].description).toBe(en ? 'The content has not been reviewed yet or has changed since the last review.' : '尚未校验，或内容在上次校验后变了')
      expect((await get(`assets/${result.asset!.id}/summary`)).imageMissingReason).toBe(en
        ? 'The summary image has not been rendered yet. It will be generated when someone opens the page.'
        : '概览图还没有渲染，有人打开页面后才会生成')
    }
  })

  it('uses a supported download language before the header, including early failures', async () => {
    const { app } = await setup()
    for (const route of ['assets/bad/file', 'assets/bad/bundle/a.png', 'export']) {
      for (const [query, header, expected] of [['?lang=en', 'zh-CN', 'en'], ['', 'en', 'en'], ['?lang=xx', 'en', 'en'], ['?lang=zh-CN', 'en', 'zh-CN']] as const) {
        const res = await app.inject({ method: route === 'export' ? 'POST' : 'GET', url: `${L}/${route}${query}`, headers: { 'accept-language': header } })
        expect(res.statusCode).toBeGreaterThanOrEqual(400)
        expect(res.headers['content-language']).toBe(expected)
        expect(/[一-龥]/.test(res.json().error.message)).toBe(expected === 'zh-CN')
      }
    }
  })

  it('negotiates each direct 404 independently and keeps the original text without a header', async () => {
    const { app } = await setup()
    const cases = [
      [undefined, 'zh-CN', '找不到这个地址'],
      ['zh-TW;q=0.3, en-GB;q=0.9', 'en', 'Address not found.'],
      ['en-US;q=0, zh-Hant;q=0.8', 'zh-CN', '找不到这个地址'],
      ['ja-JP', 'en', 'Address not found.']
    ] as const
    await Promise.all(cases.map(async ([language, actual, message]) => {
      const res = await app.inject({ url: '/api/v1/unknown', headers: language ? { 'accept-language': language } : {} })
      expect(res.statusCode).toBe(404)
      expect(res.json()).toEqual({ error: { code: 'not_found', message } })
      expect(res.headers['content-language']).toBe(actual)
      expect(res.headers.vary).toBe('Accept-Language')
    }))
  })

  it('formats nested CoreErrors without translating data or leaking templates', async () => {
    const name = '道具/{1}$&'
    const cause = new CoreError('conflict', t`文件夹 ${name} 已存在`)
    const error = new CoreError('conflict', t`无法移动 ${'箱子'}：${cause}`, { name })
    const { app } = await setup({ svc: { get: async () => { throw error } } })
    const url = `${L}/assets/${ID1}`
    const res = await app.inject({ url, headers: { ...english, origin } })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: { code: 'conflict', message: `Could not move 箱子. Folder ${name} already exists.`, details: { name } } })
    expect(res.headers['content-language']).toBe('en')
    expect(res.headers.vary?.split(/,\s*/).sort()).toEqual(['Accept-Language', 'Origin'])
    expect((await app.inject({ url })).json().error.message).toBe(`无法移动 箱子：文件夹 ${name} 已存在`)
  })

  it('keeps HttpError.message in Chinese and the template out of logs', () => {
    const error = new HttpError(409, 'conflict', t`文件夹 ${'A'} 已存在`, { path: 'A' })
    expect(error.message).toBe('文件夹 A 已存在')
    expect(JSON.stringify(error)).not.toContain('messageTemplate')
    expect(toHttpError(error).body.error.message).toBe(error.message)
    expect(toHttpError(error, 'en').body.error).toEqual({ code: 'conflict', message: 'Folder A already exists.', details: { path: 'A' } })
  })

  it('translates early origin and access control refusals before the call context exists', async () => {
    const { app } = await setup({ auth: [{ pluginId: 'test.auth', provider: { id: 'auth', check: async () => ({ allow: false }) } }] })
    const host = await app.inject({ url: L, headers: { ...english, host: 'denied.example' } })
    expect(host.statusCode).toBe(403)
    expect(host.json().error).toMatchObject({ message: expect.stringContaining('Use localhost'), details: { reason: 'host' } })
    const res = await app.inject({ url: L, headers: { ...english, origin: 'https://denied.example' } })
    expect(res.statusCode).toBe(403)
    expect(res.headers['content-language']).toBe('en')
    expect(res.headers.vary).toBe('Accept-Language')
    expect(res.json().error).toEqual({ code: 'forbidden', message: 'The request origin is not allowed.', details: { reason: 'origin' } })
    const denied = await app.inject({ url: L, headers: english })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error).toEqual({ code: 'forbidden', message: 'Request denied.', details: { reason: 'auth', plugin: 'test.auth' } })
  })

  it('keeps validation details and third-party parser messages unchanged', async () => {
    const { app } = await setup()
    const invalid = { method: 'POST', url: `${L}/search`, payload: { limit: 'many' } } as const
    const zh = (await app.inject(invalid)).json().error
    const en = (await app.inject({ ...invalid, headers: english })).json().error
    const issue = zh.details.issues[0]
    expect(zh.message).toBe(`请求内容不合法：body.limit ${issue.message}`)
    expect(en).toEqual({ ...zh, message: `Invalid request. body.limit ${issue.message}` })
    const badJson = await app.inject({ ...invalid, headers: { ...english, 'content-type': 'application/json' }, payload: '{' })
    expect(badJson.statusCode).toBe(400)
    expect(badJson.json().error).toMatchObject({
      code: 'validation_failed', message: expect.stringMatching(/^Invalid request\. /), details: { reason: 'FST_ERR_CTP_INVALID_JSON_BODY' }
    })
  })

  it.each(['*', 'Accept-Encoding, accept-language'])('preserves an existing Vary of %s', async vary => {
    const { app } = await setup()
    app.addHook('preHandler', async (_request, reply) => { reply.header('Vary', vary) })
    const res = await app.inject({ url: L, headers: english })
    expect(res.headers.vary).toBe(vary)
  })

  it('only logs the underlying cause of an unexpected error', async () => {
    const { app, fake } = await setup({ svc: { search: async () => { throw new Error('private detail') } } })
    const res = await app.inject({ method: 'POST', url: `${L}/search`, headers: english, payload: {} })
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual({ error: { code: 'internal', message: 'The server ran into an error. See the server log for details.' } })
    expect(fake.errors[0]?.data?.error).toBe('private detail')
  })

  it('reports invalid multipart metadata in English', async () => {
    const { app } = await setup()
    const res = await app.inject({
      method: 'POST', url: `${L}/assets`, headers: { ...english, 'content-type': 'multipart/form-data; boundary=bb' },
      payload: '--bb\r\nContent-Disposition: form-data; name="meta"\r\n\r\n{bad\r\n--bb--\r\n'
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toEqual({ code: 'validation_failed', message: 'Invalid request. The meta field must contain valid JSON.' })
  })

  it('preserves range headers and the folder path and reason', async () => {
    const { app } = await setup()
    const range = await app.inject({ url: `${L}/assets/${ID1}/file`, headers: { ...english, range: 'bytes=20-' } })
    expect(range.statusCode).toBe(416)
    expect(range.headers['content-range']).toBe('bytes */10')
    expect(range.json().error).toEqual({ code: 'range_not_satisfiable', message: 'The requested range is outside the file.' })
    const path = '图片/{0}'
    const folder = await app.inject({ url: '/api/v1/fs/folders', headers: english, query: { path } })
    expect(folder.statusCode).toBe(400)
    expect(folder.json().error).toEqual({ code: 'validation_failed', message: `Enter the full path to the folder “${path}”.`, details: { reason: 'not_absolute', path } })
  })

  it('passes the negotiated locale to batch, including Japanese before fallback', async () => {
    const { app, fake } = await setup({ svc: {
      batch: async (_req, ctx: CallContext) => ({
        updated: [], failed: [{ id: ID1, code: 'conflict', message: formatMessage(t`文件夹 ${'A'} 已存在`, ctx.locale) }]
      })
    } })
    for (const [language, locale] of [['en-GB', 'en'], ['ja-JP', 'ja'], ['zh-TW', 'zh-CN']] as const) {
      const res = await app.inject({
        method: 'POST', url: `${L}/assets/batch`, headers: { 'accept-language': language, origin }, payload: { ids: [ID1], patch: { trash: true } }
      })
      expect(res.statusCode).toBe(200)
      expect(fake.last('batch')?.args[1]).toMatchObject({ locale })
      expect(res.json().failed[0].message).toBe(locale === 'zh-CN' ? '文件夹 A 已存在' : 'Folder A already exists.')
      expect(res.headers['content-language']).toBe(locale === 'zh-CN' ? 'zh-CN' : 'en')
      expect(res.headers.vary?.split(/,\s*/).sort()).toEqual(['Accept-Language', 'Origin'])
    }
  })

  it('passes through multilingual job records in JSON and SSE', async () => {
    const job: JobInfo = {
      id: 'j', kind: 'create', status: 'failed', attempts: 1, outputs: [], createdAt: '', updatedAt: '',
      message: '处理中', messageI18n: { source: '处理中', translations: { en: 'Processing' } },
      error: '失败', errorI18n: { source: '失败', translations: { en: 'Failed' } }, failureReason: 'codec'
    }
    const { app, fake } = await setup({ svc: { job: async () => job } })
    // light-my-request's mock socket omits the writable flag checked by the SSE disconnect guard.
    app.addHook('onRequest', async request => { Object.assign(request.raw.socket, { writable: true }) })
    expect((await app.inject({ url: `${L}/jobs/j`, headers: english })).json()).toEqual(job)
    const stream = app.inject({ url: `${L}/events`, headers: english }).then(res => res)
    await vi.waitFor(() => expect(app.sse.size).toBe(1))
    fake.events.emit(LIB, 'job.updated', job)
    app.sse.closeAll()
    expect((await stream).body).toContain(`event: job.updated\ndata: ${JSON.stringify(job)}\n\n`)
  })

  it('keeps the original LAN warning and can print it in English at startup', () => {
    vi.stubEnv('BOWERBIRD_LANG', undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const address = 'http://example.test:7420'
    expect(lanWarning(address)).toBe([
      '警告：任何能访问这个地址的人，都能读写整个资产库，也能在这台电脑上安装插件、运行程序。',
      'Bowerbird 没有登录功能。只在可信的局域网里打开，不要直接暴露到公网。',
      `现在的地址：${address}`
    ].join('\n'))
    const warning = lanWarning(address, 'en')
    expect(warning).toContain('install plugins and run programs on this computer')
    expect(warning).toContain('never expose it directly to the internet')
    expect(warning).toContain(address)
    vi.stubEnv('BOWERBIRD_LANG', 'en-GB')
    expect(lanWarning(address)).toBe(warning)
    expect(lanWarning(address, 'zh-CN')).toContain('警告：')
  })
})
