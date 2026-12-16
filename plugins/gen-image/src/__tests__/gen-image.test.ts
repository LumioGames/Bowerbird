import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestContext } from '@bowerbird/plugin-sdk/testing'
import { creatorParams, encodeMessage, localizeMessage, localizeText, messageSource, type LocalizedMessage } from '@bowerbird/schema'
import manifest from '../../package.json'
import { LocalizedError, type CandidateFile, type JobContext, type RegisterRequest } from '@bowerbird/plugin-sdk'
import { createSolidPng, OpenAiImagesError } from '@bowerbird/pipeline-kit'
import plugin from '../server.js'

const servers: http.Server[] = []

it('sends the form defaults for every model, input mode and output format', async () => {
  const profiles = manifest.bowerbird.contributes.settings.properties.profiles.default.map(profile => ({
    ...profile, baseUrl: 'https://fixture.example/v1', apiKey: 'test-key'
  }))
  const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles } })
  await plugin.activate(ctx)
  const creator = ctx.registered.creators[0]!
  const properties = creator.params.properties as Record<string, { enum: string[] }>
  const file = path.join(ctx.tmpDir, 'ref.png')
  fs.writeFileSync(file, await createSolidPng(16, 16, { r: 1, g: 2, b: 3 }))
  const data = fs.readFileSync(file).toString('base64')
  const gateway = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    data: [{ b64_json: data }], candidates: [{ content: { parts: [{ inlineData: { data } }] } }],
    status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data }] }]
  }))
  const reference = { role: 'base', candidate: { kind: 'image' as const, mime: 'image/png', name: 'ref.png', path: file } }
  for (const model of [...properties.model!.enum, 'flux-1.1-pro']) {
    for (const sourceInputs of [[], [reference]]) {
      const { schema } = await creator.getParams!({ modelId: model, inputCount: sourceInputs.length, inputKinds: sourceInputs.map(() => 'image') })
      const fields = schema.properties as Record<string, { enum?: string[] }>
      if (fields.size) {
        if (model === 'gpt-image-1.5') {
          expect(fields.size.enum).toEqual(['auto', '1024x1024', '1536x1024', '1024x1536'])
          expect(creatorParams(schema, { kind: 'panorama' }).size).toBe('auto')
        }
        for (const kind of fields.kind!.enum!) expect(fields.size.enum).toContain(creatorParams(schema, { kind }).size)
      }
      for (const outputFormat of fields.outputFormat?.enum ?? [undefined]) {
        for (const kind of [undefined, 'icon']) {
          if (kind && ['jpeg', 'gif'].includes(outputFormat ?? '')) continue
          const params = { model, prompt: 'oak', ...(kind && { kind }), ...(outputFormat && { outputFormat }) }
          const form = creatorParams(schema, params, 'en')
          const send = async (values: Record<string, unknown>) => {
            gateway.mockClear()
            let staged: CandidateFile[] = []
            await creator.run({ locale: 'en', inputs: [], sourceInputs, params: values, actor: 'test', delivery: 'pick' }, {
              id: 'defaults', signal: new AbortController().signal, delivery: 'pick', register: vi.fn(),
              progress() {}, async stageCandidates(items) { staged = items }
            })
            expect(staged[0]!.registerDefaults!.provenance!.params!.kind).toBe(form.kind)
            return gateway.mock.calls.map(([, init]) => init!.body instanceof FormData
              ? Object.fromEntries([...init!.body.entries()].filter(([, value]) => typeof value === 'string'))
              : JSON.parse(String(init!.body)))
          }
          const sent = await send(params)
          expect(sent).toEqual(await send(form))
          const body = sent[0]!
          if (fields.negativePrompt) expect(body.negative_prompt).toBe('blur, watermark, perspective distortion')
          if (body.response_format) {
            expect(body.response_format).toMatchObject({ image_size: String(form.res).toUpperCase(), background: form.background })
            expect(body.generation_config.thinking_level).toBe(form.complexity)
            expect(sent).toHaveLength(Number(form.n))
          } else if (body.generationConfig) {
            expect(body.generationConfig.imageConfig.aspectRatio).toBe(form.aspect)
            expect(sent).toHaveLength(Number(form.n))
          } else {
            const names: Record<string, string> = { cfg: 'cfg_scale', negativePrompt: 'negative_prompt',
              inputFidelity: 'input_fidelity', outputCompression: 'output_compression', frameCount: 'frame_count', frameDurationMs: 'frame_duration_ms' }
            for (const key of Object.keys(fields)) {
              if (form[key] == null || ['kind', 'prompt', 'customSize', 'compositeOutsideMask', 'denoise', 'outputFormat'].includes(key)) continue
              if (key === 'outputCompression' && !['jpeg', 'webp'].includes(outputFormat ?? '')) continue
              if (key.startsWith('frame') && outputFormat !== 'gif') continue
              expect(String(body[names[key] ?? key]), model + '/' + key).toEqual(String(form[key]))
            }
            expect(body.output_format ?? 'png').toBe(outputFormat ?? 'png')
          }
        }
      }
    }
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  await plugin.deactivate?.()
  for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r()))
})

