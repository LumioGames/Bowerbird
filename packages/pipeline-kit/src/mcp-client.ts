/**
 * Reusable MCP Client pool over `@modelcontextprotocol/sdk/client` for external tool plugins (e.g. Tripo3D MCP):
 * - `stdio`: spawns on demand (e.g. `uvx tripo-mcp`), keeps alive for reuse, auto-closes after idle timeout,
 *   and guarantees child teardown on process exit.
 * - `http`: connects via Streamable HTTP (`StreamableHTTPClientTransport`) to LAN or cloud MCP servers.
 */
import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, ErrorCode, McpError, ResultSchema, TextContentSchema } from '@modelcontextprotocol/sdk/types.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { gatewayError, gatewayKey, gatewayObject, invalidGatewayUrl, isCredentialName, isGatewayUrl } from './gateway-text.js'
import { GenerationError } from './openai-images.js'

export type McpTransportConfig =
  | { kind: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { kind: 'http'; url: string; headers?: Record<string, string> }

// Only failed calls can discard blocks. Successful calls still go through the full result
// schema and Client.callTool's validator for the tool's advertised outputSchema.
const toolResult = ResultSchema.transform(result => {
  if (result.isError !== true) return result
  const content = Array.isArray(result.content) ? result.content.flatMap(block => {
    if (block?.type !== 'text') return []
    const parsed = TextContentSchema.safeParse(block)
    return parsed.success ? [{ type: 'text', text: parsed.data.text }] : []
  }) : []
  return { isError: true, content }
}).pipe(CallToolResultSchema)

function localError(error: unknown, cfg: McpTransportConfig): Error {
  if (cfg.kind === 'stdio') return gatewayError(error, gatewayKey(cfg.env?.TRIPO_API_KEY))
  const secrets = Object.entries(cfg.headers ?? {})
    .filter(([name]) => isCredentialName(name))
    .map(([, value]) => gatewayKey(value).replace(/^Bearer +/i, ''))
  let clean = gatewayError(error, secrets[0] ?? '')
  for (const key of secrets.slice(1)) clean = gatewayError(clean, key)
  return clean
}

function mcpError(error: unknown, cfg: McpTransportConfig, signal?: AbortSignal): Error {
  if (error instanceof GenerationError) return error
  if (signal?.aborted) return localError(signal.reason, cfg)
  if (error instanceof DOMException && (error.code === DOMException.ABORT_ERR || error.code === DOMException.TIMEOUT_ERR)) {
    return localError(error, cfg)
  }
  if (cfg.kind === 'stdio' && error instanceof Error && 'syscall' in error && error.syscall === 'spawn ' + cfg.command) {
    return localError(error, cfg)
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout && typeof gatewayObject(error.data)?.timeout === 'number') {
    // A peer can send the same RPC code. Never pass through its message or data.
    return new McpError(ErrorCode.RequestTimeout, 'Request timed out')
  }
  if (cfg.kind === 'http' && error instanceof Error && !(error instanceof McpError) && error.message === 'fetch failed') {
    const clean = localError(error, cfg)
    const code = gatewayObject(error.cause)?.code
    if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)) clean.cause = { code: localError(code, cfg).message }
    return clean
  }
  return new GenerationError('MCP 返回的格式不符合预期', 'MCP returned an unexpected response format.')
}

export interface McpToolSummary {
  name: string
  description?: string
  parameters?: string[]
}

export interface McpInspectResult {
  serverName?: string
  serverVersion?: string
  latencyMs: number
  tools: McpToolSummary[]
}

export interface McpCallResult {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string; [k: string]: unknown }>
  isError?: boolean
  structuredContent?: Record<string, unknown>
}

interface PooledEntry {
  key: string
  client: Client
  close: () => Promise<void>
  timer: NodeJS.Timeout | null
  busy: number
}

function poolKey(cfg: McpTransportConfig): string {
  return createHash('sha256').update(JSON.stringify(cfg)).digest('hex')
}

