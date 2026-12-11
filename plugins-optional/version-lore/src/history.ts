/**
 * The history of one path, read from Lore: which revisions changed it, the content address each of them holds, and
 * that content's fingerprint as the kernel writes it in version records (SHA-256).
 *
 * Lore names content by BLAKE3 (`<hash>-<context>`). A content address never changes what it names, so its SHA-256
 * is worked out once — the content read out of Lore and hashed — and kept in the plugin's data folder.
 *
 * Everything here only reads: `lore file history`, `lore file write` (into the plugin's data folder).
 */
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { lore, LoreError, pathArg, TIMEOUT, UNKNOWN_PATH, type LoreEvent } from './lore.js'

export interface HistoryEntry {
  /** The revision's signature (64 hex). */
  revision: string
  /** The revision's number on its branch. */
  number: number
  /** Commit time, ISO 8601. */
  at: string
  actor: string
  message: string
  /** Lore's content address: `<64 hex>-<32 hex>`. */
  address: string
  size: number
  /** `sha256:<hex>` of the content. */
  hash: string
}

export type RawEntry = Omit<HistoryEntry, 'hash'>

export const ADDRESS = /^[0-9a-f]{64}-[0-9a-f]{32}$/
const ZERO = /^0+(-0+)?$/

/**
 * Parse the events of `lore --json file history`: a `fileHistory` event per revision, followed by that revision's
 * `metadata` events (timestamp, message, created-by, committed-by). Deletions hold no content and are left out.
 */
export function parseHistory(events: LoreEvent[]): RawEntry[] {
  const out: RawEntry[] = []
  let cur: (RawEntry & { action: string }) | null = null
  const close = () => {
    if (cur && cur.action !== 'delete' && ADDRESS.test(cur.address) && !ZERO.test(cur.address)) {
      const { action: _, ...entry } = cur
      out.push(entry)
    }
    cur = null
  }
  for (const e of events) {
    if (e.tagName === 'fileHistory') {
      close()
      const d = e.data
      cur = {
        revision: String(d.revision ?? ''), number: Number(d.revisionNumber ?? 0), at: '', actor: '', message: '',
        address: String(d.address ?? ''), size: Number(d.size ?? 0), action: String(d.action ?? '')
      }
    } else if (e.tagName === 'metadata' && cur) {
      const c: RawEntry & { action: string } = cur
      const key = e.data.key
      const value = (e.data.value as { data?: unknown } | undefined)?.data
      if (key === 'timestamp' && typeof value === 'number') c.at = new Date(value).toISOString()
      else if (key === 'message' && typeof value === 'string') c.message = value
      else if (key === 'created-by' && typeof value === 'string') c.actor = value
      else if (key === 'committed-by' && typeof value === 'string' && !c.actor) c.actor = value
    } else if (e.tagName === 'complete') close()
  }
  close()
  return out
}

/**
 * Fingerprints already worked out, kept in the plugin's data folder (`fingerprints.json`): content address →
 * `sha256:<hex>`. Rebuildable: deleting the file only costs time.
 */
export class FingerprintCache {
  private map: Map<string, string> | null = null
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly file: string) {}

  private load(): Map<string, string> {
    if (this.map) return this.map
    this.map = new Map()
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { v?: number; addresses?: Record<string, string> }
      if (raw.v === 1 && raw.addresses) for (const [k, v] of Object.entries(raw.addresses)) if (typeof v === 'string' && v.startsWith('sha256:')) this.map.set(k, v)
    } catch { /* no cache yet, or unreadable: start empty */ }
    return this.map
  }

  get(address: string): string | undefined { return this.load().get(address) }

  set(address: string, value: string): void {
    this.load().set(address, value)
    if (!this.timer) { this.timer = setTimeout(() => { void this.flush() }, 500); this.timer.unref?.() }
  }

  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.map) return
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      await fsp.mkdir(path.dirname(this.file), { recursive: true })
      await fsp.writeFile(tmp, JSON.stringify({ v: 1, addresses: Object.fromEntries(this.map) }))
      await fsp.rename(tmp, this.file)
    } catch { await fsp.rm(tmp, { force: true }).catch(() => {}) }
  }
}

