/**
 * Rows of the `jobs` table (ddl.ts, owned by the pipeline) and their API shape, plus the pipeline's own
 * bookkeeping table of what each stage last ran with (to find work after plugin or reference changes).
 */
import {
  PIPELINE_STAGES, decodeMessage, messageSource, type CreateDelivery, type Guid, type JobAction, type JobInfo, type PipelineStage
} from '@bowerbird/schema'

export interface JobRow {
  id: string
  kind: 'process' | 'create' | 'render' | 'action'
  asset_id: string | null
  stage: string | null
  creator: string | null
  plugin: string | null
  status: JobInfo['status']
  priority: number
  attempts: number
  progress: number | null
  message: string | null
  action_json: string | null
  error: string | null
  retryable: number
  outputs_json: string
  params_json: string | null
  candidates_json?: string | null
  checkpoint_json?: string | null
  delivery?: string | null
  replace_asset_id?: string | null
  by: string | null
  created_at: string
  updated_at: string
  run_after: number
}

/** Idempotently add Phase 2 generation columns to an existing SQLite `jobs` table (ADR-106, ADR-107). */
export function ensureJobColumns(db: { pragma(s: string): unknown; exec(s: string): unknown }): void {
  const cols = new Set((db.pragma('table_info(jobs)') as Array<{ name: string }>).map(c => c.name))
  const add: Array<[string, string]> = [
    ['candidates_json', 'TEXT'],
    ['checkpoint_json', 'TEXT'],
    ['delivery', 'TEXT'],
    ['replace_asset_id', 'TEXT']
  ]
  for (const [name, type] of add) {
    if (!cols.has(name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`)
  }
}

/** What each stage of each asset last ran with: content hash, referenced hashes, plugin id@version list. */
export const PIPELINE_DDL = /* sql */ `
CREATE TABLE IF NOT EXISTS pipeline_stages (
  asset_id TEXT NOT NULL,
  stage    TEXT NOT NULL,
  hash     TEXT,
  refs     TEXT,
  plugin   TEXT,
  at       TEXT NOT NULL,
  PRIMARY KEY (asset_id, stage)
);
-- Render inputs (ADR-075 §11): the line last worked out for a browser-rendered asset whose format reports inputs, and
-- the library files it named with their fingerprints then; a change of one of them re-checks that asset's key.
CREATE TABLE IF NOT EXISTS render_inputs (
  asset_id TEXT PRIMARY KEY,
  plugin   TEXT NOT NULL,
  line     TEXT
);
CREATE INDEX IF NOT EXISTS render_inputs_plugin ON render_inputs(plugin);
CREATE TABLE IF NOT EXISTS render_input_paths (
  path     TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  fp       TEXT NOT NULL,
  PRIMARY KEY (path, asset_id)
);
CREATE INDEX IF NOT EXISTS render_input_paths_asset ON render_input_paths(asset_id);
-- Each such plugin's library settings as last seen, so a change made while no server ran is noticed at start.
CREATE TABLE IF NOT EXISTS render_settings (
  plugin TEXT PRIMARY KEY,
  json   TEXT NOT NULL
);
`

/**
 * Indexes for the queue's lists (failed jobs, recent runs), newest first without sorting the whole table. Partial, so
 * the hot path — queued/running/done process jobs, rewritten several times each — never touches them.
 */
export const JOB_LIST_INDEXES = /* sql */ `
DROP INDEX IF EXISTS q_jobs_status_updated;
DROP INDEX IF EXISTS q_jobs_kind_created;
CREATE INDEX IF NOT EXISTS q_jobs_failed ON jobs(updated_at) WHERE status = 'failed';
CREATE INDEX IF NOT EXISTS q_jobs_runs ON jobs(created_at) WHERE kind IN ('create', 'action');
`

export const PRIORITY = { visible: 100, recent: 10, backlog: 0 } as const

export function stageIndex(stage: string): number {
  return PIPELINE_STAGES.indexOf(stage as PipelineStage)
}

/** SQL expression giving the 1-based order of a stage column. */
export function stageOrderSql(col: string): string {
  return `(CASE ${col} ${PIPELINE_STAGES.map((s, i) => `WHEN '${s}' THEN ${i + 1}`).join(' ')} ELSE 99 END)`
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try { return JSON.parse(raw) as T } catch { return fallback }
}

/** A reason is task metadata, separate from the translated sentence and the browser's transient lease. */
export function failureReasonOf(params: string | null): string | undefined {
  const reason = parseJson<{ failureReason?: unknown } | null>(params, null)?.failureReason
  return typeof reason === 'string' ? reason : undefined
}

/* The creator/action request stays intact, including the plugin's own nested params. */
export function runReasonFields(row: JobRow, failureReason?: string): Partial<Pick<JobRow, 'params_json'>> {
  const request = parseJson<Record<string, unknown> | null>(row.params_json, null)
  if (request?.failureReason === failureReason) return {}
  return { params_json: JSON.stringify({ ...request, failureReason }) }
}

export type JobFailure = { error: string } & Pick<JobInfo, 'errorI18n' | 'failureReason'>

/** Jobs, stage views and pipeline issues expose the same source text, even for a non-Chinese plugin. */
export function jobFailure(stored: string, params: string | null = null): JobFailure {
  const decoded = decodeMessage(stored)
  const failureReason = failureReasonOf(params)
  return {
    error: typeof decoded === 'string' ? decoded : messageSource(decoded),
    ...(typeof decoded === 'string' ? {} : { errorI18n: decoded }),
    ...(failureReason !== undefined ? { failureReason } : {})
  }
}

export function toJobInfo(r: JobRow, extra: { assetName?: string | null; creatorName?: string | null }): JobInfo {
  const action = parseJson<JobAction | null>(r.action_json, null)
  const info: JobInfo = {
    id: r.id,
    kind: r.kind,
    status: r.status,
    attempts: r.attempts,
    outputs: parseJson<string[]>(r.outputs_json, []),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
  if (r.stage) info.stage = r.stage as PipelineStage
  if (r.asset_id) info.assetId = r.asset_id
  if (extra.assetName) info.assetName = extra.assetName
  // Action jobs keep `pluginId:actionId` in the creator column.
  if (r.creator && r.kind === 'action') info.actionId = r.creator
  else if (r.creator) info.creator = r.creator
  if (extra.creatorName) info.creatorName = extra.creatorName
  if (r.plugin) info.pluginId = r.plugin.split('@')[0]!
  if (r.progress != null) info.progress = Math.max(0, Math.min(1, r.progress))
  if (r.message) {
    const message = decodeMessage(r.message)
    const source = typeof message === 'string' ? message : messageSource(message)
    if (source) {
      info.message = source
      if (typeof message !== 'string') info.messageI18n = message
    }
  }
  if (action) info.action = action
  if (r.error) {
    const failure = jobFailure(r.error, r.params_json)
    if (failure.error) Object.assign(info, failure)
  }
  if (r.error || r.status === 'failed') info.retryable = r.retryable !== 0
  if (r.delivery === 'pick' || r.delivery === 'auto') info.delivery = r.delivery as CreateDelivery
  if (r.replace_asset_id) info.replaceAssetId = r.replace_asset_id as Guid
  if (r.candidates_json) {
    const cands = parseJson<unknown[]>(r.candidates_json, [])
    if (cands.length > 0) info.candidateCount = cands.length
  }
  if (r.by) info.by = r.by
  return info
}