async function openClient(cfg: McpTransportConfig, clientName = 'bowerbird-pipeline'): Promise<{ client: Client; close: () => Promise<void> }> {
  const client = new Client({ name: clientName, version: '0.1.0' }, { capabilities: {} })
  if (cfg.kind === 'stdio') {
    const transport = new StdioClientTransport({
      command: cfg.command,
      args: cfg.args ?? [],
      env: cfg.env,
      ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      stderr: 'ignore'
    })
    try { await client.connect(transport) } catch (e) { await transport.close().catch(() => {}); throw e }
    return {
      client,
      close: async () => {
        try { await client.close() } catch { /* ignore */ }
        try { await transport.close() } catch { /* ignore */ }
      }
    }
  }
  if (!isGatewayUrl(cfg.url)) throw new GenerationError(invalidGatewayUrl)
  const url = new URL(cfg.url)
  const transport = new StreamableHTTPClientTransport(url, {
    ...(cfg.headers ? { requestInit: { headers: cfg.headers } } : {})
  })
  try { await client.connect(transport) } catch (e) { await transport.close().catch(() => {}); throw e }
  return {
    client,
    close: async () => {
      try { await client.close() } catch { /* ignore */ }
      try { await transport.close() } catch { /* ignore */ }
    }
  }
}

export class McpClientPool {
  private readonly entries = new Map<string, PooledEntry>()
  private readonly opening = new Map<string, Promise<PooledEntry>>()
  constructor(private readonly idleMs = 5 * 60_000) {}

  private scheduleIdle(entry: PooledEntry): void {
    if (this.entries.get(entry.key) !== entry) return
    if (entry.timer) clearTimeout(entry.timer)
    if (this.idleMs <= 0 || entry.busy > 0) return
    entry.timer = setTimeout(() => {
      if (entry.busy === 0) void this.evict(entry.key)
    }, this.idleMs)
    entry.timer.unref?.()
  }

  private async evict(key: string): Promise<void> {
    const e = this.entries.get(key)
    if (!e) return
    if (e.timer) clearTimeout(e.timer)
    this.entries.delete(key)
    await e.close()
  }

  private async acquire(cfg: McpTransportConfig): Promise<PooledEntry> {
    const key = poolKey(cfg)
    const existing = this.entries.get(key)
    if (existing) {
      if (existing.timer) { clearTimeout(existing.timer); existing.timer = null }
      existing.busy++
      return existing
    }
    let opening = this.opening.get(key)
    if (!opening) {
      opening = openClient(cfg).then(({ client, close }) => {
        const entry: PooledEntry = { key, client, close, timer: null, busy: 0 }
        this.entries.set(key, entry)
        return entry
      }).finally(() => this.opening.delete(key))
      this.opening.set(key, opening)
    }
    const entry = await opening
    entry.busy++
    return entry
  }

  private release(entry: PooledEntry): void {
    entry.busy = Math.max(0, entry.busy - 1)
    this.scheduleIdle(entry)
  }

  private async withClient<T>(cfg: McpTransportConfig, run: (client: Client) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const entry = await this.acquire(cfg).catch(e => { throw mcpError(e, cfg) })
    try { return await run(entry.client) }
    catch (e) {
      if (entry.busy === 1 && this.entries.get(entry.key) === entry) await this.evict(entry.key)
      throw mcpError(e, cfg, signal)
    } finally {
      this.release(entry)
    }
  }

  async inspect(cfg: McpTransportConfig): Promise<McpInspectResult> {
    const t0 = performance.now()
    return this.withClient(cfg, async client => {
      const tools: McpToolSummary[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : {})
        for (const tool of page.tools) tools.push({ name: tool.name, description: tool.description,
          ...(tool.inputSchema.properties ? { parameters: Object.keys(tool.inputSchema.properties) } : {}) })
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor)) throw new GenerationError('MCP 返回了重复的工具列表页', 'MCP returned the same page of tools twice.')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      const sv = client.getServerVersion()
      return {
        ...(sv?.name ? { serverName: sv.name } : {}),
        ...(sv?.version ? { serverVersion: sv.version } : {}),
        latencyMs: Math.round(performance.now() - t0),
        tools
      }
    })
  }

  async callTool(cfg: McpTransportConfig, name: string, args: Record<string, unknown>, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<McpCallResult> {
    return this.withClient(cfg, async client => {
      const res = await client.callTool(
        { name, arguments: args },
        // The SDK types this parameter as the concrete schema, even for a pipe ending in that schema.
        toolResult as unknown as typeof CallToolResultSchema,
        {
          ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
          ...(opts.signal ? { signal: opts.signal } : {})
        }
      )
      return {
        content: Array.isArray(res.content) ? (res.content as McpCallResult['content']) : [],
        ...(res.isError ? { isError: true } : {}),
        ...(res.structuredContent && typeof res.structuredContent === 'object' ? { structuredContent: res.structuredContent as Record<string, unknown> } : {})
      }
    }, opts.signal)
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled(this.opening.values())
    const keys = [...this.entries.keys()]
    await Promise.allSettled(keys.map(k => this.evict(k)))
  }
}
