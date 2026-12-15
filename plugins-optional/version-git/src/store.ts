/**
 * The version store (versioning.md「Git LFS 插件」, ADR-096). Two ways of working, chosen by the library setting `mode`:
 *
 * - `readonly` (default): the library sits in a repository someone else looks after, often as a folder of a larger
 *   one. The plugin never commits, pushes, stages or edits `.gitattributes`; it only finds old content in the
 *   commits that are already there. A version record whose fingerprint is in the path's history can be previewed,
 *   compared and restored; the others stay「未保存内容」.
 * - `managed`: the library folder is the repository root and the user chose this. The plugin creates the
 *   repository when there is none, hands binary files to Git LFS, and commits what the kernel reports. It never
 *   pushes by itself: `sync()` runs only when asked.
 *
 * Neither way rewrites history: no amend, rebase, reset, force push or branch switch.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type {
  ChangeSet, CommitMeta, LibraryInfoLite, Logger, SettingsReader, SyncResult, VersionPoint, VersionPointId, VersionStore, VersionStoreStatus
} from '@bowerbird/plugin-sdk'
import { git, gitStream, gitText, gitWorks } from './git.js'
import { blobStream, describeBlob, FingerprintCache, headOf, pathHistory, type HistoryEntry } from './history.js'
import { isRepoRoot, lfsObjectPath, locateRepo, type LfsPointer, type Repo } from './repo.js'

export const STORE_ID = 'git'
export type Mode = 'readonly' | 'managed'
export type StateCode = 'readonly' | 'managed' | 'no-repository' | 'inside-larger-repository' | 'needs-git-lfs'

export interface State {
  code: StateCode
  /** How the store works right now (a refused `managed` works as `readonly`). */
  mode: Mode
  repo: Repo | null
  ready: boolean
  message: string
}

export interface StoreOptions {
  /** Absolute library root. */
  root: string
  /** The plugin's data folder for this library (fingerprint cache). */
  dataDir: string
  settings: Pick<SettingsReader, 'get'>
  log: Logger
  /** How long the answer to「where is HEAD」is reused, in milliseconds (default 1000; the mode twice as long). */
  cacheMs?: number
}

export const ATTRIBUTES_BEGIN = '# >>> bowerbird.version-git'
export const ATTRIBUTES_END = '# <<< bowerbird.version-git'
/** Text kept as ordinary Git files; everything else goes to Git LFS. Bytes are never converted (`-text`). */
export const TEXT_PATTERNS = [
  '*.bmeta', '.gitattributes', '.gitignore', '.bbignore',
  '*.md', '*.markdown', '*.txt', '*.json', '*.jsonl', '*.csv', '*.tsv', '*.yaml', '*.yml', '*.xml', '*.html', '*.htm', '*.css', '*.toml', '*.ini',
  '*.gltf', '*.svg', '*.glsl', '*.vert', '*.frag', '*.hlsl', '*.wgsl', '*.cfg'
]

export function attributesBlock(): string {
  return [
    ATTRIBUTES_BEGIN,
    '# 由 Bowerbird 的 Git LFS 版本插件写入（托管仓库）。这一段之外的内容插件不动。',
    '* filter=lfs diff=lfs merge=lfs -text',
    ...TEXT_PATTERNS.map(p => `${p} !filter !diff !merge -text`),
    '.bowerbird/versions/** !filter !diff !merge -text',
    ATTRIBUTES_END,
    ''
  ].join('\n')
}

/**
 * What a managed repository always leaves out: Bowerbird's built-in ignore rules (library-format.md「忽略规则」),
 * which hold everywhere, inside `.bowerbird/` and inside bundles too; the library's own data and the files that
 * describe the repository excepted. `.bbignore` is not here: see `snapshotExcludes`.
 */
export function excludeBlock(): string {
  return [
    ATTRIBUTES_BEGIN,
    '# 由 Bowerbird 的 Git LFS 版本插件写入（托管仓库）：资产库不收的文件，仓库也不收。这一段之外的内容插件不动。',
    '.*', 'Thumbs.db', 'desktop.ini', '~$*', '*.tmp', '*.part', '*.crdownload',
    '!.bowerbird/', '!.gitattributes', '!.gitignore', '!.bbignore', '.bowerbird/versions/',
    ATTRIBUTES_END,
    ''
  ].join('\n')
}

