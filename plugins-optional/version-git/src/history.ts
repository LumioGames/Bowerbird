/**
 * The history of one path, read from the commits already in the repository: which commits changed it, and the
 * content fingerprint (SHA-256, as the kernel writes it in version records) each of them holds.
 *
 * - A Git LFS pointer names its content by SHA-256 (`oid sha256:…`), so its fingerprint is read off the pointer.
 * - Any other blob is hashed once, as the working tree would hold it (`cat-file --filters`: line-ending conversion
 *   and filters applied), and the result is kept in the plugin's data folder: a blob never changes.
 *
 * Everything here only reads: `rev-parse`, `log`, `cat-file`.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { git, gitStream } from './git.js'
import { LFS_POINTER_MAX, parseLfsPointer, type LfsPointer, type Repo } from './repo.js'

export interface HistoryEntry {
  commit: string
  /** Commit time, ISO 8601. */
  at: string
  actor: string
  message: string
  blob: string
  /** The path this content had in that commit, relative to the repository root (it differs after a rename). */
  path: string
  /** `sha256:<hex>` of the content. */
  hash: string
  lfs: LfsPointer | null
}

interface RawEntry { commit: string; at: string; actor: string; message: string; blob: string; path: string }

const HEX = /^[0-9a-f]{40,64}$/
const REGULAR_FILE = new Set(['100644', '100755'])

/**
 * Parse `git log -z --raw --no-abbrev --format=%x01%H%x1f%cI%x1f%an%x1f%s`: one record per commit, then its raw
 * diff lines `:<modes> <old> <new> <status>\0<path>\0[<new path>\0]`. Deletions and anything that is not a regular
 * file (symlinks, submodules) are left out.
 */
export function parseLog(out: Buffer): RawEntry[] {
  const entries: RawEntry[] = []
  for (const record of out.toString('utf8').split('\x01')) {
    if (!record) continue
    const cut = record.indexOf('\0')
    const head = (cut < 0 ? record : record.slice(0, cut)).split('\x1f')
    const [commit, at, actor, ...subject] = head
    if (!commit || !HEX.test(commit)) continue
    const tokens = cut < 0 ? [] : record.slice(cut + 1).split('\0')
    for (let i = 0; i < tokens.length; i++) {
      const m = /^\n?:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/.exec(tokens[i]!)
      if (!m) continue
      const renamed = m[5] === 'R' || m[5] === 'C'
      const p = tokens[i + (renamed ? 2 : 1)]
      i += renamed ? 2 : 1
      if (!p || m[5] === 'D' || !REGULAR_FILE.has(m[2]!) || /^0+$/.test(m[4]!)) continue
      entries.push({ commit, at: at ?? '', actor: actor ?? '', message: subject.join('\x1f'), blob: m[4]!, path: p })
    }
  }
  return entries
}

async function sha256Of(stream: NodeJS.ReadableStream): Promise<string> {
  const h = createHash('sha256')
  await pipeline(stream, h)
  return 'sha256:' + h.digest('hex')
}

/**
 * Fingerprints already worked out, kept in the plugin's data folder (`fingerprints.json`): `<blob> <path>` →
 * `sha256:<hex>` for plain blobs, `lfs:<oid>:<size>` for pointers. Rebuildable: deleting the file only costs time.
 */
export class FingerprintCache {
  private map: Map<string, string> | null = null
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly file: string) {}

  private load(): Map<string, string> {
    if (this.map) return this.map
    this.map = new Map()
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { v?: number; blobs?: Record<string, string> }
      if (raw.v === 1 && raw.blobs) for (const [k, v] of Object.entries(raw.blobs)) if (typeof v === 'string') this.map.set(k, v)
    } catch { /* no cache yet, or unreadable: start empty */ }
    return this.map
  }

  get(blob: string, p: string): string | undefined { return this.load().get(`${blob} ${p}`) }

  set(blob: string, p: string, value: string): void {
    this.load().set(`${blob} ${p}`, value)
    if (!this.timer) { this.timer = setTimeout(() => { void this.flush() }, 500); this.timer.unref?.() }
  }

  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.map) return
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      await fsp.mkdir(path.dirname(this.file), { recursive: true })
      await fsp.writeFile(tmp, JSON.stringify({ v: 1, blobs: Object.fromEntries(this.map) }))
      await fsp.rename(tmp, this.file)
    } catch { await fsp.rm(tmp, { force: true }).catch(() => {}) }
  }
}

function fromCache(v: string): { hash: string; lfs: LfsPointer | null } | null {
  if (v.startsWith('sha256:')) return { hash: v, lfs: null }
  const m = /^lfs:([0-9a-f]{64}):(\d+)$/.exec(v)
  return m ? { hash: `sha256:${m[1]}`, lfs: { oid: m[1]!, size: Number(m[2]) } } : null
}

