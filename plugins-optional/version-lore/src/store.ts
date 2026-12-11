/**
 * The version store (versioning.md「Lore 插件」, ADR-119). Two ways of working, chosen by the library setting `mode`:
 *
 * - `readonly` (default): the library sits in a Lore workspace someone else looks after, often as a folder of an
 *   Unreal project. The plugin never stages, commits, pushes, syncs, locks or writes `.loreignore`; it only finds old
 *   content in the history that is already there.
 * - `managed`: the library folder is the workspace root and the user chose this. The plugin creates the workspace when
 *   there is none — offline on this computer, or on the server the `server` setting names — and commits what the kernel
 *   reports. It never pushes by itself: `sync()` runs only when asked.
 *
 * Neither way rewrites history: no amend, reset, branch switch or forced push.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type {
  ChangeSet, CommitMeta, LibraryInfoLite, Logger, SettingsReader, SyncResult, VersionPoint, VersionPointId, VersionStore, VersionStoreStatus
} from '@bowerbird/plugin-sdk'
import { ADDRESS, FingerprintCache, pathHistory, readStream, type HistoryEntry } from './history.js'
import { ADDRESS_NOT_FOUND, eventsOf, IN_CONFLICT, lore, LoreError, loreVersion, NOTHING_STAGED, olderThan, pathArg, TIMEOUT, type LoreResult, type RunOptions } from './lore.js'
import { ensureIgnore, isWorkspaceRoot, locateWorkspace, repositoryName, repositoryUrl, workspaceInfo, type Workspace } from './workspace.js'

export const STORE_ID = 'lore'
/** The Lore release this plugin was tested with; an older one is used but warned about. */
export const TESTED_LORE = '0.15.0'
/** Who the plugin's own commits (the first one, and the ones collecting outside changes) are by. */
export const SYSTEM_IDENTITY = 'bowerbird'

export type Mode = 'readonly' | 'managed'
export type StateCode = 'readonly' | 'managed' | 'no-workspace' | 'not-created' | 'inside-larger-workspace' | 'needs-lore'

export interface State {
  code: StateCode
  /** How the store works right now (a refused `managed` works as `readonly`). */
  mode: Mode
  ws: Workspace | null
  ready: boolean
  message: string
}

export interface StoreOptions {
  /** Absolute library root. */
  root: string
  /** The plugin's data folder for this library (fingerprint cache, content read out of Lore). */
  dataDir: string
  settings: Pick<SettingsReader, 'get'>
  log: Logger
  /** How long the answer to「which revision is the workspace at」is reused, in milliseconds (default 1000; the mode twice as long). */
  cacheMs?: number
  /**
   * How long a history read only in part (some version's content could not be had) is reused before it is read again,
   * in milliseconds (default 30 times `cacheMs`). The versions tab asks once per version record: without this, every
   * one of them would wait on the server again.
   */
  retryMs?: number
}

const POINT = /^([0-9a-f]{64}):([0-9a-f]{64}-[0-9a-f]{32})$/
const ZERO = /^0+$/
/** How many paths go into one `lore` command. */
const CHUNK = 200

/**
 * A library-relative path that is safe to hand to Lore: inside the library, not `.lore` itself. One that starts with
 * `-` is fine: it is handed over as `./-name` (`pathArg`).
 */
export function safeRelative(p: string): boolean {
  if (!p || p.includes('\0') || path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return false
  const parts = p.split(/[\\/]+/)
  return !parts.some(s => s === '..' || s === '.lore') && !parts.every(s => s === '' || s === '.')
}

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK))
  return out
}

/** A server address as the settings may hold it: one word, not something Lore would read as an option. */
export function validServer(server: string): boolean {
  return /^[^\s-]\S*$/.test(server) && !server.includes('\0')
}

function messageOf(e: unknown): string { return e instanceof Error ? e.message : String(e) }

/** The files Lore leaves next to a file it could not merge: the common ancestor, this computer's and the other side's. */
export const SIDE_FILES = ['~base', '~mine', '~theirs'] as const
/** A line Lore (or git) writes where a merge left both sides in a text file. */
const MARKER = /^(<{7}|>{7}) /m

