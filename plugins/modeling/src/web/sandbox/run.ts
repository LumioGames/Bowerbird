/**
 * Running a model source from the page: the one function the editor and the agent views call (R1, E2). Gathers what
 * the source uses from the library (collect.ts), and runs it in the page's one sandbox (host.ts) within the library's
 * time limit (the plugin's `runTimeoutSeconds` setting, 20 when it is not a number). A source that names files that
 * cannot be read is not run: the outcome is `missing-file` with their paths.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { t } from '../i18n'
import { collectInput } from './collect'
import { createSandbox, type Sandbox } from './host'
import { SANDBOX_CODES } from './protocol'

const PLUGIN_ID = 'bowerbird.modeling'
/** The run time limit when the library setting is not a number (the manifest's default). */
export const DEFAULT_RUN_TIMEOUT_SECONDS = 20

/** The sandbox frame's page: the plugin's own route (ADR-126), for this library. */
export function sandboxPageUrl(shell: Pick<ShellApi, 'api' | 'library'>): string {
  return shell.api.plugins.routeUrl(PLUGIN_ID, 'sandbox') + '?library=' + encodeURIComponent(shell.library.id)
}

/** The worker's script, next to this web module (dist/sandbox-worker.js, scripts/build-worker.mjs). */
export function sandboxWorkerUrl(): string {
  const here = import.meta.url // kept apart, so bundlers do not try to resolve the file at build time
  return new URL('sandbox-worker.js', here).href
}

let shared: { key: string; sandbox: Sandbox } | null = null

/** The page's sandbox; made again only when the page or worker address changes (another library). */
function pageSandbox(shell: ShellApi): Sandbox {
  const pageUrl = sandboxPageUrl(shell)
  const workerUrl = sandboxWorkerUrl()
  const key = pageUrl + '\n' + workerUrl
  if (shared === null || shared.key !== key) {
    shared?.sandbox.dispose()
    shared = { key, sandbox: createSandbox({ pageUrl, workerUrl }) }
  }
  return shared.sandbox
}

/** Pulls the page's sandbox down; the next run makes it again. */
export function disposeSharedSandbox(): void {
  shared?.sandbox.dispose()
  shared = null
}

/** The library's run time limit, in seconds. */
export async function runTimeoutSeconds(shell: Pick<ShellApi, 'api' | 'library'>): Promise<number> {
  try {
    const v = (await shell.api.plugins.librarySettings(shell.library.id, PLUGIN_ID)).values.runTimeoutSeconds
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : DEFAULT_RUN_TIMEOUT_SECONDS
  } catch {
    return DEFAULT_RUN_TIMEOUT_SECONDS
  }
}

/** Only the host classifies transient failures. Never trust a retry flag sent by the source's worker. */
type SourceOutcome = RunOutcome & { readonly retryable?: true }

export async function runSource(
  shell: ShellApi,
  asset: AssetDetail,
  text: string,
  opts: { params?: Record<string, number>; untilStep?: number; signal?: AbortSignal } = {}
): Promise<SourceOutcome> {
  const began = performance.now()
  const ms = (): number => Math.round(performance.now() - began)
  const { signal } = opts
  const failed = (code: string, message: string): RunOutcome => ({ ok: false, error: { code, message, site: null, step: null }, steps: [], ms: ms() })
  if (signal?.aborted) return failed(SANDBOX_CODES.cancelled, t('sandbox.cancelled'))
  let collected: Awaited<ReturnType<typeof collectInput>>
  let seconds: number
  try {
    [collected, seconds] = await Promise.all([collectInput(shell, asset, text, { signal }), runTimeoutSeconds(shell)])
  } catch (e) {
    if (signal?.aborted) return failed(SANDBOX_CODES.cancelled, t('sandbox.cancelled'))
    throw e
  }
  if (collected.missing.length > 0) {
    return failed(SANDBOX_CODES.missingFile, t('sandbox.missingFiles', { paths: collected.missing.join(', ') }))
  }
  const input: RunInput = {
    entry: asset.path,
    sources: collected.sources,
    files: collected.files,
    ...(opts.params !== undefined ? { params: opts.params } : {}),
    ...(opts.untilStep !== undefined ? { untilStep: opts.untilStep } : {})
  }
  const outcome = await pageSandbox(shell).run(input, { timeoutMs: seconds * 1000, signal })
  if (outcome.ok) return outcome
  const { error, steps, ms: duration } = outcome
  const transient = error.code === SANDBOX_CODES.sandbox || error.code === SANDBOX_CODES.timeout ||
    error.code === SANDBOX_CODES.worker || error.code === 'sandbox-unsafe'
  return { ok: false, error, steps, ms: duration, ...(transient ? { retryable: true } : {}) }
}
