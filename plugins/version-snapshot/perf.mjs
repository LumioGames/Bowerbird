// Run after building: node plugins/version-snapshot/perf.mjs [asset-count]
// Seed real history shards, then append one point to a full history. Prior object bytes are not needed.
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
const message = 'register; metadata; content（执行者：user:artist、agent:claude）'
try {
  const dir = path.join(root, '.bowerbird/versions/history')
  for (let i = 0; i < 256; i++) await fs.mkdir(path.join(dir, i.toString(16).padStart(2, '0')), { recursive: true })
  let asset
  let pending = []
  for (let i = 0; i < FILES; i++) {
    const id = randomUUID()
    const points = Array.from({ length: POINTS }, (_, k) => ({
      actor: 'user:artist', message, at: '2026-12-14T00:00:00.000Z', id: randomUUID(), hash: sha(i + ':' + k)
    }))
    const p = i === 0 ? 'ui/one.md' : `props/set${i % 500}/asset_${i}.png`
    if (!i) asset = { id, path: p, hash: sha('hello'), modified: 't1', metaPath: p + '.bmeta', flags: [], bundle: false }
    pending.push(fs.writeFile(path.join(dir, id.slice(0, 2), id + '.json'), JSON.stringify({ version: 1, path: p, assetId: id, points })))
    if (pending.length >= 128) { await Promise.all(pending); pending = [] }
  }
  await Promise.all(pending)
  await fs.mkdir(path.join(root, 'ui'), { recursive: true })
  await fs.writeFile(path.join(root, 'ui/one.md'), 'hello')
  const reader = { id: 'L', name: 'L', root, async getByPath(p) { return p === 'ui/one.md' ? asset : null }, async search() { return { items: [], cursor: null, total: 0 } } }
  const s = new SnapshotStore(reader, { get: k => k === 'preSave' ? 'off' : undefined, all: () => ({}) })
  let t = performance.now(); await s.init(); const tInit = performance.now() - t
  t = performance.now(); await s.commit({ paths: ['ui/one.md', 'ui/one.md.bmeta'] }, { actor: 'u', at: 'x', message }); const tFirst = performance.now() - t
  // a tag edit: content unchanged, only the asset's modified time moved
  asset = { ...asset, modified: 't2' }
  t = performance.now(); await s.commit({ paths: ['ui/one.md', 'ui/one.md.bmeta'] }, { actor: 'u', at: 'x', message }); const tMeta = performance.now() - t
  // nothing changed at all
  t = performance.now(); await s.commit({ paths: ['ui/one.md'] }, { actor: 'u', at: 'x', message }); const tNoop = performance.now() - t
  console.log(JSON.stringify({ files: FILES, pointsPerFile: POINTS, initMs: Math.round(tInit), commitOneFileMs: Math.round(tFirst), commitAfterTagEditMs: Math.round(tMeta), commitNothingChangedMs: Math.round(tNoop), rssMB: Math.round(process.memoryUsage().rss / 1e6) }))
  await s.stop()
} finally {
  await fs.rm(root, { recursive: true, force: true })
}
