/**
 * The processing pipeline and the job queue (pipeline-and-cache.md, ADR-008/016/025/042).
 *
 * A process job is one stage of one asset. Stages of an asset run in order (identify → probe → derive → thumbnail →
 * summary → enrich → validate → index), one at a time; a stage nobody handles is `skipped`. Formats whose thumbnails
 * are rendered by a browser park the thumbnail and summary jobs in `waiting-renderer` until a page claims them.
 * Failures retry three times with growing delays, then stay `failed` and raise a pipeline-failed issue. Create jobs
 * run a creator plugin; its outputs go through the kernel's registration and share one batch of provenance (ADR-070).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { v7 as uuidv7 } from 'uuid'
import {
  encodeMessage, joinMessages, localizeMessage, localizeText, materializeMessage, messageOf, messageSource, LocalizedMessage, type Locale, type MessageTemplate,
  PIPELINE_STAGES, THUMB_VARIANTS, type AssetSummary, type CacheCleanResponse, type CacheResponse, type CandidateFileView,
  type CheckView, type CreateDelivery, type CreateRunRequest, type Guid, type JobCandidatesResponse, type JobInfo,
  type JobsResponse, type PickCandidatesRequest, type PickCandidatesResponse, type PipelineStage, type ProvenanceInput,
  type RenderTask, type StageStats, type ThumbVariant
} from '@bowerbird/schema'
import type { Action, ActionReplacement, AssetFile, AssetInfo, CandidateFile, CreateRequest, JobContext, ProbeResult, RegisterRequest, SummaryText } from '@bowerbird/plugin-sdk'
import {
  CoreError, type CallContext, type CoreLogger, type CreatorEntry, type LoadedFormat, type Pipeline, type PipelineOptions, type StoredThumb
} from '../contracts.js'
import { CacheStore, cacheKey, directCacheIo, extFor, renderInputsLine, type CacheIo, type KeyOwner, type ResolvedRenderInput } from './cache.js'
import { Lock } from '../model/lock.js'
import { hashBytes, hashFile } from '../library/hash.js'
import type { LibraryPluginsExtras } from '../plugins/library-plugins.js'
import { onProvidersCleared } from '../query/refeed.js'
import {
  ensureJobColumns, failureReasonOf, jobFailure, JOB_LIST_INDEXES, PIPELINE_DDL, PRIORITY, runReasonFields, stageIndex, stageOrderSql, toJobInfo,
  type JobFailure, type JobRow
} from './jobs.js'
import { msg } from './messages.en.js'

export interface PipelineExtraOptions {
  /** Delays before the 1st, 2nd and 3rd automatic retry (ms). */
  retryDelays?: number[]
  /** How long a browser may hold a render task before another one gets it (ms). */
  renderLeaseMs?: number
  /** Periodic cache cleanup interval (ms); 0 disables it. Default one day. */
  cleanIntervalMs?: number
  /** The window a manifest `rateLimit` counts calls in (ms); one minute (tests shorten it). */
  rateWindowMs?: number
  /** Successful stages are announced at most once per this interval (ms), with the latest one; default 500. */
  completionEventMs?: number
}

/** The pipeline plus what the library service needs beyond the frozen interface. */
export interface PipelineImpl extends Pipeline {
  /** Server-made summary text (format plugin's summarize), if cached. */
  summaryText(assetId: Guid, locale?: Locale): Promise<string | null>
  /**
   * The agent summary image (api-and-agent.md「Agent 摘要」, K9): the summary render (`turnaround`: the model's
   * four-angle sheet, the video's key-frame strip — both come from the format's renderSummary), else `thumb`.
   * Never `scrub` (the image plugin keeps the hover animation there).
   */
  summaryImage(assetId: Guid): { variant: ThumbVariant; path: string } | null
  /** Run a plugin action on a selection as an `action` job (K11; plugin-system.md「动作」). */
  startAction(actionId: string, req: { ids: Guid[]; target?: Guid; params?: unknown }, ctx: CallContext): Promise<JobInfo>
  yieldToScan(on: boolean): void
}

/** Optional LibraryHandle extension: the library module's writer for cache files inside the library (P2-13). */
export interface CacheFilesHandle { cacheFiles?: CacheIo }

const DEFAULT_RETRY_DELAYS = [2_000, 15_000, 60_000]
const MAX_RETRIES = 3
const DAY = 86_400_000
/** A manual cleanup still spares unknown files this young: they may belong to content synced but not scanned yet. */
const MANUAL_GRACE_MS = 10 * 60_000
const RATE_WINDOW_MS = 5 * 60_000
const RENDER_PARTS: readonly ThumbVariant[] = ['thumb', 'poster', 'scrub', 'turnaround', 'preview']

// Version only the text variant. Browser-rendered overview images keep their existing keys.
const SUMMARY_TEXT = 'text.v2.json'

/** A malformed optional translation must not hide the original text or leak extra plugin fields. */
export function normalizeSummary({ text, textI18n }: SummaryText, log: CoreLogger, pluginId: () => string | null | undefined): SummaryText {
  if (textI18n === undefined) return { text }
  const parsed = LocalizedMessage.safeParse(textI18n)
  if (parsed.success && parsed.data.source === text) return { text, textI18n: parsed.data }
  // The schema checks individual texts with max() and the encoded record size with refine().
  const reason = parsed.success ? 'source mismatch'
    : parsed.error.issues.some(i => i.code === 'too_big' || i.code === 'custom') ? 'too long' : 'invalid shape'
  log.warn('discarded summary textI18n', { plugin: pluginId() ?? 'unknown', reason })
  return { text }
}

type Outcome =
  | { status: 'done' | 'skipped'; plugin?: string | null; refs?: string[] | null }
  | { status: 'waiting-renderer'; plugin?: string | null; refs?: string[] | null }
  | { status: 'gone' }

interface AssetRow {
  id: string; name: string; hash: string; format: string; plugin: string | null; ext: string; missing: number; auxiliary: number
  thumb_state: string; thumb_manual: number; aspect: number | null; badge: string | null
}

export function validActionTarget(spec: Action['target']): boolean {
  return spec === undefined || (!!spec && typeof spec === 'object' && !Array.isArray(spec) && Array.isArray(spec.formats) &&
    spec.formats.length > 0 && Array.from(spec.formats).every(v => typeof v === 'string' && v.trim()) &&
    (spec.title === undefined || typeof spec.title === 'string'))
}

type TaskMessage = string | LocalizedMessage | MessageTemplate

// Untyped plugins can supply arbitrary values. Keep the source fallback for oversized messages.
function pluginMessage(value: unknown): string | LocalizedMessage {
  if (!value || typeof value !== 'object') return String(value)
  const parsed = LocalizedMessage.safeParse(value)
  if (parsed.success) return parsed.data
  if ('source' in value && typeof value.source === 'string' &&
    parsed.error.issues.every(issue => issue.code === 'too_big' || issue.code === 'custom')) return value.source
  return String(value)
}

function sameFailure(a: JobFailure, b: JobFailure): boolean {
  if (a.failureReason && b.failureReason) return a.failureReason === b.failureReason
  if (a.error === b.error) return true
  if (!!a.errorI18n === !!b.errorI18n) return false
  const localized = a.errorI18n ?? b.errorI18n!
  const legacy = a.errorI18n ? b.error : a.error
  return localized.source === legacy || Object.values(localized.translations).includes(legacy)
}

interface Enqueued { id: Guid; stages: PipelineStage[]; priority: number }

function errMessage(e: unknown): string { return e instanceof Error ? e.message : String(e) }
const now = (): string => new Date().toISOString()

const BACKLOG_REASONS = new Set(['scan', 'initialize', 'rebuild', 'backlog', 'stale', 'cache'])

