import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { LocalizedError, jobMessage } from '@bowerbird/plugin-sdk'
import type { ChangeSet, CommitMeta, Guid, LibraryInfoLite, LibraryReader, SettingsReader, VersionPoint, VersionStore } from '@bowerbird/plugin-sdk'
import type { CleanupReason, CleanupResult, Usage } from './shared/cleanup.js'

const failure = (zh: string, en: string) => new LocalizedError(jobMessage(zh, { en }))
const OBJECT_GRACE_MS = 86_400_000
type Collection = { hashes: Set<string>; changed: Set<string>; released: Set<string> }
type Point = VersionPoint & { hash: string }
type FileHistory = { path: string; assetId?: string; version: 1; points: Point[] }
const HASH = /^sha256:[a-f0-9]{64}$/
const OBJECT = /^[a-f0-9]{64}$/
const TEMP = /^\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.tmp$/

function assetPath(p: string): boolean {
  return !p.toLowerCase().endsWith('.bmeta') && !p.includes('\\') && (process.platform !== 'win32' || !p.includes(':')) && !p.includes('\0') &&
    p.split('/').every(part => part && !part.startsWith('.'))
}

async function stat(file: string) {
  try { return await fs.lstat(file) } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

async function directory(dir: string) {
  const s = await stat(dir)
  if (!s) await fs.mkdir(dir, { recursive: true })
  else if (!s.isDirectory()) throw failure(`快照目录不可用：${dir}`, `Snapshot directory unavailable: ${dir}`)
}

async function fingerprint(file: string) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return 'sha256:' + hash.digest('hex')
}

function key(p: string, id?: string) {
  if (!id) return createHash('sha256').update(p).digest('hex')
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw failure('资产标识无效', 'Invalid asset ID')
  return id
}

