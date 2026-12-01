#!/usr/bin/env node
// Writes the plain-text format samples (lib/text-formats.mjs: shaders, YAML, TOML, INI, CSV, XML, and a LookDev
// preset with its shader file) into a folder — files only, no .bmeta and no .bowerbird/, like a folder Bowerbird
// has never seen. Tests of the document plugin generate it into a temp dir; `bb serve <dir>` shows it in the shell.
// Needs no build and no external tool; the output is the same on every run.
//
//   node scripts/generate-text-formats.mjs <target dir> [--force] [--json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEXT_FORMAT_FILES } from './lib/text-formats.mjs'

export function generateTextFormats(target, { force = false } = {}) {
  const dst = path.resolve(target)
  if (fs.existsSync(dst) && fs.readdirSync(dst).length) {
    if (!force) throw new Error(`${dst} is not empty (use --force to replace it)`)
    fs.rmSync(dst, { recursive: true, force: true })
  }
  const files = []
  for (const f of TEXT_FORMAT_FILES) {
    const abs = path.join(dst, f.path)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, f.data)
    files.push({ path: f.path, as: f.as })
  }
  return { target: dst, files }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const target = args.find(a => !a.startsWith('--'))
  if (!target) { console.error('usage: generate-text-formats.mjs <target dir> [--force] [--json]'); process.exit(2) }
  const r = generateTextFormats(target, { force: args.includes('--force') })
  if (args.includes('--json')) console.log(JSON.stringify(r))
  else console.log(`text formats: ${r.target} — ${r.files.length} files, no .bmeta, no .bowerbird/`)
}
