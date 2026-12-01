/**
 * Running `git`: one buffered runner for short answers and one streaming reader for file content.
 * Every call runs without a shell, never prompts (a credential prompt would hang the server), and never takes the
 * optional locks, so the commands that only read leave the repository's files alone.
 */
import { spawn } from 'node:child_process'
import { PassThrough, Readable } from 'node:stream'

export interface GitResult { code: number; stdout: Buffer; stderr: string }

export class GitError extends Error {
  constructor(readonly args: readonly string[], readonly code: number, readonly stderr: string) {
    super(`git ${args.slice(0, 3).join(' ')} failed (${code}): ${stderr.trim().split('\n').slice(-1)[0] ?? ''}`)
    this.name = 'GitError'
  }
}

/** Environment variables that would point git at another repository than the one in `cwd`. */
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE']

export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of REDIRECTS) delete env[k]
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C', ...extra }
}

export interface RunOptions {
  input?: Uint8Array | string
  env?: Record<string, string>
  /** Exit codes that are an answer, not a failure (e.g. 1 from `rev-parse --verify --quiet`). */
  accept?: readonly number[]
}

/** Run git and collect its output. Rejects with `GitError` on an exit code that is not accepted; ENOENT when git is missing. */
export function git(cwd: string, args: string[], opts: RunOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    let child
    try { child = spawn('git', args, { cwd, env: gitEnv(opts.env), windowsHide: true }) }
    catch (e) { reject(e); return }
    const out: Buffer[] = []
    let err = ''
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => { if (err.length < 16_384) err += d.toString() })
    child.on('error', reject)
    child.on('close', code => {
      const c = code ?? -1
      if (c !== 0 && !(opts.accept ?? []).includes(c)) reject(new GitError(args, c, err))
      else resolve({ code: c, stdout: Buffer.concat(out), stderr: err })
    })
    child.stdin.on('error', () => { /* git exited before reading its input */ })
    child.stdin.end(opts.input ?? '')
  })
}

/** Trimmed text of a git answer. */
export async function gitText(cwd: string, args: string[], opts: RunOptions = {}): Promise<string> {
  return (await git(cwd, args, opts)).stdout.toString('utf8').trim()
}

/**
 * Stream git's standard output. The stream ends only when git exited with 0: a failure errors the stream, so a
 * reader never takes a cut-off file for the whole one.
 */
export function gitStream(cwd: string, args: string[], opts: Pick<RunOptions, 'input' | 'env'> = {}): Readable {
  const pass = new PassThrough()
  let child
  try { child = spawn('git', args, { cwd, env: gitEnv(opts.env), windowsHide: true }) }
  catch (e) { pass.destroy(e as Error); return pass }
  let err = ''
  child.stderr.on('data', (d: Buffer) => { if (err.length < 16_384) err += d.toString() })
  child.on('error', e => pass.destroy(e))
  child.stdout.on('error', e => pass.destroy(e))
  child.stdout.pipe(pass, { end: false })
  child.on('close', code => {
    if (code === 0) pass.end()
    else pass.destroy(new GitError(args, code ?? -1, err))
  })
  pass.on('close', () => { if (child.exitCode === null) child.kill() })
  child.stdin.on('error', () => { /* git exited before reading its input */ })
  child.stdin.end(opts.input ?? '')
  return pass
}

/** Whether `git <args>` runs and exits with 0 (used to see if git-lfs is installed). */
export async function gitWorks(cwd: string, args: string[]): Promise<boolean> {
  try { await git(cwd, args); return true } catch { return false }
}
