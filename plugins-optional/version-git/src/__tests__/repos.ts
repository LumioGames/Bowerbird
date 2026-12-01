/**
 * Temporary Git repositories for the tests, built with the real `git`. The user's own Git configuration is kept
 * out (signing, line-ending conversion, default branch…), so the tests see the same repository everywhere.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Logger } from '@bowerbird/plugin-sdk'
import { GitVersionStore, type StoreOptions } from '../store.js'

const roots: string[] = []
const stores: GitVersionStore[] = []

export function tmp(prefix: string): string {
  // realpath: on macOS the temp folder is a symlink, and git answers with the real path
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `bb-vgit-${prefix}-`)))
  roots.push(d)
  return d
}

/** Close the stores first: a fingerprint cache written later would create its folder again. */
export async function cleanup(): Promise<void> {
  for (const s of stores.splice(0)) { try { await s.close() } catch { /* ignore */ } }
  for (const d of roots.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } }
}

/** Point git at an empty global configuration for this test file; returns the undo. */
export function isolateGitConfig(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-vgit-config-'))
  const file = path.join(dir, 'gitconfig')
  fs.writeFileSync(file, '[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n')
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'] as const
  const before = keys.map(k => process.env[k])
  process.env.GIT_CONFIG_GLOBAL = file
  process.env.GIT_CONFIG_SYSTEM = os.devNull
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  return () => {
    keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i] })
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Run git as the person who owns the repository (not as the plugin). */
export function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid', ...args], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  }).toString('utf8').trim()
}

export function hasGitLfs(): boolean {
  try { execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' }); return true } catch { return false }
}

export const sha = (data: string | Uint8Array): string => 'sha256:' + createHash('sha256').update(data).digest('hex')

export function write(root: string, rel: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), data)
}

export function commitAll(repo: string, message: string): string {
  g(repo, 'add', '-A')
  g(repo, 'commit', '--quiet', '-m', message)
  return g(repo, 'rev-parse', 'HEAD')
}

/**
 * Commit `rel` the way Git LFS does, without needing git-lfs: the commit holds the pointer text, the content goes
 * to the working tree and (unless `keepObject` is false) to the repository's local LFS store.
 */
export function commitLfs(repo: string, rel: string, content: Uint8Array, message: string, opts: { keepObject?: boolean } = {}): string {
  const oid = createHash('sha256').update(content).digest('hex')
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.byteLength}\n`
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: pointer }).toString().trim()
  g(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`)
  g(repo, 'commit', '--quiet', '-m', message)
  write(repo, rel, content)
  if (opts.keepObject !== false) {
    const dir = path.join(repo, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, oid), content)
  }
  return g(repo, 'rev-parse', 'HEAD')
}

/** Every file under `dir` with the hash of its content: two equal snapshots mean nothing was written. */
export function snapshot(dir: string): string {
  const lines: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      else if (e.isFile()) lines.push(`${path.relative(dir, abs)} ${sha(fs.readFileSync(abs))}`)
    }
  }
  walk(dir)
  return lines.join('\n')
}

export interface TestStore {
  store: GitVersionStore
  settings: Record<string, unknown>
  logs: Array<{ level: string; msg: string }>
  dataDir: string
}

export function makeStore(root: string, settings: Record<string, unknown> = {}, extra: Partial<StoreOptions> = {}): TestStore {
  const logs: TestStore['logs'] = []
  const log: Logger = {
    debug: msg => logs.push({ level: 'debug', msg }), info: msg => logs.push({ level: 'info', msg }),
    warn: msg => logs.push({ level: 'warn', msg }), error: msg => logs.push({ level: 'error', msg })
  }
  const dataDir = extra.dataDir ?? tmp('data')
  const store = new GitVersionStore({ root, dataDir, settings: { get: <T>(k: string) => settings[k] as T | undefined }, log, cacheMs: 0, ...extra })
  stores.push(store)
  return { store, settings, logs, dataDir }
}

export async function text(stream: ReadableStream): Promise<string> {
  return Buffer.from(await new Response(stream as unknown as BodyInit).arrayBuffer()).toString('utf8')
}

export async function bytes(stream: ReadableStream): Promise<Buffer> {
  return Buffer.from(await new Response(stream as unknown as BodyInit).arrayBuffer())
}
