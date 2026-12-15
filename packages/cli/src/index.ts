#!/usr/bin/env node
/**
 * bb — init, serve, search, get, trace, add, tag, export, health, rescan, rm, plugin, mcp (api-and-agent.md「命令行」).
 * All commands except init/serve/plugin/mcp talk to a running server over the HTTP API.
 */
import { resolveLocale } from '@bowerbird/mcp'
import { formatMessage, messageOf, type Locale } from '@bowerbird/schema'
import { msg } from './messages.en.js'
import { main } from './main.js'

main().then(code => { if (code) process.exitCode = code }, e => {
  let locale: Locale = 'en'
  try { locale = resolveLocale() } catch { /* invalid language is reported by run */ }
  process.stderr.write(formatMessage(msg`错误：${messageOf(e)}\n`, locale))
  process.exitCode = 1
})