/** Stream a plain blob as the working tree would hold it (line endings and filters applied, like a checkout). */
export function blobStream(repo: Repo, blob: string, repoPath: string): NodeJS.ReadableStream {
  return gitStream(repo.top, ['cat-file', '--filters', `--path=${repoPath}`, blob])
}


/**
 * What each blob is: sizes in one `cat-file --batch-check`, the small ones read in one `cat-file --batch` to see
 * whether they are LFS pointers, the rest hashed one by one (streamed, never held in memory).
 */
async function fingerprints(repo: Repo, wanted: Array<{ blob: string; path: string }>, cache: FingerprintCache): Promise<Map<string, { hash: string; lfs: LfsPointer | null }>> {
  const out = new Map<string, { hash: string; lfs: LfsPointer | null }>()
  const key = (w: { blob: string; path: string }) => `${w.blob} ${w.path}`
  const unknown: Array<{ blob: string; path: string }> = []
  for (const w of wanted) {
    const hit = cache.get(w.blob, w.path)
    const known = hit ? fromCache(hit) : null
    if (known) out.set(key(w), known)
    else if (!unknown.some(u => key(u) === key(w))) unknown.push(w)
  }
  if (!unknown.length) return out
  const blobs = [...new Set(unknown.map(u => u.blob))]
  const sizes = new Map<string, number>()
  const check = await git(repo.top, ['cat-file', '--batch-check'], { input: blobs.join('\n') + '\n' })
  for (const line of check.stdout.toString('utf8').split('\n')) {
    const m = /^([0-9a-f]+) blob (\d+)$/.exec(line)
    if (m) sizes.set(m[1]!, Number(m[2]))
  }
  const small = blobs.filter(b => (sizes.get(b) ?? Infinity) < LFS_POINTER_MAX)
  const pointers = new Map<string, LfsPointer>()
  if (small.length) {
    const buf = (await git(repo.top, ['cat-file', '--batch'], { input: small.join('\n') + '\n' })).stdout
    let at = 0
    while (at < buf.length) {
      const nl = buf.indexOf(0x0a, at)
      if (nl < 0) break
      const m = /^([0-9a-f]+) blob (\d+)$/.exec(buf.subarray(at, nl).toString('utf8'))
      if (!m) break
      const size = Number(m[2])
      const ptr = parseLfsPointer(buf.subarray(nl + 1, nl + 1 + size))
      if (ptr) pointers.set(m[1]!, ptr)
      at = nl + 1 + size + 1
    }
  }
  for (const u of unknown) {
    if (!sizes.has(u.blob)) continue
    const ptr = pointers.get(u.blob)
    if (ptr) {
      cache.set(u.blob, u.path, `lfs:${ptr.oid}:${ptr.size}`)
      out.set(key(u), { hash: `sha256:${ptr.oid}`, lfs: ptr })
      continue
    }
    // a blob whose filters cannot run here has no fingerprint: its versions stay「未保存内容」rather than half-read
    let hash: string
    try { hash = await sha256Of(blobStream(repo, u.blob, u.path)) } catch { continue }
    cache.set(u.blob, u.path, hash)
    out.set(key(u), { hash, lfs: null })
  }
  return out
}

/** The commit `HEAD` points at; null in a repository without commits. */
export async function headOf(repo: Pick<Repo, 'top'>): Promise<string | null> {
  const r = await git(repo.top, ['rev-parse', '--verify', '--quiet', 'HEAD'], { accept: [1] })
  const head = r.stdout.toString('utf8').trim()
  return r.code === 0 && HEX.test(head) ? head : null
}

/** What kind of content one blob is (used when a version point is read without its history at hand). */
export async function describeBlob(repo: Repo, blob: string, repoPath: string, cache: FingerprintCache): Promise<{ hash: string; lfs: LfsPointer | null } | null> {
  return (await fingerprints(repo, [{ blob, path: repoPath }], cache)).get(`${blob} ${repoPath}`) ?? null
}

/**
 * Commits reachable from HEAD that changed `repoPath`, newest first, following renames; `-m` so content that
 * first appeared in a merge commit is found too. `repoPath` is relative to the repository root and taken literally.
 */
export async function pathHistory(repo: Repo, repoPath: string, cache: FingerprintCache): Promise<HistoryEntry[]> {
  const log = await git(repo.top, [
    '--literal-pathspecs', '-c', 'core.quotepath=off', 'log', '--follow', '-m', '--no-abbrev', '--raw', '-z',
    '--format=%x01%H%x1f%cI%x1f%an%x1f%s', '--', repoPath
  ])
  const raw = parseLog(log.stdout)
  const prints = await fingerprints(repo, raw.map(e => ({ blob: e.blob, path: e.path })), cache)
  const out: HistoryEntry[] = []
  const seen = new Set<string>()
  for (const e of raw) {
    const fp = prints.get(`${e.blob} ${e.path}`)
    const id = `${e.commit}:${e.blob}`
    if (!fp || seen.has(id)) continue
    seen.add(id)
    out.push({ ...e, hash: fp.hash, lfs: fp.lfs })
  }
  return out
}
