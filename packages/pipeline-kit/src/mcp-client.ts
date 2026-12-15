/**
 * Reusable MCP Client pool over `@modelcontextprotocol/sdk/client` for external tool plugins (e.g. Tripo3D MCP):
 * - `stdio`: spawns on demand (e.g. `uvx tripo-mcp`), keeps alive for reuse, auto-closes after idle timeout,
 *   and guarantees child teardown on process exit.
 * - `http`: connects via Streamable HTTP (`StreamableHTTPClientTransport`) to LAN or cloud MCP servers.
 */
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, ErrorCode, McpError, ResultSchema, TextContentSchema } from '@modelcontextprotocol/sdk/types.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import bowerbird from '../../bowerbird/package.json' with { type: 'json' }
import { gatewayError, gatewayKey, gatewayObject, invalidMcpUrl, isCredentialName, isMcpUrl } from './gateway-text.js'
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

function connectionClosed(error: unknown, exitCode?: number): GenerationError | undefined {
  if (!(error instanceof McpError) || error.code !== ErrorCode.ConnectionClosed ||
    error.message !== 'MCP error -32000: Connection closed' || error.data !== undefined) return
  return exitCode === undefined
    ? new GenerationError('MCP 连接已断开', 'The MCP connection closed.')
    : new GenerationError(`MCP 连接已断开（退出码 ${exitCode}）`, `The MCP connection closed (exit code ${exitCode}).`)
}

function mcpError(error: unknown, cfg: McpTransportConfig, signal?: AbortSignal, exitCode?: number): Error {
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
  const closed = connectionClosed(error, exitCode)
  if (closed) return closed
  if (cfg.kind === 'http' && error instanceof StreamableHTTPError && error.code !== undefined &&
    Number.isInteger(error.code) && error.code >= 100 && error.code <= 599) {
    return new GenerationError(`MCP 服务返回 HTTP ${error.code}`, `The MCP server returned HTTP ${error.code}.`)
  }
  if (cfg.kind === 'http' && error instanceof Error && !(error instanceof McpError) && error.message === 'fetch failed') {
    const code = gatewayObject(error.cause)?.code
    const safeCode = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) && localError(code, cfg).message === code ? code : undefined
    const message = safeCode ? `fetch failed (${safeCode})` : 'fetch failed'
    const clean = new GenerationError(message, message)
    if (safeCode) clean.cause = { code: safeCode }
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

class StdioTransport extends StdioClientTransport {
  exitCode?: number

  override async start(): Promise<void> {
    await super.start()
    // SDK 1.32 exposes only pid and drops the child before onclose. Observe the local
    // exit event while the handle is available, falling back to a plain disconnect.
    const child: ChildProcess | undefined = this['_process']
    child?.once('exit', code => { if (code !== null) this.exitCode = code })
  }
}

interface Connection {
  client: Client
  close: () => Promise<void>
  stdio?: StdioTransport
}

interface PooledEntry extends Connection {
  key: string
  timer: NodeJS.Timeout | null
  busy: number
}

function poolKey(cfg: McpTransportConfig): string {
  return createHash('sha256').update(JSON.stringify(cfg)).digest('hex')
}

async function openClient(cfg: McpTransportConfig, clientName = 'bowerbird-pipeline'): Promise<Connection> {
  const client = new Client({ name: clientName, version: bowerbird.version }, { capabilities: {} })
  if (cfg.kind === 'stdio') {
    const transport = new StdioTransport({
      command: cfg.command,
      args: cfg.args ?? [],
      env: cfg.env,
      ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      stderr: 'ignore'
    })
    try { await client.connect(transport) } catch (e) {
      const failure = connectionClosed(e, transport.exitCode) ?? e
      await transport.close().catch(() => {})
      throw failure
    }
    return {
      client,
      stdio: transport,
      close: async () => {
        try { await client.close() } catch { /* ignore */ }
        try { await transport.close() } catch { /* ignore */ }
      }
    }
  }
  if (!isMcpUrl(cfg.url)) throw new GenerationError(invalidMcpUrl)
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
      opening = openClient(cfg).then(connection => {
        const entry: PooledEntry = { key, ...connection, timer: null, busy: 0 }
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
      const failure = mcpError(e, cfg, signal, entry.stdio?.exitCode)
      if (entry.busy === 1 && this.entries.get(entry.key) === entry) await this.evict(entry.key)
      throw failure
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
