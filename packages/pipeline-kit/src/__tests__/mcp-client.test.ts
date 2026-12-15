import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpClientPool } from '../mcp-client.js'

const cfg = { kind: 'http', url: 'https://gateway.invalid/mcp' } as const
const pool = new McpClientPool()
const unexpected = {
  message: 'MCP 返回的格式不符合预期',
  errorI18n: { source: 'MCP 返回的格式不符合预期', translations: { en: 'MCP returned an unexpected response format.' } }
}

afterEach(async () => {
  await pool.closeAll()
  vi.restoreAllMocks()
})

// Only replace the wire. Initialization, protocol dispatch and result validation use the installed SDK.
function serve(result: unknown, version?: string) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const { id, method, params } = JSON.parse(String(init?.body))
    if (id === undefined) return new Response(null, { status: 204 })
    if (method === 'tools/call' && result instanceof Response) return result
    const hello = { protocolVersion: version ?? params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    return Response.json({ jsonrpc: '2.0', id, result: method === 'initialize' ? hello : result })
  })
}

describe('MCP result validation', () => {
  it('rejects invalid success content without storing a schema dump', async () => {
    serve({ content: [{ type: 'text', text: 42 }] })
    await expect(pool.callTool(cfg, 'demo', {})).rejects.toMatchObject(unexpected)
  })

  it('keeps just the valid text of a failed tool even alongside malformed blocks', async () => {
    serve({ isError: true, structuredContent: { message: 'raw-marker' }, content: [
      { type: 'text', text: 'try later' }, { type: 'image', mimeType: 'image/png', data: 'invalid base64!' },
      { type: 'text', text: 42 }, { type: 'text', text: 'raw-marker', annotations: { priority: 10 } },
      { type: 'text', text: 'out of quota' }
    ] })
    await expect(pool.callTool(cfg, 'demo', {})).resolves.toEqual({
      isError: true, content: [{ type: 'text', text: 'try later' }, { type: 'text', text: 'out of quota' }]
    })
  })

  it('does not copy a server-chosen property name from a validation path', async () => {
    serve({ tools: [{ name: 'demo', inputSchema: { type: 'object', properties: { 'raw-marker in path': 42 } } }] })
    await expect(pool.inspect(cfg)).rejects.toMatchObject(unexpected)
  })

  it('does not echo an unsupported protocol version', async () => {
    serve({}, 'raw-marker in version')
    await expect(pool.inspect(cfg)).rejects.toMatchObject(unexpected)
  })

  it('still reports local process and connection failures without copying the cause message', async () => {
    await expect(pool.inspect({ kind: 'stdio', command: 'bowerbird-fixture-missing-executable' }))
      .rejects.toMatchObject({ code: 'ENOENT', message: expect.stringContaining('bowerbird-fixture-missing-executable') })
    const cause = Object.assign(new Error('raw-marker'), { code: 'ECONNREFUSED' })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause }))
    const error = await pool.inspect(cfg).catch(e => e)
    expect(error.message).toBe('fetch failed (ECONNREFUSED)')
    expect(error.cause).toEqual({ code: 'ECONNREFUSED' })
    expect(JSON.stringify(error)).not.toContain('raw-marker')
  })

  it('only includes short uppercase connection codes and never echoes the query', async () => {
    const endpoint = { ...cfg, url: cfg.url + '?api_key=fake-query' }
    const fetch = vi.spyOn(globalThis, 'fetch')
    for (const code of ['ERR_TLS_CERT_ALTNAME_INVALID', 'A'.repeat(64), 'A'.repeat(65), 'raw-marker', 'BAD CODE', 401]) {
      fetch.mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code, message: endpoint.url } }))
      const error = await pool.inspect(endpoint).catch(e => e)
      const allowed = code === 'ERR_TLS_CERT_ALTNAME_INVALID' || code === 'A'.repeat(64)
      expect(error.message).toBe(allowed ? `fetch failed (${code})` : 'fetch failed')
      expect(error.cause).toEqual(allowed ? { code } : undefined)
      expect(JSON.stringify(error)).not.toMatch(/gateway\.invalid|fake-query|raw-marker/)
    }
  })

  it.each([401, 404, 502])('reports HTTP %d without the response or endpoint', async status => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('raw-marker', { status, statusText: 'raw-marker' }))
    const error = await pool.inspect({ ...cfg, url: cfg.url + '?profile=raw-marker' }).catch(e => e)
    expect(error.message).toBe(`MCP 服务返回 HTTP ${status}`)
    expect(error.errorI18n.translations.en).toBe(`The MCP server returned HTTP ${status}.`)
    expect(JSON.stringify(error)).not.toMatch(/gateway\.invalid|raw-marker/)
  })

  it('keeps the SDK sentinel for a bad content type out of HTTP status messages', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('raw-marker'))
    await expect(pool.inspect(cfg)).rejects.toMatchObject(unexpected)
  })

  it.each(['initialize', 'tools/call'])('reports a local exit during %s without stderr', async method => {
    const script = `
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { method, params, id } = JSON.parse(line)
        if (method === '${method}') {
          console.error('raw-marker')
          process.exit(17)
        }
        if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {
          protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }
        } }))
      })
    `
    const error = await pool.callTool({ kind: 'stdio', command: process.execPath, args: ['-e', script] }, 'demo', {}).catch(e => e)
    expect(error.message).toBe('MCP 连接已断开（退出码 17）')
    expect(error.errorI18n.translations.en).toBe('The MCP connection closed (exit code 17).')
    expect(JSON.stringify(error)).not.toContain('raw-marker')
  })

  it('preserves local cancellation and timeout', async () => {
    serve(new Response(null, { status: 202 }))
    await expect(pool.callTool(cfg, 'demo', {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(pool.callTool(cfg, 'demo', {}, { timeoutMs: 20 })).rejects.toThrow(/timed out/i)
  })

  it.each([
    [{ code: -32000, message: 'Connection closed' }, 'MCP 连接已断开'],
    [{ code: -32000, message: 'Connection closed', data: { exitCode: 13, text: 'raw-marker' } }, unexpected.message],
    [{ code: -32000, message: 'Connection closed raw-marker' }, unexpected.message],
    [{ code: -32001, message: 'raw-marker' }, unexpected.message],
    [{ code: -32001, message: 'raw-marker', data: { timeout: 42, text: 'raw-marker' } }, 'MCP error -32001: Request timed out'],
    [{ code: 401, message: 'raw-marker' }, unexpected.message]
  ] as const)('uses only fixed messages for peer-supplied errors (%j)', async (error, message) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => Response.json({
      jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, error
    }))
    const failure = await pool.inspect(cfg).catch(e => e)
    expect(failure.message).toBe(message)
    expect(JSON.stringify(failure)).not.toContain('raw-marker')
  })
})
