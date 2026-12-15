/**
 * Running a model source from the page: the one function the editor and the agent views call (R1, E2). Gathers what
 * the source uses from the library (collect.ts), and runs it in the page's one sandbox (host.ts) within the library's
 * time limit (the plugin's `runTimeoutSeconds` setting, 20 when it is not a number). A source that names files that
 * cannot be read is not run: the outcome is `missing-file` with their paths.
 */
import type { AssetDetail } from '@bowerbird/schema'
import { findText } from '@bowerbird/schema/locale'
import { localizedMessage, type LocalizedMessage, type ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { t } from '../i18n'
import { sandboxMessages, ZH, EN } from './i18n'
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
type SourceOutcome = RunOutcome & { readonly retryable?: true; readonly errorI18n?: LocalizedMessage }

// host.ts returns completed UI text, in Chinese or English. Translate only host templates,
// retaining the worker's detail verbatim even if the page language changed during the run.
function hostMessage(text: string, keys: (keyof typeof ZH)[]): LocalizedMessage {
  const sentence = (dict: typeof ZH) => {
    const entries = Object.fromEntries(keys.flatMap(key => [[ZH[key], dict[key]], [EN[key], dict[key]]]))
    return { failure: findText(entries, text) ?? text }
  }
  return localizedMessage({
    'zh-CN': sentence(ZH), en: sentence(EN), ja: sentence(sandboxMessages.ja), ko: sentence(sandboxMessages.ko)
  }, 'failure')
}

function unsafeMessage(text: string): LocalizedMessage | undefined {
  const reason = findText({ [ZH['sandbox.unsafe']]: '{reason}' }, text)
  if (!reason) return undefined
  const detail = hostMessage(reason, ['sandbox.noCheck', 'sandbox.unblocked'])
  const sentence = (dict: typeof ZH, value = detail.source) => ({
    failure: dict['sandbox.unsafe'].replace('{reason}', () => value)
  })
  return localizedMessage({
    'zh-CN': sentence(ZH), en: sentence(EN, detail.translations.en),
    ja: sentence(sandboxMessages.ja, detail.translations.ja), ko: sentence(sandboxMessages.ko, detail.translations.ko)
  }, 'failure')
}

export async function runSource(
  shell: ShellApi,
  asset: AssetDetail,
  text: string,
  opts: { params?: Record<string, number>; untilStep?: number; signal?: AbortSignal } = {}
): Promise<SourceOutcome> {
  const began = performance.now()
  const ms = (): number => Math.round(performance.now() - began)
  const { signal } = opts
  const failed = (code: string, key: keyof typeof ZH, params?: Record<string, string>): SourceOutcome => ({
    ok: false, error: { code, message: t(key, params), site: null, step: null }, steps: [], ms: ms(),
    errorI18n: localizedMessage(sandboxMessages, key, params)
  })
  if (signal?.aborted) return failed(SANDBOX_CODES.cancelled, 'sandbox.cancelled')
  let collected: Awaited<ReturnType<typeof collectInput>>
  let seconds: number
  try {
    [collected, seconds] = await Promise.all([collectInput(shell, asset, text, { signal }), runTimeoutSeconds(shell)])
  } catch (e) {
    if (signal?.aborted) return failed(SANDBOX_CODES.cancelled, 'sandbox.cancelled')
    throw e
  }
  if (collected.missing.length > 0) {
    return failed(SANDBOX_CODES.missingFile, 'sandbox.missingFiles', { paths: collected.missing.join(', ') })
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
  // The run exhausted the source's time budget. Retrying with the same source and limit won't help.
  const transient = error.code === SANDBOX_CODES.sandbox || error.code === SANDBOX_CODES.worker || error.code === 'sandbox-unsafe'
  const errorI18n = error.code === SANDBOX_CODES.sandbox ? hostMessage(error.message, ['sandbox.notLoaded', 'sandbox.noWorker', 'sandbox.restarted'])
    : error.code === SANDBOX_CODES.worker ? hostMessage(error.message, ['sandbox.worker', 'sandbox.badResult'])
    : error.code === 'sandbox-unsafe' ? unsafeMessage(error.message)
    : error.code === SANDBOX_CODES.timeout ? hostMessage(error.message, ['sandbox.timeout'])
    : error.code === SANDBOX_CODES.cancelled ? localizedMessage(sandboxMessages, 'sandbox.cancelled')
    : undefined
  return { ok: false, error, steps, ms: duration, ...(errorI18n ? { errorI18n } : {}), ...(transient ? { retryable: true } : {}) }
}
