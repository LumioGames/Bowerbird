import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { LocalizedError, jobMessage } from '@bowerbird/plugin-sdk'
import type { ChangeSet, CommitMeta, LibraryReader, SettingsReader, VersionPoint, VersionStore } from '@bowerbird/plugin-sdk'

const failure = (zh: string, en: string) => new LocalizedError(jobMessage(zh, { en }))
type Progress = { mode: string; cursor: string | null; done: boolean }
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
  private writing = Promise.resolve()
  private generation = 0
  private background = Promise.resolve()
  private progress?: Progress
  private stopped = false
  private collecting?: { hashes: Set<string>; changed: Set<string> }
  private maintenance = Promise.resolve()
  private sweepTimer?: NodeJS.Timeout

  constructor(private readonly library: LibraryReader, private readonly settings: SettingsReader,
    private readonly warn: (message: string, details: Record<string, unknown>) => void = console.warn,
    private readonly dataDir?: string) {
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

  async init() {
    const generation = ++this.generation
    this.stopped = false
    await this.serialize(async () => {
      for (const d of [path.dirname(this.dir), this.dir, this.objects, this.histories]) await directory(d)
      if (!this.ready) {
        for (const e of await fs.readdir(this.dir)) if (TEMP.test(e)) await fs.rm(path.join(this.dir, e), { force: true })
      }
      this.ready = true
    })
    this.scheduleSweep(5 * 60_000)
    const mode = this.settings.get<string>('preSave') ?? 'auto'
    this.background = this.background.then(async () => {
      const marker = this.dataDir && path.join(this.dataDir, 'pre-save.json')
      if (!this.progress && marker) {
        try { this.progress = JSON.parse(await fs.readFile(marker, 'utf8')) } catch { /* rebuildable */ }
      }
      const checkpoint = async (cursor: string | null, done: boolean) => {
        this.progress = { mode, cursor, done }
        if (marker) {
          await fs.mkdir(this.dataDir!, { recursive: true })
          await fs.writeFile(marker, JSON.stringify(this.progress))
        }
      }
      if (mode === 'off') return checkpoint(null, false)
      if (generation !== this.generation) return
      let cursor: string | null = null
      if (this.progress?.mode === mode && await this.nonempty(this.histories) && await this.nonempty(this.objects)) {
        if (this.progress.done) return
        cursor = this.progress.cursor
      }
      if (mode === 'auto' && !await this.supportsClone()) return
      while (this.library.isIndexReady?.() === false) {
        if (generation !== this.generation) return
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      do {
        if (generation !== this.generation) return
        const page = await this.library.search({ limit: 100, cursor, filter: { includeAuxiliary: true } })
        for (const a of page.items) {
          if (generation !== this.generation) return
          if (!a.metaPath || a.bundle || a.flags.includes('missing')) continue
          try {
            await this.save(a.path, this.point('开始保存版本'), undefined, generation)
          } catch (error) { this.warn('snapshot skipped', { path: a.path, error: String(error) }) }
        }
        if (generation !== this.generation) return
        cursor = page.cursor
        await checkpoint(cursor, !cursor)
      } while (cursor)
    }).catch(error => this.warn('snapshot scan failed', { error: String(error) }))
  }

  private async nonempty(dir: string) {
    for await (const _ of this.files(dir)) return true
    return false
  }

  async stop() {
    ++this.generation
    this.stopped = true
    clearTimeout(this.sweepTimer)
    this.sweepTimer = undefined
    await this.background
    await this.maintenance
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

  private async load(dest: string, scan?: Set<string>): Promise<FileHistory | null> {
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
      this.retainArchive(text, scan)
      return null
    }
    if (!this.ready) return null
    if (this.collecting) this.retainArchive(text, this.collecting.hashes)
    await fs.rename(dest, dest + '.' + randomUUID() + '.corrupt')
    this.warn('corrupt snapshot history', { path: dest })
    return null
  }

  private async writeHistory(dest: string, history: FileHistory) {
    const temp = this.temp()
    try {
      await fs.writeFile(temp, JSON.stringify(history), { flag: 'wx' })
      await syncFile(temp)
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
    // Overwrite protection always verifies the bytes on disk, even with a current index.
    if (asset?.hash && HASH.test(asset.hash)) {
      const previous = generation === undefined ? await this.load(dest) : await this.serialize(() => this.load(dest))
      if (previous?.points[0]?.hash === asset.hash && previous.path === p) {
        const existing = await stat(this.object(asset.hash))
        if (existing?.isFile() && existing.size === before.size) {
          this.collecting?.hashes.add(asset.hash)
          this.collecting?.changed.add(dest)
          return false
        }
      }
    }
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
        this.collecting?.changed.add(dest)
        const history = await this.load(dest) ?? { version: 1, path: p, assetId, points: [] }
        const added = history.points[0]?.hash !== hash
        if (!added && history.path === p) return false
        history.path = p
        if (added) history.points.unshift({ ...point, hash })
        history.points.splice(this.keep)
        await this.writeHistory(dest, history)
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

  private missing = new Set<string>()

  private scheduleSweep(delay: number) {
    if (this.sweepTimer || this.stopped) return
    this.sweepTimer = setTimeout(() => {
      void this.sweep().catch(error => this.warn('snapshot sweep failed', { error: String(error) })).finally(() => {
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

  private async trash() {
    const dir = path.join(this.dir, '../trash')
    const ids = new Set<string>()
    let skipped = 0
    if (await stat(dir)) for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (this.stopped) break
      if (!e.isDirectory()) continue
      try {
        const info = JSON.parse(await fs.readFile(path.join(dir, e.name, 'info.json'), 'utf8'))
        if (!info.assetId && !info.originalPath) { skipped++; continue }
        ids.add(info.assetId)
        ids.add(info.originalPath)
      } catch { skipped++ }
    }
    return { ids, skipped }
  }

  private retainArchive(text: string, hashes: Set<string>) {
    for (const [hash] of text.matchAll(/[a-f0-9]{64}/gi)) hashes.add('sha256:' + hash.toLowerCase())
  }

  private async absent(h: FileHistory, trash: Set<string>) {
    if (trash.has(h.assetId ?? h.path)) return false
    if (h.assetId && this.library.hasAssetOrTrash) {
      const present = this.library.hasAssetOrTrash(h.assetId)
      if (present == null) throw failure('资产索引尚未就绪', 'The asset index is not ready')
      return !present
    }
    if (h.assetId) return await this.library.get(h.assetId) === null
    return await this.library.getByPath(h.path) === null && await this.source(h.path) === undefined
  }

  // A read-only estimate. Concurrent publication or removal can change the totals.
  async usage() {
    const heads = new Set<string>()
    const { ids, skipped } = await this.trash()
    let bytes = 0, objects = 0, old = 0, canTrim = false
    for await (const dest of this.files(this.histories)) {
      bytes += (await stat(dest))?.size ?? 0
      if (!dest.endsWith('.json')) continue
      const h = await this.load(dest, heads).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!h) continue
      if (h.points.length > 1) canTrim = true
      heads.add(h.points[0]!.hash)
      if (!skipped && this.library.isIndexReady?.() && await this.absent(h, ids).catch(() => false)) old++
    }
    for await (const dest of this.files(this.objects)) {
      const name = path.basename(dest)
      if (!OBJECT.test(name)) continue
      bytes += (await stat(dest))?.size ?? 0
      objects++
      if (!heads.has('sha256:' + name)) old++
    }
    return { bytes, objects, old: old || Number(canTrim), skipped }
  }

  // Only collectors exclude each other. Install the write barrier after any in-flight publication.
  sweep(manual = false) {
    const run = this.maintenance.then(async () => {
      if (this.stopped) return
      const guard = { hashes: new Set<string>(), changed: new Set<string>() }
      await this.serialize(async () => { this.collecting = guard })
      try { await this.collect(manual, guard) } finally { this.collecting = undefined }
    })
    this.maintenance = run.catch(() => {})
    return run
  }

  private async collect(manual: boolean, guard: { hashes: Set<string>; changed: Set<string> }) {
    const { ids, skipped } = await this.trash()
    const retained = guard.hashes
    const missing = new Set<string>(), pending = new Set<string>()
    const limit = manual ? 1 : this.keep
    let total = 0, safe = this.library.isIndexReady?.() === true
    // Defer all history changes until every lookup has succeeded.
    for await (const dest of this.files(this.histories)) {
      if (dest.endsWith('.corrupt')) {
        try { this.retainArchive(await fs.readFile(dest, 'utf8'), retained) }
        catch (error) { this.warn('snapshot archive unavailable', { dest, error: String(error) }); return }
        continue
      }
      if (!dest.endsWith('.json')) continue
      const h = await this.load(dest, retained)
      if (!h) continue
      total++
      if (safe && !skipped) {
        try {
          if (!this.library.isIndexReady?.()) safe = false
          else if (await this.absent(h, ids)) missing.add(dest)
        } catch (error) {
          safe = false
          this.warn('snapshot lookup failed', { error: String(error) })
        }
      }
      if (h.points.length > limit || missing.has(dest)) pending.add(dest)
      else for (const point of h.points) retained.add(point.hash)
    }
    if (this.stopped) return
    if (!safe || !this.library.isIndexReady?.()) {
      if (!manual) this.missing.clear()
      return
    }
    if (!manual && missing.size > 20 && missing.size * 2 > total) {
      this.missing.clear()
      this.warn('too many missing snapshot histories', { missing: missing.size, total })
      return
    }
    const previous = this.missing
    if (!manual) this.missing = missing
    // Re-read only candidates outside the queue. A concurrent writer owns the newer history.
    for (const dest of pending) {
      if (this.stopped) return
      const h = await this.load(dest, retained)
      if (!h) continue
      const remove = missing.has(dest) && (manual || previous.has(dest))
      if (remove || h.points.length > limit) {
        await this.serialize(async () => {
          if (this.stopped || guard.changed.has(dest)) return
          if (remove && this.library.isIndexReady?.()) {
            await fs.unlink(dest)
            h.points.length = 0
          } else if (h.points.length > limit && this.library.isIndexReady?.()) {
            h.points.length = limit
            await this.writeHistory(dest, h)
          }
        })
      }
      for (const point of h.points) retained.add(point.hash)
    }
    const batch: string[] = []
    const flush = () => this.serialize(async () => {
      for (const dest of batch.splice(0)) {
        if (this.stopped) return
        if (!retained.has('sha256:' + path.basename(dest))) await fs.unlink(dest)
      }
    })
    for await (const dest of this.files(this.objects)) {
      const name = path.basename(dest)
      if (!OBJECT.test(name) || retained.has('sha256:' + name)) continue
      batch.push(dest)
      if (batch.length === 16) await flush()
    }
    if (batch.length) await flush()
  }

  async cleanup() {
    if (!this.ready) throw failure('快照存储尚未就绪', 'Snapshot storage is not ready')
    await this.sweep(true)
    return this.usage()
  }
}
