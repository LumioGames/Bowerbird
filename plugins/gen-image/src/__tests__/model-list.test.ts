/** The model list a gateway reports itself (ADR-111): what is asked, what is kept, and how failures are told. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestContext, type TestContext } from '@bowerbird/plugin-sdk/testing'
import { localizeText } from '@bowerbird/schema'
import manifest from '../../package.json'
import plugin from '../server.js'
import { listGatewayModels, looksLikeImageModel, type ModelListResult } from '../model-list.js'

const GOOGLE_KEY = 'AIza-list-key-0123456789'
const OPENAI_KEY = 'sk-list-key-0123456789'
const GOOGLE_BASE = 'https://generativelanguage.example/v1beta'
const OPENAI_BASE = 'https://api.openai.example/v1'

/** What the team's OpenAI-compatible gateway listed on 2026-12-08: 15 models, 10 of them image models. */
const COMPAT_IMAGE_MODELS = [
  'gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.5-2k', 'gpt-image-2.5-4k', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst',
  'gpt-image-2.6-2k', 'gpt-image-2.6-4k', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'
]
const COMPAT_OTHER_MODELS = ['gpt-5.2', 'gpt-5.2-mini', 'claude-sonnet-5-5', 'gemini-2.5-pro', 'text-embedding-3-large']

/** The nine image models Google listed on 2026-12-08, in its order. */
const GOOGLE_IMAGE_MODELS = [
  'gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'gemini-3-pro-image', 'nano-banana-pro-preview',
  'gemini-3.1-flash-image-preview', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image',
  'gemini-nano-banana-2.1', 'gemini-nano-banana-3'
]
const GOOGLE_OTHER_MODELS = [
  'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3-pro-preview', 'gemini-3.1-flash-lite', 'gemma-3-27b-it',
  'gemini-embedding-001', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-native-audio-latest',
  'veo-3.1-generate-preview', 'lyria-3-pro-preview', 'aqa', 'gemini-robotics-er-1.5-preview', 'deep-research-pro-preview'
]
const googleModel = (id: string) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent'] })

afterEach(async () => {
  vi.restoreAllMocks()
  await plugin.deactivate?.()
})

interface Asked { url: URL; method: string; headers: Headers }

function fakeBackend(reply: (asked: Asked, call: number) => Response | Promise<Response>): Asked[] {
  const asked: Asked[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init)
    const one = { url: new URL(req.url), method: req.method, headers: req.headers }
    asked.push(one)
    return reply(one, asked.length - 1)
  })
  return asked
}

async function activate(): Promise<TestContext> {
  const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [
    { id: 'google', name: 'Google', protocol: 'google-gemini', baseUrl: `${GOOGLE_BASE}/`, apiKey: GOOGLE_KEY, models: ['gemini-2.5-flash-image'] },
    { id: 'openai', name: 'OpenAI', protocol: 'openai-images', baseUrl: OPENAI_BASE, apiKey: OPENAI_KEY, models: ['gpt-image-2.6'] },
    { id: 'empty', name: 'No key yet', protocol: 'openai-compatible', baseUrl: 'https://gateway.example/v1', apiKey: '  ', models: [] }
  ] } })
  await plugin.activate(ctx)
  return ctx
}

async function settingsRoute(ctx: TestContext, path: string, body: unknown): Promise<{ status: number; body: ModelListResult }> {
  const route = ctx.registered.routes.find(r => r.path === path)!
  expect(route.method).toBe('POST')
  const res = await route.handler({ body, params: {}, query: {}, headers: {} } as never)
  return { status: res.status ?? 200, body: res.body as ModelListResult }
}

const listModels = (ctx: TestContext, body: unknown) => settingsRoute(ctx, 'list-models', body)

