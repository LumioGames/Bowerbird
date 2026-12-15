// Run after building: node plugins/version-snapshot/perf.mjs [asset-count]
import nodeFs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SnapshotStore } from './dist/store.js'
const FILES = Number(process.argv[2] ?? 100000), POINTS = 10
const sha = s => 'sha256:' + createHash('sha256').update(s).digest('hex')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-rev-perf-'))
await fs.mkdir(path.join(root, '.bowerbird/versions/objects'), { recursive: true })
await fs.writeFile(path.join(root, '.bowerbird/library.json'), '{}')
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-releases-'))
const message = 'register; metadata; content（执行者：user:artist、agent:claude）'
try {
  const dir = path.join(root, '.bowerbird/versions/history')
  for (let i = 0; i < 256; i++) await fs.mkdir(path.join(dir, i.toString(16).padStart(2, '0')), { recursive: true })
  const objects = path.join(dir, '../objects')
  for (let i = 0; i < 256; i++) await fs.mkdir(path.join(objects, i.toString(16).padStart(2, '0')))
  let asset
  let pending = []
  for (let i = 0; i < FILES; i++) {
    const id = randomUUID()
    const points = Array.from({ length: POINTS }, (_, k) => ({
      actor: 'user:artist', message, at: '2026-12-14T00:00:00.000Z', id: randomUUID(), hash: sha(String((i * 3 + k) % Math.floor(FILES * 2.7)))
    }))
    for (let k = 0; k < 3; k++) {
      // Leave 10% unreferenced so object enumeration exercises queued deletion as well.
      if (i === FILES - 1 && k === 2) continue // the first commit adds the last object
      const name = sha(String(i * 3 + k)).slice(7)
      pending.push(fs.writeFile(path.join(objects, name.slice(0, 2), name), String(i * 3 + k)))
    }
    const p = i === 0 ? 'ui/one.md' : `props/set${i % 500}/asset_${i}.png`
    if (!i) asset = { id, path: p, hash: sha('hello'), modified: 't1', metaPath: p + '.bmeta', flags: [], bundle: false }
    pending.push(fs.writeFile(path.join(dir, id.slice(0, 2), id + '.json'), JSON.stringify({ version: 1, path: p, assetId: id, points })))
    if (pending.length >= 128) { await Promise.all(pending); pending = [] }
  }
  await Promise.all(pending)
  await fs.mkdir(path.join(root, 'ui'), { recursive: true })
  await fs.writeFile(path.join(root, 'ui/one.md'), 'hello')
  const large = new Map()
  const reader = { id: 'L', name: 'L', root, async getByPath(p) { return p === 'ui/one.md' ? asset : large.get(p) ?? null }, async search() { return { items: [], cursor: null, total: 0 } } }
  const log = path.join(dataDir, 'released.log')
  const s = new SnapshotStore(reader, { get: k => k === 'preSave' ? 'off' : undefined, all: () => ({}) }, undefined, dataDir, 0)
  let t = performance.now(); await s.init(); const tInit = performance.now() - t
  t = performance.now(); await s.commit({ paths: ['ui/one.md', 'ui/one.md.bmeta'] }, { actor: 'u', at: 'x', message }); const tFirst = performance.now() - t
  // a tag edit: content unchanged, only the asset's modified time moved
  asset = { ...asset, modified: 't2' }
  t = performance.now(); await s.commit({ paths: ['ui/one.md', 'ui/one.md.bmeta'] }, { actor: 'u', at: 'x', message }); const tMeta = performance.now() - t
  // nothing changed at all
  t = performance.now(); await s.commit({ paths: ['ui/one.md'] }, { actor: 'u', at: 'x', message }); const tNoop = performance.now() - t
  console.log(JSON.stringify({ files: FILES, pointsPerFile: POINTS, initMs: Math.round(tInit), commitOneFileMs: Math.round(tFirst), commitAfterTagEditMs: Math.round(tMeta), commitNothingChangedMs: Math.round(tNoop), rssMB: Math.round(process.memoryUsage().rss / 1e6) }))
  // This benchmark drives sweep explicitly, even on machines where setup takes five minutes.
  clearTimeout(s.sweepTimer)
  // Purge temporary histories, leaving FILES live histories with POINTS points each.
  const ids = []
  const first = Math.floor(FILES * 2.7)
  for (let i = first; i < FILES * 3 - 1; i += 100) {
    const id = randomUUID()
    ids.push(id)
    const sharedStart = (ids.length - 1) * 900
    const points = Array.from({ length: 1000 }, (_, k) => ({
      actor: 'u', message, at: 'x', id: randomUUID(), hash: sha(String(k < 100 && i + k < FILES * 3 - 1 ? i + k : (sharedStart + k - 100 + first) % first))
    }))
    await fs.writeFile(path.join(dir, id.slice(0, 2), id + '.json'), JSON.stringify({ version: 1, path: id, assetId: id, points }))
  }
  await s.forget(ids)
  const read = s.readReleases.bind(s)
  s.readReleases = async file => {
    const start = performance.now()
    const entries = await read(file)
    console.log({ logBytes: (await fs.stat(file)).size, unique: entries.size, readMs: Math.round(performance.now() - start) })
    return entries
  }
  // Sample both phases without holding the scan open or waiting inside a queue callback.
  for (const operation of ['usage', 'sweep']) {
    const start = performance.now()
    const opendir = fs.opendir
    let phase = '', done = false
    fs.opendir = async (dir, ...args) => {
      phase = path.basename(path.dirname(dir))
      return opendir(dir, ...args)
    }
    const unlink = fs.unlink
    let deleted = 0
    fs.unlink = async file => {
      if (file.startsWith(objects + path.sep)) { phase = 'objects'; deleted++ }
      return unlink(file)
    }
    const run = s[operation]().finally(() => { done = true })
    const waits = { beforeOverwrite: [], history: [] }
    const samples = { history: 0, objects: 0 }
    while (!done) {
      if (phase) {
        samples[phase]++
        for (const method of Object.keys(waits)) {
          const t0 = performance.now()
          if (method === 'history') await s.history(asset.path)
          else await s.beforeOverwrite({ ...asset, assetId: asset.id })
          waits[method].push(performance.now() - t0)
        }
      }
      await sleep(phase && samples[phase] >= 25 ? 50 : 5)
    }
    await run
    fs.opendir = opendir
    fs.unlink = unlink
    if (FILES >= 100000 && Math.min(samples.history, samples.objects) < 25) throw new Error('Too few samples')
    if (operation === 'sweep' && deleted !== FILES * 3 - first - 1) throw new Error('Unexpected deletion count: ' + deleted)
    const max = key => waits[key].length ? Number(Math.max(...waits[key]).toFixed(2)) : null
    console.log({ operation, deleted, peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), seededObjects: FILES * 3, elapsedMs: Math.round(performance.now() - start),
      samplesEach: waits.history.length, maxOverwriteMs: max('beforeOverwrite'), maxHistoryMs: max('history'),
      rssMB: Math.round(process.memoryUsage().rss / 1e6) })
    if (Math.max(...Object.values(waits).flat()) > 200) process.exitCode = 1
  }
  const size = 100_000_000
  const zeros = createHash('sha256')
  for (let i = 0; i < 100; i++) zeros.update(Buffer.alloc(1_000_000))
  const hash = 'sha256:' + zeros.digest('hex')
  const sparse = async dest => { await fs.writeFile(dest, ''); await fs.truncate(dest, size) }
  await sparse(path.join(objects, hash.slice(7, 9), hash.slice(7)))
  for (let i = 0; i < 20; i++) {
    const id = randomUUID(), p = 'large-' + i
    await sparse(path.join(root, p))
    large.set(p, { id, path: p, hash, modified: 'tag-edit' })
    await fs.writeFile(path.join(dir, id.slice(0, 2), id + '.json'), JSON.stringify({
      version: 1, path: p, assetId: id, points: [{ id, hash, actor: 'u', at: 'x', message }]
    }))
  }
  let readBytes = 0
  const original = nodeFs.createReadStream
  nodeFs.createReadStream = (...args) => {
    const stream = original(...args)
    stream.on('data', chunk => { readBytes += chunk.length })
    return stream
  }
  syncBuiltinESMExports()
  t = performance.now()
  await s.commit({ paths: [...large.keys()].flatMap(p => [p, p + '.bmeta']) }, { actor: 'u', at: 'x', message })
  nodeFs.createReadStream = original
  syncBuiltinESMExports()
  console.log({ tagEditFiles: large.size, bytesPerFile: size, readBytes, elapsedMs: Math.round(performance.now() - t) })
  if (readBytes) process.exitCode = 1
  await s.stop()
} finally {
  await fs.rm(dataDir, { recursive: true, force: true })
  await fs.rm(root, { recursive: true, force: true })
}
