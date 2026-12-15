import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ChangeSet, CommitMeta, LibraryReader, SettingsReader, VersionPoint, VersionStore } from '@bowerbird/plugin-sdk'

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
  else if (!s.isDirectory()) throw new Error(`快照目录不可用：${dir}`)
}

async function fingerprint(file: string) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return 'sha256:' + hash.digest('hex')
}

function key(p: string, id?: string) {
  if (!id) return createHash('sha256').update(p).digest('hex')
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('资产标识无效')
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
  private sweepTimer?: NodeJS.Timeout

  constructor(private readonly library: LibraryReader, private readonly settings: SettingsReader,
    private readonly warn: (message: string, details: Record<string, unknown>) => void = console.warn) {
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
    await this.serialize(async () => {
      for (const d of [path.dirname(this.dir), this.dir, this.objects, this.histories]) await directory(d)
      if (!this.ready) {
        for (const e of await fs.readdir(this.dir)) if (TEMP.test(e)) await fs.rm(path.join(this.dir, e), { force: true })
      }
      this.ready = true
    })
    const mode = this.settings.get<string>('preSave') ?? 'auto'
    this.background = this.background.then(async () => {
      if (mode === 'off' || generation !== this.generation) return
      if (mode === 'on' || await this.supportsClone()) await this.preSave(generation)
    }).catch(error => this.warn('snapshot scan failed', { error: String(error) }))
  }

  async stop() {
    ++this.generation
    await this.background
    await this.writing
    clearTimeout(this.sweepTimer)
  }

  private async preSave(generation: number) {
    let cursor: string | null = null
    do {
      if (generation !== this.generation) return
      const page = await this.library.search({ limit: 100, cursor, filter: { includeAuxiliary: true } })
      for (const a of page.items) {
        if (generation !== this.generation) return
        if (a.bundle || a.flags.includes('missing')) continue
        try {
          await this.save(a.path, this.point('开始保存版本'), undefined, generation)
        } catch (error) { this.warn('snapshot skipped', { path: a.path, error: String(error) }) }
      }
      cursor = page.cursor
    } while (cursor && generation === this.generation)
  }

  async status() { return { ready: this.ready, protectsOverwrite: this.ready, dirty: false } }

  private get objects() { return path.join(this.dir, 'objects') }
  private get histories() { return path.join(this.dir, 'history') }

  private object(hash: string) {
    if (!HASH.test(hash)) throw new Error('快照指纹无效')
    return path.join(this.objects, hash.slice(7, 9), hash.slice(7))
  }

  private location(p: string, id?: string) {
    const k = key(p, id)
    return path.join(this.histories, k.slice(0, 2), k + '.json')
  }

  private async load(dest: string): Promise<FileHistory | null> {
    const shard = await stat(path.dirname(dest))
    if (shard && !shard.isDirectory()) throw new Error(`快照目录不可用：${path.dirname(dest)}`)
    const s = await stat(dest)
    if (!s) return null
    if (!s.isFile()) throw new Error(`快照历史不可用：${dest}`)
    const text = await fs.readFile(dest, 'utf8')
    try {
      const h: FileHistory = JSON.parse(text)
      if (h.version === 1 && assetPath(h.path) && this.location(h.path, h.assetId) === dest &&
        Array.isArray(h.points) && h.points.length && h.points.every(p => HASH.test(p.hash) &&
          [p.id, p.at, p.actor, p.message].every(v => typeof v === 'string'))) return h
    } catch { /* malformed JSON or fields */ }
    if (!this.ready) return null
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
      if (!s || s.isSymbolicLink()) return null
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
      if (!this.ready) throw new Error('快照存储尚未就绪')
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
      const message = [...failures].map(([p, e]) => `${p}: ${String(e)}`).join('\n')
      throw Object.assign(new Error(message), { failedPaths: [...failures.keys()] })
    }
    return added ? point : null
  }

  // Foreground callers already own the queue. Background copies only join it for publication.
  private async save(p: string, point: VersionPoint, requiredId?: string, generation?: number) {
    const source = await this.source(p)
    if (!source) {
      const indexed = !requiredId && assetPath(p) ? await this.library.getByPath(p) : null
      if (requiredId || (indexed && !indexed.bundle && !indexed.flags.includes('missing'))) throw new Error(`无法读取文件：${p}`)
      return false
    }
    const asset = requiredId ? null : await this.library.getByPath(p)
    if (!requiredId && asset?.bundle) return false
    const assetId = requiredId ?? asset?.id
    const dest = this.location(p, assetId)
    const before = await fs.stat(source)
    // A completed history is the checkpoint. Only the background pass can skip fingerprinting.
    if (generation !== undefined && asset?.hash && HASH.test(asset.hash)) {
      const previous = await this.serialize(() => this.load(dest))
      if (previous?.points[0]?.hash === asset.hash && previous.points.length <= this.keep &&
        previous.path === p && (await stat(this.object(asset.hash)))?.size === before.size) return false
    }
    const hash = await fingerprint(source)
    const object = this.object(hash)
    const temp = this.temp()
    let copied = false
    try {
      const shard = await stat(path.dirname(object))
      if (shard && !shard.isDirectory()) throw new Error(`快照目录不可用：${path.dirname(object)}`)
      const existing = await stat(object)
      // Verify even same-size objects before discarding the only working copy.
      if (!existing?.isFile() || existing.size !== before.size || (requiredId && await fingerprint(object) !== hash)) {
        copied = true
        await fs.copyFile(source, temp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
        if (await fingerprint(temp) !== hash) throw new Error('保存快照时文件内容发生了变化，请重试')
        await syncFile(temp)
      }
      const finish = async () => {
        if (generation !== undefined && generation !== this.generation) return false
        const now = await fs.stat(source)
        if (before.ino !== now.ino || before.ctimeMs !== now.ctimeMs || before.size !== now.size)
          throw new Error('保存快照时文件内容发生了变化，请重试')
        if (copied) await this.publish(temp, object)
        else if (generation !== undefined && !(await stat(object))?.isFile()) return false
        const history = await this.load(dest) ?? { version: 1, path: p, assetId, points: [] }
        const added = history.points[0]?.hash !== hash
        if (!added && history.path === p) {
          if (history.points.length > this.keep) this.scheduleSweep()
          return false
        }
        history.path = p
        if (added) history.points.unshift({ ...point, hash })
        const dropped = history.points.splice(this.keep)
        await this.writeHistory(dest, history)
        if (dropped.length) this.scheduleSweep()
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
    if (!point) throw new Error('没有这一版的快照')
    const file = await fs.open(this.object(point.hash), constants.O_RDONLY | constants.O_NOFOLLOW)
    const stream = Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>
    const hash = createHash('sha256')
    return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { hash.update(chunk); controller.enqueue(chunk) },
      flush() {
        if ('sha256:' + hash.digest('hex') !== point.hash) throw new Error('快照内容与指纹不符')
      }
    }))
  }

  private scheduleSweep() {
    if (this.sweepTimer) return
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined
      void this.serialize(() => this.scan('sweep')).catch(error => this.warn('snapshot sweep failed', { error: String(error) }))
    }, 60_000)
    this.sweepTimer.unref()
  }

  private async *files(dir: string) {
    for (const shard of await fs.readdir(dir, { withFileTypes: true })) {
      if (!shard.isDirectory() || !/^[a-zA-Z0-9_-]{1,2}$/.test(shard.name)) continue
      const sub = path.join(dir, shard.name)
      for (const e of await fs.readdir(sub, { withFileTypes: true })) {
        if (e.isFile() && e.name.startsWith(shard.name)) yield path.join(sub, e.name)
      }
    }
  }

  private async trash() {
    const dir = path.join(this.dir, '../trash')
    const ids = new Set<string>()
    if (await stat(dir)) for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const info = JSON.parse(await fs.readFile(path.join(dir, e.name, 'info.json'), 'utf8'))
      ids.add(info.assetId)
      ids.add(info.originalPath)
    }
    return ids
  }

  // Never remove an object until every history has been accounted for under the same writer lock.
  private async scan(mode: 'usage' | 'sweep' | 'cleanup') {
    const heads = new Set<string>(), retained = new Set<string>()
    const trash = mode === 'sweep' ? null : await this.trash()
    let bytes = 0, objects = 0, old = 0, canTrim = false
    for await (const dest of this.files(this.histories)) {
      if (!dest.endsWith('.json')) continue
      const h = await this.load(dest)
      if (!h) continue
      if (trash && !trash.has(h.assetId ?? h.path)) {
        const live = h.assetId ? await this.library.get(h.assetId) : await this.source(h.path)
        if (!live) {
          if (mode === 'cleanup') {
            await fs.unlink(dest)
            continue
          }
          old++ // even a deleted asset with a single point can be cleaned
        }
      }
      const limit = mode === 'cleanup' ? 1 : this.keep
      if (mode !== 'usage' && h.points.length > limit) {
        h.points.length = limit
        await this.writeHistory(dest, h)
      }
      if (h.points.length > 1) canTrim = true
      heads.add(h.points[0]!.hash)
      for (const point of h.points) retained.add(point.hash)
      bytes += (await fs.stat(dest)).size
    }
    for await (const dest of this.files(this.objects)) {
      const name = path.basename(dest)
      if (!OBJECT.test(name)) continue
      const hash = 'sha256:' + name
      if (mode !== 'usage' && !retained.has(hash)) { await fs.unlink(dest); continue }
      bytes += (await fs.stat(dest)).size
      objects++
      if (!heads.has(hash)) old++
    }
    return { bytes, objects, old: old || Number(canTrim) }
  }

  usage() { return this.serialize(() => this.scan('usage')) }
  cleanup() {
    return this.serialize(async () => {
      if (!this.ready) throw new Error('快照存储尚未就绪')
      return this.scan('cleanup')
    })
  }
}
