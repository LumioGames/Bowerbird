#!/usr/bin/env node
// bb / bowerbird — the published entry. At pack time (scripts/stage.mjs), the internal @bowerbird/* runtime
// packages, the eleven built-in plugins and the built web shell are bundled/copied into this package so it installs
// standalone with zero @bowerbird/* npm dependencies. In an unstaged monorepo checkout it falls back to
// packages/cli/dist/main.js, which locates plugins/ and packages/web/dist/ itself.
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = rel => fileURLToPath(new URL(rel, import.meta.url))
const stagedMain = here('../dist/main.js')
const entry = fs.existsSync(stagedMain) ? stagedMain : here('../../cli/dist/main.js')
const pluginsDir = fs.existsSync(here('../plugins')) ? here('../plugins') : undefined
const webDir = fs.existsSync(here('../web/index.html')) ? here('../web') : undefined

import(pathToFileURL(entry).href).then(({ main }) => main(process.argv.slice(2), { pluginsDir, webDir })).then(
  code => { if (code) process.exitCode = code },
  e => {
    process.stderr.write(`错误：${e?.message ?? e}\n`)
    process.exitCode = 1
  }
)
