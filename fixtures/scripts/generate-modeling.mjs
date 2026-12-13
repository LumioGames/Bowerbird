#!/usr/bin/env node
// The modeling sample: the model sources under modeling/ (lib/modeling.mjs), written into a folder.
// Like the stage sample it needs no ffmpeg and no build: the browser tests write it into a fresh library, and
// `node fixtures/scripts/generate-modeling.mjs <dir>` writes it wherever you want to look at it.
//
//   node fixtures/scripts/generate-modeling.mjs <dir>     writes <dir>/modeling/…
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelingFiles } from './lib/modeling.mjs'

/** Write the sample under `dir`; returns the library-relative paths written. */
export function writeModeling(dir) {
  const out = []
  for (const [rel, bytes] of modelingFiles()) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
    out.push(rel)
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (!dir) { process.stderr.write('usage: node fixtures/scripts/generate-modeling.mjs <dir>\n'); process.exit(1) }
  for (const p of writeModeling(path.resolve(dir))) process.stdout.write(p + '\n')
}