async function syncFile(file: string) {
  const handle = await fs.open(file, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

export class SnapshotStore implements VersionStore {
  readonly id = 'snapshot'
  private readonly dir: string
  private ready = false
  private indexAvailable = false
  private writing = Promise.resolve()
  private generation = 0
  private preSaveComplete = false
  private background = Promise.resolve()
  private stopped = false
  private collecting?: Collection
  private maintenance = Promise.resolve()
  private forgetting = Promise.resolve()
  private sweepTimer?: NodeJS.Timeout
  // 0 requests a pass, Infinity means idle. A pending release sets the next useful time to check again.
  private nextSweepAt = 0
  private logRevision = 0

  constructor(private readonly library: LibraryReader, private readonly settings: SettingsReader,
    private readonly warn: (message: string, details: Record<string, unknown>) => void = console.warn,
    private readonly dataDir?: string,
    private readonly graceMs = OBJECT_GRACE_MS) {
    this.dir = path.join(library.root, '.bowerbird', 'versions')
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.writing.then(run)
    this.writing = result.then(() => {}, () => {})
    return result
  }

  private temp() { return path.join(this.dir, `.${randomUUID()}.tmp`) }

  private async publish(temp: string, dest: string) {
    await directory(path.dirname(dest))
    await fs.rename(temp, dest)
  }

  private async supportsClone() {
    const temp = this.temp()
    try {
      await fs.copyFile(path.join(this.dir, '../library.json'), temp, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL)
      return true
    } catch { return false } finally { await fs.rm(temp, { force: true }) }
  }

  async init(_library?: LibraryInfoLite, indexReady?: Promise<void>) {
    const generation = this.generation
    if (this.stopped) this.nextSweepAt = 0
    this.stopped = false
    await this.serialize(async () => {
      for (const d of [path.dirname(this.dir), this.dir, this.objects, this.histories]) await directory(d)
      await fs.writeFile(path.join(this.dir, '.gitignore'), '*\n', { flag: 'wx' }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
      if (!this.ready) {
        for (const e of await fs.readdir(this.dir)) if (TEMP.test(e)) await fs.rm(path.join(this.dir, e), { force: true })
      }
      if (this.dataDir) {
        await fs.rm(path.join(this.dataDir, 'pre-save.json'), { force: true })
          .catch(error => this.warn('snapshot legacy marker removal failed', { error: String(error) }))
      }
      this.ready = true
    })
    this.scheduleSweep(5 * 60_000)
    // Never hold up init or deactivation on a failed/stopped scan. A later full scan can still succeed.
    const start = () => {
      if (generation !== this.generation) return
      this.indexAvailable = true
      this.background = this.background.then(() => this.preSave(generation))
        .catch(error => this.warn('snapshot scan failed', { error: String(error) }))
    }
    if (indexReady) void indexReady.then(start)
    else start()
  }

  private async preSave(generation: number) {
    // Queued init calls share this activation. Only a finished traversal suppresses future passes.
    if (generation !== this.generation || this.preSaveComplete) return
    const mode = this.settings.get<string>('preSave') ?? 'auto'
    if (mode === 'off') return
    if (mode === 'auto' && !await this.supportsClone()) return
    // Both dates and a saved cursor can skip assets synced while the plugin was stopped.
    let cursor: string | null = null
    do {
      if (generation !== this.generation) return
      const page = await this.library.search({ limit: 100, cursor, filter: { includeAuxiliary: true, discarded: 'include' } })
      const assets = page.items.filter(a => a.metaPath && !a.bundle && !a.flags.includes('missing'))
      for (let i = 0; i < assets.length; i += 16) {
        if (generation !== this.generation) return
        // Check metadata in small parallel groups, but copy large files one at a time.
        const missing = await Promise.all(assets.slice(i, i + 16).map(async ({ path: p }) => {
          try {
            const asset = await this.library.getByPath(p)
            if (asset && await this.stored(p, this.location(p, asset.id), asset.hash, asset.size)) return null
          } catch { /* retry through save, which rechecks the source and reports failures */ }
          return p
        }))
        for (const p of missing) {
          if (generation !== this.generation) return
          if (!p) continue
          try {
            await this.save(p, this.point('开始保存版本'), undefined, generation)
          } catch (error) { this.warn('snapshot skipped', { path: p, error: String(error) }) }
        }
      }
      if (generation !== this.generation) return
      cursor = page.cursor
    } while (cursor)
    this.preSaveComplete = true
  }

  async stop() {
    this.preSaveComplete = false
    this.indexAvailable = false
    ++this.generation
    this.stopped = true
    clearTimeout(this.sweepTimer)
    this.sweepTimer = undefined
    await this.background
    await this.maintenance
    await this.forgetting
    await this.writing
  }

  async status() { return { ready: this.ready, protectsOverwrite: this.ready, dirty: false } }

  private get objects() { return path.join(this.dir, 'objects') }
  private get histories() { return path.join(this.dir, 'history') }

  private object(hash: string) {
    if (!HASH.test(hash)) throw failure('快照指纹无效', 'Invalid snapshot hash')
    return path.join(this.objects, hash.slice(7, 9), hash.slice(7))
  }

  private location(p: string, id?: string) {
    const k = key(p, id)
    return path.join(this.histories, k.slice(0, 2), k + '.json')
  }

  private async load(dest: string, scan?: Set<string> | 'check'): Promise<FileHistory | null> {
    const shard = await stat(path.dirname(dest))
    if (shard && !shard.isDirectory()) throw failure(`快照目录不可用：${path.dirname(dest)}`, `Snapshot directory unavailable: ${path.dirname(dest)}`)
    const s = await stat(dest)
    if (!s) return null
    if (!s.isFile()) throw failure(`快照历史不可用：${dest}`, `Snapshot history unavailable: ${dest}`)
    const text = await fs.readFile(dest, 'utf8')
    try {
      const h: FileHistory = JSON.parse(text)
      if (h.version === 1 && assetPath(h.path) && this.location(h.path, h.assetId) === dest &&
        Array.isArray(h.points) && h.points.length && h.points.every(p => HASH.test(p.hash) &&
          [p.id, p.at, p.actor, p.message].every(v => typeof v === 'string'))) return h
    } catch { /* malformed JSON or fields */ }
    if (scan) {
      if (scan !== 'check') this.retainArchive(text, scan)
      return null
    }
    if (!this.ready) return null
    if (this.collecting) this.retainArchive(text, this.collecting.hashes)
    await fs.rename(dest, dest + '.' + randomUUID() + '.corrupt')
    this.warn('corrupt snapshot history', { path: dest })
    return null
  }

  private async writeHistory(dest: string, history: FileHistory, trimmed: Point[], manual = false) {
    const temp = this.temp()
    try {
      await fs.writeFile(temp, JSON.stringify(history), { flag: 'wx' })
      await this.release(trimmed, manual, temp)
      await this.publish(temp, dest)
    } finally { await fs.rm(temp, { force: true }) }
  }

  private async source(p: string) {
    if (!assetPath(p)) return null
    let file = this.library.root
    for (const part of p.split('/')) {
      file = path.join(file, part)
      const s = await stat(file)
      if (!s) return undefined
      if (s.isSymbolicLink()) return null
      if (!s.isDirectory()) return s.isFile() && file === path.join(this.library.root, p) ? file : null
    }
    return null
  }

  private point(message: string) {
    return { id: randomUUID(), at: new Date().toISOString(), actor: 'system:scanner', message }
  }

  private get keep() {
    const n = this.settings.get<number>('keep')
    return n && Number.isSafeInteger(n) && n > 0 ? n : 10
  }

  beforeOverwrite(file: { path: string; assetId: string; hash: string }) {
    return this.serialize(async () => {
      if (!this.ready) throw failure('快照存储尚未就绪', 'Snapshot storage is not ready')
      await this.save(file.path, this.point('替换前保存'), file.assetId)
    })
  }

  async commit({ paths }: ChangeSet, meta: CommitMeta) {
    const point = { ...meta, id: randomUUID() }
    const failures = new Map<string, unknown>()
    let added = false
    for (const p of new Set(paths)) {
      if (!assetPath(p)) continue
      try {
        if (await this.serialize(() => this.save(p, point))) added = true
      } catch (error) { failures.set(p, error) }
    }
    if (failures.size) {
      const message = (en: boolean) => [...failures].map(([p, e]) => {
        const reason = e instanceof LocalizedError ? (en && e.errorI18n.translations.en || e.message) : String(e)
        return `${p}: ${reason}`
      }).join('\n')
      throw Object.assign(failure(message(false), message(true)), { failedPaths: [...failures.keys()] })
    }
    return added ? point : null
  }

  // An object can belong to another asset. Our own history must also point to it.
  private async stored(p: string, dest: string, hash: string, size: number) {
    if (!HASH.test(hash)) return false
    const previous = await this.load(dest, 'check')
    if (previous?.points[0]?.hash !== hash || previous.path !== p) return false
    const existing = await stat(this.object(hash))
    if (!existing?.isFile() || existing.size !== size) return false
    this.collecting?.hashes.add(hash)
    return true
  }

  // Foreground callers already own the queue. Background copies only join it for publication.
  private async save(p: string, point: VersionPoint, requiredId?: string, generation?: number) {
    // Only an absent path component is safe to skip. Directories, symlinks and read failures still block.
    const source = await this.source(p)
    if (requiredId && source === undefined) return false
    if (!source) {
      const indexed = !requiredId && assetPath(p) ? await this.library.getByPath(p) : null
      if (requiredId || (indexed && !indexed.bundle && !indexed.flags.includes('missing'))) throw failure(`无法读取文件：${p}`, `Cannot read file: ${p}`)
      return false
    }
    const asset = requiredId ? null : await this.library.getByPath(p)
    if (!requiredId && asset?.bundle) return false
    const assetId = requiredId ?? asset?.id
    const dest = this.location(p, assetId)
    const before = await fs.stat(source)
    // Pre-save checked the index already. Overwrite protection always verifies the bytes on disk.
    if (generation === undefined && asset && await this.stored(p, dest, asset.hash, before.size)) return false
    const hash = await fingerprint(source)
    // A background save can discover an orphan before it joins the publication queue.
    this.collecting?.hashes.add(hash)
    const object = this.object(hash)
    const temp = this.temp()
    let copied = false
    try {
      const shard = await stat(path.dirname(object))
      if (shard && !shard.isDirectory()) throw failure(`快照目录不可用：${path.dirname(object)}`, `Snapshot directory unavailable: ${path.dirname(object)}`)
      const existing = await stat(object)
      // Verify even same-size objects before discarding the only working copy.
      if (!existing?.isFile() || existing.size !== before.size || (requiredId && await fingerprint(object) !== hash)) {
        copied = true
        await fs.copyFile(source, temp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
        if (await fingerprint(temp) !== hash) throw failure('保存快照时文件内容发生了变化，请重试', 'The file changed while saving a snapshot. Please try again.')
        await syncFile(temp)
      }
      const finish = async () => {
        if (generation !== undefined && generation !== this.generation) return false
        const now = await fs.stat(source)
        if (before.ino !== now.ino || before.ctimeMs !== now.ctimeMs || before.size !== now.size)
          throw failure('保存快照时文件内容发生了变化，请重试', 'The file changed while saving a snapshot. Please try again.')
        if (copied) await this.publish(temp, object)
        else if (generation !== undefined && !(await stat(object))?.isFile()) return false
        this.collecting?.hashes.add(hash)
        const history = await this.load(dest) ?? { version: 1, path: p, assetId, points: [] }
        const added = history.points[0]?.hash !== hash
        if (!added && history.path === p) return false
        history.path = p
        if (added) history.points.unshift({ ...point, hash })
        const trimmed = history.points.splice(this.keep)
        // Points are newest first. A synced history may arrive before its objects.
        for (let i = trimmed.length - 1; i >= 0; i--) {
          if ((await stat(this.object(trimmed[i]!.hash)))?.isFile()) {
            history.points.push(...trimmed.splice(i, 1))
            break
          }
        }
        await this.writeHistory(dest, history, trimmed)
        this.collecting?.changed.add(dest)
        return added
      }
      return generation === undefined ? await finish() : await this.serialize(finish)
    } finally { if (copied) await fs.rm(temp, { force: true }) }
  }

  private async points(p: string) {
    if (!assetPath(p)) return []
    const asset = await this.library.getByPath(p)
    return this.serialize(async () => (await this.load(this.location(p, asset?.id)))?.points ?? [])
  }

  async history(p: string, opts?: { limit?: number }) {
    const points = await this.points(p)
    return points.slice(0, opts?.limit ?? points.length).map(point => ({ ...point }))
  }

  async has(p: string, hash: string) {
    if (!HASH.test(hash) || !(await stat(this.object(hash)))?.isFile()) return false
    return (await this.points(p)).some(point => point.hash === hash)
  }

  async read(p: string, id: string) {
    const point = (await this.points(p)).find(point => point.id === id)
    if (!point) throw failure('没有这一版的快照', 'No snapshot for this version')
    const file = await fs.open(this.object(point.hash), constants.O_RDONLY | constants.O_NOFOLLOW)
    const stream = Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>
    const hash = createHash('sha256')
    return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { hash.update(chunk); controller.enqueue(chunk) },
      flush() {
        if ('sha256:' + hash.digest('hex') !== point.hash) throw failure('快照内容与指纹不符', 'Snapshot content does not match its hash')
      }
    }))
  }

  private get log() { return this.dataDir && path.join(this.dataDir, 'released.log') }

  // Called under the publication lock, before replacing or removing the history.
  private async release(points: Point[], manual = false, stagedHistory?: string) {
    if (!points.length || !this.log) {
      if (stagedHistory) await syncFile(stagedHistory)
      return
    }
    await fs.mkdir(this.dataDir!, { recursive: true })
    const at = Date.now()
    // Separate a torn last line from the next batch, even after an interrupted append.
    const lines = points.map(({ hash }) => at + ' ' + hash + '\n')
    await fs.appendFile(this.log, '\n' + lines.join(''))
    // Issue both flushes together and wait for both, even if one fails.
    const writes = await Promise.allSettled([syncFile(this.log), stagedHistory && syncFile(stagedHistory)])
    for (const write of writes) if (write.status === 'rejected') throw write.reason
    this.logRevision++
    if (!manual) {
      for (const { hash } of points) this.collecting?.released.add(hash)
      this.nextSweepAt = Math.min(this.nextSweepAt, at + this.graceMs + 1)
    }
  }

  private async readReleases(file: string) {
    const entries = new Map<string, number>()
    let tail = ''
    try {
      for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
        const lines = (tail + chunk).split('\n')
        tail = lines.pop()!
        if (tail.length > 90) tail = '!'
        for (const line of lines) {
          const match = /^(\d{1,16}) (sha256:[a-f0-9]{64})$/.exec(line)
          if (!match) continue
          const at = Number(match[1]), hash = match[2]!
          if (Number.isSafeInteger(at)) entries.set(hash, Math.max(at, entries.get(hash) ?? 0))
        }
      }
      return entries
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.warn('snapshot release log unreadable', { error: String(error) })
        this.nextSweepAt = 0
      }
      return null
    }
  }

  private async compact(file: string, entries: Map<string, number>, revision: number) {
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      const handle = await fs.open(temp, 'wx')
      try {
        let buffer = ''
        for (const [hash, at] of entries) {
          buffer += at + ' ' + hash + '\n'
          if (buffer.length >= 65536) { await handle.writeFile(buffer); buffer = '' }
        }
        if (buffer) await handle.writeFile(buffer)
        await handle.sync()
      } finally { await handle.close() }
      // Never replace an append made during streaming or deletion.
      await this.serialize(async () => {
        if (!this.stopped && this.logRevision === revision) await fs.rename(temp, file)
        else this.nextSweepAt = 0
      })
    } finally { await fs.rm(temp, { force: true }) }
  }

  forget(assetIds: Guid[]) {
    const run = this.forgetting.then(() => this.forgetBatch(assetIds))
    this.forgetting = run.catch(() => {})
    return run
  }

  private async forgetBatch(assetIds: Guid[]) {
    const errors: unknown[] = []
    const ids = [...new Set(assetIds)]
    const histories = new Map<string, FileHistory>()
    const eachChunk = async (visit: (dest: string) => Promise<void>) => {
      for (let i = 0; i < ids.length; i += 32) {
        await this.serialize(() => Promise.all(ids.slice(i, i + 32).map(async id => {
          try { await visit(this.location('', id)) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(error) }
        })))
      }
    }
    await eachChunk(async dest => {
      const history = await this.load(dest)
      if (history) histories.set(dest, history)
    })
    await this.serialize(() => this.release([...histories.values()].flatMap(h => h.points)))
    await eachChunk(async dest => {
      const history = histories.get(dest)
      // A save between chunks may have replaced this history with one the batch did not log.
      if (!history || !isDeepStrictEqual(history, await this.load(dest, 'check'))) return
      await fs.unlink(dest)
      this.collecting?.changed.add(dest)
    })
    if (errors.length) throw new AggregateError(errors, String(errors[0]))
  }

  private scheduleSweep(delay: number) {
    if (this.sweepTimer || this.stopped) return
    this.sweepTimer = setTimeout(() => {
      const work = Date.now() >= this.nextSweepAt ? this.sweep() : Promise.resolve()
      void work.catch(error => this.warn('snapshot sweep failed', { error: String(error) })).finally(() => {
        this.sweepTimer = undefined
        this.scheduleSweep(3_600_000)
      })
    }, delay)
    this.sweepTimer.unref()
  }

  private async *files(dir: string) {
    for (const shard of await fs.readdir(dir, { withFileTypes: true })) {
      if (this.stopped) return
      if (!shard.isDirectory() || !/^[a-zA-Z0-9_-]{1,2}$/.test(shard.name)) continue
      const sub = path.join(dir, shard.name)
      for await (const e of await fs.opendir(sub)) {
        if (this.stopped) return
        if (e.isFile() && e.name.startsWith(shard.name)) yield path.join(sub, e.name)
      }
    }
  }

  private retainArchive(text: string, hashes: Set<string>) {
    for (const [hash] of text.matchAll(/[a-f0-9]{64}/gi)) hashes.add('sha256:' + hash.toLowerCase())
  }

  private async scanHistory(dest: string, hashes: Set<string>) {
    if (dest.endsWith('.corrupt')) {
      this.retainArchive(await fs.readFile(dest, 'utf8'), hashes)
      return null
    }
    if (!dest.endsWith('.json')) return null
    return this.load(dest, hashes)
  }

  // A read-only estimate. Concurrent publication or removal can change the totals.
  async usage(): Promise<Usage> {
    const heads = new Set<string>()
    let bytes = 0, objects = 0, old = 0, canTrim = false
    for await (const dest of this.files(this.histories)) {
      bytes += (await stat(dest))?.size ?? 0
      const h = await this.scanHistory(dest, heads).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!h) continue
      if (h.points.length > 1) canTrim = true
      heads.add(h.points[0]!.hash)
    }
    for await (const dest of this.files(this.objects)) {
      const name = path.basename(dest)
      if (!OBJECT.test(name)) continue
      bytes += (await stat(dest))?.size ?? 0
      objects++
      if (!heads.has('sha256:' + name)) old++
    }
    return { bytes, objects, old: old || Number(canTrim) }
  }

  // Install the write barrier after any in-flight publication.
  sweep(manual = false) {
    const run = this.maintenance.then(async () => {
      // Never start scanning between a batch's durable release and its last unlink.
      await this.forgetting
      if (this.stopped) return 'notReady' as const
      const guard = { hashes: new Set<string>(), changed: new Set<string>(), released: new Set<string>() }
      await this.serialize(async () => {
        this.collecting = guard
        this.nextSweepAt = Infinity
      })
      try {
        const reason = await this.collect(manual, guard)
        if (reason === 'historyUnavailable' || reason === 'lookupFailed' || reason === 'notReady') this.nextSweepAt = 0
        return reason
      } catch (error) {
        this.nextSweepAt = 0
        throw error
      } finally { this.collecting = undefined }
    })
    this.maintenance = run.then(() => {}, () => {})
    return run
  }

  private async collect(manual: boolean, guard: Collection): Promise<CleanupReason | undefined> {
    const retained = guard.hashes
    const pending = new Set<string>()
    let unknown = false
    const read = async (dest: string) => {
      try { return await this.scanHistory(dest, retained) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && guard.changed.has(dest)) return null
        this.warn('snapshot history unavailable', { dest, error: String(error) })
        return 'historyUnavailable' as const
      }
    }
    // On automatic passes, remove references from the candidate map as we go.
    // Only the write barrier and damaged archives need a separate set of hashes.
    // Manual trims can add candidates, so they need the full reference set.
    const revision = this.logRevision
    const candidates = !manual && this.log ? await this.readReleases(this.log) : null
    // Every history is a root, including histories that arrived before their assets.
    for await (const dest of this.files(this.histories)) {
      const h = await read(dest)
      if (h === 'historyUnavailable') return h
      if (!h) continue
      if (manual && h.points.length > 1) {
        try {
          const asset = h.assetId ? await this.library.get(h.assetId) : await this.library.getByPath(h.path)
          if (asset && !asset.flags.includes('missing')) {
            pending.add(dest)
            continue
          }
          unknown = true
        } catch (error) {
          this.warn('snapshot lookup failed', { error: String(error) })
          return 'lookupFailed'
        }
      }
      for (const point of h.points) {
        if (manual) retained.add(point.hash)
        else candidates?.delete(point.hash)
      }
    }
    // Validate all manual lookups before any writes. A concurrent publisher or forget owns the newer state.
    for (const dest of pending) {
      if (this.stopped) return 'notReady'
      const h = await read(dest)
      if (h === 'historyUnavailable') return h
      if (!h) continue
      try {
        await this.serialize(async () => {
          if (this.stopped || guard.changed.has(dest) || h.points.length <= 1) return
          const trimmed = h.points.splice(1)
          await this.writeHistory(dest, h, trimmed, true)
        })
      } catch (error) {
        this.warn('snapshot history trim failed', { dest, error: String(error) })
        return 'historyUnavailable'
      }
      for (const point of h.points) retained.add(point.hash)
    }
    let deferred = false
    if (this.log && !this.stopped) {
      const snapshot = manual ? this.logRevision : revision
      const entries = manual ? await this.readReleases(this.log) : candidates
      if (entries) deferred = await this.collectReleased(this.log, guard, entries, snapshot)
    }
    if (this.stopped) return 'notReady'
    if (unknown) return 'unknownAssets'
    if (deferred) return 'gracePeriod'
  }

  private async collectReleased(file: string, guard: Collection, entries: Map<string, number>, revision: number) {
    const retained = guard.hashes
    let deferred = false
    const now = Date.now()
    for (const [hash, at] of entries) {
      if (this.stopped) return false
      // A concurrent trim may have happened after its history was scanned.
      if (guard.released.has(hash)) continue
      if (retained.has(hash)) { entries.delete(hash); continue }
      const dest = this.object(hash)
      if (!(await stat(path.dirname(dest)))?.isDirectory() || !(await stat(dest))?.isFile()) {
        entries.delete(hash)
        continue
      }
      const expires = at + this.graceMs
      if (at > now || expires >= now) {
        deferred = true
        this.nextSweepAt = Math.min(this.nextSweepAt, expires + 1)
        continue
      }
      // Return the queue to foreground callers after each unlink.
      await this.serialize(async () => {
        if (this.stopped || guard.released.has(hash)) return
        if (!retained.has(hash)) {
          try { await fs.unlink(dest) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        }
        entries.delete(hash)
      })
    }
    await this.compact(file, entries, revision)
    return deferred
  }

  async cleanup(): Promise<CleanupResult> {
    if (!this.ready || this.stopped) return { reason: 'notReady' }
    if (!this.indexAvailable) return { reason: 'indexUnavailable' }
    const reason = await this.sweep(true)
    if (reason === 'notReady' || reason === 'lookupFailed' || reason === 'historyUnavailable') return { reason }
    return { ...await this.usage(), ...(reason ? { reason } : {}) }
  }
}