/** What to say when a merge still holds conflicts the plugin may not settle by itself. */
export function conflictMessage(paths: string[]): string {
  const names = paths.slice(0, 5).join('、') + (paths.length > 5 ? ` 等 ${paths.length} 个文件` : '')
  return `合并还没完成：${names} 还在冲突里，没法提交；改动没有丢，冲突解决以后会一起提交。` +
    '记录文件（.bmeta）在资产库的「完整性」里选好留哪一份，插件就告诉 Lore 已解决；' +
    '资产文件两边都改了的，文件夹里留着这台电脑的那一版，另一边的在「<文件>~theirs」：在资产库文件夹里用 ' +
    'lore branch merge resolve mine <文件> 留这台电脑的，或 lore branch merge resolve theirs <文件> 换成另一边的。'
}

/** What `lore status --scan` found changed under some folders: the files, not the folders. */
interface Scanned { added: string[]; deleted: string[] }

interface FileInfo { hash: string; size: number; localSize: number; isFile: boolean; deleted: boolean; added: boolean }

export class LoreVersionStore implements VersionStore {
  readonly id = STORE_ID
  private readonly root: string
  private readonly cache: FingerprintCache
  private readonly tmpDir: string
  private readonly cacheMs: number
  private readonly retryMs: number
  private readonly memo = new Map<string, { head: string; entries: Promise<HistoryEntry[]>; until?: number }>()
  private stateMemo: { at: number; wanted: Mode; value: Promise<State> } | null = null
  private headMemo: { at: number; value: Promise<string | null> } | null = null
  /** Writes of the managed way run one at a time, in the order they were asked for. */
  private queue: Promise<unknown> = Promise.resolve()
  /** The workspace the managed setup has been done for in this process. */
  private prepared: string | null = null
  /** Why the managed workspace could not be created the last time it was tried. */
  private createError: string | null = null
  /** `lore --version`; null while it cannot be run. */
  private version: string | null = null
  /** The last commit that failed, until one succeeds. */
  private failure: { at: string; error: string } | null = null
  /** Set while `withData` runs its last step: staging and committing go online (`local`). */
  private online = false
  private warned = new Set<string>()

  constructor(private readonly o: StoreOptions) {
    this.root = path.resolve(o.root)
    this.cacheMs = o.cacheMs ?? 1000
    this.retryMs = o.retryMs ?? this.cacheMs * 30
    this.cache = new FingerprintCache(path.join(o.dataDir, 'fingerprints.json'))
    this.tmpDir = path.join(o.dataDir, 'tmp')
    // content left behind by a read that never finished (the server stopped mid-way); nothing reads it any more
    try { for (const f of fs.readdirSync(this.tmpDir)) if (f.startsWith('read-')) fs.rmSync(path.join(this.tmpDir, f), { force: true }) } catch { /* none */ }
  }

  /* ───────────── which way ───────────── */

  wantedMode(): Mode { return this.o.settings.get<string>('mode') === 'managed' ? 'managed' : 'readonly' }
  private server(): string { return String(this.o.settings.get<string>('server') ?? '').trim() }

  /** Looked up again after a moment, so a workspace created or a setting changed outside is noticed. */
  state(fresh = false): Promise<State> {
    const wanted = this.wantedMode()
    const m = this.stateMemo
    if (!fresh && m && m.wanted === wanted && Date.now() - m.at < this.cacheMs * 2) return m.value
    const value = this.resolveState(wanted)
    this.stateMemo = { at: Date.now(), wanted, value }
    value.catch(() => { if (this.stateMemo?.value === value) this.stateMemo = null })
    return value
  }

  private async hasLore(): Promise<boolean> {
    if (this.version) return true
    this.version = await loreVersion()
    if (this.version && olderThan(this.version, TESTED_LORE)) {
      this.warnOnce('old-lore', `这台电脑上的 Lore 是 ${this.version}，比插件测过的 ${TESTED_LORE} 旧；读不懂它的回答时会照实报错。`)
    }
    return this.version !== null
  }