/**
 * The library's `.bbignore`, for the whole-library commit only (`git add -A` when the repository is set up and on
 * every open). The kernel applies it to assets, not to `.bowerbird/` and not inside bundles; the commits of what the
 * kernel reports do not use it, so a bundle's files are all committed once the bundle changes.
 */
export function snapshotExcludes(bbignore: string): string {
  return [...bbignore.split(/\r?\n/), '!.bowerbird/', '!.bowerbird/**', '.bowerbird/versions/', ''].join('\n')
}

const POINT = /^([0-9a-f]{40,64}):([0-9a-f]{40,64})$/
const SYSTEM_AUTHOR = 'Bowerbird <bowerbird@bowerbird.invalid>'

/** A library-relative path that is safe to hand to git: inside the library, not `.git` itself. */
export function safeRelative(p: string): boolean {
  if (!p || p.includes('\0') || path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return false
  const parts = p.split(/[\\/]+/)
  return !parts.some(s => s === '..' || s === '.git') && !parts.every(s => s === '' || s === '.')
}

function authorOf(actor: string): string {
  const name = actor.replace(/[<>\r\n]/g, ' ').trim() || 'bowerbird'
  const local = name.replace(/[^A-Za-z0-9._-]+/g, '.').replace(/^\.+|\.+$/g, '') || 'bowerbird'
  return `${name} <${local}@bowerbird.invalid>`
}

function toWeb(stream: NodeJS.ReadableStream): ReadableStream {
  return Readable.toWeb(stream as Readable) as unknown as ReadableStream
}

export class GitVersionStore implements VersionStore {
  readonly id = STORE_ID
  private readonly root: string
  private readonly cache: FingerprintCache
  private readonly memo = new Map<string, { head: string; entries: Promise<HistoryEntry[]> }>()
  private stateMemo: { at: number; wanted: Mode; value: Promise<State> } | null = null
  private headMemo: { at: number; top: string; value: Promise<string | null> } | null = null
  /** Writes of the managed way run one at a time, in the order they were asked for. */
  private queue: Promise<unknown> = Promise.resolve()
  /** The repository the managed setup has been done for in this process. */
  private prepared: string | null = null
  private hasLfs = false
  private warned = new Set<string>()
  /** How the managed repository spells names (`core.precomposeunicode`, `core.ignorecase`); read when it is prepared. */
  private spelling = { precompose: false, ignoreCase: false }

  private readonly cacheMs: number

  constructor(private readonly o: StoreOptions) {
    this.root = path.resolve(o.root)
    this.cacheMs = o.cacheMs ?? 1000
    this.cache = new FingerprintCache(path.join(o.dataDir, 'fingerprints.json'))
  }

  /* ───────────── which way ───────────── */

  wantedMode(): Mode { return this.o.settings.get<string>('mode') === 'managed' ? 'managed' : 'readonly' }
  private fetchLfs(): boolean { return this.o.settings.get<boolean>('fetchLfs') === true }

  /** Looked up again after a moment, so a repository created or a setting changed outside is noticed. */
  state(fresh = false): Promise<State> {
    const wanted = this.wantedMode()
    const m = this.stateMemo
    if (!fresh && m && m.wanted === wanted && Date.now() - m.at < this.cacheMs * 2) return m.value
    const value = this.resolveState(wanted)
    this.stateMemo = { at: Date.now(), wanted, value }
    value.catch(() => { if (this.stateMemo?.value === value) this.stateMemo = null })
    return value
  }

  private async resolveState(wanted: Mode): Promise<State> {
    const repo = await locateRepo(this.root)
    if (wanted === 'readonly') {
      if (!repo) {
        return {
          code: 'no-repository', mode: 'readonly', repo: null, ready: false,
          message: '资产库文件夹不在 Git 仓库里，没有可读的历史。要让插件建一个仓库并自动提交，把方式改成「托管仓库」。'
        }
      }
      return {
        code: 'readonly', mode: 'readonly', repo, ready: true,
        message: `只读：从 ${repo.top} 已有的提交里读旧内容，不提交、不推送。`
      }
    }
    if (repo && !isRepoRoot(repo)) {
      return {
        code: 'inside-larger-repository', mode: 'readonly', repo, ready: true,
        message: `资产库在更大的 Git 仓库（${repo.top}）里面，托管方式只用于资产库文件夹自己就是仓库的情况。现在按只读方式工作：不提交、不推送。`
      }
    }
    if (!this.hasLfs) this.hasLfs = await gitWorks(this.root, ['lfs', 'version'])
    if (!this.hasLfs) {
      return {
        code: 'needs-git-lfs', mode: 'readonly', repo, ready: false,
        message: '托管仓库需要 git-lfs，这台电脑上没找到。装好之前不会提交任何东西。'
      }
    }
    return { code: 'managed', mode: 'managed', repo, ready: true, message: '托管仓库：每次改动提交一次，不自动推送。' }
  }

  private warnOnce(key: string, msg: string, data?: Record<string, unknown>): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.o.log.warn(msg, data)
  }

  /**
   * `init`, `commit` and `sync` take their place here the moment they are called, before anything is awaited: they
   * run one at a time, in the order they were asked for. Looking at the repository first and queueing afterwards
   * would let a later call overtake an earlier one whose look took longer.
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
      if (s.code !== 'readonly' && s.code !== 'managed') this.warnOnce(s.code, s.message)
      if (s.mode === 'managed') await this.prepare()
    })
  }

  async status(): Promise<VersionStoreStatus> {
    const s = await this.state()
    if (s.mode !== 'managed' || !s.repo) return { ready: s.ready, dirty: false, message: s.message }
    const out = await git(this.root, ['status', '--porcelain', '-z'])
    return { ready: true, dirty: out.stdout.length > 0, message: s.message }
  }

  /** Batches are committed in the order they were reported: the earlier report of a path is the one that records it. */
  commit(changes: ChangeSet, meta: CommitMeta): Promise<VersionPoint | null> {
    return this.enqueue(async () => {
      const s = await this.state()
      if (s.mode !== 'managed') return null
      await this.prepare()
      const exist: string[] = []
      const gone: string[] = []
      const listing = new Map<string, Set<string> | null>()
      for (const p of new Set([...changes.paths, '.bowerbird'])) {
        if (!safeRelative(p)) continue
        if (this.existsExact(p, listing)) exist.push(this.gitName(p)); else gone.push(this.gitName(p))
      }
      // a rename the disk does not tell apart (`Boat.md` → `boat.md`): the old spelling leaves the index first
      for (const other of await this.otherSpellings(exist.filter(p => p !== '.bowerbird'))) if (!gone.includes(other)) gone.push(other)
      await this.stage(exist, gone)
      const point = await this.commitStaged(meta.message, authorOf(meta.actor), meta)
      if (!point && exist.length) await this.warnUncommitted(exist)
      return point
    })
  }

  async history(p: string, opts: { limit?: number } = {}): Promise<VersionPoint[]> {
    const s = await this.state()
    if (!s.repo) return []
    const entries = await this.entries(s.repo, p)
    return (opts.limit ? entries.slice(0, opts.limit) : entries)
      .map(e => ({ id: `${e.commit}:${e.blob}`, at: e.at, actor: e.actor, message: e.message, hash: e.hash }))
  }

  async has(p: string, hash: string): Promise<boolean> {
    const s = await this.state()
    if (!s.repo) return false
    for (const e of await this.entries(s.repo, p)) if (e.hash === hash && this.readable(s.repo, e.lfs)) return true
    return false
  }

  async read(p: string, point: VersionPointId): Promise<ReadableStream> {
    const m = POINT.exec(point)
    if (!m) throw new Error('不认识的版本点')
    const s = await this.state()
    if (!s.repo) throw new Error(s.message)
    const repo = s.repo
    const [, commit, blob] = m as unknown as [string, string, string]
    const entries = await this.entries(repo, p)
    let entry = entries.find(e => e.commit === commit && e.blob === blob)
    // the same content may sit in the history twice, once as an LFS pointer and once as an ordinary file (a repository
    // that moved to LFS later): when this point's LFS object is not on this machine, read the copy that is
    if (entry?.lfs && !this.readable(repo, entry.lfs)) entry = entries.find(e => e.hash === entry!.hash && this.readable(repo, e.lfs)) ?? entry
    let at: { lfs: LfsPointer | null; path: string; blob: string } | null = entry ? { lfs: entry.lfs, path: entry.path, blob: entry.blob } : null
    if (!at && safeRelative(p)) {
      const d = await describeBlob(repo, blob, repo.prefix + p, this.cache)
      if (d) at = { lfs: d.lfs, path: repo.prefix + p, blob }
    }
    if (!at) throw new Error('仓库里没有这个版本点的内容')
    if (!at.lfs) return toWeb(blobStream(repo, at.blob, at.path))
    const file = lfsObjectPath(repo, at.lfs.oid)
    if (fs.existsSync(file)) return toWeb(fs.createReadStream(file))
    if (!this.fetchLfs()) {
      throw new Error('这一版的内容是 Git LFS 对象，这台电脑上还没有。在仓库里运行 git lfs fetch --all 取回，或在插件设置里打开「取回本机没有的 LFS 对象」。')
    }
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${at.lfs.oid}\nsize ${at.lfs.size}\n`
    return toWeb(gitStream(repo.top, ['lfs', 'smudge', '--', at.path], { input: pointer }))
  }

  /** Only in the managed way, and only when asked: fast-forward from the remote or push to it; never merges. */
  sync(): Promise<SyncResult> {
    return this.enqueue(async () => {
      const s = await this.state(true)
      if (s.mode !== 'managed') throw new Error(`只有托管仓库才同步。${s.message}`)
      const repo = await this.prepare()
      const remotes = (await gitText(this.root, ['remote'])).split('\n').filter(Boolean)
      if (!remotes.length) throw new Error('还没有配置远端仓库。在资产库文件夹里运行 git remote add origin <地址> 之后再同步。')
      const branch = await gitText(this.root, ['symbolic-ref', '--short', '-q', 'HEAD'], { accept: [1] })
      if (!branch) throw new Error('仓库现在不在任何分支上，没有同步。')
      const configured = await gitText(this.root, ['config', '--get', `branch.${branch}.remote`], { accept: [1] })
      const remote = remotes.includes(configured) ? configured : remotes.includes('origin') ? 'origin' : remotes[0]!
      await git(this.root, ['fetch', '--quiet', remote])
      const remoteRef = `refs/remotes/${remote}/${branch}`
      const onRemote = (await git(this.root, ['rev-parse', '--verify', '--quiet', remoteRef], { accept: [1] })).code === 0
      const head = await headOf(repo)
      let ahead = 0
      let behind = 0
      if (head && onRemote) {
        const [a, b] = (await gitText(this.root, ['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`])).split(/\s+/).map(Number)
        ahead = a ?? 0; behind = b ?? 0
      } else if (head) ahead = Number(await gitText(this.root, ['rev-list', '--count', 'HEAD']))
      else if (onRemote) behind = Number(await gitText(this.root, ['rev-list', '--count', remoteRef]))
      if (ahead && behind) {
        return { pushed: 0, pulled: 0, conflicts: [`这台电脑有 ${ahead} 个、远端有 ${behind} 个对方没有的提交，没有自动合并。`] }
      }
      if (behind) {
        await git(this.root, ['merge', '--ff-only', '--quiet', remoteRef])
        this.headMemo = null
        return { pushed: 0, pulled: behind, conflicts: [] }
      }
      if (ahead) {
        await git(this.root, ['lfs', 'push', remote, branch])
        await git(this.root, ['push', '--quiet', ...(onRemote ? [] : ['--set-upstream']), remote, `refs/heads/${branch}:refs/heads/${branch}`])
      }
      return { pushed: ahead, pulled: 0, conflicts: [] }
    })
  }

  /* ───────────── reading ───────────── */

  private readable(repo: Repo, lfs: LfsPointer | null): boolean {
    return !lfs || fs.existsSync(lfsObjectPath(repo, lfs.oid)) || this.fetchLfs()
  }

  private head(repo: Repo): Promise<string | null> {
    const m = this.headMemo
    if (m && m.top === repo.top && Date.now() - m.at < this.cacheMs) return m.value
    const value = headOf(repo)
    this.headMemo = { at: Date.now(), top: repo.top, value }
    return value
  }

  /** History of a library-relative path at the current HEAD; kept until HEAD moves. Bundles (folders) have none. */
  private async entries(repo: Repo, p: string): Promise<HistoryEntry[]> {
    if (!safeRelative(p)) return []
    try { if ((await fsp.stat(path.join(this.root, p))).isDirectory()) return [] } catch { /* gone from disk: its history is still there */ }
    const head = await this.head(repo)
    if (!head) return []
    const repoPath = repo.prefix + p.replace(/\\/g, '/')
    const hit = this.memo.get(repoPath)
    if (hit && hit.head === head) return hit.entries
    const entries = pathHistory(repo, repoPath, this.cache)
    this.memo.delete(repoPath)
    this.memo.set(repoPath, { head, entries })
    entries.catch(() => { if (this.memo.get(repoPath)?.entries === entries) this.memo.delete(repoPath) })
    if (this.memo.size > 2000) this.memo.delete(this.memo.keys().next().value as string)
    return entries
  }

  /* ───────────── the managed way ───────────── */

  /** Create the repository if there is none, set Git LFS up for it, and commit what is not committed yet. Once per process. */
  private async prepare(): Promise<Repo> {
    let repo = await locateRepo(this.root)
    if (repo && !isRepoRoot(repo)) throw new Error('资产库在更大的 Git 仓库里面，不按托管方式工作')
    if (repo && this.prepared === repo.top) return repo
    if (!repo) {
      await git(this.root, ['init', '--quiet'])
      repo = await locateRepo(this.root)
      if (!repo) throw new Error('没能在资产库文件夹里建立 Git 仓库')
      this.o.log.info('created a git repository for the library', { root: this.root })
    }
    // hooks and the LFS filter for this repository only; a repository that already has its own hooks keeps them
    try { await git(this.root, ['lfs', 'install', '--local']) }
    catch (e) {
      await git(this.root, ['lfs', 'install', '--local', '--skip-repo'])
      this.warnOnce('hooks', '仓库里已有自己的 Git 钩子，没有装 git-lfs 的钩子；手动 git push 之前要先 git lfs push', { error: String(e) })
    }
    await this.ensureAttributes()
    await this.ensureExcludes(repo)
    const bool = async (key: string) => (await gitText(this.root, ['config', '--bool', '--get', key], { accept: [1] })) === 'true'
    this.spelling = { precompose: await bool('core.precomposeunicode'), ignoreCase: await bool('core.ignorecase') }
    this.prepared = repo.top
    this.stateMemo = null
    const first = !(await headOf(repo))
    // the library's .bbignore holds for this whole-library commit only (see snapshotExcludes)
    let bbignore = ''
    try { bbignore = await fsp.readFile(path.join(this.root, '.bbignore'), 'utf8') } catch { /* none */ }
    let excludes: string[] = []
    if (bbignore.trim()) {
      const file = path.join(this.o.dataDir, 'snapshot-excludes')
      await fsp.mkdir(this.o.dataDir, { recursive: true })
      await fsp.writeFile(file, snapshotExcludes(bbignore))
      excludes = ['-c', `core.excludesFile=${file}`]
    }
    await git(this.root, [...excludes, 'add', '-A', '--', '.'])
    await this.commitStaged(first ? 'Bowerbird：开始保存版本' : 'Bowerbird：收进资产库里还没提交的改动', SYSTEM_AUTHOR)
    return repo
  }

  /** The name as Git keeps it: with `core.precomposeunicode` (macOS) composed, whatever form the disk returned. */
  private gitName(p: string): string { return this.spelling.precompose ? p.normalize('NFC') : p }

  /**
   * Whether this exact name is on disk. On a disk that ignores case `Boat.md` still "exists" after a rename to
   * `boat.md`, and Git would keep the old spelling. Directory listings are read once per commit.
   */
  private existsExact(rel: string, listing: Map<string, Set<string> | null>): boolean {
    const norm = (s: string) => (this.spelling.precompose ? s.normalize('NFC') : s)
    let dir = this.root
    for (const part of rel.split(/[\\/]+/).filter(s => s && s !== '.')) {
      let names = listing.get(dir)
      if (names === undefined) {
        try { names = new Set(fs.readdirSync(dir).map(norm)) } catch { names = null }
        listing.set(dir, names)
      }
      if (!names?.has(norm(part))) return false
      dir = path.join(dir, part)
    }
    return true
  }

  /** Index entries that name the same files as these paths, spelled differently only by case (`core.ignorecase`). */
  private async otherSpellings(paths: string[]): Promise<string[]> {
    if (!this.spelling.ignoreCase || !paths.length) return []
    const byLower = new Map(paths.map(p => [p.toLowerCase(), p]))
    const found = new Set<string>()
    for (let i = 0; i < paths.length; i += 500) {
      const specs = paths.slice(i, i + 500).map(p => `:(icase,literal)${p}`)
      const out = (await git(this.root, ['ls-files', '-z', '--', ...specs])).stdout.toString('utf8')
      for (const name of out.split('\0')) {
        if (!name) continue
        const parts = name.split('/')
        for (let n = 1; n <= parts.length; n++) {
          const exact = byLower.get(parts.slice(0, n).join('/').toLowerCase())
          if (exact === undefined) continue
          if (name !== exact && !name.startsWith(`${exact}/`)) found.add(name)
          break
        }
      }
    }
    return [...found]
  }

  /** Nothing was staged although the kernel reported changes: say which files Git still sees as changed, if any. */
  private async warnUncommitted(paths: string[]): Promise<void> {
    const left: string[] = []
    for (let i = 0; i < paths.length; i += 500) {
      const r = await git(this.root, ['--literal-pathspecs', 'ls-files', '-z', '-m', '-o', '--exclude-standard', '--', ...paths.slice(i, i + 500)])
      left.push(...r.stdout.toString('utf8').split('\0').filter(Boolean))
    }
    if (left.length) this.o.log.warn('内核报告的改动没有被 Git 收进提交，这些文件的这一版没有保存', { paths: left.slice(0, 20), count: left.length })
  }

  /**
   * Files Bowerbird keeps out of the library stay out of the managed repository too (library-format.md「忽略规则」):
   * a marked block in the repository's own `info/exclude`, never committed; put back if it was changed.
   */
  private async ensureExcludes(repo: Repo): Promise<void> {
    const file = path.join(repo.commonDir, 'info', 'exclude')
    let text = ''
    try { text = await fsp.readFile(file, 'utf8') } catch { /* none yet */ }
    const block = excludeBlock()
    // everything outside the marked block is kept as it is
    let kept = text
    const start = text.indexOf(ATTRIBUTES_BEGIN)
    if (start >= 0) {
      const end = text.indexOf(ATTRIBUTES_END, start)
      const nl = end < 0 ? -1 : text.indexOf('\n', end)
      kept = text.slice(0, start) + (nl < 0 ? '' : text.slice(nl + 1))
    }
    const next = (kept && !kept.endsWith('\n') ? `${kept}\n` : kept) + block
    if (next === text) return
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, next)
  }

  private async ensureAttributes(): Promise<void> {
    const file = path.join(this.root, '.gitattributes')
    let text = ''
    try { text = await fsp.readFile(file, 'utf8') } catch { /* none yet */ }
    if (text.includes(ATTRIBUTES_BEGIN)) return
    await fsp.writeFile(file, (text && !text.endsWith('\n') ? `${text}\n` : text) + attributesBlock())
  }

  /** Gone paths leave the index before the others are added: a case-only rename is a removal and an addition. */
  private async stage(exist: string[], gone: string[]): Promise<void> {
    const z = (list: string[]) => list.join('\0') + '\0'
    if (gone.length) {
      await git(this.root, ['--literal-pathspecs', 'rm', '-r', '--quiet', '--cached', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: z(gone) })
    }
    if (exist.length) {
      // exit code 1: some of the paths are ignored by the repository's own .gitignore; the others are staged
      const r = await git(this.root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: z(exist), accept: [1] })
      if (r.code === 1) this.warnOnce('ignored', '有些改动的文件被仓库自己的 .gitignore 忽略，没有提交', { detail: r.stderr.trim().split('\n')[0] })
    }
  }

  /** Commit what is staged; null when nothing is. Hooks and signing are skipped: nobody is there to answer them. */
  private async commitStaged(message: string, author: string, meta?: CommitMeta): Promise<VersionPoint | null> {
    const staged = await git(this.root, ['diff', '--cached', '--quiet'], { accept: [1] })
    if (staged.code === 0) return null
    const named = (await git(this.root, ['config', '--get', 'user.email'], { accept: [1] })).code === 0
    const identity = named ? [] : ['-c', 'user.name=Bowerbird', '-c', 'user.email=bowerbird@bowerbird.invalid']
    await git(this.root, [
      ...identity, 'commit', '--quiet', '--no-verify', '--no-gpg-sign', `--author=${author}`,
      ...(meta?.at ? [`--date=${meta.at}`] : []), '-F', '-'
    ], { input: `${message}\n` })
    this.headMemo = null
    const head = await gitText(this.root, ['rev-parse', 'HEAD'])
    return { id: head, at: meta?.at ?? new Date().toISOString(), actor: meta?.actor ?? 'system:scanner', message }
  }

  /** What `GET /plugins/bowerbird.version-git/status` answers. */
  async describe(): Promise<Record<string, unknown>> {
    const s = await this.state(true)
    const st = await this.status()
    return {
      mode: s.mode, wanted: this.wantedMode(), state: s.code, ready: st.ready, dirty: st.dirty, message: s.message,
      repository: s.repo?.top ?? null, folder: s.repo?.prefix ?? null, fetchLfs: this.fetchLfs()
    }
  }

  async close(): Promise<void> { await this.cache.flush() }
}