describe('model list · Google', () => {
  it('asks {baseUrl}/models with the key in a header, follows the pages and keeps the image models apart', async () => {
    const all = [...GOOGLE_OTHER_MODELS.slice(0, 7), ...GOOGLE_IMAGE_MODELS, ...GOOGLE_OTHER_MODELS.slice(7)]
    const asked = fakeBackend(one => one.url.searchParams.get('pageToken') === 'page-2'
      ? Response.json({ models: all.slice(12).map(googleModel) })
      : Response.json({ models: all.slice(0, 12).map(googleModel), nextPageToken: 'page-2' }))
    const ctx = await activate()
    const { status, body } = await listModels(ctx, { profileId: 'google' })

    expect(asked).toHaveLength(2)
    expect(asked[0]!.method).toBe('GET')
    expect(asked[0]!.url.href).toBe(`${GOOGLE_BASE}/models?pageSize=200`)
    expect(asked[1]!.url.href).toBe(`${GOOGLE_BASE}/models?pageSize=200&pageToken=page-2`)
    for (const one of asked) {
      expect(one.headers.get('x-goog-api-key')).toBe(GOOGLE_KEY)
      expect(one.headers.has('authorization')).toBe(false)
      // the key travels in a header only
      expect(one.url.href).not.toContain(GOOGLE_KEY)
    }

    expect(status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.models).toEqual(GOOGLE_IMAGE_MODELS)
    expect(body.others).toEqual(GOOGLE_OTHER_MODELS)
    expect(body.message).toBe(`拉到 9 个出图模型（后端共列出 ${all.length} 个模型）`)
    expect(JSON.stringify(body)).not.toContain(GOOGLE_KEY)
    expect(JSON.stringify(ctx.logs)).not.toContain(GOOGLE_KEY)
  })

  it('tells image models by name only: none of the text, speech, video or embedding models pass', () => {
    for (const id of GOOGLE_IMAGE_MODELS) expect(looksLikeImageModel(id), id).toBe(true)
    for (const id of GOOGLE_OTHER_MODELS) expect(looksLikeImageModel(id), id).toBe(false)
    for (const id of COMPAT_IMAGE_MODELS) expect(looksLikeImageModel(id), id).toBe(true)
    for (const id of COMPAT_OTHER_MODELS) expect(looksLikeImageModel(id), id).toBe(false)
    for (const id of ['gpt-image-2.6', 'gpt-image-1.5', 'dall-e-3', 'imagen-4.0-generate-001', 'flux-kontext-pro', 'sdxl-turbo']) expect(looksLikeImageModel(id), id).toBe(true)
    for (const id of ['gpt-5.2', 'o4-mini', 'text-embedding-3-large', 'whisper-1', 'sora-2', 'tts-1-hd']) expect(looksLikeImageModel(id), id).toBe(false)
  })
})

describe('model list · OpenAI and compatible gateways', () => {
  it('asks {baseUrl}/models with a Bearer key and reads data[].id', async () => {
    const asked = fakeBackend(() => Response.json({ object: 'list', data: [
      { id: 'gpt-5.2', object: 'model', created: 1, owned_by: 'openai' },
      { id: 'gpt-image-2.6', object: 'model', created: 2, owned_by: 'openai' },
      { id: 'text-embedding-3-large', object: 'model', created: 3, owned_by: 'openai' },
      { id: 'gpt-image-1.5', object: 'model', created: 4, owned_by: 'openai' },
      { id: 'gpt-image-2.6', object: 'model', created: 5, owned_by: 'openai' }
    ] }))
    const ctx = await activate()
    const { body } = await listModels(ctx, { profileId: 'openai' })
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url.href).toBe(`${OPENAI_BASE}/models`)
    expect(asked[0]!.headers.get('authorization')).toBe(`Bearer ${OPENAI_KEY}`)
    expect(asked[0]!.headers.has('x-goog-api-key')).toBe(false)
    expect(body).toEqual({ ok: true, models: ['gpt-image-2.6', 'gpt-image-1.5'], others: ['gpt-5.2', 'text-embedding-3-large'], message: '拉到 2 个出图模型（后端共列出 4 个模型）' })
    expect(JSON.stringify(body)).not.toContain(OPENAI_KEY)
  })

  it('a compatible gateway: text and image models come mixed with nothing saying which is which, so names decide', async () => {
    // only ids, as the team gateway answers; the text models' names here are stand-ins
    const mixed = [COMPAT_OTHER_MODELS[0]!, ...COMPAT_IMAGE_MODELS.slice(0, 5), ...COMPAT_OTHER_MODELS.slice(1, 4), ...COMPAT_IMAGE_MODELS.slice(5), COMPAT_OTHER_MODELS[4]!]
    const asked = fakeBackend(() => Response.json({ data: mixed.map(id => ({ id })) }))
    const result = await listGatewayModels({ id: 'team', name: 'Team', protocol: 'openai-compatible', baseUrl: 'https://gateway.example/v1/', apiKey: OPENAI_KEY, models: [] })
    expect(asked[0]!.url.href).toBe('https://gateway.example/v1/models')
    expect(asked[0]!.headers.get('authorization')).toBe(`Bearer ${OPENAI_KEY}`)
    expect(result).toEqual({ ok: true, models: COMPAT_IMAGE_MODELS, others: COMPAT_OTHER_MODELS, message: '拉到 10 个出图模型（后端共列出 15 个模型）' })
  })

  it('hands over the whole list when no name looks like an image model, and says so', async () => {
    fakeBackend(() => Response.json({ data: [{ id: 'house-painter-v2' }, { id: 'chat-large' }] }))
    const result = await listGatewayModels({ id: 'g', name: 'G', protocol: 'openai-compatible', baseUrl: 'https://gateway.example/v1', apiKey: OPENAI_KEY, models: [] })
    expect(result).toMatchObject({ ok: true, models: [], others: ['house-painter-v2', 'chat-large'] })
    expect(result.message).toMatch(/列出了 2 个模型，但按名字没有认出出图模型/)
  })
})