  private async resolveState(wanted: Mode): Promise<State> {
    if (!(await this.hasLore())) {
      return {
        code: 'needs-lore', mode: 'readonly', ws: null, ready: false,
        message: 'Lore 插件需要 lore 命令，这台电脑上没找到。装好 Lore 并让 lore 在 PATH 里之后，重启 Bowerbird。'
      }
    }
    const ws = locateWorkspace(this.root)
    if (wanted === 'readonly') {
      if (!ws) {
        return {
          code: 'no-workspace', mode: 'readonly', ws: null, ready: false,
          message: '资产库文件夹不在 Lore 工作区里，没有可读的历史。要让插件建一个工作区并自动提交，把方式改成「托管工作区」。'
        }
      }
      return { code: 'readonly', mode: 'readonly', ws, ready: true, message: `只读：从 ${ws.top} 的 Lore 历史里读旧内容，不提交、不推送。` }
    }
    if (ws && !isWorkspaceRoot(ws)) {
      return {
        code: 'inside-larger-workspace', mode: 'readonly', ws, ready: true,
        message: `资产库在更大的 Lore 工作区（${ws.top}）里面，托管方式只用于资产库文件夹自己就是工作区的情况。现在按只读方式工作：不提交、不推送。`
      }
    }
    if (!ws) {
      return {
        code: 'not-created', mode: 'managed', ws: null, ready: false,
        message: this.createError
          ? `还没有建好工作区：${this.createError}`
          : '还没有建工作区。打开资产库、启用插件或保存插件设置时会建。'
      }
    }
    return { code: 'managed', mode: 'managed', ws, ready: true, message: '托管工作区：每次改动提交一次，不自动推送。' }
  }

