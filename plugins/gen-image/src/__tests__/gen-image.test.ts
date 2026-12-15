import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestContext } from '@bowerbird/plugin-sdk/testing'
import { localizeText } from '@bowerbird/schema'
import manifest from '../../package.json'
import type { CandidateFile, JobContext, RegisterRequest } from '@bowerbird/plugin-sdk'
import { createSolidPng } from '@bowerbird/pipeline-kit'
import plugin from '../server.js'

const servers: http.Server[] = []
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
      profiles: [{ id: 'openai-images', protocol: 'openai-images', baseUrl: fake.url, apiKey: 'test', models: ['gpt-image-2.6-sunburst'] }]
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
      baseUrl: 'https://provider.example/v1', apiKey: 'machine-key', models: [model]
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
        profiles: [{ id: 'openai-images', name: 'OpenAI Fake', protocol: 'openai-images', baseUrl: fake.url, apiKey: 'sk-fake', models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] }],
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
      { id: 'job_dry', signal: new AbortController().signal, progress(_v, m) { dryMsg = m ?? '' }, async register() { throw new Error('no') } }
    )
    expect(fake.received).toHaveLength(0)
    expect(dryMsg).toContain('gpt-image-2.6-flare')
    expect(dryMsg).toContain('hand-painted stylized PBR')

    // 2. Real call in pick mode stages candidate with png-inspect dimensions & turnaround ViewGrid
    let staged: CandidateFile[] = []
    const messages: string[] = []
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
    expect(messages.map(english)).toEqual([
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
