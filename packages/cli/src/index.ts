#!/usr/bin/env node
/**
 * bb — init, serve, search, get, trace, add, tag, export, health, rescan, rm, plugin, mcp (api-and-agent.md「命令行」).
 * All commands except init/serve/plugin/mcp talk to a running server over the HTTP API.
 */
import { main, reportFailure } from './main.js'

main().then(code => { if (code) process.exitCode = code }, reportFailure)