interface Received { path: string; raw: Buffer; contentType: string }

async function startFakeOpenAi(pngBytes: Buffer, inProcess = false): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = []
  const response = JSON.stringify({ data: [{ b64_json: pngBytes.toString('base64') }], usage: { total_tokens: 120 } })
  if (inProcess) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input, init)
      received.push({ path: new URL(req.url).pathname, raw: Buffer.from(await req.arrayBuffer()), contentType: req.headers.get('content-type') ?? '' })
      return new Response(response, { headers: { 'Content-Type': 'application/json', 'x-request-id': 'req_fake_26' } })
    })
    return { url: 'https://fixture.example/v1', received }
  }
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      received.push({ path: req.url ?? '', raw: Buffer.concat(chunks), contentType: req.headers['content-type'] ?? '' })
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': 'req_fake_26' })
      res.end(response)
    })
  })
  servers.push(srv)
  await new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve) })
  const addr = srv.address() as { port: number }
  return { url: `http://127.0.0.1:${addr.port}/v1`, received }
}

describe('bowerbird.gen-image plugin', () => {
  it('ships only the official OpenAI and Google Gemini gateways', async () => {
    const profiles = manifest.bowerbird.contributes.settings.properties.profiles.default
    expect(profiles.map(({ id, baseUrl }) => [id, baseUrl])).toEqual([
      ['openai-images', 'https://api.openai.com/v1'],
      ['google-gemini', 'https://generativelanguage.googleapis.com/v1beta']
    ])
    for (const { baseUrl } of profiles) expect(baseUrl).not.toContain('lumio.games')

    const ctx = createTestContext({ pluginId: manifest.bowerbird.id })
    await plugin.activate(ctx)
    expect(ctx.registered.creators[0]!.params.properties).toMatchObject({
      model: { enum: profiles.flatMap(profile => profile.models) }
    })
  })

  it('keeps the original validation error and passes bilingual pipeline failures through unchanged', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [
      { id: 'openai-images', name: 'Studio', protocol: 'openai-images', baseUrl: 'https://fixture.example/v1', apiKey: 'sk-fake', models: ['gpt-image-2.6-flare'] }
    ] } })
    await plugin.activate(ctx)
    const run = (params: Record<string, unknown>) => ctx.registered.creators[0]!.run(
      { params: { model: 'gpt-image-2.6-flare', ...params }, inputs: [], actor: 'agent:test' },
      { id: 'failure', signal: new AbortController().signal, progress() {}, register: vi.fn() })
    const missing = await run({}).catch(e => e)
    expect(missing).toBeInstanceOf(LocalizedError)
    expect(missing.message).toBe('请填写提示词')
    expect(localizeMessage(missing.errorI18n, 'ko')).toBe('Enter a prompt.')
    const badSize = await run({ prompt: 'x', size: '1000x1000' }).catch(e => e)
    expect(badSize.message).toBe('尺寸 1000x1000 的宽高必须为 16 的倍数')
    expect(badSize.errorI18n.translations.en).toContain('multiples of 16')
    const detail = 'Provider 拒绝 {0} $&\nTry later.'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      error: { code: 'bad_key', message: detail }
    }, { status: 401, headers: { 'x-request-id': 'req-42' } }))
    const failure = await run({ prompt: 'x' }).catch(e => e)
    expect(failure).toBeInstanceOf(OpenAiImagesError)
    expect(failure).toMatchObject({ status: 401, code: 'bad_key', requestId: 'req-42' })
    expect(failure.message).toBe(`HTTP 401（request id: req-42）bad_key: ${detail}`)
    expect(failure.errorI18n.source).toBe(failure.message)
    expect(failure.errorI18n.translations.en).toContain(detail)
    expect(failure.errorI18n.translations.en).toContain('req-42')
  })

  it('keeps the Gemini gateway reason intact in both languages and removes credentials', async () => {
    const model = 'gemini-2.5-flash-image'
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [{
      id: 'test', name: 'Test', protocol: 'google-gemini', baseUrl: 'https://fixture.example/v1', apiKey: 'machine-key', models: [model]
    }] } })
    await plugin.activate(ctx)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      error: { message: 'Denied {0} $& 拒绝 machine-key' }
    }, { status: 403 }))
    const failure = await ctx.registered.creators[0]!.run({ params: { model, prompt: 'oak' }, inputs: [], actor: 'test' },
      { id: 'denied', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
    expect(failure).toBeInstanceOf(LocalizedError)
    expect(failure.message).toBe('Gemini HTTP 403（(无)）\nDenied {0} $& 拒绝 [redacted]')
    expect(failure.errorI18n.translations.en).toBe('Gemini returned HTTP 403 (no request ID).\nDenied {0} $& 拒绝 [redacted]')
  })

  it.each(['gemini-2.5-flash-image', 'imagen-3.0-generate-002'])('drops unstructured bodies from %s failures', async model => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [{
      id: 'test', name: 'Test', protocol: 'google-gemini', baseUrl: 'https://fixture.example/v1', apiKey: 'machine-key', models: [model]
    }] } })
    await plugin.activate(ctx)
    const fetch = vi.spyOn(globalThis, 'fetch')
    for (const status of [200, 502]) for (const body of ['<html>raw-marker</html>', '{"message":"raw-marker"}',
      '{"promptFeedback":{"blockReason":"raw-marker"}}']) {
      fetch.mockResolvedValueOnce(new Response(body, { status }))
      const err = await ctx.registered.creators[0]!.run({ params: { model, prompt: 'oak' }, inputs: [], actor: 'test' },
        { id: 'bad-response', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
      expect(err.message).toBe(`网关返回的格式不符合预期（HTTP ${status}）`)
      expect(err.errorI18n.translations.en).toContain('unexpected response format')
      expect(JSON.stringify(err)).not.toContain('raw-marker')
    }
  })

  it.each([
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'raw-marker' }] } }] }, 'SAFETY'],
    ['gemini-2.5-flash-image', { promptFeedback: { blockReason: 'BLOCK_RULE', blockReasonMessage: 'raw-marker' } }, 'BLOCK_RULE'],
    ['imagen-3.0-generate-002', { predictions: [], promptFeedback: { blockReason: 'SAFETY' } }, 'SAFETY'],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'STOP' }] }, ''],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'FINISH_REASON_UNSPECIFIED' }] }, ''],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'STOP' }, { finishReason: 'SAFETY' }] }, 'SAFETY'],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'raw-marker' }] }, ''],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'BLOCK_2' }] }, ''],
    ['imagen-3.0-generate-002', { predictions: [], promptFeedback: { blockReason: 'ABCD1234'.repeat(4) } }, ''],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'A'.repeat(40) }] }, 'A'.repeat(40)],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'A'.repeat(41) }] }, ''],
    ['gemini-2.5-flash-image', { candidates: [{ finishReason: 'FAKEKEYX' }] }, ''],
    ['gemini-nano-banana-3', { status: 'failed' }, 'failed'],
    ['gemini-nano-banana-3', { status: 'incomplete', steps: [] }, 'incomplete'],
    ['gemini-nano-banana-3', { status: 'cancelled', steps: [] }, 'cancelled'],
    ['gemini-nano-banana-3', { status: 'requires_action', steps: [] }, 'requires_action'],
    ['gemini-nano-banana-3', { status: 'completed', steps: [] }, ''],
    ['gemini-nano-banana-3', { status: 'FAILED', steps: [] }, ''],
    ['gemini-nano-banana-3', { status: 'raw_marker', steps: [] }, '']
  ] as const)('only reports a short enum when %s refuses an image (%j)', async (model, body, reason) => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [{
      id: 'test', name: 'Test', protocol: 'google-gemini', baseUrl: 'https://fixture.invalid/v1', apiKey: 'FakeKeyX', models: [model]
    }] } })
    await plugin.activate(ctx)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body))
    const err = await ctx.registered.creators[0]!.run({ params: { model, prompt: 'oak' }, inputs: [], actor: 'test' },
      { id: 'no-image', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
    expect(err.message).toBe('Gemini 接口没有返回图片（HTTP 200' + (reason ? '，原因 ' + reason : '') + '）')
    expect(err.errorI18n.translations.en).toBe('Gemini returned no image (HTTP 200' + (reason ? ', reason ' + reason : '') + ').')
    expect(JSON.stringify(err)).not.toMatch(/raw-marker|FAKEKEYX/)
  })

  it('reports automatic registration in both languages', async () => {
    const fake = await startFakeOpenAi(await createSolidPng(16, 16, { r: 1, g: 2, b: 3 }), true)
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [
      { id: 'openai-images', name: 'Studio', protocol: 'openai-images', baseUrl: fake.url, apiKey: 'sk-fake', models: ['gpt-image-2.6-sunburst'] }
    ] } })
    await plugin.activate(ctx)
    const progress = vi.fn()
    await ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'x' }, actor: 'agent:test' },
      { id: 'auto', signal: new AbortController().signal, progress, register: vi.fn() })
    expect(progress).toHaveBeenLastCalledWith(1, {
      source: '已生成并登记 1 张图片', translations: { en: 'Generated images added to the library (1)' }
    })
  })

  it('returns accurate dynamic schemas per model (gpt-image-2.6 vs 1.5 vs flux-1.1-pro)', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image' })
    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!

    const s26Edit = await creator.getParams!({ modelId: 'gpt-image-2.6-sunburst', inputKinds: ['image'], inputCount: 2 })
    expect(s26Edit.endpointLabel).toBe('images.edit')
    expect(s26Edit.refControlMode).toBe('prompt-ref')
    expect(s26Edit.editMaskMode).toBe('markup-png')
    const p26 = s26Edit.schema.properties as Record<string, Record<string, unknown>>
    expect(p26.quality!.enum).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(p26.complexity!.enum).toEqual(['low', 'medium', 'high'])
    expect('inputFidelity' in p26).toBe(false)
    expect('cfg' in p26).toBe(false)

    const s15Edit = await creator.getParams!({ modelId: 'gpt-image-1.5', inputKinds: ['image'], inputCount: 1 })
    expect(p26.n?.default).toBe(4)
    const p15 = s15Edit.schema.properties as Record<string, Record<string, unknown>>
    expect(p15.quality!.enum).toEqual(['auto', 'low', 'medium', 'high'])
    expect('complexity' in p15).toBe(false)
    expect(p15.inputFidelity!.enum).toEqual(['high', 'low'])

    const sDiff = await creator.getParams!({ modelId: 'flux-1.1-pro', inputKinds: ['image'], inputCount: 1 })
    expect(sDiff.endpointLabel).toBe('Diffusion')
    expect(sDiff.refControlMode).toBe('adapter-weight')
    const pDiff = sDiff.schema.properties as Record<string, unknown>
    expect('cfg' in pDiff && 'seed' in pDiff && 'negativePrompt' in pDiff).toBe(true)
  })

  // The 32×32 layers encode the same 16×16 central selection using opposite alpha conventions.
  it.each([
    ['markup', 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAOklEQVR4nO3OwQkAIAwEwbRhG/bfW2xBkHAI89j3TvXalSw6BwAAuAX0YwAAAAAAAAD/A0YDAACIAw6yDydbpCgLMQAAAABJRU5ErkJggg=='],
    ['mask', 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAN0lEQVR4nO3OQQkAMAwEsLMxG/PvrRUxRinkkX9S59akCAgIbAjkkYCAgICAgMD+wFcCAgLjgQaF4SV5V7AaQwAAAABJRU5ErkJggg==']
  ])('sends an unpicked candidate and its %s layer separately, feathers inward and measures the returned PNG', async (field, encoded) => {
    const base = await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 1 })
    const fake = await startFakeOpenAi(await createSolidPng(32, 32, { r: 40, g: 80, b: 210, alpha: 0 }), true)
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: {
      profiles: [{ id: 'openai-images', protocol: 'openai-images', baseUrl: fake.url, apiKey: String('test'), models: ['gpt-image-2.6-sunburst'] }]
    } })
    const basePath = path.join(ctx.tmpDir, 'second.png')
    fs.writeFileSync(basePath, base)
    await plugin.activate(ctx)
    let candidates: CandidateFile[] = []
    await ctx.registered.creators[0]!.run({
      params: { prompt: 'Refine the center', kind: 'texture', [field + 'PngBase64']: encoded, inputFidelity: 'low' },
      inputs: [], sourceInputs: [{ role: 'base', candidate: { path: basePath, kind: 'image', name: 'second.png', mime: 'image/png' } }],
      delivery: 'pick', actor: 'agent:test'
    }, {
      id: 'test-layer', delivery: 'pick', signal: new AbortController().signal, progress() {},
      async stageCandidates(items) { candidates = items }, async register() { throw new Error('unexpected registration') }
    })
    const req = fake.received[0]!
    expect(req.path).toBe('/v1/images/edits')
    const form = await new Response(new Uint8Array(req.raw), { headers: { 'Content-Type': req.contentType } }).formData()
    expect(Buffer.from(await (form.get('image') as File).arrayBuffer())).toEqual(base)
    const layer = form.get(field) as File
    expect(layer.type).toBe('image/png')
    expect(Buffer.from(await layer.arrayBuffer()).toString('base64')).toBe(encoded)
    expect(form.has('input_fidelity')).toBe(false)
    expect(form.has(field === 'markup' ? 'mask' : 'markup')).toBe(false)
    const meta = candidates[0]!.meta!
    expect(meta).toMatchObject({ width: 32, height: 32, seamScore: { x: expect.any(Number), y: expect.any(Number) } })
    expect(meta.warnings).toEqual(expect.arrayContaining([expect.stringContaining('32x32')]))
    const alpha = meta.alphaStats as { clear: number; partial: number; solid: number }
    expect(alpha.solid).toBeCloseTo(0.75)
    expect(alpha.clear).toBeGreaterThan(0)
    expect(alpha.partial).toBeGreaterThan(0)
  })

  it.each(['gemini-2.5-flash-image', 'imagen-3.0-generate-002', 'flux-1.1-pro'])('uses the configured transport and candidate count for %s', async model => {
    const png = await createSolidPng(24, 16, { r: 15, g: 64, b: 36 })
    const encoded = png.toString('base64')
    const diffusion = model.startsWith('flux')
    const imagen = model.startsWith('imagen')
    const requests: Array<{ path: string; headers: Headers; params: Record<string, unknown> }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input, init)
      requests.push({ path: new URL(req.url).pathname, headers: req.headers, params: await req.json() })
      const data = diffusion ? { data: [{ b64_json: encoded }, { b64_json: encoded }] }
        : imagen ? { predictions: [{ bytesBase64Encoded: encoded }, { bytesBase64Encoded: encoded }] }
        : { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: encoded } }] } }] }
      return Response.json(data)
    })
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: { profiles: [{
      id: 'test', name: 'Test', protocol: diffusion ? 'diffusion-http' : 'google-gemini',
      baseUrl: 'https://provider.example/v1', apiKey: String('machine-key'), models: [model]
    }] } })
    await plugin.activate(ctx)
    let candidates: CandidateFile[] = []
    await ctx.registered.creators[0]!.run({ params: { model, prompt: 'oak', n: 2, ...(diffusion ? { cfg: 5, negativePrompt: 'blur', seed: 42 } : { aspect: '16:9' }) },
      inputs: [], delivery: 'pick', actor: 'agent:test' }, { id: 'job-protocol', delivery: 'pick', signal: new AbortController().signal, progress() {},
      async stageCandidates(items) { candidates = items }, async register() { throw new Error() } })
    expect(candidates).toHaveLength(2)
    expect(candidates.every(c => c.meta?.width === 24 && c.meta?.height === 16)).toBe(true)
    const req = requests[0]!
    if (diffusion) {
      expect(req.path).toBe('/v1/images/generations')
      expect(req.params).toMatchObject({ n: 2, cfg_scale: 5, seed: 42, negative_prompt: 'blur' })
      expect(req.params).not.toHaveProperty('complexity')
    } else {
      expect(req.headers.get('x-goog-api-key')).toBe('machine-key')
      expect(requests).toHaveLength(imagen ? 1 : 2)
      expect(req.path).toBe('/v1/models/' + model + (imagen ? ':predict' : ':generateContent'))
      expect(req.params).toMatchObject(imagen ? { parameters: { sampleCount: 2, aspectRatio: '16:9' } }
        : { generationConfig: { imageConfig: { aspectRatio: '16:9' } } })
    }
  })

  it.each(['loopback', 'in-process'])('supports dryRun preview and stages inspected turnaround candidates in pick mode (%s)', async transport => {
    const png = await createSolidPng(64, 64, { r: 60, g: 80, b: 100, alpha: 1 })
    const fake = await startFakeOpenAi(png, transport === 'in-process')
    const ctx = createTestContext({
      pluginId: 'bowerbird.gen-image',
      settings: {
        profiles: [{ id: 'openai-images', name: 'OpenAI Fake', protocol: 'openai-images', baseUrl: fake.url, apiKey: String('sk-fake'), models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] }],
        defaultProfileId: 'openai-images',
        defaultModel: 'gpt-image-2.6-sunburst',
        styleAnchor: 'hand-painted stylized PBR'
      }
    })
    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!

    // 1. Dry-run makes zero HTTP calls
    let dryMsg = ''
    await creator.run(
      { params: { model: 'gpt-image-2.6-flare', prompt: 'oak chest', kind: 'turnaround', size: '1024x1024', quality: 'low', complexity: 'medium' }, inputs: [], dryRun: true, actor: 'agent:test' },
      { id: 'job_dry', signal: new AbortController().signal, progress(_v, m) { expect(typeof m).toBe('string'); dryMsg = m as string }, async register() { throw new Error('no') } }
    )
    expect(fake.received).toHaveLength(0)
    expect(JSON.parse(dryMsg)).toMatchObject({ dryRun: true, profile: 'OpenAI Fake', preview: { endpoint: 'generations' } })
    expect(dryMsg).toContain('gpt-image-2.6-flare')
    expect(dryMsg).toContain('hand-painted stylized PBR')

    // 2. Real call in pick mode stages candidate with png-inspect dimensions & turnaround ViewGrid
    let staged: CandidateFile[] = []
    const messages: Array<string | LocalizedMessage> = []
    const job: JobContext = {
      id: 'job_pick',
      delivery: 'pick',
      signal: new AbortController().signal,
      progress(_value, message) { if (message) messages.push(message) },
      async stageCandidates(items) { staged = items },
      async register(_r: RegisterRequest) { throw new Error('should stage, not register') }
    }
    await creator.run({ params: { model: 'gpt-image-2.6-sunburst', prompt: 'gothic chest', kind: 'turnaround', size: '1024x1024', quality: 'xhigh', complexity: 'high' }, inputs: [], folder: 'props/chest', delivery: 'pick', actor: 'user:lin' }, job)
    expect(fake.received).toHaveLength(1)
    expect(fake.received[0]!.path).toBe('/v1/images/generations')
    expect(staged).toHaveLength(1)
    const english = (text: string) => localizeText(text, 'en', manifest.bowerbird.l10n)
    expect(english(staged[0]!.label)).toBe('2×2 turnaround sheet #1')
    expect(messages.map(m => messageSource(encodeMessage(m)))).toEqual([
      '正在调用 gpt-image-2.6-sunburst（OpenAI Fake）…', '已收到 1 张图，正在体检并暂存…', '已生成 1 张候选，待画布挑选'
    ])
    expect(messages.map(m => localizeMessage(m, 'en'))).toEqual([
      'Calling gpt-image-2.6-sunburst (OpenAI Fake)…',
      'Checking and staging images (1)…',
      'Candidates ready to pick on the canvas (1)'
    ])
    expect((staged[0]!.meta!.warnings as string[]).map(english)).toContain('Requested 1024x1024. The gateway returned 64x64.')
    expect(fs.existsSync(staged[0]!.tempPath)).toBe(true)
    expect(staged[0]!.meta).toMatchObject({ width: 64, height: 64, requestId: 'req_fake_26' })
    expect(staged[0]!.registerDefaults?.views).toEqual({ rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] })
  })
})
