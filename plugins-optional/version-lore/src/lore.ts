/**
 * Running `lore`. Every call runs without a shell, with `--json` (one event per line: `{"tagName", "data"}`) and
 * `--non-interactive`, so a prompt can never hang the server. Global options go before the subcommand.
 *
 * Exit code 0 means the command did what it was asked, even when Lore reports a second failure afterwards (an offline
 * workspace answers every commit with a「No remote configured」it can ignore): the result is read from the events,
 * the failure from the exit code and the first `complete` event that carries an error.
 */
import { spawn } from 'node:child_process'

export interface LoreEvent { tagName: string; data: Record<string, unknown> }
export interface LoreResult { code: number; events: LoreEvent[]; stderr: string }

/** Lore's exit codes this plugin acts on. */
export const NOTHING_STAGED = 40
/** A commit refused because a merge still holds a conflict (`Unable to commit when <path> is still in conflict`). */
export const IN_CONFLICT = 43
/**
 * Data this computer does not have (`Address not found`). After a merge revision came from the server (`lore sync`),
 * commands run with `--offline` answer this until something online has fetched that revision's data.
 */
export const ADDRESS_NOT_FOUND = 80
export const UNKNOWN_PATH = 82
export const NO_REMOTE = 111

/** The command the plugin runs: `lore` on the PATH, as the manifest's `requires.tools` says. */
export function loreCommand(): string { return 'lore' }

/** Subcommands named by two words in a message (`file history`, `repository create`, `stage move`). */
const TWO_WORDS = new Set(['file', 'repository', 'stage'])

/** How a command is named in a message: its subcommand only, never its paths, message or identity. */
export function commandLabel(args: readonly string[]): string {
  const [first, second] = args
  if (!first) return 'lore'
  const two = TWO_WORDS.has(first) && second && !second.startsWith('-') && (first !== 'stage' || second === 'move')
  return `lore ${two ? `${first} ${second}` : first}`
}

export class LoreError extends Error {
  /** `args` are the subcommand and its arguments, without the global options. */
  constructor(readonly args: readonly string[], readonly code: number, readonly detail: string) {
    super(`${commandLabel(args)} 失败（${code}）：${detail}`)
    this.name = 'LoreError'
  }
}

/** The exit code a command that was stopped for taking too long is reported with. */
export const TIMED_OUT = -2

/** Parse Lore's JSON lines; anything that is not an event (a stray text line) is left out. */
export function parseEvents(out: string): LoreEvent[] {
  const events: LoreEvent[] = []
  for (const line of out.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    try {
      const e = JSON.parse(t) as { tagName?: unknown; data?: unknown }
      if (typeof e.tagName === 'string') events.push({ tagName: e.tagName, data: (e.data && typeof e.data === 'object' ? e.data : {}) as Record<string, unknown> })
    } catch { /* not an event */ }
  }
  return events
}

/** The first error Lore reported: a `complete` event with a non-zero status, or an error-level log line. */
export function firstError(events: LoreEvent[]): string | null {
  for (const e of events) {
    if (e.tagName !== 'complete') continue
    const status = Number(e.data.status ?? 0)
    if (status !== 0) {
      const err = e.data.error as { message?: unknown } | undefined
      return typeof err?.message === 'string' && err.message ? err.message : `status ${status}`
    }
  }
  for (const e of events) {
    if (e.tagName === 'log' && e.data.level === 'error' && typeof e.data.message === 'string') return e.data.message.split('\n')[0]!
  }
  return null
}

export interface RunOptions {
  /** Exit codes that are an answer, not a failure (e.g. 40, nothing staged). */
  accept?: readonly number[]
  /** Global options, put before `--json` (e.g. `--offline`, `--identity <who>`). */
  global?: readonly string[]
  /**
   * Stop the command after this many milliseconds and reject. Given to the commands that talk to a server, which can
   * wait on the network for as long as it does not answer; commands run with `--offline` only work on this computer.
   */
  timeoutMs?: number
}

/** Time limits for the commands that may talk to a server. */
export const TIMEOUT = {
  /** Asking the server where it stands, or for a path's history this computer does not have. */
  ask: 30_000,
  /** Creating a repository on a server. */
  create: 120_000,
  /** Writing one version's content out (fetched from the server when this computer does not have it). */
  read: 30 * 60_000,
  /**
   * Fetching the data of revisions that came from the server (`lore status --scan .`), and committing with the network
   * allowed when that was not enough.
   */
  fetch: 10 * 60_000,
  /** `lore sync` and `lore push`. */
  transfer: 60 * 60_000
} as const

/** Run `lore` in `cwd` and collect its events. Rejects with `LoreError` on an exit code that is not accepted. */
export function lore(cwd: string, args: string[], opts: RunOptions = {}): Promise<LoreResult> {
  const argv = [...(opts.global ?? []), '--json', '--non-interactive', ...args]
  return new Promise((resolve, reject) => {
    let child
    try { child = spawn(loreCommand(), argv, { cwd, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (e) { reject(e); return }
    const out: Buffer[] = []
    let err = ''
    let settled = false
    const done = (): boolean => {
      if (settled) return false
      settled = true
      if (timer) clearTimeout(timer)
      return true
    }
    // answered at once: waiting for the output to close could wait on whatever still holds it open
    const timer = opts.timeoutMs
      ? setTimeout(() => {
        if (!done()) return
        child.kill('SIGKILL')
        reject(new LoreError(args, TIMED_OUT, `${Math.round(opts.timeoutMs! / 1000)} 秒内没有完成，已经停下`))
      }, opts.timeoutMs)
      : null
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => { if (err.length < 16_384) err += d.toString() })
    child.on('error', e => { if (done()) reject(e) })
    child.on('close', code => {
      if (!done()) return
      const c = code ?? -1
      const events = parseEvents(Buffer.concat(out).toString('utf8'))
      if (c !== 0 && !(opts.accept ?? []).includes(c)) {
        const detail = firstError(events) ?? (err.trim().split('\n').slice(-1)[0] || '没有说明')
        reject(new LoreError(args, c, detail))
      } else resolve({ code: c, events, stderr: err })
    })
  })
}

/**
 * A library-relative path as a command argument: one starting with `-` gets `./` in front, so Lore never takes it for
 * an option. Lore answers with the path as it was before (`./-a.png` → `-a.png`).
 */
export function pathArg(p: string): string { return p.startsWith('-') ? `./${p}` : p }

/** The events of one kind. */
export function eventsOf(r: LoreResult, tag: string): Array<Record<string, unknown>> {
  return r.events.filter(e => e.tagName === tag).map(e => e.data)
}

/** `lore --version` → `0.15.0`; null when `lore` cannot be run. */
export function loreVersion(): Promise<string | null> {
  return new Promise(resolve => {
    let child
    try { child = spawn(loreCommand(), ['--version'], { env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) }
    catch { resolve(null); return }
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d.toString() })
    child.on('error', () => resolve(null))
    child.on('close', code => {
      const m = /(\d+\.\d+\.\d+)/.exec(out)
      resolve(code === 0 && m ? m[1]! : null)
    })
  })
}

/** Whether version `a` is older than `b` (both `x.y.z`). */
export function olderThan(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0)
  }
  return false
}