export function createPipelineImpl(opts: PipelineOptions & PipelineExtraOptions): PipelineImpl {
  const { db, library, plugins, query, deps, events } = opts
  const log = opts.log.child('pipeline')
  /** Optional extras of the host's LibraryPlugins (machine config, rate limits, change notices); fakes may lack them. */
  const extras = plugins as typeof plugins & Partial<LibraryPluginsExtras>
  /** Local compute concurrency: the option, else the machine config's `concurrency`, else cores − 1 (read live). */
  const concurrencyNow = (): number => {
    let configured: number | undefined
    try { configured = extras.machineConfig?.().concurrency } catch { configured = undefined }
    return Math.max(1, opts.concurrency ?? configured ?? Math.max(1, os.cpus().length - 1))
  }
  const retryDelays = opts.retryDelays ?? DEFAULT_RETRY_DELAYS
  const leaseMs = opts.renderLeaseMs ?? 120_000
  const cleanInterval = opts.cleanIntervalMs ?? DAY
  const rateWindowMs = opts.rateWindowMs ?? 60_000
  const completionEventMs = opts.completionEventMs ?? 500
  const relCache = path.relative(library.paths.root, library.paths.cacheDir)
  const cacheInLibrary = !relCache.startsWith('..') && !path.isAbsolute(relCache)
  const handleIo = (library as typeof library & CacheFilesHandle).cacheFiles
  const cache = new CacheStore(db, library.paths.cacheDir, cacheInLibrary && handleIo ? handleIo : directCacheIo)
  db.exec(PIPELINE_DDL)
  db.exec(JOB_LIST_INDEXES)
  /** Prepared statements, reused: the queue runs a few statements per job, hundreds of thousands of times. */
  const statements = new Map<string, Database.Statement>()
  const prep = (sql: string): Database.Statement => {
    let st = statements.get(sql)
    if (!st) {
      if (statements.size > 400) statements.clear()
      st = db.prepare(sql)
      statements.set(sql, st)
    }
    return st.reader ? st.pluck(false) : st // pluck() is sticky on a statement: every use starts from rows
  }

  /*
   * Queue counters for overview(), kept in memory at every write to `jobs` (all writes are below): jobs per
   * (kind, stage, status), and per asset its queued/running and waiting-for-a-browser process jobs. overview() then
   * never scans the jobs table (~8 rows per asset after a first open). Rebuilt from the table at start and when
   * another connection committed.
   */
  const jobCounts = new Map<string, number>()
  const activeByAsset = new Map<string, number>()
  const waitingByAsset = new Map<string, number>()
  let countersVersion = -1
  type Counted = { kind: string; stage: string | null; status: string; asset_id: string | null }
  function adjust(m: Map<string, number>, k: string, d: number): void {
    const v = (m.get(k) ?? 0) + d
    if (v > 0) m.set(k, v)
    else m.delete(k)
  }
  function bump(r: Counted, d: number): void {
    const k = `${r.kind}|${r.stage ?? ''}|${r.status}`
    jobCounts.set(k, (jobCounts.get(k) ?? 0) + d)
    if (r.kind !== 'process' || !r.asset_id) return
    if (r.status === 'queued' || r.status === 'running') adjust(activeByAsset, r.asset_id, d)
    else if (r.status === 'waiting-renderer') adjust(waitingByAsset, r.asset_id, d)
  }
  function rebuildCounters(): void {
    jobCounts.clear(); activeByAsset.clear(); waitingByAsset.clear()
    for (const r of db.prepare('SELECT kind, stage, status, COUNT(*) AS n FROM jobs GROUP BY 1, 2, 3').all() as Array<Counted & { n: number }>) {
      jobCounts.set(`${r.kind}|${r.stage ?? ''}|${r.status}`, r.n)
    }
    for (const r of db.prepare("SELECT asset_id, status, COUNT(*) AS n FROM jobs WHERE kind = 'process' AND asset_id IS NOT NULL AND status IN ('queued', 'running', 'waiting-renderer') GROUP BY 1, 2").all() as Array<{ asset_id: string; status: string; n: number }>) {
      adjust(r.status === 'waiting-renderer' ? waitingByAsset : activeByAsset, r.asset_id, r.n)
    }
    countersVersion = db.pragma('data_version', { simple: true }) as number
  }
  /** Delete jobs, keeping the counters (RETURNING gives what went). */
  function deleteJobs(sql: string, ...params: unknown[]): void {
    for (const r of prep(`${sql} RETURNING kind, stage, status, asset_id`).all(...params) as Counted[]) bump(r, -1)
  }
  rebuildCounters()

  let started = false
  let stopped = false
  let pumpScheduled = false
  /**
   * A full scan of the library is running (yieldToScan): the backlog waits, so the scan does not share the event loop,
   * the thread pool and the write lock with a whole library's worth of processing; what a browser shows still runs,
   * one job at a time (pipeline-and-cache.md「扫描时让路」).
   */
  let scanYield = false
  let wakeTimer: NodeJS.Timeout | null = null
  let cleanTimer: NodeJS.Timeout | null = null
  let offScan: (() => void) | null = null
  let offInputEvents: (() => void) | null = null
  /** Enqueued work not yet written to the jobs table (written in chunks by the pump). */
  let pending: Enqueued[] = []
  /** Stage tallies of `pending`, so overview() never has to write the backlog first. */
  const pendingStages = new Map<PipelineStage, number>()
  /** Pending items per asset (an asset is enqueued again and again during a scan). */
  const pendingAssets = new Map<string, number>()
  function addPending(items: Enqueued[]): void {
    for (const it of items) {
      pending.push(it)
      pendingAssets.set(it.id, (pendingAssets.get(it.id) ?? 0) + 1)
      for (const st of it.stages) pendingStages.set(st, (pendingStages.get(st) ?? 0) + 1)
    }
  }
  function takePending(n: number): Enqueued[] {
    const items = pending.splice(0, Math.min(n, pending.length))
    for (const it of items) {
      const left = (pendingAssets.get(it.id) ?? 0) - 1
      if (left > 0) pendingAssets.set(it.id, left)
      else pendingAssets.delete(it.id)
      for (const st of it.stages) pendingStages.set(st, (pendingStages.get(st) ?? 0) - 1)
    }
    return items
  }
  const running = new Map<string, Promise<void>>()
  const busyAssets = new Set<string>()
  const processing = new Set<string>()
  const cancelledRunning = new Set<string>()
  const creates = new Map<string, { ctl: AbortController; done: Promise<void> }>()
  const completions = new Map<PipelineStage, number[]>()
  /** Background work that may still queue jobs (idle() waits for it). */
  const background = new Set<Promise<unknown>>()
  let shuttingDown = false
  function track(p: Promise<unknown>): void {
    background.add(p)
    void p.finally(() => background.delete(p))
  }

  /* ───────────── small SQL helpers ───────────── */

  const getJob = (id: string): JobRow | null => (prep('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined) ?? null
  const assetRow = (id: string): AssetRow | null =>
    (prep('SELECT id, name, hash, format, plugin, ext, missing, auxiliary, thumb_state, thumb_manual, aspect, badge FROM assets WHERE id = ?').get(id) as AssetRow | undefined) ?? null

  function creatorName(r: JobRow) {
    if (!r.creator) return null
    const entry = r.kind === 'action' ? resolveAction(r.creator) : resolveCreator(r.creator)
    if (!entry) return null
    const name = 'action' in entry ? entry.action.title : entry.creator.displayName
    return plugins.manifestText?.(entry.pluginId, name) ?? name
  }

  function info(r: JobRow): JobInfo {
    const assetName = r.asset_id ? (prep('SELECT name FROM assets WHERE id = ?').pluck().get(r.asset_id) as string | undefined) ?? null : null
    const name = creatorName(r)
    const job = toJobInfo(r, { assetName, creatorName: name && typeof name === 'object' ? name.source : name })
    if (r.kind === 'create' && r.params_json) {
      try {
        const { canvasId, nodeId } = JSON.parse(r.params_json) as CreateParams
        const pickedAssets = Object.fromEntries(parseCandidates(r).flatMap(c => c.pickedAssetId ? [[c.cid, c.pickedAssetId]] : []))
        if (canvasId && nodeId) Object.assign(job, { canvasId, nodeId })
        if (Object.keys(pickedAssets).length) job.pickedAssets = pickedAssets
      } catch { /* legacy job */ }
    }
    return name && typeof name === 'object' ? Object.assign(job, { creatorNameI18n: name }) : job
  }

  function emitJob(id: string): void {
    const r = getJob(id)
    if (!r) return
    try { events.emit(library.id, 'job.updated', info(r)) } catch (e) { log.warn('event emit failed', { error: errMessage(e) }) }
  }

  /*
   * Stages that simply succeed are announced throttled: at most one job.updated per completionEventMs, carrying the
   * latest finished job, and always one after the last completion, so the shell's task count can refresh when work
   * ends. 800 000 stages of a first open become a couple of events per second instead of one each.
   */
  let completionTimer: NodeJS.Timeout | null = null
  const completedRecently: string[] = []
  function announceCompletion(id: string): void {
    // A stage that ends while stop() waits for running work is not announced: the index closes right after stop(),
    // before the timer would fire.
    if (stopped) return
    completedRecently.push(id)
    if (completedRecently.length > 16) completedRecently.shift()
    if (completionTimer) return
    completionTimer = setTimeout(() => {
      completionTimer = null
      const ids = completedRecently.splice(0)
      // the newest finished job that still exists (a later run may have replaced its row)
      for (let i = ids.length - 1; i >= 0; i--) if (getJob(ids[i]!)) { emitJob(ids[i]!); break }
    }, completionEventMs)
    completionTimer.unref?.()
  }

  function update(id: string, fields: Partial<Record<keyof JobRow, unknown>>): void {
    if (fields.status !== undefined) {
      const cur = prep('SELECT kind, stage, status, asset_id FROM jobs WHERE id = ?').get(id) as Counted | undefined
      if (cur && cur.status !== fields.status) { bump(cur, -1); bump({ ...cur, status: fields.status as string }, 1) }
    }
    const keys = Object.keys(fields)
    prep(`UPDATE jobs SET ${keys.map(k => `${k} = @${k}`).join(', ')}, updated_at = @__at WHERE id = @__id`).run({ ...fields, __at: now(), __id: id })
  }

  async function safe<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    try { return await fn() } catch (e) { log.warn(`${label} failed`, { error: errMessage(e) }); return undefined }
  }

  function loadedFormat(a: AssetRow): LoadedFormat | null {
    if (!a.plugin || a.format === 'unknown') return null
    const f = plugins.format(a.format)
    return f && f.pluginId === a.plugin ? f : (plugins.formats().find(x => x.pluginId === a.plugin && x.contribution.id === a.format) ?? null)
  }

  function recordState(assetId: string, stage: PipelineStage, hash: string | null, refs: string[] | null | undefined, plugin: string | null | undefined): void {
    prep(`INSERT INTO pipeline_stages (asset_id, stage, hash, refs, plugin, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(asset_id, stage) DO UPDATE SET hash = excluded.hash, refs = excluded.refs, plugin = excluded.plugin, at = excluded.at`)
      .run(assetId, stage, hash, refs ? [...refs].sort().join(',') : null, plugin ?? null, now())
  }

  /* ───────────── queue ───────────── */

  /** Write enqueued work to the jobs table: all of it, or `limit` assets (the pump writes in chunks between I/O). */
  function flush(limit = Infinity): void {
    if (pending.length === 0) return
    const items = takePending(limit)
    const select = prep("SELECT id, stage, status, priority FROM jobs INDEXED BY jobs_asset WHERE kind = 'process' AND asset_id = ? ORDER BY status = 'running'")
    const reuse = prep(`UPDATE jobs SET status = 'queued', priority = MAX(priority, @priority), attempts = 0, run_after = 0, retryable = 1,
        progress = NULL, message = NULL, created_at = CASE WHEN status = 'queued' THEN created_at ELSE @at END, updated_at = @at WHERE id = @id`)
    const insert = prep(`INSERT INTO jobs (id, kind, asset_id, stage, status, priority, attempts, created_at, updated_at, run_after)
        VALUES (?, 'process', ?, ?, 'queued', ?, 0, ?, ?, 0)`)
    const drop = prep('DELETE FROM jobs WHERE id = ?')
    // Priority belongs to the asset: an urgent later stage must not wait behind a backlog earlier stage.
    const level = prep(`UPDATE jobs INDEXED BY jobs_asset SET priority = (SELECT MAX(priority) FROM jobs INDEXED BY jobs_asset WHERE asset_id = @id AND kind = 'process' AND status IN ('queued', 'waiting-renderer'))
        WHERE asset_id = @id AND kind = 'process' AND status IN ('queued', 'waiting-renderer')`)
    db.transaction(() => {
      const at = now()
      const touched = new Set<string>()
      for (const it of items) {
        const existing = select.all(it.id) as Array<{ id: string; stage: string; status: string; priority: number }>
        // An asset with no jobs yet gets all its rows at one priority: nothing to level.
        if (existing.length) touched.add(it.id)
        for (const stage of it.stages) {
          const rows = existing.filter(r => r.stage === stage)
          const reusable = rows.filter(r => r.status !== 'running')
          if (reusable.length) {
            const r0 = reusable[0]!
            reuse.run({ priority: it.priority, at, id: r0.id })
            if (r0.status !== 'queued') { bump({ kind: 'process', stage, status: r0.status, asset_id: it.id }, -1); bump({ kind: 'process', stage, status: 'queued', asset_id: it.id }, 1) }
            for (const extra of reusable.slice(1)) { drop.run(extra.id); bump({ kind: 'process', stage, status: extra.status, asset_id: it.id }, -1) }
          } else {
            insert.run(uuidv7(), it.id, stage, it.priority, at, at)
            bump({ kind: 'process', stage, status: 'queued', asset_id: it.id }, 1)
          }
        }
      }
      for (const id of touched) level.run({ id })
    })()
  }

  /** Next runnable jobs: highest priority first, one stage per asset, never before an earlier stage of that asset. */
  const pickStmt = prep(`SELECT j.* FROM jobs j
    WHERE j.kind = 'process' AND j.status = 'queued' AND j.run_after <= ?
      AND j.asset_id NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM jobs e INDEXED BY jobs_asset WHERE e.asset_id = j.asset_id AND e.kind = 'process' AND e.status IN ('queued', 'running')
                      AND ${stageOrderSql('e.stage')} < ${stageOrderSql('j.stage')})
    ORDER BY j.priority DESC, j.created_at ASC
    LIMIT ?`)

  function schedulePump(): void {
    if (!started || stopped || pumpScheduled) return
    pumpScheduled = true
    setImmediate(() => { pumpScheduled = false; pump() })
  }

  /** Assets written to the jobs table per pump turn; the next chunk waits for a turn of the event loop. */
  const FLUSH_CHUNK = 500

  function pump(): void {
    if (!started || stopped) return
    flush(FLUSH_CHUNK)
    if (pending.length) schedulePump()
    const free = (scanYield ? 1 : concurrencyNow()) - running.size
    if (free > 0) {
      const rows = pickStmt.all(Date.now(), JSON.stringify([...busyAssets]), free) as JobRow[]
      for (const job of rows) {
        if (busyAssets.has(job.asset_id!)) continue
        if (scanYield && job.priority < PRIORITY.visible) continue
        busyAssets.add(job.asset_id!)
        update(job.id, { status: 'running' })
        const p = runProcess(job)
          .catch(e => log.error('job crashed', { job: job.id, error: errMessage(e) }))
          .finally(() => { running.delete(job.id); busyAssets.delete(job.asset_id!); cancelledRunning.delete(job.id); schedulePump() })
        running.set(job.id, p)
      }
    }
  }

  /** Backoff deadlines of jobs waiting to retry; one timer wakes the queue at the earliest (no table scan per pick). */
  const wakes: number[] = []
  let wakeTimerAt = 0
  function wakeAt(at: number): void { wakes.push(at); armWake() }
  function armWake(): void {
    if (!started || stopped) return
    const t = Date.now()
    for (let i = wakes.length - 1; i >= 0; i--) if (wakes[i]! <= t) wakes.splice(i, 1)
    if (wakes.length === 0) return
    const next = Math.min(...wakes)
    if (wakeTimer && wakeTimerAt <= next) return
    if (wakeTimer) clearTimeout(wakeTimer)
    wakeTimerAt = next
    wakeTimer = setTimeout(() => { wakeTimer = null; pump(); armWake() }, Math.max(1, next - t + 1))
    wakeTimer.unref?.()
  }

  /* ───────────── stages ───────────── */

  async function file(id: string): Promise<AssetFile | null> { return deps.assetFile(id) }

  /*
   * Plugins that call external services declare `rateLimit` (calls per minute): their calls start at most that often.
   * A processing job that would exceed it goes back to the queue until a slot frees up, without holding a slot.
   */
  const callTimes = new Map<string, number[]>()
  class RateLimited extends Error { constructor(readonly waitMs: number) { super('rate limited') } }
  /** Milliseconds until `pluginId` may start another call (0 = now, and the call is counted). */
  function takeCallSlot(pluginId: string): number {
    const limit = extras.rateLimit?.(pluginId) ?? null
    if (!limit) return 0
    const t = Date.now()
    const list = (callTimes.get(pluginId) ?? []).filter(x => t - x < rateWindowMs)
    if (list.length >= limit) { callTimes.set(pluginId, list); return list[0]! + rateWindowMs - t + 1 }
    list.push(t)
    callTimes.set(pluginId, list)
    return 0
  }
  function gate(pluginId: string): void {
    const wait = takeCallSlot(pluginId)
    if (wait > 0) throw new RateLimited(wait)
  }
  async function waitForSlot(pluginId: string, signal: AbortSignal): Promise<void> {
    for (let wait = takeCallSlot(pluginId); wait > 0 && !signal.aborted; wait = takeCallSlot(pluginId)) {
      await new Promise(r => { const t = setTimeout(r, wait); t.unref?.() })
    }
  }

  function applies(fn: () => boolean, label: string): boolean {
    try { return !!fn() } catch (e) { log.warn(`${label} appliesTo threw`, { error: errMessage(e) }); return false }
  }

  /* ───────────── render inputs (ADR-075 §11) ───────────── */

  /** A browser-rendered format whose server part reports what else its renders read. */
  const reportsInputs = (f: LoadedFormat | null): f is LoadedFormat & { handler: NonNullable<LoadedFormat['handler']> } =>
    !!f && f.contribution.thumbnail === 'browser' && typeof f.handler?.renderInputs === 'function'

  /** Files outside the index (ignored ones) are hashed from disk; remembered by size and time so a re-check is cheap. */
  const diskPrints = new Map<string, { size: number; mtimeMs: number; fp: string }>()
  const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '')

  /** Content fingerprint of a library file: the index's hash, else the file's own on disk; null when there is none. */
  async function fingerprintOf(rel: string): Promise<string | null> {
    const hash = prep('SELECT hash FROM assets WHERE path = ? AND missing = 0').pluck().get(rel) as string | undefined
    if (hash) return hash
    const root = path.resolve(library.paths.root)
    const abs = path.resolve(root, ...rel.split('/'))
    if (!rel || abs === root || !abs.startsWith(root + path.sep)) return null
    try {
      const st = await fs.promises.stat(abs)
      if (!st.isFile()) return null
      const known = diskPrints.get(abs)
      if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) return known.fp
      const fp = await hashFile(abs)
      diskPrints.set(abs, { size: st.size, mtimeMs: st.mtimeMs, fp })
      return fp
    } catch { return null }
  }

  /** Remember what an asset's renders read (written only when it changed). */
  function rememberInputs(assetId: string, pluginId: string, line: string | undefined, files: Array<{ path: string; fp: string }>): void {
    const was = prep('SELECT plugin, line FROM render_inputs WHERE asset_id = ?').get(assetId) as { plugin: string; line: string | null } | undefined
    const paths = prep('SELECT path, fp FROM render_input_paths WHERE asset_id = ? ORDER BY path').all(assetId) as Array<{ path: string; fp: string }>
    const want = [...new Map(files.map(x => [x.path, x])).values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    const same = !!was && was.plugin === pluginId && was.line === (line ?? null) && paths.length === want.length && paths.every((r, i) => r.path === want[i]!.path && r.fp === want[i]!.fp)
    if (!same) {
      db.transaction(() => {
        prep('INSERT INTO render_inputs (asset_id, plugin, line) VALUES (?, ?, ?) ON CONFLICT(asset_id) DO UPDATE SET plugin = excluded.plugin, line = excluded.line').run(assetId, pluginId, line ?? null)
        prep('DELETE FROM render_input_paths WHERE asset_id = ?').run(assetId)
        for (const x of want) prep('INSERT INTO render_input_paths (path, asset_id, fp) VALUES (?, ?, ?)').run(x.path, assetId, x.fp)
      })()
    }
    prep('INSERT OR IGNORE INTO render_settings (plugin, json) VALUES (?, ?)').run(pluginId, settingsJson(pluginId))
  }

  function forgetInputs(assetId: string): void {
    prep('DELETE FROM render_inputs WHERE asset_id = ?').run(assetId)
    prep('DELETE FROM render_input_paths WHERE asset_id = ?').run(assetId)
  }

  /** What an asset's browser renders read now: the key's line and the files behind it. */
  interface RenderInputsNow { pluginId: string; line: string | undefined; files: Array<{ path: string; fp: string }> }

  /**
   * The render inputs of an asset's browser renders now: the format plugin's `renderInputs`, files turned into their
   * fingerprints. Null for formats that report none — their keys are the ones they always had.
   */
  async function renderInputsNow(a: AssetRow, f: LoadedFormat | null): Promise<RenderInputsNow | null> {
    if (!reportsInputs(f)) return null
    const af = await file(a.id)
    if (!af) return null
    const h = f.handler
    const list = await plugins.invoke(f.pluginId, 'renderInputs', () => h.renderInputs!(af))
    const resolved: ResolvedRenderInput[] = []
    const files: Array<{ path: string; fp: string }> = []
    for (const x of Array.isArray(list) ? list : []) {
      const o = (x ?? {}) as { path?: unknown; value?: unknown }
      if (typeof o.path === 'string') {
        const p = normPath(o.path)
        const fp = await fingerprintOf(p)
        resolved.push({ path: p, fingerprint: fp })
        files.push({ path: p, fp: fp ?? 'missing' })
      } else if (o.value !== undefined) {
        resolved.push({ value: typeof o.value === 'string' ? o.value : JSON.stringify(o.value) })
      }
    }
    return { pluginId: f.pluginId, line: renderInputsLine(resolved), files }
  }

  /**
   * Remember the inputs a stored render was made with (it is in the cache under that key now): a later change of one
   * of those files or of the settings is then noticed against them.
   */
  function keepInputs(assetId: string, ri: RenderInputsNow | null): void {
    if (ri) rememberInputs(assetId, ri.pluginId, ri.line, ri.files)
  }

  /** A plugin's library settings as JSON, and as last seen (for the plugins that report render inputs). */
  const settingsJson = (pluginId: string): string => JSON.stringify(library.libraryJson()?.settings?.plugins?.[pluginId] ?? {})
  function noteSettings(pluginId: string): void {
    const json = settingsJson(pluginId)
    const was = prep('SELECT json FROM render_settings WHERE plugin = ?').pluck().get(pluginId) as string | undefined
    if (was !== json) prep('INSERT INTO render_settings (plugin, json) VALUES (?, ?) ON CONFLICT(plugin) DO UPDATE SET json = excluded.json').run(pluginId, json)
  }

  /** The rendered pictures of an asset: the thumbnail and the summary picture, where they are stored. */
  const RENDERED: ReadonlyArray<readonly [PipelineStage, ThumbVariant]> = [['thumbnail', 'thumb'], ['summary', 'turnaround']]

  /**
   * Work out the keys again for these assets; where a stored render has another key than the one they have now,
   * render again — lazily: a page picks the task up as for any changed content (ADR-025). A render not made yet is
   * waiting already and gets the current key when it is made.
   */
  async function recheckInputs(ids: Iterable<string>, why: string): Promise<void> {
    let n = 0
    let requeued = 0
    for (const id of ids) {
      if (stopped) return
      const a = assetRow(id)
      const f = a && !a.missing ? loadedFormat(a) : null
      if (!a || !reportsInputs(f)) { if (!a) forgetInputs(id); continue }
      let ri: RenderInputsNow | null
      try { ri = await renderInputsNow(a, f) } catch (e) { log.warn('render inputs failed', { asset: id, error: errMessage(e) }); continue }
      const base = { hash: a.hash, refs: await deps.referencedHashes(id), plugin: f.pluginId, version: f.pluginVersion, inputs: ri?.line }
      const stale = RENDERED.some(([stage, variant]) => {
        const row = cache.row(id, stage, variant)
        return !!row && row.key !== cacheKey({ ...base, stage, variant })
      })
      if (stale) {
        addPending([{ id, stages: ['thumbnail', 'summary'], priority: PRIORITY.recent }])
        requeued++
      }
      // checked against these now (the new render reads the same, or a later check sees what changed after)
      keepInputs(id, ri)
      if (++n % 200 === 0) await new Promise(res => setImmediate(res))
    }
    if (requeued) { log.info('render inputs changed: rendering again', { why, assets: requeued }); schedulePump() }
  }

  /** Assets that named a library file as a render input whose content changed since (or that appeared, or went away). */
  async function changedInputFiles(): Promise<Set<string>> {
    const rows = prep(`SELECT p.path, p.fp, a.hash FROM (SELECT DISTINCT path, fp FROM render_input_paths) p
        LEFT JOIN assets a ON a.path = p.path AND a.missing = 0`).all() as Array<{ path: string; fp: string; hash: string | null }>
    const onDisk = new Map<string, string>()
    const ids = new Set<string>()
    for (const r of rows) {
      let fp = r.hash
      if (!fp) {
        if (!onDisk.has(r.path)) onDisk.set(r.path, (await fingerprintOf(r.path)) ?? 'missing')
        fp = onDisk.get(r.path)!
      }
      if (fp === r.fp) continue
      for (const id of prep('SELECT asset_id FROM render_input_paths WHERE path = ? AND fp = ?').pluck().all(r.path, r.fp) as string[]) ids.add(id)
    }
    return ids
  }

  /** Plugins reporting render inputs whose library settings differ from the ones last seen. */
  function changedSettings(): string[] {
    const out: string[] = []
    for (const pid of prep('SELECT DISTINCT plugin FROM render_inputs').pluck().all() as string[]) {
      const was = prep('SELECT json FROM render_settings WHERE plugin = ?').pluck().get(pid) as string | undefined
      if (was !== settingsJson(pid)) out.push(pid)
    }
    return out
  }

  /**
   * Re-check, shortly after a file event or a settings change (and at start, for what changed while nobody watched):
   * the assets whose input files changed and those of plugins whose settings changed.
   */
  let inputsTimer: NodeJS.Timeout | null = null
  let inputsRunning: Promise<void> | null = null
  let inputsAgain = false
  let inputsWhy = new Set<string>()
  let inputsSettle: (() => void) | null = null
  const hasInputs = (): boolean => !!prep('SELECT 1 FROM render_inputs LIMIT 1').get()
  function scheduleInputsCheck(why: string, delayMs = 300): void {
    if (stopped || !hasInputs()) return
    inputsWhy.add(why)
    if (inputsTimer) return
    if (inputsRunning) { inputsAgain = true; return }
    // idle() waits for the check, as for any other background work that may queue jobs
    let settle!: () => void
    track(new Promise<void>(r => { settle = r }))
    inputsSettle = settle
    inputsTimer = setTimeout(() => {
      inputsTimer = null
      inputsSettle = null
      const reasons = [...inputsWhy].join(',')
      inputsWhy = new Set()
      const run = (async () => {
        try {
          const ids = await changedInputFiles()
          const settingsChanged = changedSettings()
          for (const pid of settingsChanged) for (const id of prep('SELECT asset_id FROM render_inputs WHERE plugin = ?').pluck().all(pid) as string[]) ids.add(id)
          if (ids.size) await recheckInputs(ids, reasons)
          if (!stopped) for (const pid of settingsChanged) noteSettings(pid)
        } catch (e) { log.warn('render input check failed', { error: errMessage(e) }) }
      })()
      inputsRunning = run
      void run.finally(() => {
        inputsRunning = null
        if (inputsAgain) { inputsAgain = false; scheduleInputsCheck('again', 0) }
        settle()
      })
    }, delayMs)
    inputsTimer.unref?.()
  }
  /** Events that may change an input file or a setting. */
  const INPUT_FIELDS = new Set(['content', 'path', 'missing'])
  function onLibraryEvent(type: string, data: unknown): void {
    const d = (data ?? {}) as { fields?: string[] }
    if (type === 'asset.created' || type === 'asset.removed') scheduleInputsCheck(type)
    else if (type === 'asset.updated' && d.fields?.some(x => INPUT_FIELDS.has(x))) scheduleInputsCheck(type)
    else if (type === 'library.updated' && d.fields?.some(x => x === 'settings.plugins' || x === 'settings' || x === 'plugins')) scheduleInputsCheck('settings')
  }

  /** Cached variants for the current key of (asset, stage); registers files synced from elsewhere. */
  function cached(assetId: string, base: Omit<Parameters<typeof cacheKey>[0], 'variant'>, variants: readonly string[]): Partial<Record<ThumbVariant, StoredThumb>> {
    const found: Partial<Record<ThumbVariant, StoredThumb>> = {}
    for (const variant of variants) {
      const key = cacheKey({ ...base, variant })
      const disk = cache.onDisk(base.stage, key, extFor(variant))
      if (!disk) continue
      cache.register(assetId, base.stage, variant, key, disk.relPath, disk.bytes)
      found[variant as ThumbVariant] = { key, relPath: disk.relPath, bytes: disk.bytes }
    }
    return found
  }

  async function setThumbState(a: AssetRow, state: 'pending' | 'render' | 'ready' | 'none' | 'failed'): Promise<void> {
    if (a.thumb_state !== state) await deps.setThumbState(a.id, state)
  }

  async function execute(assetId: string, stage: PipelineStage): Promise<Outcome> {
    const a = assetRow(assetId)
    if (!a) return { status: 'gone' }
    if (a.missing) return { status: 'skipped' }
    const f = loadedFormat(a)
    const fmtPlugin = f ? `${f.pluginId}@${f.pluginVersion}` : null

    switch (stage) {
      case 'identify': {
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        const r = await plugins.identify(af)
        await deps.applyIdentify(assetId, r)
        return { status: 'done', plugin: r ? `${r.pluginId}@${r.pluginVersion}` : null }
      }

      case 'probe': {
        if (!f?.handler?.probe) return { status: 'skipped', plugin: fmtPlugin }
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        const h = f.handler
        gate(f.pluginId)
        const res = await plugins.invoke(f.pluginId, 'probe', () => h.probe!(af))
        await deps.applyProbe(assetId, f.pluginId, res)
        return { status: 'done', plugin: fmtPlugin }
      }

      case 'derive': {
        if (!f?.handler?.derive) return { status: 'skipped', plugin: fmtPlugin }
        const refs = await deps.referencedHashes(assetId)
        const base = { hash: a.hash, refs, plugin: f.pluginId, version: f.pluginVersion, stage }
        const rows = prep("SELECT variant, key FROM cache_files WHERE asset_id = ? AND stage = 'derive'").all(assetId) as Array<{ variant: string; key: string }>
        if (rows.length && rows.every(r => r.key === cacheKey({ ...base, variant: r.variant }) && cache.file(assetId, r.variant))) return { status: 'skipped', plugin: fmtPlugin, refs }
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        const h = f.handler
        gate(f.pluginId)
        const out = await plugins.invoke(f.pluginId, 'derive', () => h.derive!(af))
        for (const d of out) await cache.write(assetId, 'derive', d.name, cacheKey({ ...base, variant: d.name }), extFor(d.name, d.mime), d.data)
        cache.retain(assetId, 'derive', out.map(d => d.name))
        return { status: 'done', plugin: fmtPlugin, refs }
      }

      case 'thumbnail': {
        if (a.thumb_manual) return { status: 'skipped', plugin: fmtPlugin }
        if (!f || f.contribution.thumbnail === 'none' || (f.contribution.thumbnail === 'server' && !f.handler?.thumbnail)) {
          await setThumbState(a, 'none')
          return { status: 'skipped', plugin: fmtPlugin }
        }
        const refs = await deps.referencedHashes(assetId)
        // browser renders may read more than the file and its slots (a LookDev, a setting): one more key line
        const ri = f.contribution.thumbnail === 'browser' ? await renderInputsNow(a, f) : null
        const base = { hash: a.hash, refs, plugin: f.pluginId, version: f.pluginVersion, stage, inputs: ri?.line }
        const hit = cached(assetId, base, f.contribution.thumbnail === 'browser' ? RENDER_PARTS.filter(v => v !== 'turnaround') : THUMB_VARIANTS)
        if (hit.thumb) {
          keepInputs(assetId, ri)
          cache.retain(assetId, 'thumbnail', Object.keys(hit))
          await deps.applyThumbnails(assetId, hit, a.aspect)
          return { status: 'skipped', plugin: fmtPlugin, refs }
        }
        if (f.contribution.thumbnail === 'browser') {
          await setThumbState(a, 'render')
          return { status: 'waiting-renderer', plugin: fmtPlugin, refs }
        }
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        const h = f.handler!
        gate(f.pluginId)
        const set = await plugins.invoke(f.pluginId, 'thumbnail', () => h.thumbnail!(af))
        const stored: Partial<Record<ThumbVariant, StoredThumb>> = {}
        for (const variant of THUMB_VARIANTS) {
          const data = set[variant]
          if (data && data.byteLength) stored[variant] = await cache.write(assetId, 'thumbnail', variant, cacheKey({ ...base, variant }), extFor(variant), data)
        }
        cache.retain(assetId, 'thumbnail', Object.keys(stored))
        await deps.applyThumbnails(assetId, stored, set.aspect ?? null)
        return { status: 'done', plugin: fmtPlugin, refs }
      }

      case 'summary': {
        if (!f) return { status: 'skipped' }
        const browser = f.contribution.thumbnail === 'browser'
        if (!f.handler?.summarize && !browser) return { status: 'skipped', plugin: fmtPlugin }
        const refs = await deps.referencedHashes(assetId)
        const base = { hash: a.hash, refs, plugin: f.pluginId, version: f.pluginVersion, stage }
        if (f.handler?.summarize) {
          const key = cacheKey({ ...base, variant: SUMMARY_TEXT })
          if (!cache.onDisk('summary', key, 'json')) {
            const af = await file(assetId)
            if (!af) return { status: 'gone' }
            const h = f.handler
            gate(f.pluginId)
            const s = await plugins.invoke(f.pluginId, 'summarize', () => h.summarize!(af))
            const summary = normalizeSummary(s, log, () => f.pluginId)
            await cache.write(assetId, 'summary', SUMMARY_TEXT, key, 'json', new TextEncoder().encode(JSON.stringify(summary)))
          } else cached(assetId, base, [SUMMARY_TEXT])
          prep("DELETE FROM cache_files WHERE asset_id = ? AND stage = 'summary' AND variant = 'text'").run(assetId)
        }
        if (browser) {
          const ri = await renderInputsNow(a, f)
          const hit = cached(assetId, { ...base, inputs: ri?.line }, RENDER_PARTS)
          if (Object.keys(hit).length === 0) return { status: 'waiting-renderer', plugin: fmtPlugin, refs }
          keepInputs(assetId, ri)
        }
        return { status: 'done', plugin: fmtPlugin, refs }
      }

      case 'enrich': {
        const all = plugins.enrichers()
        if (all.length === 0) return { status: 'skipped' }
        const s = query.summaries([assetId])[0]
        if (!s) return { status: 'gone' }
        const use = all.filter(e => applies(() => e.enricher.appliesTo(s), `enricher ${e.enricher.id}`))
        if (use.length === 0) return { status: 'skipped', plugin: stageSet('enrich') }
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        for (const e of use) gate(e.pluginId)
        for (const e of use) {
          const r = await plugins.invoke(e.pluginId, `enrich:${e.enricher.id}`, () => e.enricher.enrich(af))
          if (r.tags?.length || r.description) await deps.applyEnrich(assetId, e.pluginId, { ...(r.tags ? { tags: r.tags } : {}), ...(r.description ? { description: r.description } : {}) })
        }
        return { status: 'done', plugin: stageSet('enrich') }
      }

      case 'validate': {
        const all = plugins.validators()
        const s = all.length ? query.summaries([assetId])[0] : undefined
        const use = s ? all.filter(v => applies(() => v.validator.appliesTo(s), `validator ${v.validator.id}`)) : []
        if (use.length === 0) {
          if (prep('SELECT 1 FROM checks WHERE asset_id = ? LIMIT 1').get(assetId)) await deps.applyChecks(assetId, [])
          return { status: 'skipped', plugin: stageSet('validate') }
        }
        const af = await file(assetId)
        if (!af) return { status: 'gone' }
        const checks: CheckView[] = []
        for (const v of use) gate(v.pluginId)
        for (const v of use) {
          const results = await plugins.invoke(v.pluginId, `validate:${v.validator.id}`, () => v.validator.check(af))
          for (const r of results) checks.push({ validator: v.validator.id, rule: r.rule, verdict: r.verdict, message: r.message, ...(r.values ? { values: r.values } : {}) })
        }
        await deps.applyChecks(assetId, checks)
        return { status: 'done', plugin: stageSet('validate') }
      }

      case 'index': {
        if (plugins.searchProviders().length === 0) return { status: 'skipped' }
        const doc = await deps.searchDoc(assetId)
        if (!doc) return { status: 'gone' }
        await query.indexDocs([doc])
        return { status: 'done', plugin: stageSet('index') }
      }
    }
  }

  function versionsOf(ids: string[]): string | null {
    const enabled = new Map(plugins.enabled().map(p => [p.id, p.version]))
    const list = [...new Set(ids)].sort().map(id => `${id}@${enabled.get(id) ?? '0.0.0'}`)
    return list.length ? list.join(',') : null
  }

  /** Stages run by every plugin of a kind rather than by the asset's format plugin. */
  const SET_STAGES = ['enrich', 'validate', 'index'] as const
  /**
   * The plugins (id@version, sorted) that a set stage is evaluated against now: all enrichers / validators / search
   * providers, whether or not they applied to the asset. Recorded with the stage, so any change of that set — a plugin
   * added, removed or upgraded, also one that arrived while the server was down — redoes the stage.
   */
  function stageSet(stage: (typeof SET_STAGES)[number]): string | null {
    if (stage === 'enrich') return versionsOf(plugins.enrichers().map(e => e.pluginId))
    if (stage === 'validate') return versionsOf(plugins.validators().map(v => v.pluginId))
    return versionsOf(plugins.searchProviders().map(p => p.pluginId))
  }

  async function markProcessing(assetId: string, stage: PipelineStage): Promise<void> {
    if (processing.has(assetId)) return
    processing.add(assetId)
    const failed = !!prep("SELECT 1 FROM jobs INDEXED BY jobs_asset WHERE asset_id = ? AND kind = 'process' AND status = 'failed' LIMIT 1").get(assetId)
    await safe('setProcessing', () => deps.setProcessing(assetId, { processing: true, failed, stage }))
  }

  async function settleAsset(assetId: string): Promise<void> {
    const left = prep("SELECT COUNT(*) FROM jobs INDEXED BY jobs_asset WHERE asset_id = ? AND kind = 'process' AND status IN ('queued', 'running')").pluck().get(assetId) as number
    if (left > 0 || !processing.has(assetId)) return
    processing.delete(assetId)
    const failedRow = prep("SELECT stage, error FROM jobs INDEXED BY jobs_asset WHERE asset_id = ? AND kind = 'process' AND status = 'failed' ORDER BY updated_at DESC LIMIT 1").get(assetId) as { stage: PipelineStage; error: string | null } | undefined
    await safe('setProcessing', () => deps.setProcessing(assetId, failedRow
      ? { processing: false, failed: true, stage: failedRow.stage, ...(failedRow.error != null ? { error: messageSource(failedRow.error) } : {}) }
      : { processing: false, failed: false }))
  }

  /**
   * Assets with work not yet written to the table, for overview's busy count. Small backlogs are checked against the
   * assets already busy; a big one (a first open) is counted as is — it is all new assets then.
   */
  function pendingAssetCount(): number {
    if (pendingAssets.size > 2000) return pendingAssets.size
    let n = 0
    for (const id of pendingAssets.keys()) if (!activeByAsset.has(id)) n++
    return n
  }

  function noteCompletion(stage: PipelineStage): void {
    const t = Date.now()
    const list = completions.get(stage) ?? []
    list.push(t)
    while (list.length && t - list[0]! > RATE_WINDOW_MS) list.shift()
    completions.set(stage, list)
  }

  async function runProcess(job: JobRow): Promise<void> {
    const assetId = job.asset_id!
    const stage = job.stage as PipelineStage
    await markProcessing(assetId, stage)
    let outcome: Outcome
    try {
      outcome = await execute(assetId, stage)
    } catch (e) {
      if (e instanceof RateLimited) {
        const at = Date.now() + e.waitMs
        update(job.id, { status: 'queued', run_after: at })
        wakeAt(at)
        await settleAsset(assetId)
        return
      }
      await failProcess(job, messageOf(e))
      await settleAsset(assetId)
      return
    }
    if (outcome.status === 'gone') {
      forgetNow(assetId)
      deleteJobs('DELETE FROM jobs WHERE id = ?', job.id)
      processing.delete(assetId)
      return
    }
    const cancelled = cancelledRunning.has(job.id)
    const status = cancelled ? 'cancelled' : outcome.status
    const hash = assetRow(assetId)?.hash ?? null
    const waiting = status === 'waiting-renderer'
    update(job.id, { status, error: waiting ? job.error : null, run_after: 0, plugin: outcome.plugin ?? null, progress: null,
      params_json: waiting ? renderParams(failureReasonOf(job.params_json)) : null })
    if (status === 'done' || status === 'skipped') {
      recordState(assetId, stage, hash, outcome.refs, outcome.plugin)
      deleteJobs("DELETE FROM jobs INDEXED BY jobs_asset WHERE kind = 'process' AND asset_id = ? AND stage = ? AND id != ? AND status IN ('done', 'skipped', 'failed', 'cancelled')", assetId, stage, job.id)
      if (job.error != null) await clearFailure(assetId, stage, job)
      if (stage === 'probe' && status === 'done') recheckMembers(assetId)
      noteCompletion(stage)
      if (job.error != null || job.attempts > 0) emitJob(job.id) // recovered after a failure: right away
      else announceCompletion(job.id)
    } else emitJob(job.id)
    await settleAsset(assetId)
  }

  async function failProcess(job: JobRow, message: TaskMessage): Promise<void> {
    const error = encodeMessage(message)
    const assetId = job.asset_id!
    const stage = job.stage as PipelineStage
    const attempts = job.attempts + 1
    if (attempts <= MAX_RETRIES && !cancelledRunning.has(job.id)) {
      const delay = retryDelays[Math.min(attempts - 1, retryDelays.length - 1)] ?? 0
      const at = Date.now() + delay
      update(job.id, { status: 'queued', attempts, error, params_json: null, run_after: at })
      wakeAt(at)
      log.info('stage failed; will retry', { asset: assetId, stage, attempt: attempts, delayMs: delay, error: messageSource(error) })
      return
    }
    update(job.id, { status: cancelledRunning.has(job.id) ? 'cancelled' : 'failed', attempts, error, params_json: null, retryable: 1 })
    const failure = jobFailure(error)
    log.warn('stage failed', { asset: assetId, stage, attempts, error: failure.error })
    await raiseFailure(assetId, stage, failure)
    if (stage === 'thumbnail') { const a = assetRow(assetId); if (a) await safe('setThumbState', () => setThumbState(a, 'failed')) }
    emitJob(job.id)
  }

  /** Only this asset's failed stages are candidates. SQL text equality would miss legacy rows and revised translations. */
  function otherFailure(assetId: string, stage: PipelineStage, failure: JobFailure) {
    const rows = prep(`SELECT stage, error, params_json FROM jobs INDEXED BY jobs_asset
      WHERE kind = 'process' AND asset_id = ? AND status = 'failed' AND stage != ? AND error IS NOT NULL`)
      .all(assetId, stage) as Array<{ stage: PipelineStage; error: string; params_json: string | null }>
    for (const row of rows) {
      const other = jobFailure(row.error, row.params_json)
      if (sameFailure(failure, other)) return { stage: row.stage, failure: other }
    }
  }

  function reportFailure(assetId: string, stage: PipelineStage, { error, ...details }: JobFailure) {
    return safe('pipelineIssue', () => deps.pipelineIssue(assetId, stage, error, details))
  }

  /** An unplayable video can fail both thumbnail and summary renders: one cause, one issue. */
  async function raiseFailure(assetId: string, stage: PipelineStage, failure: JobFailure): Promise<void> {
    const same = otherFailure(assetId, stage, failure)
    if (same) { log.info('stage failed for the same cause as another; no second issue', { asset: assetId, stage, as: same.stage }); return }
    await reportFailure(assetId, stage, failure)
  }

  /** When the stage recovers, report any folded failure with the surviving stage's own message. */
  async function clearFailure(assetId: string, stage: PipelineStage, previous: Pick<JobRow, 'error' | 'params_json'>): Promise<void> {
    if (previous.error == null) return
    await safe('pipelineIssue', () => deps.pipelineIssue(assetId, stage, null))
    const folded = otherFailure(assetId, stage, jobFailure(previous.error, previous.params_json))
    if (folded) await reportFailure(assetId, folded.stage, folded.failure)
  }

  /**
   * pipeline-and-cache.md「触发条件」: when a design object's content changed (its target size is in the document),
   * the assets that belong to it are checked again.
   */
  function recheckMembers(assetId: string): void {
    const members = prep("SELECT from_id FROM relations WHERE type = 'belongs' AND to_id = ?").pluck().all(assetId) as string[]
    if (members.length === 0) return
    addPending(members.map(id => ({ id, stages: ['validate'] as PipelineStage[], priority: PRIORITY.recent })))
    log.info('design object changed: re-checking its members', { asset: assetId, members: members.length })
  }

  function forgetNow(assetId: string): void {
    deleteJobs("DELETE FROM jobs INDEXED BY jobs_asset WHERE kind = 'process' AND asset_id = ? AND status != 'running'", assetId)
    prep('DELETE FROM pipeline_stages WHERE asset_id = ?').run(assetId)
    forgetInputs(assetId)
  }

  /* ───────────── stale work after restarts and plugin changes ───────────── */

  function findStale(): void {
    const enabled = plugins.enabled()
    const current = new Map(enabled.map(p => [p.id, `${p.id}@${p.version}`]))
    const want = new Map<string, Set<PipelineStage>>()
    const add = (id: string, from: PipelineStage, only = false): void => {
      let set = want.get(id)
      if (!set) want.set(id, (set = new Set()))
      for (const s of only ? [from] : PIPELINE_STAGES.slice(stageIndex(from))) set.add(s)
    }
    // A format-driven stage ran with a plugin version that is no longer the enabled one (or the plugin is gone).
    const rows = prep(`SELECT asset_id, stage, plugin FROM pipeline_stages WHERE plugin IS NOT NULL AND stage NOT IN ('enrich', 'validate', 'index')
        AND plugin NOT IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...current.values()])) as Array<{ asset_id: string; stage: PipelineStage; plugin: string }>
    for (const r of rows) {
      for (const p of r.plugin.split(',')) {
        const id = p.slice(0, p.lastIndexOf('@'))
        if (!current.has(id)) add(r.asset_id, 'identify')
        else if (current.get(id) !== p) add(r.asset_id, r.stage)
      }
    }
    // A v1 text record stays readable until the new summary is ready, even on a same-version plugin upgrade.
    const oldSummaries = prep(`SELECT c.asset_id, a.format FROM cache_files c JOIN assets a ON a.id = c.asset_id
        WHERE c.stage = 'summary' AND c.variant = 'text' AND a.missing = 0`).all() as Array<{ asset_id: string; format: string }>
    for (const r of oldSummaries) if (plugins.format(r.format)?.handler?.summarize) add(r.asset_id, 'summary', true)
    // Enrich / validate / index ran against another set of plugins than the enabled one (a search plugin upgraded,
    // added or removed — also while the server was down): redo that stage. Assets processed before without that
    // stage get it as well.
    for (const stage of SET_STAGES) {
      const set = stageSet(stage)
      for (const id of prep('SELECT asset_id FROM pipeline_stages WHERE stage = ? AND plugin IS NOT ?').pluck().all(stage, set) as string[]) add(id, stage, true)
      if (set !== null) {
        for (const id of prep(`SELECT a.id FROM assets a WHERE a.missing = 0 AND EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.asset_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.asset_id = a.id AND s.stage = ?)`).pluck().all(stage) as string[]) add(id, stage, true)
      }
    }
    // Unknown files an enabled plugin can now read; files whose plugin is no longer enabled.
    const exts = new Set(plugins.formats().filter(f => f.handler).flatMap(f => f.contribution.extensions))
    for (const r of prep("SELECT id, ext FROM assets WHERE format = 'unknown' AND missing = 0").all() as Array<{ id: string; ext: string }>) {
      if (exts.has(r.ext)) add(r.id, 'identify')
    }
    for (const id of prep('SELECT id FROM assets WHERE plugin IS NOT NULL AND missing = 0 AND plugin NOT IN (SELECT value FROM json_each(?))').pluck().all(JSON.stringify([...current.keys()])) as string[]) add(id, 'identify')
    // Content changed since identification, or never processed at all.
    for (const id of prep(`SELECT s.asset_id FROM pipeline_stages s JOIN assets a ON a.id = s.asset_id
        WHERE s.stage = 'identify' AND a.missing = 0 AND s.hash IS NOT a.hash`).pluck().all() as string[]) add(id, 'identify')
    for (const id of prep(`SELECT a.id FROM assets a WHERE a.missing = 0
        AND NOT EXISTS (SELECT 1 FROM pipeline_stages s WHERE s.asset_id = a.id) AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.asset_id = a.id)`).pluck().all() as string[]) add(id, 'identify')
    for (const [id, stages] of want) addPending([{ id, stages: PIPELINE_STAGES.filter(s => stages.has(s)), priority: PRIORITY.backlog }])
    if (want.size) log.info('re-queued stale work', { assets: want.size })
  }

  /**
   * Referenced assets changed while nobody watched: the cache keys of derive / thumbnail / summary changed. Compared
   * through deps.referencedHashes, the very input of the key (in the background: one call per asset with references).
   */
  async function findStaleReferences(): Promise<void> {
    const rows = prep(`SELECT asset_id, stage, refs FROM pipeline_stages WHERE stage IN ('derive', 'thumbnail', 'summary') AND plugin IS NOT NULL
        AND ((refs IS NOT NULL AND refs != '') OR asset_id IN (SELECT from_id FROM relations WHERE type = 'uses'))`).all() as Array<{ asset_id: string; stage: PipelineStage; refs: string | null }>
    const current = new Map<string, string>()
    let n = 0
    for (const r of rows) {
      if (stopped) return
      if (!current.has(r.asset_id)) {
        current.set(r.asset_id, [...await deps.referencedHashes(r.asset_id)].sort().join(','))
        if (++n % 500 === 0) await new Promise(res => setImmediate(res))
      }
      if (current.get(r.asset_id) !== (r.refs ?? '')) addPending([{ id: r.asset_id, stages: [r.stage], priority: PRIORITY.backlog }])
    }
    schedulePump()
  }

  /** Keys every current asset would have (thumbnail and summary variants, derivatives known here), among `wanted`. */
  async function ownersOf(wanted: Set<string>): Promise<Map<string, KeyOwner>> {
    const out = new Map<string, KeyOwner>()
    const withRefs = new Set(prep("SELECT DISTINCT from_id FROM relations WHERE type = 'uses'").pluck().all() as string[])
    const derived = new Map<string, string[]>()
    for (const r of prep("SELECT asset_id, variant FROM cache_files WHERE stage = 'derive'").all() as Array<{ asset_id: string; variant: string }>) {
      derived.set(r.asset_id, [...(derived.get(r.asset_id) ?? []), r.variant])
    }
    // the render-input line last worked out (browser renders of formats that report inputs, ADR-075 §11)
    const lines = new Map(prep('SELECT asset_id, line FROM render_inputs WHERE line IS NOT NULL').all().map(r => [(r as { asset_id: string }).asset_id, (r as { line: string }).line]))
    const check = (assetId: string, base: Omit<Parameters<typeof cacheKey>[0], 'variant' | 'stage'>): void => {
      const tryKey = (stage: PipelineStage, variant: string, inputs?: string): void => {
        const key = cacheKey({ ...base, stage, variant, inputs })
        if (wanted.has(key)) out.set(key, { assetId, stage, variant })
      }
      const line = lines.get(assetId)
      for (const v of THUMB_VARIANTS) { tryKey('thumbnail', v, line); tryKey('summary', v, line) }
      tryKey('summary', SUMMARY_TEXT)
      for (const v of derived.get(assetId) ?? []) tryKey('derive', v)
    }
    const rows = prep("SELECT id, hash, format, plugin, thumb_state, thumb_manual, aspect, badge, name, ext, missing, auxiliary FROM assets WHERE format != 'unknown'").all() as AssetRow[]
    let n = 0
    for (const a of rows) {
      const f = loadedFormat(a)
      if (!f) continue
      const refs = withRefs.has(a.id) ? await deps.referencedHashes(a.id) : []
      check(a.id, { hash: a.hash, refs, plugin: f.pluginId, version: f.pluginVersion })
      if (++n % 500 === 0) await new Promise(res => setImmediate(res))
    }
    // Trashed assets keep their renders for a restore (their references are gone from the index: none assumed).
    for (const t of prep('SELECT asset_id, format, meta_json FROM trash').all() as Array<{ asset_id: string; format: string; meta_json: string | null }>) {
      let hash: string | undefined
      try { hash = (JSON.parse(t.meta_json ?? '{}') as { hash?: string }).hash } catch { hash = undefined }
      const f = plugins.format(t.format)
      if (hash && f) check(t.asset_id, { hash, refs: [], plugin: f.pluginId, version: f.pluginVersion })
    }
    return out
  }


  /**
   * After plugins were enabled, disabled, installed, updated or removed while running: redo what that affects —
   * stages a changed plugin version ran (findStale), and for a newly arrived enricher, validator or search
   * provider that stage for every asset (so existing assets get enriched, checked, indexed).
   */
  function onPluginsChanged(change: { started: string[]; stopped: string[] }): void {
    log.info('plugins changed: looking for work to redo', { started: change.started, stopped: change.stopped })
    try { findStale() } catch (e) { log.warn('stale scan failed', { error: errMessage(e) }) }
    scheduleInputsCheck('plugins')
    schedulePump()
  }
  const offPlugins = extras.onChange?.(onPluginsChanged) ?? (() => {})
  // The search providers were emptied (QueryEngine.clearProviders): feed them every asset again.
  const offCleared = onProvidersCleared(db, () => {
    const ids = prep('SELECT id FROM assets WHERE missing = 0').pluck().all() as string[]
    addPending(ids.map(id => ({ id, stages: ['index'] as PipelineStage[], priority: PRIORITY.backlog })))
    log.info('search indexes cleared: re-feeding every asset', { assets: ids.length })
    schedulePump()
  })

  /** Clean the cache; renders adopted from sync complete the render tasks still waiting for them. */
  async function cleanWith(graceMs: number): Promise<CacheCleanResponse> {
    pruneCandidates()
    const r = await cache.clean(graceMs, ownersOf)
    for (const assetId of new Set(r.adopted.map(o => o.assetId))) {
      const a = assetRow(assetId)
      if (!a) continue
      for (const job of prep("SELECT * FROM jobs INDEXED BY jobs_asset WHERE kind = 'process' AND asset_id = ? AND status = 'waiting-renderer'").all(assetId) as JobRow[]) {
        await safe('adopt synced render', async () => { await completeFromCache(job, a, await deps.referencedHashes(assetId)) })
      }
    }
    return { removedBytes: r.removedBytes, removedFiles: r.removedFiles }
  }

  /* ───────────── creation jobs ───────────── */

  function resolveCreator(key: string): CreatorEntry | null {
    const all = plugins.creators()
    const exact = all.find(e => `${e.pluginId}:${e.creator.id}` === key)
    if (exact) return exact
    const bare = all.filter(e => e.creator.id === key)
    return bare.length === 1 ? bare[0]! : null
  }

  type CreateParams = CreateRunRequest & { locale?: Locale; finalized?: LocalizedMessage }
  const picks = new Lock()
  const picking = new Set<string>()

  interface StoredCandidate extends CandidateFile {
    size?: number
    pickedAssetId?: Guid
    pickedHash?: string
    pickedVersion?: number
  }

  function pluginTmpRoot(pluginId: string): string {
    const dir = path.join(library.paths.tmpDir, pluginId)
    fs.mkdirSync(dir, { recursive: true })
    if (fs.lstatSync(dir).isSymbolicLink()) throw new CoreError('validation_failed', msg`插件临时目录无效`)
    return fs.realpathSync(dir)
  }

  /** Enforce that every staged candidate file stays strictly inside the owning plugin's `tmpDir` (ADR-106). */
  function safeCandidatePath(pluginId: string, absPath: string): string {
    const root = pluginTmpRoot(pluginId)
    let real: string
    try { real = fs.realpathSync(absPath) }
    catch { throw new CoreError('not_found', msg`候选文件不存在：${path.basename(absPath)}`) }
    const rel = path.relative(root, real)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new CoreError('validation_failed', msg`候选文件必须位于插件临时目录内`)
    }
    if (!fs.statSync(real).isFile()) throw new CoreError('validation_failed', msg`候选必须是普通文件`)
    return real
  }

  function parseCandidates(row: JobRow): StoredCandidate[] {
    if (!row.candidates_json) return []
    try { return JSON.parse(row.candidates_json) as StoredCandidate[] } catch { return [] }
  }

  function parseCheckpoint(row: JobRow): Record<string, unknown> | null {
    if (!row.checkpoint_json) return null
    try { return JSON.parse(row.checkpoint_json) as Record<string, unknown> } catch { return null }
  }

  function cleanupCandidateFiles(pluginId: string, items: StoredCandidate[]): void {
    const root = pluginTmpRoot(pluginId)
    for (const item of items) {
      try {
        const real = fs.realpathSync(item.tempPath)
        const rel = path.relative(root, real)
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) fs.rmSync(real, { force: true })
      } catch { /* already gone */ }
    }
  }

  function pruneCandidates() {
    const protectedJobs = new Set<string>()
    for (const row of prep("SELECT params_json FROM jobs WHERE kind = 'create' AND status IN ('queued','running','waiting-pick','failed') AND params_json LIKE '%candidateRef%'").all() as JobRow[]) {
      try {
        for (const input of JSON.parse(row.params_json!).inputs) if (input.candidateRef) protectedJobs.add(input.candidateRef.jobId)
      } catch { /* unreadable legacy request */ }
    }
    const cutoff = new Date(Date.now() - 7 * DAY).toISOString()
    const rows = prep("SELECT * FROM jobs WHERE kind = 'create' AND candidates_json IS NOT NULL").all() as JobRow[]
    for (const r of rows) {
      if (!r.plugin || picking.has(r.id) || protectedJobs.has(r.id)) continue
      const items = parseCandidates(r)
      const expired = r.updated_at < cutoff
      if (expired) cleanupCandidateFiles(r.plugin, items)
      const available = items.filter(c => {
        if (c.pickedAssetId) return true
        if (expired) return false
        try { safeCandidatePath(r.plugin!, c.tempPath); return true } catch { return false }
      })
      if (available.length === items.length) continue
      update(r.id, { candidates_json: available.length ? JSON.stringify(available) : null,
        ...(!available.length && r.status === 'waiting-pick' ? { status: 'done', message: encodeMessage(msg`临时候选已清理`) } : {}) })
      emitJob(r.id)
    }
  }

  /** Provenance a creator run gives its outputs when they say nothing themselves: the creator and its parameters. */
  function defaultProvenance(entry: CreatorEntry, req: CreateRequest): ProvenanceInput {
    const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? (req.params as Record<string, unknown>) : undefined
    return { method: `${entry.pluginId}/${entry.creator.id}`, ...(params && Object.keys(params).length ? { params } : {}) }
  }

  /**
   * Registration for one run (create or action): through the kernel's channel; every output of the run carries the
   * same batch id in its provenance, and the run's inputs as source relations (ADR-070).
   */
  function registrar(jobId: string, owner: { pluginId: string; pluginVersion: string }, actor: string, signal: AbortSignal,
    run: { candidatePick?: boolean; versions?: ReturnType<typeof inputVersions>; provenance?: ProvenanceInput; inputs?: () => Promise<Array<{ id: Guid; role: string }>> } = {}): {
      register: (output: RegisterRequest) => Promise<AssetInfo>
      replaceAsset: (assetId: Guid, output: RegisterRequest) => Promise<AssetInfo>
    } {
    const batch = `bat_${jobId}`
    let chain: Promise<unknown> = Promise.resolve()
    const recordOutput = (assetId: Guid) => {
      const row = getJob(jobId)
      const outs = row ? (JSON.parse(row.outputs_json) as string[]) : []
      if (!outs.includes(assetId)) outs.push(assetId)
      update(jobId, { outputs_json: JSON.stringify(outs) })
      emitJob(jobId)
    }
    function withVersions(output: RegisterRequest) {
      const provenance = output.provenance ?? run.provenance
      if (!run.versions?.length || !provenance) return output
      return { ...output, provenance: { ...provenance, params: { ...provenance.params, inputVersions: run.versions } } }
    }
    const register = (output: RegisterRequest) => {
      const next = chain.then(async () => {
        if (signal.aborted) throw new CoreError('conflict', msg`任务已取消`)
        const res = await deps.register(withVersions(output), {
          ...(run.candidatePick && { candidatePick: true }),
          actor, pluginId: owner.pluginId, pluginVersion: owner.pluginVersion, batch,
          ...(run.provenance ? { provenance: run.provenance } : {}), ...(run.inputs ? { inputs: await run.inputs() } : {})
        })
        recordOutput(res.info.id)
        return res.info
      })
      chain = next.catch(() => {})
      return next
    }
    const replaceAsset = (assetId: Guid, output: RegisterRequest) => {
      const next = chain.then(async () => {
        if (signal.aborted) throw new CoreError('conflict', msg`任务已取消`)
        if (!deps.replaceAsset) throw new CoreError('unsupported', msg`当前内核版本不支持替换已有资产`)
        const res = await deps.replaceAsset(assetId, withVersions(output), {
          actor, pluginId: owner.pluginId, pluginVersion: owner.pluginVersion, batch,
          ...(run.provenance ? { provenance: run.provenance } : {}), ...(run.inputs ? { inputs: await run.inputs() } : {})
        })
        recordOutput(res.info.id)
        return res.info
      })
      chain = next.catch(() => {})
      return next
    }
    return { register, replaceAsset }
  }

  function launchCreate(jobId: string, entry: CreatorEntry, p: CreateParams, resolved: Pick<CreateRequest, 'inputs' | 'sourceInputs'>, actor: string, checkpoint: Record<string, unknown> | null = null): void {
    const ctl = new AbortController()
    const delivery: CreateDelivery = p.delivery ?? 'auto'
    const request: CreateRequest = {
      ...(p.locale ? { locale: p.locale } : {}),
      params: p.params,
      ...resolved,
      ...(p.folder !== undefined ? { folder: p.folder } : {}),
      delivery,
      ...(p.replaceAssetId ? { replaceAssetId: p.replaceAssetId } : {}),
      ...(p.dryRun ? { dryRun: true } : {}),
      actor
    }
    const reg = registrar(jobId, entry, actor, ctl.signal, {
      provenance: defaultProvenance(entry, request),
      versions: inputVersions(p.inputs ?? []), inputs: async () => assetSources(p.inputs)
    })
    const ctx: JobContext = {
      id: jobId,
      signal: ctl.signal,
      delivery,
      ...(p.replaceAssetId ? { replaceAssetId: p.replaceAssetId } : {}),
      checkpoint,
      progress(value, message, action) {
        if (ctl.signal.aborted) return
        const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
        update(jobId, {
          progress: v,
          ...(message !== undefined ? { message: p.finalized
            ? encodeMessage(joinMessages([p.finalized, message == null ? '' : pluginMessage(message)].filter(Boolean)))
            : message == null ? null : encodeMessage(pluginMessage(message)) } : {}),
          ...(action !== undefined ? { action_json: action ? JSON.stringify(action) : null } : {})
        })
        emitJob(jobId)
      },
      async saveCheckpoint(state: Record<string, unknown>) {
        if (ctl.signal.aborted) return
        update(jobId, { checkpoint_json: JSON.stringify(state) })
      },
      async stageCandidates(items: CandidateFile[]) {
        if (ctl.signal.aborted) throw new CoreError('conflict', msg`任务已取消`)
        if (!items.length || new Set(items.map(c => c.cid)).size !== items.length) {
          throw new CoreError('validation_failed', msg`候选列表必须非空，标识不能重复`)
        }
        const stored: StoredCandidate[] = []
        for (const it of items) {
          const real = safeCandidatePath(entry.pluginId, it.tempPath)
          const st = fs.statSync(real)
          let meta = it.meta
          if (it.inspect) {
            const name = path.basename(real)
            const head = Buffer.alloc(Math.min(st.size, 65536))
            const fd = await fs.promises.open(real, 'r')
            try { await fd.read(head, 0, head.length, 0) } finally { await fd.close() }
            const ref = { absPath: real, path: name, name, ext: path.extname(name), size: st.size, head, bundle: false }
            const identified = await plugins.identify(ref)
            const fmt = identified && plugins.format(identified.format)
            const probe = fmt?.handler?.probe
            if (probe && fmt) {
              const file: AssetFile = { ...ref, id: jobId, hash: await hashFile(real), stage: 'production', tech: {}, views: null,
                read: () => fs.promises.readFile(real), readSlot: async () => null, relations: [] }
              const result = await plugins.invoke(fmt.pluginId, 'probe', () => probe(file))
              meta = { ...meta, ...result.tech }
            }
          }
          stored.push({ ...it, meta, tempPath: real, size: st.size })
        }
        ctl.signal.throwIfAborted()
        update(jobId, { status: 'waiting-pick', progress: 1, candidates_json: JSON.stringify(stored), checkpoint_json: null })
        emitJob(jobId)
      },
      register: reg.register,
      replaceAsset: reg.replaceAsset
    }
    const done = waitForSlot(entry.pluginId, ctl.signal)
      .then(() => plugins.invoke(entry.pluginId, `create:${entry.creator.id}`, () => entry.creator.run(request, ctx)))
      .then(() => {
        const row = getJob(jobId)
        if (!row || row.status === 'cancelled' || row.status === 'waiting-pick') return
        update(jobId, { status: 'done', progress: 1, checkpoint_json: null })
      })
      .catch((e: unknown) => {
        const row = getJob(jobId)
        if (!row || row.status === 'cancelled') return
        if (shuttingDown && row.checkpoint_json) return
        update(jobId, { status: 'failed', error: encodeMessage(shuttingDown ? msg`服务停止，任务中断` : messageOf(e)), retryable: 1 })
      })
      .finally(() => { creates.delete(jobId); emitJob(jobId) })
    creates.set(jobId, { ctl, done })
  }

  /* ───────────── action jobs (K11) ───────────── */

  function resolveAction(key: string): { pluginId: string; pluginVersion: string; action: Action } | null {
    const versions = new Map(plugins.enabled().map(p => [p.id, p.version]))
    const all = plugins.actions().map(a => ({ ...a, pluginVersion: versions.get(a.pluginId) ?? '0.0.0' }))
    const exact = all.find(e => `${e.pluginId}:${e.action.id}` === key)
    if (exact) return exact
    const bare = all.filter(e => e.action.id === key)
    return bare.length === 1 ? bare[0]! : null
  }

  interface ActionParams { ids: Guid[]; target?: Guid; params?: unknown; locale?: Locale }

  // The surrounding error may use an English fallback even when the plugin has a Japanese or Korean title.
  function actionText(pluginId: string, text: string, locale: Locale = 'zh-CN'): string {
    const info = opts.pluginInfo?.(pluginId)
    return localizeText(text, locale, info?.l10n, info?.sourceLocale)
  }

  function actionTarget({ pluginId, action }: { pluginId: string; action: Action }, id?: Guid, locale?: Locale): AssetSummary | undefined {
    if (action.target === undefined) return
    if (!validActionTarget(action.target)) {
      throw new CoreError('validation_failed', msg`插件 ${pluginId} 的动作 ${action.id} 声明的目标不合要求`)
    }
    if (!id) throw new CoreError('validation_failed', msg`「${actionText(pluginId, action.title, locale)}」需要一个目标资产`)
    const target = query.summaries([id])[0]
    if (!target) {
      if (prep('SELECT 1 FROM trash WHERE asset_id = ?').get(id)) throw new CoreError('validation_failed', msg`目标资产在回收站里：${id}`)
      throw new CoreError('not_found', msg`资产不存在：${id}`, { id })
    }
    if (target.flags.includes('missing')) throw new CoreError('not_found', msg`资产不存在：${id}`, { id })
    if (!action.target.formats.includes(target.format)) {
      const reason = msg`目标资产的格式是 ${target.format}，需要 ${action.target.formats.join(', ')}`
      throw new CoreError('validation_failed', action.target.title ? msg`「${actionText(pluginId, action.target.title, locale)}」：${reason}` : reason)
    }
    return target
  }

  function actionSelection(entry: { pluginId: string; action: Action }, ids: Guid[], locale?: Locale): AssetSummary[] {
    const found = new Map(query.summaries(ids).map(s => [s.id, s]))
    const missing = ids.find(id => !found.has(id))
    if (missing) throw new CoreError('not_found', msg`资产不存在：${missing}`, { id: missing })
    const selection = ids.map(id => found.get(id)!)
    let ok = false
    try { ok = !!entry.action.appliesTo(selection) } catch (e) { log.warn('action appliesTo threw', { action: entry.action.id, error: errMessage(e) }) }
    if (!ok) throw new CoreError('validation_failed', msg`「${actionText(entry.pluginId, entry.action.title, locale)}」不适用于所选资产`)
    return selection
  }

  /** A single plugin message keeps its source language (or plain text). Only multi-line results need joining. */
  function encodeLines(lines: TaskMessage[]): string | null {
    if (!lines.length) return null
    return encodeMessage(lines.length === 1 ? lines[0]! : joinMessages(lines))
  }

  function launchAction(jobId: string, entry: { pluginId: string; pluginVersion: string; action: Action }, p: ActionParams, selection: AssetSummary[], actor: string, target?: AssetSummary): void {
    // Snapshot the authorized ids before handing mutable objects to plugin code.
    const guard = target ? { id: target.id, formats: [...entry.action.target!.formats] } : undefined
    const writable = [...selection, ...(target ? [target] : [])].map(a => ({ ...a }))
    const ctl = new AbortController()
    const { register } = registrar(jobId, entry, actor, ctl.signal, { provenance: { method: `${entry.pluginId}/${entry.action.id}` } })
    const actionLog = opts.log.child(`plugin.${entry.pluginId}`)
    const done = waitForSlot(entry.pluginId, ctl.signal)
      .then(() => plugins.invoke(entry.pluginId, `action:${entry.action.id}`, () => entry.action.run(selection, p.params ?? null, { ...(p.locale ? { locale: p.locale } : {}), ...(target ? { target } : {}), actor, log: actionLog, signal: ctl.signal })))
      .then(async result => {
        for (const output of result?.assets ?? []) await register(output)
        const replaced = await commitReplacements(jobId, plugins.manifestText?.(entry.pluginId, entry.action.title) ?? entry.action.title, result?.replace ?? [], writable, actor, ctl.signal, guard)
        const row = getJob(jobId)
        if (!row || row.status === 'cancelled') return
        const output = result?.message == null ? null : pluginMessage(result.message)
        const message = encodeLines(output ? [output, ...replaced.lines] : replaced.lines)
        if (replaced.failed.length) {
          update(jobId, { status: 'failed', progress: 1, error: encodeLines(replaced.failed), retryable: 1, ...(message ? { message } : {}) })
          return
        }
        update(jobId, { status: 'done', progress: 1, ...(message ? { message } : {}) })
      })
      .catch((e: unknown) => {
        const row = getJob(jobId)
        if (!row || row.status === 'cancelled') return
        const permanent = !shuttingDown && e instanceof Error && 'retryable' in e && e.retryable === false
        update(jobId, { status: 'failed', error: encodeMessage(shuttingDown ? msg`服务停止，任务中断` : messageOf(e)), retryable: permanent ? 0 : 1 })
      })
      .finally(() => { creates.delete(jobId); emitJob(jobId) })
    creates.set(jobId, { ctl, done })
  }

  /**
   * An action's `replace` entries (ActionResult.replace): each a「替换内容」of a selected asset or target through the
   * service, by the action's actor, one after the other; an entry that fails (or names an asset outside the
   * authorized set) does not stop the others. Returns a line per entry for the job's message, and the failed ones.
   */
  async function commitReplacements(jobId: string, title: string | LocalizedMessage, entries: readonly ActionReplacement[], writable: AssetSummary[],
    actor: string, signal: AbortSignal, guard?: { id: Guid; formats: string[] }): Promise<{ lines: TaskMessage[]; failed: TaskMessage[] }> {
    const lines: TaskMessage[] = []
    const failed: TaskMessage[] = []
    if (!entries.length) return { lines, failed }
    const allowed = new Map(writable.map(a => [a.id, a]))
    const fail = (line: TaskMessage) => { lines.push(line); failed.push(line) }
    for (const r of entries) {
      const asset = allowed.get(r?.id as Guid)
      if (!asset) { fail(msg`没有写回 ${String(r?.id)}：不是这次选中的资产，也不是这次的目标资产`); continue }
      if (signal.aborted) { fail(msg`没有写回 ${asset.path}：任务已取消`); continue }
      if (typeof r.data !== 'string' && !(r.data instanceof Uint8Array)) { fail(msg`没有写回 ${asset.path}：data 要是字符串或 Uint8Array`); continue }
      if (r.ifHash !== undefined && (typeof r.ifHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(r.ifHash))) {
        fail(msg`没有写回 ${asset.path}：ifHash 要写成 sha256:<64 位小写十六进制>（动作读到的文件内容的哈希）`)
        continue
      }
      if (!deps.replaceContent) { fail(msg`没有写回 ${asset.path}：当前内核版本不支持替换内容`); continue }
      try {
        const data = typeof r.data === 'string' ? new TextEncoder().encode(r.data) : r.data
        const isTarget = guard?.id === asset.id
        const options = { ...(r.ifHash !== undefined ? { ifHash: r.ifHash } : {}), ...(isTarget ? { targetFormats: guard.formats } : {}) }
        const written = await deps.replaceContent(asset.id, { name: asset.name, data }, r.note == null ? title : pluginMessage(r.note), { actor, isLocal: true }, options)
        lines.push(msg`已写回 ${isTarget ? written.path : asset.path}`)
        const row = getJob(jobId)
        const outs = row ? (JSON.parse(row.outputs_json) as string[]) : []
        if (!outs.includes(asset.id)) update(jobId, { outputs_json: JSON.stringify([...outs, asset.id]) })
      } catch (e) {
        // changed after the action read it (the ifHash refusal: its conflict carries the hash found on disk): the
        // kernel's sentence names the file, says it was not written and what to do. Any other refusal — a conflict
        // too (an unreadable sidecar, one now another asset's) — is said like every refused entry, with its reason.
        const stale = e instanceof CoreError && e.code === 'conflict' && r.ifHash !== undefined && !!e.details && Object.prototype.hasOwnProperty.call(e.details, 'hash')
        fail(stale ? messageOf(e) : msg`没有写回 ${asset.path}：${messageOf(e)}`)
      }
    }
    emitJob(jobId)
    return { lines, failed }
  }

  function retryAction(r: JobRow): void {
    if (r.status === 'running' || r.status === 'queued') return
    const entry = r.creator ? resolveAction(r.creator) : null
    if (!entry) {
      update(r.id, { status: 'failed', error: encodeMessage(msg`动作所在的插件已不可用`), retryable: 0, ...runReasonFields(r, 'plugin-missing') })
      emitJob(r.id)
      return
    }
    let p: ActionParams
    try { p = JSON.parse(r.params_json ?? '{}') as ActionParams } catch { p = { ids: [] } }
    let selection: AssetSummary[]
    let target: AssetSummary | undefined
    try {
      selection = actionSelection(entry, p.ids ?? [], p.locale)
      target = actionTarget(entry, p.target, p.locale)
    }
    catch (e) { update(r.id, { status: 'failed', error: encodeMessage(messageOf(e)), retryable: 0, ...runReasonFields(r) }); emitJob(r.id); return }
    update(r.id, { status: 'running', attempts: r.attempts + 1, error: null, ...runReasonFields(r), progress: 0, message: null })
    launchAction(r.id, entry, p, selection, r.by ?? 'user:unnamed', target)
    emitJob(r.id)
  }

  /* ───────────── render worker ───────────── */

  const refsKey = (refs: readonly string[]): string => [...refs].sort().join(',')
  /** The plugin (id@version) a render is made for: part of its cache key. */
  const renderPlugin = (a: AssetRow): string => { const f = loadedFormat(a); return `${f?.pluginId ?? a.plugin ?? 'unknown'}@${f?.pluginVersion ?? '0.0.0'}` }

  /** Keep a failure reason across leases without carrying a stale lease into the next attempt. */
  function renderParams(failureReason?: string, lease?: { hash: string; refs: string; plugin: string; inputs: string }): string | null {
    return failureReason !== undefined || lease ? JSON.stringify({ failureReason, lease }) : null
  }

  /** A render that failed (in the browser, or the plugin could not say what it reads): retry later, or fail. */
  async function failRender(row: JobRow, a: AssetRow, message: TaskMessage, retryable: boolean, reason?: string): Promise<void> {
    const error = encodeMessage(message)
    const params_json = renderParams(reason)
    const stage = row.stage as PipelineStage
    const attempts = row.attempts + 1
    if (retryable && attempts <= MAX_RETRIES) {
      // Retry automatically, with growing intervals, like any other stage (P2-15).
      const delay = retryDelays[Math.min(attempts - 1, retryDelays.length - 1)] ?? 0
      update(row.id, { attempts, error, retryable: 1, run_after: Date.now() + delay, params_json })
      const wake = setTimeout(() => { if (!stopped) emitJob(row.id) }, delay + 1)
      wake.unref?.()
      log.info('render failed; will retry', { job: row.id, attempt: attempts, delayMs: delay, error: messageSource(error) })
      return
    }
    update(row.id, { status: 'failed', attempts, error, retryable: retryable ? 1 : 0, run_after: 0, params_json })
    await raiseFailure(a.id, stage, jobFailure(error, params_json))
    if (stage === 'thumbnail') await safe('setThumbState', () => setThumbState(a, 'failed'))
    emitJob(row.id)
  }

  /** A render that is already in the cache for the current key (synced from another machine): use it, no browser. */
  async function completeFromCache(job: JobRow, a: AssetRow, refs: string[]): Promise<boolean> {
    const f = loadedFormat(a)
    if (!f) return false
    const stage = job.stage as PipelineStage
    const ri = await renderInputsNow(a, f)
    const base = { hash: a.hash, refs, plugin: f.pluginId, version: f.pluginVersion, stage, inputs: ri?.line }
    const plugin = `${f.pluginId}@${f.pluginVersion}`
    if (stage === 'thumbnail') {
      const hit = cached(a.id, base, RENDER_PARTS.filter(v => v !== 'turnaround'))
      if (!hit.thumb) return false
      cache.retain(a.id, 'thumbnail', Object.keys(hit))
      await deps.applyThumbnails(a.id, hit, a.aspect)
    } else {
      const hit = cached(a.id, base, RENDER_PARTS)
      if (Object.keys(hit).length === 0) return false
    }
    keepInputs(a.id, ri)
    update(job.id, { status: 'skipped', error: null, run_after: 0, params_json: null, plugin })
    recordState(a.id, stage, a.hash, refs, plugin)
    if (job.error != null) await clearFailure(a.id, stage, job)
    emitJob(job.id)
    log.info('render taken from the synced cache', { asset: a.id, stage })
    return true
  }

  /** Merge tech read in the browser into the index (FBX's full info); true when a value changed. */
  async function mergeTech(a: AssetRow, pluginId: string, extra: Record<string, number | string | boolean>): Promise<boolean> {
    const tech: Record<string, number | string | boolean> = {}
    for (const r of prep('SELECT key, num, txt FROM tech WHERE asset_id = ?').all(a.id) as Array<{ key: string; num: number | null; txt: string | null }>) {
      if ((r.txt === 'true' || r.txt === 'false') && (r.num === 1 || r.num === 0)) tech[r.key] = r.txt === 'true'
      else if (r.num != null) tech[r.key] = r.num
      else if (r.txt != null) tech[r.key] = r.txt
    }
    const probe = prep('SELECT refs_json, text FROM probe WHERE asset_id = ?').get(a.id) as { refs_json: string | null; text: string | null } | undefined
    const analysis = prep('SELECT json FROM analysis WHERE asset_id = ? AND plugin = ?').pluck().get(a.id, pluginId) as string | undefined
    const parse = <T>(raw: string | null | undefined): T | undefined => { try { return raw ? (JSON.parse(raw) as T) : undefined } catch { return undefined } }
    const refs = parse<string[]>(probe?.refs_json)
    const an = parse<Record<string, unknown>>(analysis)
    const result: ProbeResult = {
      tech: { ...tech, ...extra },
      ...(a.badge ? { badge: a.badge } : {}),
      ...(an ? { analysis: an } : {}),
      ...(refs ? { references: refs } : {}),
      ...(probe?.text ? { text: probe.text } : {}),
      auxiliary: a.auxiliary !== 0,
      ...(a.aspect != null ? { aspect: a.aspect } : {})
    }
    const changed = Object.entries(extra).some(([k, v]) => tech[k] !== v)
    if (changed) await deps.applyProbe(a.id, pluginId, result)
    return changed
  }

  /* ───────────── the Pipeline ───────────── */

  const pipeline: PipelineImpl = {
    start() {
      if (started) return
      started = true
      stopped = false
      shuttingDown = false
      ensureJobColumns(db)
      prep("UPDATE jobs SET status = 'queued', updated_at = ? WHERE kind = 'process' AND status = 'running'").run(now())
      prep("UPDATE jobs SET run_after = 0 WHERE kind = 'process' AND status = 'queued' AND run_after > 0").run()
      prep("UPDATE jobs SET run_after = 0 WHERE status = 'waiting-renderer'").run()
      // ADR-107: create jobs with a persisted remote task checkpoint resume automatically without double-charging.
      const resumable = prep("SELECT * FROM jobs WHERE kind = 'create' AND status IN ('queued', 'running') AND checkpoint_json IS NOT NULL").all() as JobRow[]
      prep("UPDATE jobs SET status = 'failed', error = ?, retryable = 1, updated_at = ? WHERE kind IN ('create', 'action') AND status IN ('queued', 'running') AND (kind = 'action' OR checkpoint_json IS NULL)")
        .run(encodeMessage(msg`服务重启，任务中断`), now())
      rebuildCounters()
      pruneCandidates()
      for (const r of resumable) resumeCheckpointedCreate(r)
      try { findStale() } catch (e) { log.error('stale scan failed', { error: errMessage(e) }) }
      track(findStaleReferences().catch(e => log.warn('reference check failed', { error: errMessage(e) })))
      // render inputs: files changed and settings changed while nobody watched, then whatever changes from now on
      offInputEvents?.()
      offInputEvents = events.on(library.id, onLibraryEvent)
      scheduleInputsCheck('start', 0)
      if (cleanInterval > 0) {
        const clean = (): void => { void cleanWith(DAY).catch(e => log.warn('cache cleanup failed', { error: errMessage(e) })) }
        cleanTimer = setInterval(clean, cleanInterval)
        cleanTimer.unref?.()
        // The first cleanup runs once the start-up scan has finished (the index then knows every asset).
        offScan?.()
        offScan = events.on(library.id, (type, data) => {
          const d = data as { running?: boolean; phase?: string }
          if (type !== 'scan.progress' || d.running || d.phase !== 'done') return
          offScan?.()
          offScan = null
          clean()
        })
      }
      schedulePump()
    },

    async stop() {
      stopped = true
      shuttingDown = true
      if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null }
      if (cleanTimer) { clearInterval(cleanTimer); cleanTimer = null }
      if (completionTimer) { clearTimeout(completionTimer); completionTimer = null }
      offScan?.()
      offScan = null
      offInputEvents?.()
      offInputEvents = null
      if (inputsTimer) { clearTimeout(inputsTimer); inputsTimer = null; inputsSettle?.(); inputsSettle = null }
      offPlugins()
      offCleared()
      for (const c of creates.values()) c.ctl.abort()
      const all = [...running.values(), ...[...creates.values()].map(c => c.done)]
      await Promise.race([Promise.allSettled(all), new Promise(r => setTimeout(r, 10_000).unref?.())])
      started = false
    },

    enqueue(id, stages, o = {}) {
      const list = stages === 'all' ? [...PIPELINE_STAGES] : PIPELINE_STAGES.filter(s => stages.includes(s))
      if (list.length === 0) return
      const priority = o.priority ?? (o.reason && BACKLOG_REASONS.has(o.reason) ? PRIORITY.backlog : PRIORITY.recent)
      addPending([{ id, stages: list, priority }])
      schedulePump()
    },

    forget(id) {
      const keep = pending.filter(it => it.id !== id)
      if (keep.length !== pending.length) { const all = takePending(pending.length); addPending(all.filter(it => it.id !== id)) }
      forgetNow(id)
      processing.delete(id)
    },

    yieldToScan(on) {
      if (scanYield === on) return
      scanYield = on
      if (!on) schedulePump()
    },

    markVisible(ids) {
      if (!ids.length) return
      const visible = new Set(ids)
      for (const it of pending) if (visible.has(it.id)) it.priority = Math.max(it.priority, PRIORITY.visible)
      prep("UPDATE jobs SET priority = MAX(priority, ?) WHERE asset_id IN (SELECT value FROM json_each(?)) AND status IN ('queued', 'waiting-renderer')")
        .run(PRIORITY.visible, JSON.stringify(ids))
      schedulePump()
    },

    overview(): JobsResponse {
      // Never writes the backlog first (that can be 800 000 rows right after a first open): pending work is added
      // from its tallies — queued per stage, and every pending asset counted as busy.
      // Another connection committed (it would have bypassed the counters): recount.
      if ((db.pragma('data_version', { simple: true }) as number) !== countersVersion) rebuildCounters()
      const count = (kind: string, stage: string, status: string): number => Math.max(0, jobCounts.get(`${kind}|${stage}|${status}`) ?? 0)
      const formats = plugins.formats()
      const handles: Record<PipelineStage, boolean> = {
        identify: formats.some(f => f.handler),
        probe: formats.some(f => f.handler?.probe),
        derive: formats.some(f => f.handler?.derive),
        thumbnail: formats.some(f => f.contribution.thumbnail === 'browser' || f.handler?.thumbnail),
        summary: formats.some(f => f.contribution.thumbnail === 'browser' || f.handler?.summarize),
        enrich: plugins.enrichers().length > 0,
        validate: plugins.validators().length > 0,
        index: plugins.searchProviders().length > 0
      }
      const t = Date.now()
      const stages: StageStats[] = PIPELINE_STAGES.map(stage => {
        const n = (status: string): number => count('process', stage, status)
        const recent = (completions.get(stage) ?? []).filter(x => t - x <= RATE_WINDOW_MS).length
        return { stage, queued: n('queued') + Math.max(0, pendingStages.get(stage) ?? 0), running: n('running'), done: n('done'), failed: n('failed'), skipped: n('skipped'), rate: recent / (RATE_WINDOW_MS / 60_000), idle: !handles[stage] }
      })
      const waitingRender = waitingByAsset.size
      const busyAssetCount = activeByAsset.size
      const runningCreates = ['create', 'action'].reduce((sum, k) => sum + count(k, '', 'queued') + count(k, '', 'running'), 0)
      const rows = (sql: string): JobInfo[] => (prep(sql).all() as JobRow[]).map(info)
      return {
        stages,
        waitingRender,
        busy: busyAssetCount + pendingAssetCount() + runningCreates,
        scan: { running: false, phase: 'idle', done: 0, total: 0 },
        failed: rows("SELECT * FROM jobs INDEXED BY q_jobs_failed WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 200"),
        creates: rows("SELECT * FROM jobs INDEXED BY q_jobs_runs WHERE kind IN ('create', 'action') ORDER BY created_at DESC LIMIT 50"),
        processing: rows("SELECT * FROM jobs WHERE kind = 'process' AND status = 'running' ORDER BY updated_at DESC LIMIT 100")
      }
    },

    job(id) {
      const r = getJob(id)
      return r ? info(r) : null
    },

    cancel(id) {
      if (picking.has(id)) throw new CoreError('conflict', msg`候选正在定稿`)
      const r = getJob(id)
      if (!r) throw new CoreError('not_found', msg`没有这个任务`)
      if (r.kind === 'create' || r.kind === 'action') {
        if (r.status === 'queued' || r.status === 'running' || r.status === 'waiting-pick') {
          if (r.status === 'waiting-pick' && r.plugin) {
            const items = parseCandidates(r)
            cleanupCandidateFiles(r.plugin.split('@')[0]!, items)
          }
          update(id, { status: 'cancelled', checkpoint_json: null, candidates_json: null })
          creates.get(id)?.ctl.abort()
          emitJob(id)
        }
        return
      }
      if (r.status === 'running') { cancelledRunning.add(id); return }
      if (r.status === 'queued' || r.status === 'waiting-renderer' || r.status === 'failed') {
        update(id, { status: 'cancelled' })
        emitJob(id)
        if (r.asset_id) void settleAsset(r.asset_id)
      }
    },

    retry(req) {
      flush()
      const requeue = (rows: JobRow[]): void => {
        const at = now()
        for (const r of rows) {
          if (r.kind === 'create') { retryCreate(r); continue }
          if (r.kind === 'action') { retryAction(r); continue }
          if (r.status === 'running' || r.status === 'queued') continue
          prep("UPDATE jobs SET status = 'queued', attempts = 0, run_after = 0, priority = MAX(priority, ?), created_at = ?, updated_at = ? WHERE id = ?")
            .run(PRIORITY.recent, at, at, r.id)
          bump(r, -1)
          bump({ ...r, status: 'queued' }, 1)
          emitJob(r.id)
        }
      }
      if (req.jobIds?.length) {
        requeue(prep('SELECT * FROM jobs WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(req.jobIds)) as JobRow[])
      }
      if (req.assetIds?.length) {
        for (const id of req.assetIds) {
          if (req.stage) addPending([{ id, stages: [req.stage], priority: PRIORITY.recent }])
          else if (req.failed) {
            requeue(prep("SELECT * FROM jobs INDEXED BY jobs_asset WHERE kind = 'process' AND asset_id = ? AND status = 'failed'").all(id) as JobRow[])
          } else addPending([{ id, stages: [...PIPELINE_STAGES], priority: PRIORITY.recent }])
        }
      } else if (req.failed || (req.stage && !req.jobIds?.length)) {
        // Bulk retry of failed jobs (only those a retry can help).
        const rows = prep(`SELECT * FROM jobs WHERE status = 'failed' AND retryable = 1 ${req.stage ? 'AND stage = ?' : ''}`).all(...(req.stage ? [req.stage] : [])) as JobRow[]
        requeue(rows)
      }
      schedulePump()
    },

    async startCreate(creatorId: string, req: CreateParams, ctx: CallContext): Promise<JobInfo> {
      ensureJobColumns(db)
      const entry = resolveCreator(creatorId)
      if (!entry) throw new CoreError('not_found', msg`没有这个创建方式：${creatorId}`)
      if (req.replaceAssetId && entry.creator.ioRoutes?.length) {
        const target = assetRow(req.replaceAssetId)
        if (!target) throw new CoreError('not_found', msg`已选用的资产已被移除`)
        const outputs = [...new Set(entry.creator.ioRoutes.map(route => route.produces))]
        if (target.format === 'unknown' || !outputs.some(format => format === target.format)) {
          throw new CoreError('validation_failed', msg`目标资产的格式是 ${target.format}，需要 ${outputs.join(', ')}`, { reason: 'candidate-format' })
        }
        const expected = entry.creator.outputExtension?.(req.params)
        const ext = path.extname(target.name).toLowerCase()
        if (expected && expected.toLowerCase() !== ext) {
          throw new CoreError('validation_failed', msg`目标资产的扩展名是 ${ext}，需要 ${expected}`, { reason: 'candidate-format' })
        }
      }
      const given = req.inputs ?? []
      const refs = given.flatMap(i => 'candidateRef' in i ? [i.candidateRef] : [])
      if (refs.length && !entry.creator.acceptsCandidates) throw new CoreError('validation_failed', msg`此创建方式需要先将候选入库`)
      const notices: TaskMessage[] = []
      const sources = refs.length ? await picks.run(() => finalizeInputs(entry, given, ctx, notices, req.dryRun)) : given
      const inputs = resolveInputs(entry, sources)
      if (req.dryRun) {
        const id = uuidv7()
        const at = now()
        let detail: TaskMessage = ''
        const refuse = async (): Promise<never> => { throw new CoreError('conflict', msg`预演不能写入产出`) }
        await plugins.invoke(entry.pluginId, `create:${entry.creator.id}`, () => entry.creator.run({
          ...req, ...inputs, locale: ctx.locale, actor: ctx.actor
        }, {
          id, signal: new AbortController().signal, delivery: req.delivery ?? 'auto', replaceAssetId: req.replaceAssetId, checkpoint: null,
          progress(_, message) { if (message != null) detail = pluginMessage(message) },
          register: refuse, replaceAsset: refuse, stageCandidates: refuse, saveCheckpoint: refuse
        })).catch(error => {
          const message = messageOf(error)
          if (error instanceof CoreError) {
            if (error.code !== 'validation_failed') throw error
          } else if (typeof message === 'string') {
            log.error('creator preview failed', { creatorId, error: errMessage(error) })
            throw error
          }
          throw new CoreError('validation_failed', localizeMessage(materializeMessage(message), ctx.locale), error instanceof CoreError ? error.details : undefined)
        })
        const messageI18n = joinMessages([...notices, detail].filter(Boolean))
        // The create endpoint also returns synchronous previews. Only persisted jobs have an id.
        return { kind: 'create', creator: creatorId, status: 'done', attempts: 0, outputs: [] as Guid[], createdAt: at,
          updatedAt: at, progress: 1, message: messageSource(messageI18n), messageI18n } as JobInfo
      }
      const id = uuidv7()
      const at = now()
      const delivery: CreateDelivery = req.delivery ?? 'auto'
      const storedParams: CreateParams = {
        ...(ctx.locale ? { locale: ctx.locale } : {}),
        params: req.params ?? null,
        inputs: sources,
        ...(notices.length ? { finalized: joinMessages(notices) } : {}),
        ...(req.folder !== undefined ? { folder: req.folder } : {}),
        delivery,
        ...(req.replaceAssetId ? { replaceAssetId: req.replaceAssetId } : {}),
        ...(req.canvasId ? { canvasId: req.canvasId } : {}),
        ...(req.nodeId ? { nodeId: req.nodeId } : {})
      }
      prep(`INSERT INTO jobs (id, kind, creator, plugin, status, priority, attempts, progress, params_json, delivery, replace_asset_id, by, created_at, updated_at, run_after)
        VALUES (?, 'create', ?, ?, 'running', ?, 0, 0, ?, ?, ?, ?, ?, ?, 0)`)
        .run(id, `${entry.pluginId}:${entry.creator.id}`, entry.pluginId, PRIORITY.visible, JSON.stringify(storedParams), delivery, req.replaceAssetId ?? null, ctx.actor, at, at)
      bump({ kind: 'create', stage: null, status: 'running', asset_id: null }, 1)
      log.info('write', { op: 'create.start', job: id, creator: creatorId, delivery, by: ctx.actor })
      if (storedParams.finalized) update(id, { message: encodeMessage(storedParams.finalized) })
      launchCreate(id, entry, storedParams, inputs, ctx.actor, null)
      emitJob(id)
      return info(getJob(id)!)
    },

    candidates(jobId: string): JobCandidatesResponse {
      const r = getJob(jobId)
      if (!r || r.kind !== 'create') throw new CoreError('not_found', msg`任务不存在：${jobId}`, { id: jobId })
      const cands = pickedCandidates(r).map<CandidateFileView>(c => ({
        cid: c.cid,
        fileName: path.basename(c.tempPath),
        label: c.label,
        mime: c.mime,
        kind: c.kind,
        ...(c.size !== undefined ? { size: c.size } : {}),
        ...(c.meta ? { meta: c.meta } : {}),
        ...(c.pickedAssetId ? { pickedAssetId: c.pickedAssetId, pickedVersion: c.pickedVersion, current: c.pickedHash != null && c.pickedHash === assetRow(c.pickedAssetId)?.hash } : {})
      }))
      return { jobId: r.id, status: r.status, candidates: cands }
    },

    candidateFile(jobId: string, cid: string): { absPath: string; mime: string; name: string } {
      const r = getJob(jobId)
      if (!r || r.kind !== 'create') throw new CoreError('not_found', msg`任务不存在：${jobId}`, { id: jobId })
      const pluginId = r.plugin?.split('@')[0]
      if (!pluginId) throw new CoreError('not_found', msg`任务没有关联插件`)
      const cand = parseCandidates(r).find(c => c.cid === cid)
      if (!cand) throw new CoreError('not_found', msg`候选不存在：${cid}`, { cid })
      const absPath = safeCandidatePath(pluginId, cand.tempPath)
      return { absPath, mime: cand.mime, name: path.basename(absPath) }
    },

    pickCandidates(jobId, req, ctx) {
      return picks.run(() => pickStored(jobId, req, ctx))
    },

    async discardCandidates(jobId: string): Promise<void> {
      if (picking.has(jobId)) throw new CoreError('conflict', msg`候选正在定稿`)
      const r = getJob(jobId)
      if (!r || r.kind !== 'create') throw new CoreError('not_found', msg`任务不存在：${jobId}`, { id: jobId })
      const pluginId = r.plugin?.split('@')[0]
      const items = parseCandidates(r)
      if (pluginId) cleanupCandidateFiles(pluginId, items)
      update(jobId, { status: r.status === 'waiting-pick' ? 'done' : r.status, candidates_json: null })
      emitJob(jobId)
    },

    async startAction(actionId: string, req: { ids: Guid[]; target?: Guid; params?: unknown }, ctx: CallContext): Promise<JobInfo> {
      const entry = resolveAction(actionId)
      if (!entry) throw new CoreError('not_found', msg`没有这个动作：${actionId}`)
      const ids = [...new Set(req.ids ?? [])]
      const selection = actionSelection(entry, ids, ctx.locale)
      const target = actionTarget(entry, req.target, ctx.locale)
      const id = uuidv7()
      const at = now()
      const p: ActionParams = { ids, ...(ctx.locale ? { locale: ctx.locale } : {}), ...(target ? { target: target.id } : {}), ...(req.params !== undefined ? { params: req.params } : {}) }
      prep(`INSERT INTO jobs (id, kind, creator, plugin, status, priority, attempts, progress, params_json, by, created_at, updated_at, run_after)
        VALUES (?, 'action', ?, ?, 'running', ?, 0, 0, ?, ?, ?, ?, 0)`)
        .run(id, `${entry.pluginId}:${entry.action.id}`, entry.pluginId, PRIORITY.visible, JSON.stringify(p), ctx.actor, at, at)
      bump({ kind: 'action', stage: null, status: 'running', asset_id: null }, 1)
      log.info('write', { op: 'action.start', job: id, action: actionId, by: ctx.actor, assets: ids.length })
      launchAction(id, entry, p, selection, ctx.actor, target)
      emitJob(id)
      return info(getJob(id)!)
    },

    async renderNext(visible: Guid[]): Promise<RenderTask | null> {
      for (let tries = 0; tries < 20; tries++) {
        const t = Date.now()
        const order = "ORDER BY (j.stage = 'thumbnail') DESC, j.priority DESC, j.created_at ASC, j.id ASC LIMIT 1"
        const base = "SELECT j.* FROM jobs j WHERE j.kind = 'process' AND j.status = 'waiting-renderer' AND j.run_after <= ?"
        const row = ((visible?.length ? prep(`${base} AND j.asset_id IN (SELECT value FROM json_each(?)) ${order}`).get(t, JSON.stringify(visible)) : undefined)
          ?? prep(`${base} ${order}`).get(t)) as JobRow | undefined
        if (!row) return null
        // Lease before any await so two pages never take the same task; remember what is being rendered (P2-8).
        update(row.id, { run_after: t + leaseMs })
        const a = assetRow(row.asset_id!)
        if (!a) { deleteJobs('DELETE FROM jobs WHERE id = ?', row.id); continue }
        const refs = await deps.referencedHashes(a.id)
        let inputs: string | undefined
        try { inputs = (await renderInputsNow(a, loadedFormat(a)))?.line } catch (e) {
          // the plugin could not say what the render reads: a failed attempt, retried like a browser-side failure
          await failRender(row, a, messageOf(e), true)
          continue
        }
        if (await completeFromCache(row, a, refs)) continue
        const lease = { hash: a.hash, refs: refsKey(refs), plugin: renderPlugin(a), inputs: inputs ?? '' }
        update(row.id, { params_json: renderParams(failureReasonOf(row.params_json), lease) })
        const detail = await deps.assetDetail(row.asset_id!)
        if (!detail) { deleteJobs('DELETE FROM jobs WHERE id = ?', row.id); continue }
        const f = loadedFormat(a)
        return { job: row.id, assetId: a.id, kind: row.stage === 'summary' ? 'summary' : 'thumbnail', format: a.format, plugin: f?.pluginId ?? a.plugin ?? '', asset: detail }
      }
      return null
    },

    async renderSubmit(jobId, parts, fields) {
      const row = getJob(jobId)
      if (!row || row.kind !== 'process' || !row.asset_id) throw new CoreError('not_found', msg`没有这个渲染任务`)
      // Re-queued while the browser rendered (content or references changed): this result is for old content.
      if (row.status === 'queued' || row.status === 'running') { log.info('render result dropped: task re-queued', { job: jobId }); return }
      if (row.status !== 'waiting-renderer') throw new CoreError('conflict', msg`这个渲染任务已经完成或取消`)
      const a = assetRow(row.asset_id)
      if (!a) { deleteJobs('DELETE FROM jobs WHERE id = ?', jobId); throw new CoreError('not_found', msg`资产已经不在了`) }
      const stage = row.stage as PipelineStage
      const f = loadedFormat(a)
      const pluginId = f?.pluginId ?? a.plugin ?? 'unknown'
      const version = f?.pluginVersion ?? '0.0.0'
      const refs = await deps.referencedHashes(a.id)
      let lease: { hash?: string; refs?: string; plugin?: string | null; inputs?: string } | undefined
      try { lease = (JSON.parse(row.params_json ?? '{}') as { lease?: typeof lease }).lease } catch { lease = undefined }
      if (!lease) { log.info('render result dropped: no lease (task handed out again)', { job: jobId }); return }
      let ri: RenderInputsNow | null = null
      try { ri = await renderInputsNow(a, f) } catch { ri = null }
      const inputs = ri ? ri.line : (lease.inputs || undefined)
      if (lease.hash !== a.hash || lease.refs !== refsKey(refs) || lease.plugin !== renderPlugin(a) || (lease.inputs ?? '') !== (inputs ?? '')) {
        // The content, its references, the plugin or the render inputs changed after the task was handed out: never store this render
        // under the new content's key; render again (P2-8).
        update(jobId, { params_json: renderParams(failureReasonOf(row.params_json)), run_after: 0 })
        addPending([{ id: a.id, stages: [stage], priority: PRIORITY.recent }])
        schedulePump()
        log.info('render result dropped: content changed since the task was handed out', { job: jobId, asset: a.id })
        return
      }
      const rawError = fields.errorI18n ?? fields.error
      const failure = rawError == null ? null : pluginMessage(rawError)
      if (failure) { await failRender(row, a, failure, fields.retryable !== false, fields.failureReason); return }
      const stored: Partial<Record<ThumbVariant, StoredThumb>> = {}
      const thumbStage: string[] = []
      for (const [variant, data] of Object.entries(parts) as Array<[ThumbVariant, Uint8Array | undefined]>) {
        if (!data || !data.byteLength || !(THUMB_VARIANTS as readonly string[]).includes(variant)) continue
        // The four-angle sheet is the agent summary image: it lives in the summary stage whichever task delivered it.
        const target: PipelineStage = stage === 'thumbnail' && variant !== 'turnaround' ? 'thumbnail' : 'summary'
        stored[variant] = await cache.write(a.id, target, variant, cacheKey({ hash: a.hash, refs, plugin: pluginId, version, stage: target, variant, inputs }), extFor(variant), data)
        if (target === 'thumbnail') thumbStage.push(variant)
      }
      const plugin = `${pluginId}@${version}`
      if (stage === 'thumbnail') {
        cache.retain(a.id, 'thumbnail', thumbStage)
        await deps.applyThumbnails(a.id, stored, fields.aspect ?? null)
      }
      // Tech read in the browser (FBX's full info, bounding box): a changed value re-runs the checks (K2).
      if (fields.tech && Object.keys(fields.tech).length && (await mergeTech(a, pluginId, fields.tech))) {
        addPending([{ id: a.id, stages: ['validate'], priority: PRIORITY.recent }])
        schedulePump()
      }
      keepInputs(a.id, ri)
      update(jobId, { status: 'done', error: null, plugin, run_after: 0, params_json: null })
      recordState(a.id, stage, a.hash, refs, plugin)
      if (row.error != null) await clearFailure(a.id, stage, row)
      noteCompletion(stage)
      emitJob(jobId)
      if (stage === 'thumbnail' && stored.turnaround) {
        const summaries = prep(`SELECT id, error, params_json FROM jobs INDEXED BY jobs_asset
          WHERE kind = 'process' AND asset_id = ? AND stage = 'summary' AND status = 'waiting-renderer'`)
          .all(a.id) as Pick<JobRow, 'id' | 'error' | 'params_json'>[]
        for (const s of summaries) {
          update(s.id, { status: 'done', error: null, params_json: null, plugin, run_after: 0 })
          recordState(a.id, 'summary', a.hash, refs, plugin)
          if (s.error != null) await clearFailure(a.id, 'summary', s)
          emitJob(s.id)
        }
      }
      log.info('write', { op: 'render.submit', asset: a.id, stage, parts: Object.keys(stored) })
    },

    thumbnailFile(id, variant) { return cache.file(id, variant) },

    async cacheStats(): Promise<CacheResponse> {
      const { bytes, files } = await cache.stats()
      const rel = path.relative(library.paths.root, library.paths.cacheDir)
      return { bytes, files, dir: library.paths.cacheDir, inLibrary: !rel.startsWith('..') && !path.isAbsolute(rel) }
    },

    async cleanCache(all: boolean): Promise<CacheCleanResponse> {
      flush()
      if (!all) {
        const r = await cleanWith(MANUAL_GRACE_MS)
        log.info('write', { op: 'cache.clean', ...r })
        return r
      }
      const r = await cache.clear()
      prep("DELETE FROM pipeline_stages WHERE stage IN ('derive', 'thumbnail', 'summary')").run()
      for (const row of prep("SELECT id, thumb_manual, thumb_state FROM assets WHERE missing = 0").all() as Array<{ id: string; thumb_manual: number; thumb_state: string }>) {
        if (!row.thumb_manual && row.thumb_state !== 'none') await safe('setThumbState', () => deps.setThumbState(row.id, 'pending'))
        addPending([{ id: row.id, stages: ['derive', 'thumbnail', 'summary'], priority: PRIORITY.backlog }])
      }
      schedulePump()
      log.info('write', { op: 'cache.clear', ...r })
      return r
    },

    async idle() {
      for (;;) {
        flush()
        const busyNow = running.size > 0 || creates.size > 0 || pending.length > 0 || background.size > 0
        if (!busyNow && (!started || !prep("SELECT 1 FROM jobs WHERE status IN ('queued', 'running') LIMIT 1").get())) return
        await new Promise(r => setTimeout(r, 5))
      }
    },

    summaryImage(assetId) {
      for (const variant of ['turnaround', 'thumb'] as const) {
        const p = cache.file(assetId, variant, variant === 'turnaround' ? 'summary' : 'thumbnail')
        if (p) return { variant, path: p }
      }
      return null
    },

    async summaryText(assetId, locale) {
      const data = await cache.read(assetId, 'summary', SUMMARY_TEXT) ?? await cache.read(assetId, 'summary', 'text')
      if (!data) return null
      try {
        const value = JSON.parse(new TextDecoder().decode(data)) as SummaryText
        if (typeof value?.text !== 'string') return null
        const s = normalizeSummary(value, log, () => assetRow(assetId)?.plugin)
        return localizeMessage(s.textI18n ?? s.text, locale)
      } catch { return null }
    }
  }

  // Candidate lists are synchronous. Upgrade old records once, including those read first by pick or create.
  function pickedCandidates(row: JobRow, preview = false) {
    const stored = parseCandidates(row)
    let changed = false
    for (const c of stored) {
      if (!c.pickedAssetId || c.pickedHash || !assetRow(c.pickedAssetId)) continue
      const current = versionInfo(c.pickedAssetId)
      c.pickedHash = fs.existsSync(c.tempPath)
        ? hashBytes(fs.readFileSync(safeCandidatePath(row.plugin?.split('@')[0] ?? 'unknown', c.tempPath)))
        : current.hash
      c.pickedVersion = current.versions.findLastIndex(v => v.hash === c.pickedHash) + 1 || undefined
      changed = true
    }
    if (changed && !preview) update(row.id, { candidates_json: JSON.stringify(stored) })
    return stored
  }

  function versionInfo(id: Guid) {
    const row = prep('SELECT hash, meta_json FROM assets WHERE id = ?').get(id) as { hash: string; meta_json: string } | undefined
    if (!row) throw new CoreError('not_found', msg`已选用的资产已被移除`)
    const versions: Array<{ hash: string }> = JSON.parse(row.meta_json).versions ?? []
    return { hash: row.hash, versions }
  }

  // Historical inputs keep a file reference for the creator and a stable source for registration.
  function assetSources(inputs: CreateParams['inputs']) {
    return inputs.flatMap(i => 'id' in i ? [i] : 'sourceId' in i
      ? [{ id: i.sourceId as Guid, role: i.role }] : [])
  }

  function inputVersions(inputs: CreateParams['inputs']) {
    const versions = []
    for (const i of inputs) {
      if ('sourceVersion' in i && 'sourceId' in i) versions.push({ role: i.role, id: i.sourceId, version: i.sourceVersion })
      else if ('candidateRef' in i) {
        const { jobId, cid } = i.candidateRef
        versions.push({ role: i.role, candidateRef: { jobId, cid } })
      }
    }
    return versions
  }

  async function finalizeInputs(entry: CreatorEntry | null, inputs: CreateParams['inputs'], ctx: CallContext,
    notices: TaskMessage[] = [], preview = false) {
    const sources: CreateParams['inputs'] = []
    for (const input of inputs) {
      if ('id' in input) { sources.push(input); continue }
      const { jobId, cid } = input.candidateRef
      const row = getJob(jobId)
      const c = row && pickedCandidates(row, preview).find(item => item.cid === cid)
      if (!c?.pickedAssetId) {
        if (row && row.status !== 'waiting-pick') throw new CoreError('conflict', msg`该任务当前不处于等待挑选状态`)
        pipeline.candidateFile!(jobId, cid)
        sources.push({ role: input.role, candidateRef: input.candidateRef })
        continue
      }
      const id = c.pickedAssetId
      const current = versionInfo(id)
      const exists = fs.existsSync(c.tempPath)
      const hash = exists ? await hashFile(pipeline.candidateFile!(jobId, cid).absPath) : c.pickedHash
      if (hash === current.hash && (!input.candidateRef.fileOnly || !exists)) { sources.push({ role: input.role, id }); continue }
      const version = c.pickedVersion ?? current.versions.findLastIndex(v => v.hash === hash) + 1
      if (!exists) throw new CoreError('not_found', msg`候选 ${cid} 是资产 ${id} 的 v${version || '?'}，现在是 v${current.versions.length}，候选文件已清理；请在画布上把它再定稿一次，或者直接用该资产`)
      sources.push(Object.assign({ role: input.role, candidateRef: input.candidateRef }, { sourceId: id, sourceVersion: version }))
    }
    if (entry) resolveInputs(entry, sources)
    for (const [index, input] of sources.entries()) {
      if ('id' in input || 'sourceId' in input || input.candidateRef.fileOnly) continue
      const { jobId, cid } = input.candidateRef
      if (preview) { notices.push(msg`会先把候选 ${jobId}/${cid} 定稿`); continue }
      const result = await pickStored(jobId, { cids: [cid], discardOthers: false }, ctx, true)
      const id = result.assets[0]!.id
      sources[index] = { role: input.role, id }
      notices.push(msg`候选 ${jobId}/${cid} 已定稿为资产 ${id}`)
    }
    return sources
  }

  async function upgradeInputs(r: JobRow, entry: CreatorEntry | null, p: CreateParams, ctx: CallContext) {
    if (!p.inputs?.some(i => 'candidateRef' in i && !i.candidateRef.fileOnly && !('sourceId' in i))) return
    p.inputs = await finalizeInputs(entry, p.inputs, ctx)
    update(r.id, { params_json: JSON.stringify(p) })
  }

  async function pickStored(jobId: string, req: PickCandidatesRequest, ctx: CallContext, asSource = false): Promise<PickCandidatesResponse> {
    if (picking.has(jobId)) throw new CoreError('conflict', msg`候选正在定稿`)
    picking.add(jobId)
    try {
      const r = getJob(jobId)
      if (!r || r.kind !== 'create') throw new CoreError('not_found', msg`任务不存在：${jobId}`, { id: jobId })
      if (r.status !== 'waiting-pick' && !(r.status === 'done' && r.candidates_json)) throw new CoreError('conflict', msg`该任务当前不处于等待挑选状态`)
      const pluginId = r.plugin?.split('@')[0] ?? 'unknown'
      const entry = r.creator ? resolveCreator(r.creator) : null
      const pluginVersion = entry?.pluginVersion ?? '0.0.0'
      const stored = pickedCandidates(r)
      let p: CreateParams
      try { p = JSON.parse(r.params_json ?? '{}') as CreateParams } catch { p = { params: null, inputs: [] } }
      const replaceTarget = asSource ? undefined : req.replaceAssetId ?? (r.replace_asset_id as Guid | null) ?? undefined
      if (replaceTarget && req.cids.length > 1) {
        throw new CoreError('validation_failed', msg`定稿替换现有资产时只能挑选一个候选`)
      }
      const chosen: StoredCandidate[] = [...new Set(req.cids)].map(cid => {
        const hit = stored.find(c => c.cid === cid)
        if (!hit) throw new CoreError('not_found', msg`候选不存在：${cid}`, { cid })
        if (!hit.pickedAssetId && r.status !== 'waiting-pick') throw new CoreError('conflict', msg`该任务当前不处于等待挑选状态`)
        if (!hit.pickedAssetId || (replaceTarget && replaceTarget !== hit.pickedAssetId)) safeCandidatePath(pluginId, hit.tempPath)
        return hit
      })
      await upgradeInputs(r, entry, p, ctx)
      const discarded = req.discardOthers ? stored.filter(c => !chosen.includes(c)) : []
      const reg = registrar(jobId, { pluginId, pluginVersion }, ctx.actor, new AbortController().signal, {
        candidatePick: true,
        provenance: entry ? defaultProvenance(entry, { params: p.params, inputs: [], actor: ctx.actor }) : { method: r.creator ?? `${pluginId}/pick` },
        versions: inputVersions(p.inputs ?? []), inputs: async () => assetSources(p.inputs ?? [])
      })
      const assets: AssetSummary[] = []
      for (const c of chosen) {
        if (c.pickedAssetId && (!replaceTarget || (replaceTarget === c.pickedAssetId &&
          (fs.existsSync(c.tempPath) ? await hashFile(safeCandidatePath(pluginId, c.tempPath)) : c.pickedHash) === assetRow(replaceTarget)?.hash))) {
          const existing = query.summaries([c.pickedAssetId])[0]
          if (!existing) throw new CoreError('not_found', msg`已选用的资产已被移除`)
          assets.push(existing)
          continue
        }
        const pickedHash = await hashFile(safeCandidatePath(pluginId, c.tempPath))
        const defaults = c.registerDefaults ?? {}
        const folder = req.folder ?? defaults.folder ?? p.folder
        const name = req.cids.length === 1 && req.name ? req.name : defaults.name ?? path.basename(c.tempPath)
        const base = defaults.provenance ?? (entry
          ? defaultProvenance(entry, { params: p.params, inputs: [], actor: ctx.actor })
          : { method: r.creator ?? pluginId })
        const prompt = (p.params as { prompt?: unknown } | null)?.prompt
        const chars = Array.from((typeof prompt === 'string' ? prompt : base.prompt ?? '').trim())
        const excerpt = chars.slice(0, 80).join('') + (chars.length > 80 ? '…' : '')
        const noteI18n = replaceTarget
          ? joinMessages([creatorName(r) ?? base.method, excerpt, req.note ?? ''].filter(Boolean), ' · ')
          : undefined
        const note = noteI18n?.source ?? req.note
        const provenance = note ? { ...base, note, noteI18n } : base
        const outReq: RegisterRequest = {
          ...defaults,
          ...(folder !== undefined ? { folder } : {}),
          name,
          provenance,
          file: { kind: 'path', path: c.tempPath, name }
        }
        delete outReq.stage
        const infoAsset = replaceTarget ? await reg.replaceAsset(replaceTarget, outReq) : await reg.register(outReq)
        c.pickedAssetId = infoAsset.id
        c.pickedHash = pickedHash
        if (assetRow(infoAsset.id)) c.pickedVersion = versionInfo(infoAsset.id).versions.length
        update(jobId, { candidates_json: JSON.stringify(stored) })
        assets.push(infoAsset)
      }
      if (req.discardOthers) {
        const retainedPaths = new Set(chosen.map(c => c.tempPath))
        cleanupCandidateFiles(pluginId, discarded.filter(c => !retainedPaths.has(c.tempPath)))
        update(jobId, { status: 'done', candidates_json: JSON.stringify(chosen) })
      } else {
        update(jobId, { candidates_json: JSON.stringify(stored) })
      }
      emitJob(jobId)
      return { job: info(getJob(jobId)!), assets }
    } finally {
      picking.delete(jobId)
    }
  }

  function resolveInputs(entry: CreatorEntry, given: CreateParams['inputs']): Pick<CreateRequest, 'inputs' | 'sourceInputs'> {
    for (const spec of entry.creator.inputs ?? []) {
      if (spec.required && !given.some(i => i.role === spec.role)) throw new CoreError('validation_failed', msg`缺少输入：${spec.role}`, { role: spec.role })
    }
    const ids = given.flatMap(i => 'id' in i ? [i.id] : [])
    const summaries = new Map(query.summaries(ids).map(s => [s.id, s]))
    const inputs: CreateRequest['inputs'] = []
    const sourceInputs: NonNullable<CreateRequest['sourceInputs']> = []
    for (const i of given) {
      if ('id' in i) {
        const asset = summaries.get(i.id)
        if (!asset) throw new CoreError('not_found', msg`输入的资产不存在：${i.id}`, { id: i.id })
        const source = { role: i.role, asset }
        inputs.push(source)
        sourceInputs.push(source)
      } else {
        if (!entry.creator.acceptsCandidates) throw new CoreError('validation_failed', msg`此创建方式需要先将候选入库`)
        const { jobId, cid } = i.candidateRef
        const file = pipeline.candidateFile!(jobId, cid)
        const c = parseCandidates(getJob(jobId)!).find(c => c.cid === cid)!
        sourceInputs.push({ role: i.role, candidate: {
          path: file.absPath, name: file.name, mime: c.mime, kind: c.kind, ...(c.meta ? { meta: c.meta } : {}), ...(c.registerDefaults?.views ? { views: c.registerDefaults.views } : {})
        } })
      }
    }
    return inputs.length === given.length ? { inputs } : { inputs, sourceInputs }
  }

  function restartCreate(r: JobRow, entry: CreatorEntry, p: CreateParams, cp: Record<string, unknown> | null) {
    const actor = r.by ?? 'user:unnamed'
    track(picks.run(async () => {
      if (getJob(r.id)?.status !== 'running') return
      await upgradeInputs(r, entry, p, { actor, isLocal: true })
      if (getJob(r.id)?.status === 'running') launchCreate(r.id, entry, p, resolveInputs(entry, p.inputs ?? []), actor, cp)
    }).catch(e => {
      update(r.id, { status: 'failed', error: encodeMessage(messageOf(e)), retryable: 0, ...runReasonFields(r) })
      emitJob(r.id)
    }))
  }

  function resumeCheckpointedCreate(r: JobRow): void {
    const cp = parseCheckpoint(r)
    const entry = r.creator ? resolveCreator(r.creator) : null
    if (!cp || !entry) {
      update(r.id, { status: 'failed', error: encodeMessage(msg`服务重启，续传所需的创建插件不可用`), retryable: 1, ...runReasonFields(r, entry ? undefined : 'plugin-missing') })
      emitJob(r.id)
      return
    }
    let p: CreateParams
    try { p = JSON.parse(r.params_json ?? '{}') as CreateParams } catch { p = { params: null, inputs: [] } }
    update(r.id, { status: 'running', error: null, ...runReasonFields(r) })
    log.info('resuming checkpointed create job after restart', { job: r.id, creator: r.creator })
    restartCreate(r, entry, p, cp)
    emitJob(r.id)
  }

  function retryCreate(r: JobRow): void {
    if (r.status !== 'failed' && r.status !== 'cancelled') return
    const entry = r.creator ? resolveCreator(r.creator) : null
    if (!entry) {
      update(r.id, { status: 'failed', error: encodeMessage(msg`创建插件已不可用`), retryable: 0, ...runReasonFields(r, 'plugin-missing') })
      emitJob(r.id)
      return
    }
    let p: CreateParams
    try { p = JSON.parse(r.params_json ?? '{}') as CreateParams } catch { p = { params: null, inputs: [] } }
    const cp = parseCheckpoint(r)
    update(r.id, { status: 'running', attempts: r.attempts + 1, error: null, ...runReasonFields(r), progress: 0, message: null, action_json: null })
    restartCreate(r, entry, p, cp)
    emitJob(r.id)
  }

  return pipeline
}
