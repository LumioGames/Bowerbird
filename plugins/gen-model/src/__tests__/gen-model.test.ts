import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestContext } from '@bowerbird/plugin-sdk/testing'
import { creatorParams, localizeMessage, localizeText, messageSource, type LocalizedMessage } from '@bowerbird/schema'
import manifest from '../../package.json'
import { LocalizedError, type CandidateFile, type JobContext } from '@bowerbird/plugin-sdk'
import { createSolidPng, McpClientPool } from '@bowerbird/pipeline-kit'
import plugin from '../server.js'

const servers: http.Server[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await plugin.deactivate?.()
  for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r()))
})

describe('bowerbird.gen-model (Tripo3D MCP / REST) plugin', () => {
  it.each(['rig', 'retopology'])('uses the configured model version for %s', async modelOperation => {
    const modelVersion = 'v3.0-20250812'
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { modelVersion, transport: 'http-api' } })
    await plugin.activate(ctx)
    let preview = ''
    await ctx.registered.creators[0]!.run({
      actor: 'test', inputs: [], params: { modelOperation }, dryRun: true,
      sourceInputs: [{ role: 'model', candidate: { path: 'mesh.glb', name: 'mesh.glb', kind: 'model', mime: 'model/gltf-binary' } }]
    }, { id: 'preview', signal: new AbortController().signal, register: vi.fn(), progress(_, text) { preview = String(text) } })
    expect(JSON.parse(preview)).toMatchObject({ modelVersion, tool: modelOperation === 'rig' ? 'rig_model' : 'retopo_model' })
  })

  it('sends the declared defaults for every Tripo model version', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'http-api', apiKey: 'test-key' } })
    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!
    const { schema } = await creator.getParams!({ inputKinds: [], inputCount: 0 })
    const fields = schema.properties as Record<string, { enum: string[] }>
    const gateway = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 400 }))
    for (const model of [undefined, ...fields.model!.enum]) {
      const params = { prompt: 'oak', ...(model && { model }) }
      const form = creatorParams(schema, params)
      const send = async (values: Record<string, unknown>) => {
        gateway.mockClear()
        await expect(creator.run({ inputs: [], params: values, actor: 'test' }, {
          id: 'defaults', delivery: 'pick', signal: new AbortController().signal, progress() {}, register: vi.fn()
        })).rejects.toThrow(/400/)
        return JSON.parse(String(gateway.mock.calls[0]![1]!.body))
      }
      const body = await send(params)
      expect(body).toEqual(await send(form))
      expect(body).toMatchObject({ model: form.model, quad: form.topology === 'quad', face_limit: form.maxTriangles, pbr: form.pbrBake })
    }
  })

  it('keeps the preview as JSON and reports submission, polling and registration in both languages', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'http-api', apiKey: 'test-key' } })
    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!
    const request = { inputs: [], params: { prompt: 'chest' }, actor: 'user:test' }
    const progress = vi.fn()
    const job = { id: 'auto', signal: new AbortController().signal, progress, register: vi.fn() }
    const gateway = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: { task_id: 't' } }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'running', progress: 50 } }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'success', glb_base64: 'Z2xURg==' } }))
    expect(creator.params).toMatchObject({ properties: { n: { default: 1 } } })
    await creator.run({ ...request, dryRun: true }, job)
    expect(gateway).not.toHaveBeenCalled()
    const preview = progress.mock.calls[0]![1]
    expect(typeof preview).toBe('string')
    expect(JSON.parse(preview)).toMatchObject({ dryRun: true, transport: 'http-api', tool: 'text_to_model', inputCount: 0 })
    progress.mockClear()
    await creator.run(request, job)
    expect(progress.mock.calls.map(([, m]) => m)).toEqual([
      { source: '正在提交 Tripo 任务 (1/1)…', translations: { en: 'Submitting Tripo job (1/1)…' } },
      { source: 'Tripo 建模中 (1/1)…', translations: { en: 'Generating Tripo model (1/1)…' } },
      { source: '已生成并登记 1 个 3D 模型', translations: { en: 'Generated 3D models added to the library (1)' } }
    ])
  })

  it.each([['http-api', 'apiBase'], ['mcp-http', 'httpUrl']].flatMap(([transport, field]) =>
    ['https://svc:假密码@gateway.invalid/v1', 'https://gateway.invalid/v1#fake', 'https://gateway.invalid/v1?#',
      ...(transport === 'http-api' ? ['https://gateway.invalid/v1?api-key=fake'] : [])]
      .map(url => ({ transport, field: field!, url }))))('rejects unsafe $transport addresses before generation and diagnostics ($url)', async ({ transport, field, url }) => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: {
      transport, apiKey: 'fake-key', [field]: url
    } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'))
    const inspect = vi.spyOn(McpClientPool.prototype, 'inspect').mockRejectedValue(new Error('unexpected handshake'))
    await plugin.activate(ctx)
    const run = (dryRun: boolean) => ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'chest' }, actor: 'test', dryRun },
      { id: 'bad-url', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() })
    for (const dryRun of [true, false]) {
      const err = await run(dryRun).catch(e => e)
      expect(err.message).toContain('账号密码')
      expect(err.errorI18n.translations.en).toMatch(/username.*password/)
      expect(JSON.stringify(err)).not.toMatch(/svc|假密码|gateway\.invalid/)
    }
    const report = await plugin.diagnose!(ctx)
    expect(report.steps[0]).toMatchObject({ status: 'fail' })
    const english = localizeText(report.summary, 'en', manifest.bowerbird.l10n)
    expect(english).toMatch(/username.*password.*fragment/)
    expect(english.includes('query string')).toBe(transport === 'http-api')
    expect(JSON.stringify(report)).not.toMatch(/svc|假密码|gateway\.invalid/)
    expect(fetch).not.toHaveBeenCalled()
    expect(inspect).not.toHaveBeenCalled()
  })

  it('uses the full MCP endpoint for requests and keeps it out of previews, failures and diagnostics', async () => {
    const httpUrl = 'https://gateway.invalid/mcp?profile=studio&api_key=fake%2Bquery'
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'mcp-http', httpUrl } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', {
      cause: { code: 'ENOTFOUND', message: httpUrl }
    }))
    await plugin.activate(ctx)
    const progress = vi.fn()
    const run = (dryRun: boolean) => ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'chest' }, actor: 'test', dryRun },
      { id: 'query', signal: new AbortController().signal, progress, register: vi.fn() })
    await run(true)
    expect(fetch).not.toHaveBeenCalled()
    const err = await run(false).catch(e => e)
    const report = await plugin.diagnose!(ctx)
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [url] of fetch.mock.calls) expect(String(url)).toBe(httpUrl)
    expect(err.message).toBe('fetch failed (ENOTFOUND)')
    expect(report.steps.find(step => step.id === 'handshake')?.detail).toBe(err.message)
    expect(JSON.stringify([progress.mock.calls, err, report])).not.toMatch(/gateway\.invalid|api_key|fake%2Bquery|studio/)
    fetch.mockResolvedValueOnce(new Response(httpUrl, { status: 401 }))
    const handshake = (await plugin.diagnose!(ctx)).steps.find(step => step.id === 'handshake')!
    expect(handshake.detail).toBe('MCP 服务返回 HTTP 401')
    expect(localizeText(handshake.detail, 'en', manifest.bowerbird.l10n)).toBe('The MCP server returned HTTP 401.')
  })

  it('translates an immediate local MCP exit, including exit code zero', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: {
      transport: 'mcp-stdio', command: process.execPath, args: ['-e', 'process.exit(0)']
    } })
    await plugin.activate(ctx)
    const handshake = (await plugin.diagnose!(ctx)).steps.find(step => step.id === 'handshake')!
    expect(handshake.detail).toBe('MCP 连接已断开（退出码 0）')
    expect(localizeText(handshake.detail, 'en', manifest.bowerbird.l10n)).toBe('The MCP connection closed (exit code 0).')
  })

  it('treats a malformed saved key as missing for REST and diagnostics', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'http-api', apiKey: {} } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'))
    await plugin.activate(ctx)
    await expect(ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'chest' }, actor: 'test' },
      { id: 'bad-key', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() })).rejects.toThrow('请先配置 Tripo API Key')
    expect((await plugin.diagnose!(ctx)).steps.find(s => s.id === 'auth')?.status).toBe('warn')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('only includes bounded MCP text blocks in tool failures', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'mcp-http', apiKey: 'fake:key42' } })
    await plugin.activate(ctx)
    vi.spyOn(McpClientPool.prototype, 'inspect').mockResolvedValue({ tools: [{ name: 'text_to_model' }], latencyMs: 1 })
    const call = vi.spyOn(McpClientPool.prototype, 'callTool').mockResolvedValue({
      isError: true, structuredContent: { message: 'raw-marker' },
      content: [{ type: 'image', text: 'raw-marker' }, ...Array.from({ length: 6 }, () => ({
        type: 'text', text: 'denied Bearer fake:key42 ' + 'x'.repeat(500) + 'raw-marker'
      }))]
    })
    const run = () => ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'chest' }, actor: 'test' },
      { id: 'bad-mcp', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
    const err = await run()
    for (const text of [err.message, err.errorI18n.translations.en]) {
      expect(text).toContain('denied Bearer [redacted]')
      expect(text).not.toMatch(/raw-marker|fake|key42/)
      expect(text.length).toBeLessThanOrEqual(2000)
    }
    call.mockResolvedValueOnce({ isError: true, structuredContent: { message: 'raw-marker' }, content: [] })
    expect(JSON.stringify(await run())).not.toContain('raw-marker')
  })

  it('reports only a status and a fixed sentence for unexpected Tripo responses', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'http-api', apiKey: 'fake-key' } })
    await plugin.activate(ctx)
    const fetch = vi.spyOn(globalThis, 'fetch')
    for (const status of [200, 502]) for (const body of ['raw-marker', '<html>raw-marker</html>', '{"msg":"raw-marker"}', '{"error":{"message":"raw-marker"}}']) {
      fetch.mockResolvedValueOnce(new Response(body, { status }))
      const err = await ctx.registered.creators[0]!.run({ inputs: [], params: { prompt: 'chest' }, actor: 'test' },
        { id: 'bad-rest', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
      expect(err.message).toContain(`HTTP ${status}`)
      expect(err.errorI18n.translations.en).toContain('unexpected response format')
      expect(JSON.stringify(err)).not.toContain('raw-marker')
    }
  })

  it('retains validation and Tripo REST failure details', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'http-api', apiKey: 'test-key' } })
    await plugin.activate(ctx)
    const run = (prompt: string) => ctx.registered.creators[0]!.run({ inputs: [], params: { prompt }, actor: 'user:test' },
      { id: 'error', signal: new AbortController().signal, progress() {}, register: vi.fn() })
    const failure = await run('').catch(e => e)
    expect(failure).toBeInstanceOf(LocalizedError)
    expect(failure.message).toBe('文生 3D 需要填写提示词或连接输入图')
    expect(failure.errorI18n.translations.en).toContain('connect an input image')
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 403 }))
    const denied = await run('chest').catch(e => e)
    expect(denied).toBeInstanceOf(LocalizedError)
    expect(denied.message).toBe('网关返回的格式不符合预期（HTTP 403）')
    expect(denied.errorI18n.translations.en).toBe('The gateway returned an unexpected response format (HTTP 403).')
    const detail = '账户受限 {0} $&. Key test-key Bearer other42-FAKE-token /file?sig=hidden'
    fetch.mockResolvedValueOnce(Response.json({ message: detail }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ code: 401, message: detail }))
      .mockResolvedValueOnce(Response.json({ data: { task_id: 't' } }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'failed', message: detail, error: { message: 'raw-marker' } } }))
    for (const source of ['请求失败（HTTP 403）', '请求失败（HTTP 200）：401', '任务无法继续（failed）']) {
      const error = await run('chest').catch(e => e)
      expect(error.message).toContain(source)
      for (const text of [error.message, error.errorI18n.translations.en]) {
        expect(text).toContain('账户受限 {0} $&. Key [redacted] Bearer [redacted] /file?[redacted]')
        expect(text).not.toMatch(/test-key|raw-marker/)
      }
    }
  })

  it('diagnoses missing local runner with explicit OS remediation command without installing', async () => {
    const ctx = createTestContext({
      pluginId: 'bowerbird.gen-model',
      settings: { transport: 'mcp-stdio', command: 'nonexistent-uvx-binary-xyz', args: 'tripo-mcp', apiKey: '' }
    })
    await plugin.activate(ctx)
    const report = await plugin.diagnose!(ctx)
    expect(report.state).toBe('missing-dependency')
    const runtimeStep = report.steps.find(s => s.id === 'runtime')
    expect(runtimeStep?.status).toBe('fail')
    expect(runtimeStep?.remediationCmd).toBeTruthy()
  })

  it('drives a paginated stdio MCP server using its advertised fields and a job-local model file', async () => {
    const script = `
      const fs = require('node:fs')
      const input = require('node:readline').createInterface({ input: process.stdin })
      const tool = (name, properties) => ({ name, inputSchema: { type: 'object', properties } })
      input.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.id === undefined) return
        let result
        if (msg.method === 'initialize') result = {
          protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }
        }
        if (msg.method === 'tools/list') result = msg.params?.cursor
          ? { tools: [tool('tripo_get_model_task', { model_task_id: { type: 'string' } })] }
          : { tools: [tool('tripo_text_to_model', { model: { type: 'string' }, prompt: { type: 'string' } })], nextCursor: 'next-page' }
        if (msg.method === 'tools/call') {
          fs.appendFileSync('calls.jsonl', JSON.stringify(msg.params) + '\\n')
          fs.writeFileSync('download.glb', 'glTF_FIXTURE')
          const data = msg.params.name === 'tripo_text_to_model' ? { task_id: 'remote-job' } : { status: 'success', file_path: 'download.glb' }
          result = { content: [{ type: 'text', text: JSON.stringify(data) }] }
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
      })
    `
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model', settings: { transport: 'mcp-stdio', command: process.execPath, args: ['-e', script] } })
    await plugin.activate(ctx)
    try {
      let output: CandidateFile[] = []
      await ctx.registered.creators[0]!.run({ actor: 'user:lin', inputs: [], params: { prompt: 'chest' } }, {
        id: 'stdio', delivery: 'pick', signal: new AbortController().signal, progress() {},
        async stageCandidates(items) { output = items }, async register() { throw new Error('should stage') }
      })
      const calls = fs.readFileSync(path.join(ctx.tmpDir, 'jobs/stdio/calls.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row))
      expect(calls).toEqual([
        { name: 'tripo_text_to_model', arguments: { model: 'v3.1-20260211', prompt: 'chest' } },
        { name: 'tripo_get_model_task', arguments: { model_task_id: 'remote-job' } }
      ])
      expect(fs.readFileSync(output[0]!.tempPath, 'utf8')).toBe('glTF_FIXTURE')
    } finally { await plugin.deactivate?.(ctx) }
  })

  it('uploads a staged model or image to v3, resumes its rig task and authenticates diagnostics without submitting work', async () => {
    const origin = 'https://openapi.tripo3d.ai'
    const submissions: Array<{ path: string; body: Record<string, unknown> }> = []
    const uploads: string[] = []
    const status: string[] = []
    const fakeGlb = Buffer.from('glTF_FIXTURE')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input, init)
      const url = new URL(req.url)
      if (url.hostname === 'download.example') {
        expect(req.headers.has('authorization')).toBe(false)
        return new Response(fakeGlb)
      }
      expect(url.origin).toBe(origin)
      expect(req.headers.get('authorization')).toBe('Bearer local-test')
      if (url.pathname === '/v3/account/balance') return Response.json({ code: 0, data: { balance: 7 } })
      if (url.pathname === '/v3/files') {
        const file = (await req.formData()).get('file') as File
        expect(file.size).toBeGreaterThan(0)
        uploads.push(file.name)
        return Response.json({ code: 0, data: { file_token: 'file_' + uploads.length } })
      }
      if (url.pathname.startsWith('/v3/tasks/')) {
        const id = url.pathname.split('/').at(-1)!
        status.push(id)
        return Response.json({ code: 0, data: { status: 'success', output: { model_url: 'https://download.example/out.glb' } } })
      }
      if (req.method !== 'POST') throw new Error('Unexpected request ' + url.pathname)
      submissions.push({ path: url.pathname, body: await req.json() })
      return Response.json({ code: 0, data: { task_id: 'task_' + submissions.length } })
    })
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-model',
      settings: { transport: 'http-api', apiBase: 'https://openapi.tripo3d.ai/v3', apiKey: String('local-test') } })
    await plugin.activate(ctx)
    await plugin.diagnose!(ctx)
    expect(submissions).toEqual([])
    const image = path.join(ctx.tmpDir, 'exact-base.png')
    fs.writeFileSync(image, await createSolidPng(16, 16, { r: 20, g: 50, b: 90, alpha: 1 }))
    const request = { actor: 'user:lin', inputs: [], params: { prompt: 'character', autoRig: true },
      sourceInputs: [{ role: 'reference', candidate: { path: image, name: 'exact-base.png', kind: 'image' as const, mime: 'image/png' } }] }
    const checkpoints: Record<string, unknown>[] = []
    let staged: CandidateFile[] = []
    const job: JobContext = { id: 'v3_image', delivery: 'pick', signal: new AbortController().signal,
      progress() {}, async register() { throw new Error('should stage') },
      async saveCheckpoint(state) { checkpoints.push(state) }, async stageCandidates(items) { staged = items } }
    const creator = ctx.registered.creators[0]!
    await creator.run(request, job)
    expect(uploads).toEqual(['exact-base.png'])
    expect(submissions).toEqual([
      { path: '/v3/generation/image-to-model', body: { model: 'v3.1-20260211', input: 'file_1', pbr: true, quad: true, face_limit: 5000 } },
      { path: '/v3/animations/rig', body: { model: 'v3.0-20260909', input: 'task_1', out_format: 'glb', rig_type: 'biped' } }
    ])
    expect(checkpoints.at(-1)).toMatchObject({ taskIds: ['task_1'], rigIds: ['task_2'] })
    expect(staged[0]?.meta).toMatchObject({ autoRig: true, remoteTaskId: 'task_2' })
    status.length = 0
    await creator.run(request, { ...job, checkpoint: checkpoints.at(-1) })
    expect(status).toEqual(['task_2'])
    expect(submissions).toHaveLength(2)
    expect(uploads).toHaveLength(1)
    const model = staged[0]!
    await creator.run({ actor: 'user:lin', params: { modelOperation: 'retopology' }, inputs: [],
      sourceInputs: [{ role: 'model', candidate: { path: model.tempPath, name: 'rigged.glb', kind: 'model', mime: model.mime } }] }, { ...job, id: 'v3_mesh' })
    expect(staged[0]!.registerDefaults!.provenance).toMatchObject({
      tool: 'tripo-rest · v3.1-20260211', params: { modelVersion: 'v3.1-20260211' }
    })
    expect(submissions.at(-1)).toEqual({ path: '/v3/mesh/decimate', body: { input: 'file_2', model: 'v2.0', quad: true, face_limit: 5000 } })
    expect(uploads).toHaveLength(2)
    await creator.run({ ...request, params: { prompt: 'chest', autoRig: false }, sourceInputs: [{ ...request.sourceInputs[0]!,
      candidate: { ...request.sourceInputs[0]!.candidate, views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] } } }] }, { ...job, id: 'v3_sheet' })
    expect(uploads.slice(2).sort()).toEqual(['back.png', 'front.png', 'side.png'])
    expect(submissions.at(-1)).toMatchObject({ path: '/v3/generation/multiview-to-model', body: { inputs: [expect.any(String), expect.any(String), expect.any(String), ''] } })
  })

  it.each(['loopback', 'in-process'])('crops a turnaround, submits a batch and resumes both GLBs without another submission (%s)', async transport => {
    const fakeGlb = Buffer.from('glTF_BINARY_MOCK')
    let submits = 0
    const submissions: Record<string, unknown>[] = []
    let origin = 'https://fixture.example'
    const gateway = async (request: Request): Promise<Response> => {
      const url = new URL(request.url)
      if (url.pathname === '/v3/files') {
        const file = (await request.formData()).get('file') as File
        expect(file.size).toBeGreaterThan(0)
        return Response.json({ code: 0, data: { file_token: String('upload-test') } })
      }
      if (url.pathname === '/v3/generation/multiview-to-model' && request.method === 'POST') {
        submissions.push(await request.json())
        return Response.json({ code: 0, data: { task_id: 'tripo_' + ++submits } })
      }
      if (/^\/v3\/tasks\/tripo_[12]$/.test(url.pathname)) {
        return Response.json({ code: 0, data: { status: 'success', progress: 100, output: { pbr_model: { url: origin + '/out.glb' } } } })
      }
      if (url.pathname === '/out.glb') return new Response(fakeGlb, { headers: { 'Content-Type': 'model/gltf-binary' } })
      return new Response(null, { status: 404 })
    }
    if (transport === 'in-process') {
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => gateway(new Request(input, init)))
    } else {
      const srv = http.createServer(async (req, res) => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        const reply = await gateway(new Request(origin + req.url, { method: req.method,
          headers: { 'Content-Type': req.headers['content-type'] ?? '' },
          ...(chunks.length ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}) }))
        res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()))
      })
      servers.push(srv)
      await new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve) })
      origin = 'http://127.0.0.1:' + (srv.address() as { port: number }).port
    }

    const sheet = await createSolidPng(64, 64, { r: 80, g: 80, b: 80, alpha: 1 })
    const ctx = createTestContext({
      pluginId: 'bowerbird.gen-model',
      settings: { transport: 'http-api', apiBase: origin + '/v3', apiKey: String('tsk_fake') },
      library: {
        filePath: async () => sheetPath,
        get: async () => ({
          id: '0195a000-0000-7000-8000-000000000010',
          name: 'chest_turnaround.png',
          format: 'image',
          hasViews: true,
          views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] },
          targetSize: { w: 1.26, h: 0.95, d: 0.87, from: '0195a000-0000-7000-8000-000000000011' }
        } as never)
      }
    })
    const sheetPath = path.join(ctx.tmpDir, 'sheet.png')
    fs.writeFileSync(sheetPath, sheet)

    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!
    const checkpoints: Record<string, unknown>[] = []
    let staged: CandidateFile[] = []

    const messages: Array<string | LocalizedMessage> = []
    const job: JobContext = {
      id: 'job_tripo_1',
      delivery: 'pick',
      checkpoint: null,
      signal: new AbortController().signal,
      progress(_value, message) { if (message) messages.push(message) },
      async saveCheckpoint(s) { checkpoints.push(s) },
      async stageCandidates(items) { staged = items },
      async register() { throw new Error('should stage') }
    }

    await creator.run({
      params: { prompt: 'gothic dungeon chest', topology: 'quad', maxTriangles: 4500, n: 2 },
      inputs: [{ role: 'turnaround', asset: { id: '0195a000-0000-7000-8000-000000000010', name: 'chest_turnaround.png', format: 'image', hasViews: true } as never }],
      delivery: 'pick',
      actor: 'user:lin'
    }, job)

    expect(submits).toBe(2)
    expect(checkpoints.at(-1)).toMatchObject({ taskIds: ['tripo_1', 'tripo_2'], index: 1, toolName: 'multiview_to_model' })
    expect(submissions[0]).toMatchObject({ model: 'v3.1-20260211', inputs: ['upload-test', 'upload-test', 'upload-test', ''] })
    expect(JSON.stringify(submissions)).not.toContain(ctx.tmpDir)
    expect(staged.map(c => c.meta?.remoteTaskId)).toEqual(['tripo_1', 'tripo_2'])
    const english = (text: string) => localizeText(text, 'en', manifest.bowerbird.l10n)
    expect(staged.map(c => english(c.label))).toEqual(['Model #1', 'Model #2'])
    expect(messages.map(messageSource)).toEqual([
      '正在提交 Tripo 任务 (1/2)…', '正在提交 Tripo 任务 (2/2)…', '已生成 2 个 3D 候选，待画布检验定稿'
    ])
    expect(messages.map(m => localizeMessage(m, 'en'))).toEqual([
      'Submitting Tripo job (1/2)…',
      'Submitting Tripo job (2/2)…',
      '3D candidates ready for review on the canvas (2)'
    ])
    expect(fs.readFileSync(staged[0]!.tempPath)).toEqual(fakeGlb)

    // Verify 4 cropped views were produced
    const viewDir = path.join(ctx.tmpDir, 'jobs', 'job_tripo_1', 'views')
    expect(fs.readdirSync(viewDir).sort()).toEqual(['back.png', 'front.png', 'side.png', 'top.png'])

    // Restore a batch after the second remote submission.
    let resumedStaged: CandidateFile[] = []
    await creator.run({
      params: { prompt: 'gothic dungeon chest', n: 2 },
      inputs: [{ role: 'turnaround', asset: { id: '0195a000-0000-7000-8000-000000000010', name: 'chest_turnaround.png', format: 'image', hasViews: true } as never }],
      delivery: 'pick',
      actor: 'user:lin'
    }, { ...job, id: 'job_tripo_resume', checkpoint: checkpoints.at(-1)!, async stageCandidates(items) { resumedStaged = items } })
    expect(submits).toBe(2)
    expect(resumedStaged.map(c => c.meta?.remoteTaskId)).toEqual(['tripo_1', 'tripo_2'])
  })
})
