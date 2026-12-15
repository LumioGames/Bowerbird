#!/usr/bin/env node
// Copies「星落镇」to a working folder (tests must never serve the generated fixture in place: the server writes
// .bowerbird/cache/ and claims files). With --rebase-trash, trash entries keep the same age relative to today, so
// they are not purged on start when the tests run after the fixture's 2026-11-25 clock (trashDays is 7).
// --demo adds stage, rig and modeling samples and enables modeling only in the working copy.
//
//   node scripts/copy-library.mjs <target dir> [--from <library>] [--rebase-trash] [--demo] [--force]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bmeta, LibraryJson, serializeBmeta, serializeJson, sidecarOf } from '@bowerbird/schema'
import modeling from '../../plugins/modeling/package.json' with { type: 'json' }
import { writeModeling } from './generate-modeling.mjs'
import { writeStage } from './generate-stage.mjs'
import { fileHash, iso, uuidv7 } from './lib/util.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
/** The prototype's clock (data.js NOW): 2026-11-25 04:00 UTC. */
export const FIXTURE_NOW = Date.UTC(2026, 10, 25, 4)

// Keep all of「星落镇」including its intentional integrity and playback problems.
// Only filter newly generated samples whose sole purpose is to trigger a failure or timeout.
const failureSamples = new Set([
  'modeling/escape.model.ts',
  'modeling/runaway.model.ts',
  'rig/loose/nothing.glb'
])

function addDemoSamples(dir) {
  const config = path.join(dir, '.bowerbird/library.json')
  const lib = LibraryJson.parse(JSON.parse(fs.readFileSync(config, 'utf8')))
  lib.plugins[modeling.bowerbird.id] = `^${modeling.version}`
  fs.writeFileSync(config, serializeJson(lib))

  const samples = [...writeStage(dir), ...writeModeling(dir)]
  for (const rel of samples) {
    const file = path.join(dir, rel)
    const sidecar = sidecarOf(file)
    if (failureSamples.has(rel)) {
      fs.rmSync(file, { force: true })
      fs.rmSync(sidecar, { force: true })
      continue
    }

    // The standalone samples rely on a first scan. Register them for verify-xingluo, keeping the design
    // sheet's own IDs, relations, view grids and parts list when adding the first version.
    const meta = fs.existsSync(sidecar) ? JSON.parse(fs.readFileSync(sidecar, 'utf8')) : {
      bb: 1, id: uuidv7(FIXTURE_NOW, 'xingluo:demo:' + rel), hash: fileHash(file),
      stage: lib.settings.defaultStage, created: { at: iso(FIXTURE_NOW), by: 'user:fixture' }
    }
    meta.versions ??= [{ hash: meta.hash, size: fs.statSync(file).size, ...meta.created }]
    fs.writeFileSync(sidecar, serializeBmeta(Bmeta.parse(meta)))
  }
}

export function copyLibrary(target, { from = path.join(here, '../xingluo'), rebaseTrash = false, demo = false, force = false, now = Date.now() } = {}) {
  const src = path.resolve(from), dst = path.resolve(target)
  if (fs.existsSync(dst) && fs.readdirSync(dst).length) {
    if (!force) throw new Error(`${dst} is not empty (use --force to replace it)`)
    fs.rmSync(dst, { recursive: true, force: true })
  }
  const cache = path.join(src, '.bowerbird', 'cache')
  fs.cpSync(src, dst, { recursive: true, filter: p => p !== cache && !p.startsWith(cache + path.sep) })
  if (rebaseTrash) {
    const dir = path.join(dst, '.bowerbird/trash')
    if (fs.existsSync(dir)) for (const id of fs.readdirSync(dir)) {
      const f = path.join(dir, id, 'info.json')
      if (!fs.existsSync(f)) continue
      const info = JSON.parse(fs.readFileSync(f, 'utf8'))
      info.deletedAt = new Date(now - (FIXTURE_NOW - Date.parse(info.deletedAt))).toISOString()
      fs.writeFileSync(f, serializeJson(info))
    }
  }
  if (demo) addDemoSamples(dst)
  return dst
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const target = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--from')
  if (!target) { console.error('usage: copy-library.mjs <target dir> [--from <library>] [--rebase-trash] [--demo] [--force]'); process.exit(2) }
  const fi = args.indexOf('--from')
  console.log('copied to', copyLibrary(target, {
    from: fi >= 0 ? args[fi + 1] : undefined, rebaseTrash: args.includes('--rebase-trash'),
    demo: args.includes('--demo'), force: args.includes('--force')
  }))
}