describe('connectivity and model listing', () => {
  it('accepts a 2xx without an error even when there is no recognizable list', async () => {
    const ctx = await activate()
    fakeBackend((_, i) => i === 0 ? new Response(null, { status: 204 }) : new Response('<html>raw-marker</html>'))
    for (const profileId of ['google', 'openai']) {
      const result = await settingsRoute(ctx, 'test-profile', { profileId })
      expect(result.body).toMatchObject({ ok: true, message: expect.stringContaining('连通正常') })
      const { body } = await listModels(ctx, { profileId })
      expect(body).toMatchObject({ ok: false, message: '这个网关没有提供模型清单' })
      for (const locale of ['en', 'ja', 'ko']) {
        expect(localizeText(body.message, locale, manifest.bowerbird.l10n)).not.toMatch(/\p{Script=Han}/u)
      }
    }
  })

  it('translates invalid addresses in both settings routes and diagnostics', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [
      { id: 'bad', name: 'Bad', protocol: 'openai-images', baseUrl: OPENAI_BASE + '?key=fake', apiKey: OPENAI_KEY, models: ['flux'] }
    ] } })
    const asked = fakeBackend(() => { throw new Error('unexpected request') })
    await plugin.activate(ctx)
    const report = await plugin.diagnose!(ctx)
    for (const path of ['test-profile', 'list-models']) {
      const { body } = await settingsRoute(ctx, path, { profileId: 'bad' })
      expect(body.message).toContain('账号密码、查询串或片段')
      expect(report.summary).toBe(body.message)
      for (const locale of ['en', 'ja', 'ko']) {
        expect(localizeText(body.message, locale, manifest.bowerbird.l10n)).not.toMatch(/\p{Script=Han}/u)
      }
    }
    expect(asked).toHaveLength(0)
  })

  it.each(['openai', 'google'])('reports a top-level %s error on HTTP 200 in both settings routes', async profileId => {
    const ctx = await activate()
    fakeBackend(() => Response.json({ error: {
      type: 'auth', status: 'UNAUTHENTICATED', message: 'denied ' + (profileId === 'google' ? GOOGLE_KEY : OPENAI_KEY)
    }, message: 'raw-marker' }))
    const detail = profileId === 'google' ? 'UNAUTHENTICATED' : 'auth'
    for (const path of ['test-profile', 'list-models']) {
      const { body } = await settingsRoute(ctx, path, { profileId })
      expect(body).toMatchObject({ ok: false, status: 200 })
      expect(body.message).toBe((path === 'test-profile' ? '' : '拉取模型清单失败：') + `HTTP 200，${detail}: denied [redacted]`)
    }
  })

  it('checks only the top-level error and never uses unstructured error text', async () => {
    const ctx = await activate()
    fakeBackend((_, i) => Response.json(i === 0 ? { data: [{ error: 'raw-marker' }] } : { error: 'raw-marker' }))
    const probe = async () => (await settingsRoute(ctx, 'test-profile', { profileId: 'openai' })).body
    expect(await probe()).toMatchObject({ ok: true, status: 200 })
    expect(await probe()).toMatchObject({ ok: false, status: 200, message: '网关返回的格式不符合预期（HTTP 200）' })
  })

  it('keeps a 2xx connected on read failure or overflow, cancelling oversized streams', async () => {
    const ctx = await activate()
    const cancel = vi.fn()
    let chunks = 0
    fakeBackend((_, i) => new Response(new ReadableStream({
      pull(controller) {
        if (i === 0) controller.error(new Error('raw-marker'))
        else if (chunks++ < 3) controller.enqueue(new Uint8Array(32 * 1024))
        else controller.close()
      },
      cancel
    }, { highWaterMark: 0 })))
    for (const profileId of ['openai', 'google']) {
      expect((await settingsRoute(ctx, 'test-profile', { profileId })).body).toMatchObject({ ok: true, status: 200 })
    }
    expect(chunks).toBe(3)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('reads compatible top-level model arrays with IDs or string names', async () => {
    const ctx = await activate()
    fakeBackend(() => Response.json([{ id: 'flux-demo' }, 'chat-demo', null]))
    expect((await listModels(ctx, { profileId: 'openai' })).body).toMatchObject({
      ok: true, models: ['flux-demo'], others: ['chat-demo']
    })
  })

  it('does not send a malformed key through either settings route or diagnostics', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [
      { id: 'broken', name: 'Broken', protocol: 'openai-images', baseUrl: OPENAI_BASE, apiKey: [], models: ['gpt-image-2'] }
    ] } })
    const asked = fakeBackend(() => { throw new Error('unexpected request') })
    await plugin.activate(ctx)
    for (const route of ctx.registered.routes.filter(r => ['test-profile', 'list-models'].includes(r.path))) {
      const result = await route.handler({ body: { profileId: 'broken' }, params: {}, query: {}, headers: {} } as never)
      expect(result.body).toMatchObject({ ok: false, message: expect.stringContaining('尚未填写 API Key') })
    }
    expect((await plugin.diagnose!(ctx)).steps.find(s => s.id === 'handshake')?.status).toBe('skipped')
    expect(asked).toHaveLength(0)
  })
})

