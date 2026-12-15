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
    expect(error.message).toContain('fetch failed')
    expect(error.cause).toEqual({ code: 'ECONNREFUSED' })
    expect(JSON.stringify(error)).not.toContain('raw-marker')
  })

  it('preserves local cancellation and timeout', async () => {
    serve(new Response(null, { status: 202 }))
    await expect(pool.callTool(cfg, 'demo', {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(pool.callTool(cfg, 'demo', {}, { timeoutMs: 20 })).rejects.toThrow(/timed out/i)
  })

  it('does not trust a remote error with the timeout code', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => Response.json({
      jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, error: { code: -32001, message: 'raw-marker' }
    }))
    await expect(pool.inspect(cfg)).rejects.toMatchObject(unexpected)
  })
})
