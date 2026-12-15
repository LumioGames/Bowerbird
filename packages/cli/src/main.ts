/**
 * Library entry of the CLI: `main(argv, overrides)` wires the real kernel, server and MCP server.
 * The published `bowerbird` package calls this with its own plugin and web directories (see docs/usage.md).
 */
import { formatMessage, messageOf, type Locale } from '@bowerbird/schema'
import { msg } from './messages.en.js'
import { createHub } from '@bowerbird/core'
import { startServer } from '@bowerbird/server'
import { resolveLocale, runMcpServer } from '@bowerbird/mcp'
import { holdOpen } from './hold-open.js'
import { run, buildProgram, type CliIO } from './program.js'
import { locateAssets, bowerbirdHome, type Located } from './locate.js'

export { run, buildProgram, locateAssets, bowerbirdHome, type CliIO, type Located }

export function reportFailure(e: unknown) {
  let locale: Locale = 'en'
  try { locale = resolveLocale() } catch { /* invalid language is reported by run */ }
  process.stderr.write(formatMessage(msg`错误：${messageOf(e)}\n`, locale))
  process.exitCode = 1
}

export async function main(argv: string[] = process.argv.slice(2), overrides: Partial<CliIO> & { pluginsDir?: string; webDir?: string } = {}): Promise<number> {
  const { pluginsDir, webDir, ...rest } = overrides
  const io: CliIO = {
    out: t => process.stdout.write(t + '\n'),
    err: t => process.stderr.write(t + '\n'),
    env: process.env,
    cwd: process.cwd(),
    createHub,
    startServer,
    runMcpServer,
    ...(pluginsDir || webDir ? { locate: () => { const l = locateAssets(); return { pluginsDir: pluginsDir ?? l.pluginsDir, webDir: webDir ?? l.webDir } } } : {}),
    ...rest
  }
  // never end before the command has answered (hold-open.ts); `serve` and `mcp` stay up on their own handles
  return holdOpen(run(argv, io))
}
