#!/usr/bin/env node
// The stage sample: the rig puppet plus a stage/ folder of scenes, a LookDev and a prop (lib/stage.mjs), written into a folder.
// Unlike the「星落镇」library it needs no ffmpeg and no build: the browser tests generate it into a fresh library, and
// `node fixtures/scripts/generate-stage.mjs <dir>` writes it wherever you want to look at it.
//
//   node fixtures/scripts/generate-stage.mjs <dir>     writes <dir>/rig/… and <dir>/stage/…
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageFiles } from './lib/stage.mjs'

/** Write the sample under `dir`; returns the library-relative paths written. */
export function writeStage(dir) {
  const out = []
  for (const [rel, bytes] of stageFiles()) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
    out.push(rel)
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (!dir) { process.stderr.write('usage: node fixtures/scripts/generate-stage.mjs <dir>\n'); process.exit(1) }
  for (const p of writeStage(path.resolve(dir))) process.stdout.write(p + '\n')
}