  private warnOnce(key: string, msg: string, data?: Record<string, unknown>): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.o.log.warn(msg, data)
  }

  /**
   * `init`, `commit` and `sync` take their place here the moment they are called, before anything is awaited: they
   * run one at a time, in the order they were asked for.
   */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  /* ───────────── VersionStore ───────────── */

  init(_library: LibraryInfoLite): Promise<void> {
    return this.enqueue(async () => {
      const s = await this.state(true)
      if (s.code !== 'readonly' && s.code !== 'managed' && s.code !== 'not-created') this.warnOnce(s.code, s.message)
      if (s.mode === 'managed') {
        await this.prepare(true)
        this.stateMemo = null
      }
    })
  }

  async status(): Promise<VersionStoreStatus> {
    const s = await this.state()
    if (s.mode !== 'managed' || !s.ws) return { ready: s.ready, dirty: false, message: s.message }
    let r: LoreResult
    try { r = await lore(this.root, ['status', '--scan'], { global: ['--offline'] }) } catch (e) {
      if (!(e instanceof LoreError) || e.code !== ADDRESS_NOT_FOUND) throw e
      return { ready: true, dirty: true, message: `${s.message} 从服务器拉下来的版本有些数据这台电脑上还没有，下一次提交时联网取一次。` }
    }
    const sum = eventsOf(r, 'repositoryStatusSummary')[0] ?? {}
    const changed = ['adds', 'deletes', 'modifies', 'moves', 'copies'].some(k => Number(sum[k] ?? 0) > 0)
    const files = eventsOf(r, 'repositoryStatusFile')
    const staged = files.some(f => f.flagStaged === true)
    const conflicts = files.filter(f => f.flagConflictUnresolved === true && typeof f.path === 'string').map(f => f.path as string)
    return { ready: true, dirty: changed || staged, message: conflicts.length ? `${s.message} ${conflictMessage(conflicts)}` : s.message }
  }

  /** Batches are committed in the order they were reported: the earlier report of a path is the one that records it. */
  commit(changes: ChangeSet, meta: CommitMeta): Promise<VersionPoint | null> {
    return this.enqueue(async () => {
      const s = await this.state()
      if (s.mode !== 'managed') return null
      return this.recorded(async () => {
        const ws = await this.prepare(false)
        if (!ws) return null
        const paths = [...new Set(changes.paths.filter(safeRelative).map(p => p.replace(/\\/g, '/')))]
        return this.withData(async () => {
          if (await ensureIgnore(this.root)) paths.push('.loreignore')
          await this.stage(paths)
          return this.commitStaged(meta.message, meta.actor || 'system:scanner', meta.at)
        })
      })
    })
  }

  async history(p: string, opts: { limit?: number } = {}): Promise<VersionPoint[]> {
    const s = await this.state()
    if (!s.ws) return []
    const entries = await this.entries(p)
    return (opts.limit ? entries.slice(0, opts.limit) : entries)
      .map(e => ({ id: `${e.revision}:${e.address}`, at: e.at, actor: e.actor, message: e.message, hash: e.hash }))
  }

  async has(p: string, hash: string): Promise<boolean> {
    const s = await this.state()
    if (!s.ws) return false
    return (await this.entries(p)).some(e => e.hash === hash)
  }

  async read(_p: string, point: VersionPointId): Promise<ReadableStream> {
    const m = POINT.exec(point)
    if (!m || !ADDRESS.test(m[2]!)) throw new Error('不认识的版本点')
    const s = await this.state()
    if (!s.ws) throw new Error(s.message)
    const stream = await readStream(this.root, m[2]!, this.tmpDir)
    return Readable.toWeb(stream) as unknown as ReadableStream
  }

  /**
   * Only in the managed way, and only when asked: take the server's new revisions when only the server has some, push
   * this computer's when only it has some; when both have, nothing is done and the answer says so (never merges).
   * What is changed in the library and not committed yet is committed first, so taking the server's revisions never
   * overwrites it. Commits wait while a sync runs.
   */
  sync(): Promise<SyncResult> {
    return this.enqueue(async () => {
      const s = await this.state(true)
      if (s.mode !== 'managed') throw new Error(`只有托管工作区才同步。${s.message}`)
      const ws = await this.prepare(false)
      if (!ws) throw new Error(s.message)
      const info = await workspaceInfo(ws)
      if (!info.remoteUrl) throw new Error('这个工作区是在这台电脑上离线建的，没有服务器，不能同步。')
      await this.withData(() => this.collect('Bowerbird：同步前收进还没提交的改动'))
      const st = await this.remoteState()
      if (!st.reachable) throw new Error(`连不上 Lore 服务器 ${info.remoteUrl}。`)
      if (st.localAhead && st.remoteAhead) {
        return {
          pushed: 0, pulled: 0,
          conflicts: [
            '这台电脑和服务器各有对方没有的版本，没有自动合并。在资产库文件夹里用 lore sync 合并，再回来同步一次，把合并的结果推上去。' +
            '两边都改过的记录文件会出现在资产库的「完整性」里，选好留哪一份就能接着提交；' +
            '两边都改过的资产文件要在文件夹里用 lore branch merge resolve mine|theirs <文件> 决定留哪一版。'
          ]
        }
      }
      if (st.remoteAhead) {
        try { await lore(this.root, ['sync'], { timeoutMs: TIMEOUT.transfer }) } finally {
          this.headMemo = null
          this.memo.clear()
        }
        // a merge revision that came down leaves its data on the server: fetch it now, while the server answers
        await this.fetchData().catch(e => this.o.log.warn('could not fetch the data of the revisions just taken', { error: messageOf(e) }))
        return { pushed: 0, pulled: Math.max(1, st.remoteNumber - st.localNumber), conflicts: [] }
      }
      if (st.localAhead) {
        await lore(this.root, ['push'], { timeoutMs: TIMEOUT.transfer })
        return { pushed: Math.max(1, st.localNumber - st.remoteNumber), pulled: 0, conflicts: [] }
      }
      return { pushed: 0, pulled: 0, conflicts: [] }
    })
  }

  /* ───────────── reading ───────────── */

  /** The revision the workspace is at, read offline; null before the first commit. */
  private head(fresh = false): Promise<string | null> {
    const m = this.headMemo
    if (!fresh && m && Date.now() - m.at < this.cacheMs) return m.value
    const value = (async () => {
      const r = await lore(this.root, ['status', '--revision-only'], this.local())
      const rev = eventsOf(r, 'repositoryStatusRevision')[0]?.revision
      return typeof rev === 'string' && !ZERO.test(rev) ? rev : null
    })()
    this.headMemo = { at: Date.now(), value }
    value.catch(() => { if (this.headMemo?.value === value) this.headMemo = null })
    return value
  }

  /** History of a library-relative path at the workspace's revision; kept until it moves. Bundles (folders) have none. */
  private async entries(p: string): Promise<HistoryEntry[]> {
    if (!safeRelative(p)) return []
    try { if ((await fsp.stat(path.join(this.root, p))).isDirectory()) return [] } catch { /* gone from disk: its history is still there */ }
    const head = await this.head()
    if (!head) return []
    const rel = p.replace(/\\/g, '/')
    const hit = this.memo.get(rel)
    if (hit && hit.head === head && (hit.until === undefined || Date.now() < hit.until)) return hit.entries
    const run = pathHistory(this.root, rel, this.cache, this.tmpDir)
    const entries = run.then(r => r.entries)
    const entry: { head: string; entries: Promise<HistoryEntry[]>; until?: number } = { head, entries }
    this.memo.delete(rel)
    this.memo.set(rel, entry)
    // a history read only in part (some version's content could not be had) is read again after a while
    run.then(r => { if (r.partial) entry.until = Date.now() + this.retryMs }, () => { if (this.memo.get(rel) === entry) this.memo.delete(rel) })
    if (this.memo.size > 2000) this.memo.delete(this.memo.keys().next().value as string)
    return entries
  }

  /** Where this computer and the server stand, asked of the server. */
  private async remoteState(): Promise<{ reachable: boolean; localAhead: boolean; remoteAhead: boolean; localNumber: number; remoteNumber: number }> {
    const r = await lore(this.root, ['status', '--revision-only'], { timeoutMs: TIMEOUT.ask })
    const d = eventsOf(r, 'repositoryStatusRevision')[0] ?? {}
    return {
      reachable: Number(d.remoteAvailable ?? 0) !== 0,
      localAhead: Number(d.isLocalAhead ?? 0) !== 0,
      remoteAhead: Number(d.isRemoteAhead ?? 0) !== 0,
      localNumber: Number(d.revisionNumber ?? 0),
      remoteNumber: Number(d.revisionRemoteNumber ?? 0)
    }
  }

  /* ───────────── the managed way ───────────── */

  /**
   * Make sure the managed workspace is there and up to date: create it when `create` is given and there is none, write
   * the `.loreignore` block, and commit what is not committed yet. Once per process.
   * Null when there is no workspace to commit to.
   */
  private async prepare(create: boolean): Promise<Workspace | null> {
    let ws = locateWorkspace(this.root)
    if (ws && !isWorkspaceRoot(ws)) return null
    if (ws && this.prepared === ws.top) return ws
    if (!ws) {
      if (!create) return null
      try { await this.create() } catch (e) {
        this.createError = messageOf(e)
        this.stateMemo = null
        this.warnOnce(`create:${this.createError}`, this.createError)
        return null
      }
      ws = locateWorkspace(this.root)
      if (!ws) return null
      this.createError = null
    }
    await this.withData(async () => {
      const first = !(await this.head(true))
      await this.collect(first ? 'Bowerbird：开始保存版本' : 'Bowerbird：收进资产库里还没提交的改动')
    })
    this.prepared = ws.top
    this.stateMemo = null
    return ws
  }

  /**
   * Commit everything in the library that is not committed yet, as the plugin itself; null when nothing is. Moves are
   * paired first, as in `stage`: Lore's own scan records a move as a deletion and an addition, and the history would
   * stop there. What the kernel has not handed over yet (its five-second window) is swept in too, under the plugin's name.
   */
  private async collect(message: string): Promise<VersionPoint | null> {
    await ensureIgnore(this.root)
    const found = await this.scanned(['.'])
    if (found.deleted.length && found.added.length) {
      const info = await this.fileInfo(found.deleted)
      await this.stageMoves(found.deleted.filter(p => info.get(p)?.deleted && info.get(p)!.isFile), info, found.added)
    }
    await lore(this.root, ['stage', '--scan', '--case', 'rename', '.'], this.local())
    return this.commitStaged(message, SYSTEM_IDENTITY)
  }

  /** Run a commit, remembering whether it failed (`describe`); a commit that succeeds forgets an earlier failure. */
  private async recorded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const r = await fn()
      this.failure = null
      return r
    } catch (e) {
      this.failure = { at: new Date().toISOString(), error: messageOf(e) }
      throw e
    }
  }

  /**
   * How the commands that stage and commit run: on this computer only (`--offline`), so a commit never waits on the
   * server; with the network allowed, and a time limit, only while `withData` takes its last step.
   */
  private local(global: readonly string[] = []): RunOptions {
    return this.online ? { global, timeoutMs: TIMEOUT.fetch } : { global: ['--offline', ...global] }
  }

  /**
   * Run work made of offline commands. When Lore answers that data is missing (ADDRESS_NOT_FOUND: revisions that came
   * from the server, a merge above all, leave data there), fetch it (`fetchData`) and run the work again; when it is
   * still missing, run the work once more with the network allowed, which lets Lore fetch what it needs as it goes.
   * Reading one file online is not enough: it fetches only what that path needs.
   */
  private async withData<T>(fn: () => Promise<T>): Promise<T> {
    const missing = (e: unknown) => e instanceof LoreError && e.code === ADDRESS_NOT_FOUND
    try { return await fn() } catch (e) { if (!missing(e)) throw e }
    await this.fetchData()
    try { return await fn() } catch (e) { if (!missing(e)) throw e }
    this.online = true
    this.headMemo = null
    try { return await fn() } catch (e) {
      if (!missing(e)) throw e
      throw new Error(`从服务器拉下来的版本有些数据这台电脑上还没有，联网取过、也联网提交过一次，还是缺（${(e as LoreError).detail}）。改动没有丢；下一次改动时会再试。`)
    } finally {
      this.online = false
      this.headMemo = null
    }
  }

  /**
   * Fetch what offline commands found missing: an online `lore status --scan .` walks the whole tree of the revision
   * the workspace is at and takes from the server what this computer does not have.
   */
  private async fetchData(): Promise<void> {
    try { await lore(this.root, ['status', '--scan', '.'], { timeoutMs: TIMEOUT.fetch }) } catch (e) {
      const why = e instanceof LoreError ? e.detail : messageOf(e)
      throw new Error(`从服务器拉下来的版本有些数据这台电脑上还没有，要连上 Lore 服务器取一次才能提交，这次没取到（${why}）。改动没有丢：连上服务器以后再试，或者等下一次改动时自动再试。`)
    }
    this.headMemo = null
  }

  /**
   * After a merge left conflicts: tell Lore the files it merged as text are resolved once nothing in them is a
   * conflict marker any more (the library wrote a record again after the choice in「完整性」, or someone edited the
   * file); their side files go. A file Lore could not merge as text (no `~mine` next to it) is never resolved here:
   * resolving it would keep this computer's side without anyone choosing. Returns the paths still in conflict.
   */
  private async resolveMerged(): Promise<string[]> {
    const offline = this.local()
    const list = async (): Promise<string[]> => eventsOf(await lore(this.root, ['branch', 'merge', 'conflicts', 'list'], offline), 'branchMergeConflictFile')
      .map(d => d.path).filter((p): p is string => typeof p === 'string' && safeRelative(p))
    const held = await list()
    const settled: string[] = []
    for (const p of held) {
      const abs = path.join(this.root, p)
      if (!fs.existsSync(abs + '~mine')) continue
      try { if (MARKER.test(await fsp.readFile(abs, 'utf8'))) continue } catch { continue }
      settled.push(p)
    }
    for (const part of chunks(settled)) {
      const r = await lore(this.root, ['branch', 'merge', 'resolve', ...part.map(pathArg)], offline)
      for (const d of eventsOf(r, 'branchMergeResolveFile')) {
        if (typeof d.path !== 'string' || !safeRelative(d.path)) continue
        for (const side of SIDE_FILES) await fsp.rm(path.join(this.root, d.path + side), { force: true })
      }
    }
    return settled.length ? list() : held
  }

  /** Create the workspace in the library folder: offline, or on the server the settings name. Never both. */
  private async create(): Promise<void> {
    const name = repositoryName(path.basename(this.root))
    const server = this.server()
    if (server && !validServer(server)) throw new Error(`服务器地址「${server}」不对：要写成 lore://主机:端口 这样的一个地址，不能有空格，不能以 - 开头。`)
    const url = server ? repositoryUrl(server, name) : null
    try {
      if (!url) await lore(this.root, ['repository', 'create', '--identity', SYSTEM_IDENTITY, name], { global: ['--offline'] })
      else await lore(this.root, ['repository', 'create', url], { timeoutMs: TIMEOUT.create })
    } catch (e) {
      // what a failed create left behind is not a workspace: take it away, so the next try starts clean
      await fsp.rm(path.join(this.root, '.lore'), { recursive: true, force: true }).catch(() => {})
      const why = e instanceof LoreError ? e.detail : messageOf(e)
      if (!url) throw new Error(`没能在这台电脑上建 Lore 工作区：${why}`)
      throw new Error(
        `没能在 Lore 服务器 ${url} 上建工作区：${why}。没有退回离线建库：离线建的工作区以后接不上服务器。` +
        '服务器上已经有同名的仓库时，二选一：在服务器地址后面写上另一个仓库名（例如 lore://主机:端口/新名字）再保存设置；' +
        '或者用 lore clone 把已有的仓库克隆到一个新文件夹，再把那个文件夹作为资产库打开。'
      )
    }
    this.o.log.info(url ? 'created a Lore workspace on a server for the library' : 'created an offline Lore workspace for the library', { root: this.root, url })
  }

  /** Whether this exact name is on disk: on a disk that ignores case `Boat.md` still "exists" after a rename to `boat.md`. */
  private existsExact(rel: string, listing: Map<string, Set<string> | null>): boolean {
    let dir = this.root
    for (const part of rel.split(/[\\/]+/).filter(s => s && s !== '.')) {
      let names = listing.get(dir)
      if (names === undefined) {
        try { names = new Set(fs.readdirSync(dir).map(n => n.normalize('NFC'))) } catch { names = null }
        listing.set(dir, names)
      }
      if (!names?.has(part.normalize('NFC'))) return false
      dir = path.join(dir, part)
    }
    return true
  }

  private async fileInfo(paths: string[]): Promise<Map<string, FileInfo>> {
    const out = new Map<string, FileInfo>()
    for (const list of chunks(paths)) {
      const r = await lore(this.root, ['file', 'info', ...list.map(pathArg)], this.local())
      for (const d of eventsOf(r, 'fileInfo')) {
        if (typeof d.path !== 'string') continue
        out.set(d.path, {
          hash: String(d.hash ?? ''), size: Number(d.size ?? 0), localSize: Number(d.localSize ?? 0),
          isFile: d.isFile === true, deleted: d.flagDeleted === true, added: d.flagAdded === true
        })
      }
    }
    return out
  }

  private async fileHash(paths: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    for (const list of chunks(paths)) {
      const r = await lore(this.root, ['file', 'hash', ...list.map(pathArg)], this.local())
      for (const d of eventsOf(r, 'fileHash')) if (typeof d.path === 'string' && typeof d.hash === 'string') out.set(d.path, d.hash)
    }
    return out
  }

  /** The files `lore status --scan` finds added or deleted under these folders. */
  private async scanned(dirs: string[]): Promise<Scanned> {
    const out: Scanned = { added: [], deleted: [] }
    for (const list of chunks(dirs)) {
      const r = await lore(this.root, ['status', '--scan', ...list.map(pathArg)], this.local())
      for (const f of eventsOf(r, 'repositoryStatusFile')) {
        if (f.type !== 'file' || typeof f.path !== 'string' || !safeRelative(f.path)) continue
        if (f.action === 'add') out.added.push(f.path)
        else if (f.action === 'delete') out.deleted.push(f.path)
      }
    }
    return out
  }

  /**
   * Stage as one move (`lore stage move`) each committed file gone from disk and a new file with the same content
   * (Lore's BLAKE3), so the history follows it. Of several new files with that content, the one with the same name
   * is taken first: the recycle bin keeps the name. Returns the paths staged.
   */
  private async stageMoves(goneFiles: string[], info: Map<string, FileInfo>, candidates: string[]): Promise<Set<string>> {
    const moved = new Set<string>()
    if (!goneFiles.length || !candidates.length) return moved
    // only a new file of a size some gone file had can hold its content
    const sizes = new Set(goneFiles.map(p => info.get(p)!.size))
    const sized = candidates.filter(p => { try { return sizes.has(fs.statSync(path.join(this.root, p)).size) } catch { return false } })
    if (!sized.length) return moved
    const freshInfo = await this.fileInfo(sized)
    const fresh = sized.filter(p => freshInfo.get(p)?.added)
    if (!fresh.length) return moved
    const hashes = await this.fileHash(fresh)
    const offline = this.local()
    for (const from of goneFiles) {
      const want = info.get(from)!.hash
      const same = fresh.filter(p => !moved.has(p) && hashes.get(p) === want)
      const to = same.find(p => path.posix.basename(p) === path.posix.basename(from)) ?? same[0]
      if (!to) continue
      await lore(this.root, ['stage', 'move', pathArg(from), pathArg(to)], offline)
      moved.add(from)
      moved.add(to)
    }
    return moved
  }

  /**
   * Stage what the kernel reported, plus `.bowerbird/`. A committed file gone from disk and a new file with the same
   * content in the same batch are one move (`stageMoves`) — also into the recycle bin (`.bowerbird/trash/`) and back
   * out of it, which the kernel reports as the asset's own path only: what came into or left `.bowerbird/` in the batch
   * is matched too. Everything else is staged as it is on disk, its case as the disk spells it.
   */
  private async stage(paths: string[]): Promise<void> {
    const listing = new Map<string, Set<string> | null>()
    const files: string[] = []
    const dirs: string[] = []
    const gone: string[] = []
    for (const p of paths) {
      if (!this.existsExact(p, listing)) { gone.push(p); continue }
      let dir = false
      try { dir = fs.statSync(path.join(this.root, p)).isDirectory() } catch { /* raced away */ }
      ;(dir ? dirs : files).push(p)
    }
    const hasLibraryData = this.existsExact('.bowerbird', listing)
    // the other end of a move into or out of the recycle bin; staged by the scan of `.bowerbird/` below either way
    const binAdded: string[] = []
    const binGone: string[] = []
    if (hasLibraryData) {
      const bb = await this.scanned(['.bowerbird'])
      const known = new Set([...files, ...gone])
      binAdded.push(...bb.added.filter(p => !known.has(p)))
      binGone.push(...bb.deleted.filter(p => !known.has(p)))
    }
    const info = await this.fileInfo([...gone, ...binGone])
    // only what Lore holds can be staged as gone; a path that came and went inside one batch never reached it
    const goneTracked = gone.filter(p => info.get(p)?.deleted)
    const goneFiles = goneTracked.filter(p => info.get(p)!.isFile)
    // a folder gone from disk (a bundle) is staged by scanning it: named plainly, Lore stages nothing under it
    const goneDirs = goneTracked.filter(p => !info.get(p)!.isFile)
    const binGoneFiles = binGone.filter(p => info.get(p)?.deleted && info.get(p)!.isFile)
    const moved = await this.stageMoves([...goneFiles, ...binGoneFiles], info, [...files, ...binAdded])
    const offline = this.local()
    const rest = [...goneFiles, ...files].filter(p => !moved.has(p))
    for (const list of chunks(rest)) await lore(this.root, ['stage', '--case', 'rename', ...list.map(pathArg)], offline)
    const scan = [...dirs, ...goneDirs]
    if (hasLibraryData) scan.push('.bowerbird')
    for (const list of chunks(scan)) await lore(this.root, ['stage', '--scan', '--case', 'rename', ...list.map(pathArg)], offline)
  }

  /**
   * Commit what is staged; null when nothing is. A commit refused because a merge still holds conflicts settles what
   * it may (`resolveMerged`) and is tried once more; what is left is said in plain words.
   */
  private async commitStaged(message: string, identity: string, at?: string): Promise<VersionPoint | null> {
    const run = () => lore(this.root, ['commit', message], { ...this.local(['--identity', identity]), accept: [NOTHING_STAGED] })
    let r: LoreResult
    try { r = await run() } catch (e) {
      if (!(e instanceof LoreError) || e.code !== IN_CONFLICT) throw e
      const left = await this.resolveMerged()
      if (left.length) throw new Error(conflictMessage(left))
      r = await run()
    }
    if (r.code === NOTHING_STAGED) return null
    const rev = eventsOf(r, 'revisionCommitRevision')[0]?.revision
    if (typeof rev !== 'string') throw new Error('Lore 说提交成功，但没有说提交成了哪个版本')
    this.headMemo = null
    return { id: rev, at: at ?? new Date().toISOString(), actor: identity, message }
  }

  /** What `GET /plugins/bowerbird.version-lore/status` answers. */
  async describe(): Promise<Record<string, unknown>> {
    const s = await this.state(true)
    const st = await this.status().catch(e => ({ ready: false, dirty: false, message: messageOf(e) }))
    let info: { remoteUrl: string; name: string } | null = null
    if (s.ws) info = await workspaceInfo(s.ws).catch(() => null)
    let remote: Record<string, unknown> | null = null
    if (s.mode === 'managed' && info?.remoteUrl) {
      remote = await this.remoteState().then(r => ({ reachable: r.reachable, localAhead: r.localAhead, remoteAhead: r.remoteAhead }), () => ({ reachable: false }))
    }
    return {
      mode: s.mode, wanted: this.wantedMode(), state: s.code, ready: st.ready, dirty: st.dirty, message: s.message,
      workspace: s.ws?.top ?? null, folder: s.ws?.prefix ?? null, repository: info?.name || null,
      server: info ? info.remoteUrl || null : null, serverSetting: this.server(), remote, lore: this.version,
      lastFailure: this.failure
    }
  }

  async close(): Promise<void> { await this.cache.flush() }
}