/**
 * Write the content at `address` to a new file in `tmpDir` and return its path; the caller removes it. Read from what
 * this computer has first (asked online, Lore waits on the server even for content it has); the server is asked only
 * when that fails, as it does for a version a fresh clone has not fetched.
 */
export async function writeOut(cwd: string, address: string, tmpDir: string): Promise<string> {
  if (!ADDRESS.test(address)) throw new Error('不认识的内容地址')
  await fsp.mkdir(tmpDir, { recursive: true })
  const file = path.join(tmpDir, `read-${randomUUID()}`)
  const args = ['file', 'write', '--address', address, '--output', file]
  try {
    try {
      await lore(cwd, args, { global: ['--offline'] })
    } catch (e) {
      if (!(e instanceof LoreError)) throw e
      // Lore never writes over a file: take away whatever the first try left
      await fsp.rm(file, { force: true })
      await lore(cwd, args, { timeoutMs: TIMEOUT.read })
    }
  } catch (e) {
    await fsp.rm(file, { force: true }).catch(() => {})
    throw e
  }
  return file
}

/** The content at `address` as a stream; the file it is read from is removed once the stream closes. */
export async function readStream(cwd: string, address: string, tmpDir: string): Promise<Readable> {
  const file = await writeOut(cwd, address, tmpDir)
  const stream = fs.createReadStream(file)
  stream.on('close', () => { void fsp.rm(file, { force: true }).catch(() => {}) })
  return stream
}

export async function sha256OfFile(file: string): Promise<string> {
  const h = createHash('sha256')
  await pipeline(fs.createReadStream(file), h)
  return 'sha256:' + h.digest('hex')
}

/** The SHA-256 of the content at `address`, from the cache or worked out once. */
export async function fingerprintOf(cwd: string, address: string, cache: FingerprintCache, tmpDir: string): Promise<string> {
  const hit = cache.get(address)
  if (hit) return hit
  const file = await writeOut(cwd, address, tmpDir)
  try {
    const hash = await sha256OfFile(file)
    cache.set(address, hash)
    return hash
  } finally {
    await fsp.rm(file, { force: true }).catch(() => {})
  }
}

/** How many revisions of one path are asked for at most. */
export const HISTORY_LENGTH = 10_000

export interface PathHistory {
  entries: HistoryEntry[]
  /** Some version's content could not be read (e.g. the server did not answer): try again later, do not keep this. */
  partial: boolean
}

/**
 * The revisions that changed `rel` (relative to `cwd`, a folder inside the workspace) up to the revision this
 * workspace is at, newest first, following the renames Lore recorded. Read offline, from what this computer already
 * has; the server is asked only when that fails, so a server that cannot be reached does not hold up the versions tab.
 * Revisions only the server has show up once the workspace has synced. A path Lore has never seen has none.
 */
export async function pathHistory(cwd: string, rel: string, cache: FingerprintCache, tmpDir: string): Promise<PathHistory> {
  const args = ['file', 'history', pathArg(rel), String(HISTORY_LENGTH)]
  let events: LoreEvent[]
  try {
    events = (await lore(cwd, args, { global: ['--offline'], accept: [UNKNOWN_PATH] })).events
  } catch (e) {
    if (!(e instanceof LoreError)) throw e
    events = (await lore(cwd, args, { accept: [UNKNOWN_PATH], timeoutMs: TIMEOUT.ask })).events
  }
  let partial = false
  const out: HistoryEntry[] = []
  const seen = new Set<string>()
  const raw = parseHistory(events)
  for (const [i, e] of raw.entries()) {
    // a revision that only moved the file holds the content the one before it brought: that one is the version
    if (raw[i + 1]?.address === e.address) continue
    const id = `${e.revision}:${e.address}`
    if (seen.has(id)) continue
    seen.add(id)
    // a version whose content cannot be read here has no fingerprint: it stays「未保存内容」rather than half-read
    let hash: string
    try { hash = await fingerprintOf(cwd, e.address, cache, tmpDir) } catch { partial = true; continue }
    out.push({ ...e, hash })
  }
  return { entries: out, partial }
}