describe('model list · long lists', () => {
  it('stops after 20 pages and says the list was cut short', async () => {
    const asked = fakeBackend((_one, call) => Response.json({ models: [googleModel(`gemini-image-${call}`)], nextPageToken: `page-${call + 1}` }))
    const result = await listGatewayModels({ id: 'g', name: 'G', protocol: 'google-gemini', baseUrl: GOOGLE_BASE, apiKey: GOOGLE_KEY, models: [] })
    expect(asked).toHaveLength(20)
    expect(result.ok).toBe(true)
    expect(result.models).toHaveLength(20)
    expect(result.message).toBe('拉到 20 个出图模型（后端共列出 20 个模型）；清单超过 20 页，后面的没有读')
  })
})

describe('model list · failures are reported, never papered over', () => {
  it.each(['test-profile', 'list-models'])('%s accepts only protocol-specific error fields and localizes the fallback', async path => {
    const ctx = await activate()
    const reply = async (profileId: string) => (await settingsRoute(ctx, path, { profileId })).body
    fakeBackend((_req, i) => i === 0 ? new Response('<html>raw-marker</html>', { status: 502 })
      : Response.json({ error: {
        status: 'INVALID_ARGUMENT', type: 'openai-type', code: 'openai-code', message: 'denied ' + (i === 1 ? GOOGLE_KEY : OPENAI_KEY) + 'x'.repeat(500) + 'raw-marker'
      }, msg: 'raw-marker' }, { status: 403 }))
    const page = await reply('google')
    expect(page.message).toBe('网关返回的格式不符合预期（HTTP 502）')
    expect(localizeText(page.message, 'ja', manifest.bowerbird.l10n)).toBe('The gateway returned an unexpected response format (HTTP 502).')
    const google = await reply('google')
    const openai = await reply('openai')
    expect(google.message).toContain('INVALID_ARGUMENT: denied [redacted]')
    expect(google.message).not.toContain('openai-')
    expect(openai.message).toContain('openai-type openai-code: denied [redacted]')
    expect(openai.message).not.toContain('INVALID_ARGUMENT')
    for (const body of [google, openai]) {
      expect(body.ok).toBe(false)
      expect(body.message.length).toBeLessThanOrEqual(2000)
      expect(JSON.stringify(body)).not.toMatch(/raw-marker|list-key/)
      expect(localizeText(body.message, 'en', manifest.bowerbird.l10n)).not.toMatch(/\p{Script=Han}/u)
    }
  })

  it('passes on the backend\'s own words for a refused key, without the key', async () => {
    fakeBackend(() => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: `API key not valid: ${GOOGLE_KEY}. Please pass a valid API key.` } }, { status: 400 }))
    const ctx = await activate()
    const { status, body } = await listModels(ctx, { profileId: 'google' })
    expect(status).toBe(200)
    expect(body.ok).toBe(false)
    expect(body.status).toBe(400)
    expect(body.message).toBe('拉取模型清单失败：HTTP 400，INVALID_ARGUMENT: API key not valid: [redacted]. Please pass a valid API key.')
    // no list of any kind comes back with a failure
    expect(body.models).toBeUndefined()
    expect(body.others).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain(GOOGLE_KEY)
  })

  it('discards a long gateway page including the echoed key', async () => {
    // an error page echoing the request header, with the key lying across the 300th character
    const text = `${'x'.repeat(288)}${OPENAI_KEY} ${'y'.repeat(200)} /file?signature=private denied`
    expect(text.indexOf(OPENAI_KEY)).toBeLessThan(300)
    expect(text.indexOf(OPENAI_KEY) + OPENAI_KEY.length).toBeGreaterThan(300)
    fakeBackend(() => new Response(text, { status: 502 }))
    const ctx = await activate()
    const { body } = await listModels(ctx, { profileId: 'openai' })
    expect(body.ok).toBe(false)
    expect(body.message).toBe('网关返回的格式不符合预期（HTTP 502）')
    for (let n = 6; n <= OPENAI_KEY.length; n++) expect(JSON.stringify(body), `first ${n} characters of the key`).not.toContain(OPENAI_KEY.slice(0, n))
  })

  it('reports an OpenAI-style error, a body that is not a list, an empty list and a gateway that cannot be reached', async () => {
    const ctx = await activate()
    fakeBackend(() => Response.json({ error: { type: 'invalid_request_error', code: 'invalid_api_key', message: 'Incorrect API key provided.' } }, { status: 401 }))
    expect((await listModels(ctx, { profileId: 'openai' })).body).toEqual({ ok: false, status: 401, message: '拉取模型清单失败：HTTP 401，invalid_request_error invalid_api_key: Incorrect API key provided.' })

    vi.restoreAllMocks()
    fakeBackend(() => new Response('<html>404 page not found</html>', { status: 404 }))
    expect((await listModels(ctx, { profileId: 'openai' })).body).toEqual({ ok: false, status: 404, message: '网关返回的格式不符合预期（HTTP 404）' })

    vi.restoreAllMocks()
    fakeBackend(() => Response.json({ object: 'list', models: [] }))
    expect((await listModels(ctx, { profileId: 'openai' })).body).toMatchObject({ ok: false, message: '这个网关没有提供模型清单' })

    vi.restoreAllMocks()
    fakeBackend(() => Response.json({ models: [] }))
    expect((await listModels(ctx, { profileId: 'google' })).body).toEqual({ ok: false, message: '拉取模型清单失败：generativelanguage.example 返回的清单是空的' })

    vi.restoreAllMocks()
    fakeBackend(() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) })
    expect((await listModels(ctx, { profileId: 'google' })).body).toEqual({ ok: false, message: '拉取模型清单失败：无法连接 generativelanguage.example（ECONNREFUSED）' })
  })

  it('does not call out without a key, for an unknown gateway or for an address that is not http(s)', async () => {
    const asked = fakeBackend(() => { throw new Error('must not call out') })
    const ctx = await activate()
    expect(await listModels(ctx, { profileId: 'empty' })).toEqual({ status: 200, body: { ok: false, message: '尚未填写 API Key，填好并保存后再拉取' } })
    expect(await listModels(ctx, { profileId: 'nobody' })).toEqual({ status: 404, body: { ok: false, message: '未找到指定网关' } })
    for (const baseUrl of ['ftp://gateway.example/v1', 'not a url', OPENAI_BASE + '?key=fake', OPENAI_BASE + '#fake', `https://user:${OPENAI_KEY}@gateway.example/v1`]) {
      const result = await listGatewayModels({ id: 'g', name: 'G', protocol: 'openai-compatible', baseUrl, apiKey: OPENAI_KEY, models: [] })
      expect(result).toEqual({ ok: false, message: expect.stringContaining('网关地址无效') })
      expect(result.message).not.toMatch(/gateway\.example|api\.openai\.example|list-key|fake/)
    }
    expect(asked).toHaveLength(0)
  })

  it('gives up when the gateway does not answer in time', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    }))
    const result = await listGatewayModels({ id: 'g', name: 'G', protocol: 'google-gemini', baseUrl: GOOGLE_BASE, apiKey: GOOGLE_KEY, models: [] }, { timeoutMs: 20 })
    expect(result).toEqual({ ok: false, message: '拉取模型清单失败：generativelanguage.example 在限定时间内没有回应' })
  })
})
