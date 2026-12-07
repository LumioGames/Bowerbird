/**
 * Environment diagnostics helpers & read-only local MCP config discovery (ADR-105).
 * Strictly read-only: NEVER installs software or modifies external app config files silently.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DiagnosticReport, DiagnosticStep } from '@bowerbird/schema'

/** Check whether an executable exists on PATH or at an explicit filesystem path. */
export function locateExecutable(tool: string, envPath = process.env.PATH ?? ''): string | null {
  const isFile = (p: string): boolean => {
    try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false }
  }
  if (tool.includes('/') || tool.includes('\\')) return isFile(tool) ? tool : null
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : ['']
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = path.join(dir, tool + ext)
      if (isFile(candidate)) return candidate
    }
  }
  return null
}

/** Explicit copy-paste install command per OS for common CLI runners (never auto-executed). */
export function installCommandFor(tool: string, platform: NodeJS.Platform = process.platform): string {
  const t = tool.toLowerCase()
  if (t === 'uvx' || t === 'uv') {
    if (platform === 'darwin') return 'brew install uv'
    if (platform === 'win32') return 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
    return 'curl -LsSf https://astral.sh/uv/install.sh | sh'
  }
  if (t === 'npx' || t === 'node') {
    if (platform === 'darwin') return 'brew install node@22'
    if (platform === 'win32') return 'winget install OpenJS.NodeJS.LTS'
    return 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs'
  }
  return `请手动安装命令行工具 ${tool} 并加入系统 PATH`
}

export interface DiscoveredMcpServer {
  sourceApp: string
  sourceFile: string
  name: string
  transport: 'mcp-stdio' | 'mcp-http'
  command?: string
  args?: string[]
  url?: string
  envKeys?: string[]
}

/**
 * Read-only scan of standard local MCP config files (Claude Code, Cursor, Claude Desktop) for matching servers.
 * Never returns raw secret env values — only key names so users know which credentials exist.
 */
export function scanLocalMcpConfigs(opts: { home?: string; platform?: NodeJS.Platform; filter?: RegExp } = {}): DiscoveredMcpServer[] {
  const home = opts.home ?? os.homedir()
  const platform = opts.platform ?? process.platform
  const candidates: Array<{ app: string; file: string }> = [
    { app: 'Claude Code', file: path.join(home, '.claude.json') },
    { app: 'Cursor', file: path.join(home, '.cursor', 'mcp.json') },
    {
      app: 'Claude Desktop',
      file: platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : platform === 'win32'
          ? path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
          : path.join(home, '.config', 'Claude', 'claude_desktop_config.json')
    }
  ]

  const out: DiscoveredMcpServer[] = []
  for (const { app, file } of candidates) {
    if (!fs.existsSync(file)) continue
    let parsed: Record<string, unknown>
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> }
    catch { continue }
    const servers = parsed.mcpServers
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue
    for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue
      const obj = raw as Record<string, unknown>
      const hay = `${name} ${String(obj.command ?? '')} ${Array.isArray(obj.args) ? obj.args.join(' ') : ''} ${String(obj.url ?? '')}`
      if (opts.filter && !opts.filter.test(hay)) continue
      const envObj = obj.env && typeof obj.env === 'object' ? (obj.env as Record<string, unknown>) : null
      const envKeys = envObj ? Object.keys(envObj) : []
      if (typeof obj.url === 'string' && /^https?:\/\//.test(obj.url)) {
        let url: URL
        try { url = new URL(obj.url) } catch { continue }
        if (url.username || url.password || url.search || url.hash) continue
        out.push({ sourceApp: app, sourceFile: file, name, transport: 'mcp-http', url: obj.url, ...(envKeys.length ? { envKeys } : {}) })
      } else if (typeof obj.command === 'string' && obj.command.trim()) {
        const args = Array.isArray(obj.args) ? obj.args.map(String) : []
        // Only import the launcher and plain package name; other arguments may contain credentials.
        const safeArgs = args.filter(arg => /^(?:tripo[-\w.]*|mcp-tripo)$/.test(arg))
        out.push({ sourceApp: app, sourceFile: file, name, transport: 'mcp-stdio', command: obj.command, args: safeArgs, ...(envKeys.length ? { envKeys } : {}) })
      }
    }
  }
  return out
}

export function summarizeDiagnostics(steps: DiagnosticStep[], discoveredTools?: DiagnosticReport['discoveredTools']): DiagnosticReport {
  const failed = steps.find(s => s.status === 'fail')
  const missingDep = steps.find(s => s.status === 'fail' && s.remediationCmd)
  const uncfg = steps.find(s => (s.id === 'config' || s.id === 'auth') && s.status !== 'pass')
  if (missingDep) {
    return { state: 'missing-dependency', summary: missingDep.detail, steps, ...(discoveredTools ? { discoveredTools } : {}) }
  }
  if (uncfg && uncfg.status === 'warn') {
    return { state: 'unconfigured', summary: uncfg.detail, steps, ...(discoveredTools ? { discoveredTools } : {}) }
  }
  if (failed) {
    return { state: 'error', summary: failed.detail, steps, ...(discoveredTools ? { discoveredTools } : {}) }
  }
  const warn = steps.find(s => s.status === 'warn')
  if (warn) {
    return { state: 'unconfigured', summary: warn.detail, steps, ...(discoveredTools ? { discoveredTools } : {}) }
  }
  return { state: 'ready', summary: '全部检查项通过，已就绪', steps, ...(discoveredTools ? { discoveredTools } : {}) }
}
