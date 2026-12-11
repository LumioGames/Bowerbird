/**
 * Temporary Lore workspaces for the tests, built with the real `lore` (and `loreserver` for the server tests). Lore's
 * per-user state (logs, shared stores) is kept in a temporary home for each test file, so the tests leave the user's
 * own Lore alone. Without `lore` on the PATH the tests that need it are skipped.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Logger } from '@bowerbird/plugin-sdk'
import { LoreVersionStore, type StoreOptions } from '../store.js'

const roots: string[] = []
const stores: LoreVersionStore[] = []

export function tmp(prefix: string): string {
  // realpath: on macOS the temp folder is a symlink, and Lore answers with the real path
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `bb-vlore-${prefix}-`)))
  roots.push(d)
  return d
}

/** Close the stores first: a fingerprint cache written later would create its folder again. */
export async function cleanup(): Promise<void> {
  for (const s of stores.splice(0)) { try { await s.close() } catch { /* ignore */ } }
  for (const d of roots.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } }
}

function works(cmd: string, args: string[]): boolean {
  try { execFileSync(cmd, args, { stdio: 'ignore' }); return true } catch { return false }
}

export function hasLore(): boolean { return works('lore', ['--version']) }
export function hasLoreServer(): boolean { return hasLore() && works('loreserver', ['--version']) }

/** Point Lore's per-user state at an empty home for this test file; returns the undo. */
export function isolateLoreHome(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-vlore-home-'))
  const keys = ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME'] as const
  const before = keys.map(k => process.env[k])
  process.env.HOME = dir
  for (const k of keys.slice(1)) delete process.env[k]
  return () => {
    keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i] })
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Run lore as the person who owns the workspace (not as the plugin); text output. */
export function L(cwd: string, ...args: string[]): string {
  return execFileSync('lore', ['--non-interactive', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim()
}

/** Run lore with --json and return the events. */
export function LJ(cwd: string, ...args: string[]): Array<{ tagName: string; data: Record<string, unknown> }> {
  const out = execFileSync('lore', ['--json', '--non-interactive', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8')
  return out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l) as { tagName: string; data: Record<string, unknown> })
}

/** Create an offline workspace in `dir` and commit everything in it, as its owner would. */
export function ownerWorkspace(dir: string, who = 'user:owner'): void {
  L(dir, '--offline', 'repository', 'create', '--identity', who, 'owner-ws')
  ownerCommit(dir, 'the owner commits everything')
}

/** Stage everything under `dir` and commit it, as the owner. */
export function ownerCommit(dir: string, message: string): void {
  L(dir, 'stage', '--scan', '.')
  L(dir, 'commit', message)
}

/** The paths a revision holds, as `lore file info` sees them: whether `rel` is in the workspace's latest revision. */
export function tracked(dir: string, rel: string): boolean {
  return LJ(dir, '--offline', 'file', 'info', rel).some(e => e.tagName === 'fileInfo' && e.data.flagAdded !== true)
}

/** The revisions of the workspace, newest first: their messages. */
export function messages(dir: string): string[] {
  return L(dir, '-P', 'history', '--oneline', '1000').split('\n').filter(Boolean).map(l => l.replace(/^\d+\s+/, ''))
}

/** Who created each revision that touched `rel`, newest first. */
export function creators(dir: string, rel: string): string[] {
  return LJ(dir, '--offline', 'file', 'history', rel, '1000')
    .filter(e => e.tagName === 'metadata' && e.data.key === 'created-by')
    .map(e => String((e.data.value as { data?: unknown }).data))
}

export const sha = (data: string | Uint8Array): string => 'sha256:' + createHash('sha256').update(data).digest('hex')

export function write(root: string, rel: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), data)
}

export interface TestStore {
  store: LoreVersionStore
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
  const store = new LoreVersionStore({ root, dataDir, settings: { get: <T>(k: string) => settings[k] as T | undefined }, log, cacheMs: 0, ...extra })
  stores.push(store)
  return { store, settings, logs, dataDir }
}

export async function text(stream: ReadableStream): Promise<string> {
  return Buffer.from(await new Response(stream as unknown as BodyInit).arrayBuffer()).toString('utf8')
}

/* ───────────── a throwaway loreserver ───────────── */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port
      s.close(() => resolve(port))
    })
  })
}

export interface TestServer { url: string; stop(): Promise<void> }

/** A single-node loreserver on free ports, its store in a temporary folder; no authentication. */
export async function startServer(): Promise<TestServer> {
  const [port, http, internal] = [await freePort(), await freePort(), await freePort()]
  const dir = tmp('server')
  const child: ChildProcess = spawn('loreserver', [], {
    cwd: dir,
    stdio: 'ignore',
    env: {
      ...process.env,
      LORE__SERVER__QUIC__PORT: String(port), LORE__SERVER__GRPC__PORT: String(port), LORE__SERVER__HTTP__PORT: String(http),
      LORE__SERVER__QUIC_INTERNAL__PORT: String(internal), LORE__SERVER__GRPC_INTERNAL__PORT: String(internal),
      LORE__IMMUTABLE_STORE__LOCAL__PATH: path.join(dir, 'store'), LORE__MUTABLE_STORE__LOCAL__PATH: path.join(dir, 'store')
    }
  })
  const deadline = Date.now() + 20_000
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${http}/health_check`)).ok) break } catch { /* not up yet */ }
    if (Date.now() > deadline || child.exitCode !== null) { child.kill(); throw new Error('loreserver did not start') }
    await new Promise(r => setTimeout(r, 200))
  }
  return {
    url: `lore://127.0.0.1:${port}`,
    stop: () => new Promise<void>(resolve => {
      if (child.exitCode !== null) { resolve(); return }
      child.once('exit', () => resolve())
      child.kill()
    })
  }
}

/** A port nothing listens on. */
export async function deadUrl(): Promise<string> { return `lore://127.0.0.1:${await freePort()}` }
