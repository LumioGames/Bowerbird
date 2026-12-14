/**
 * The page's side of the sandbox (ADR-122, ADR-126): a hidden `<iframe sandbox="allow-scripts">` showing the plugin's
 * sandbox page, which starts one Worker per run. On first use the frame is made and, once it says `ready` (at most
 * READY_TIMEOUT_MS), it gets the worker's text (`init`); each run is a `run` message answered by the `result` of the
 * same id. A frame that does not answer within the run's limit and FRAME_GRACE_MS more is pulled down and made again;
 * an aborted signal sends `cancel`. Only messages from this frame's window are taken, and what comes back is checked
 * (protocol.ts `checkOutcome`) before it is handed on. Messages to the frame use the target origin `'*'`: its origin
 * is `null`, nothing else can be written.
 */
import type { ModelError, RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { t } from '../i18n'
import { checkOutcome, fromFrame, SANDBOX_CODES, type ToFrame } from './protocol'

export interface Sandbox {
  run(input: RunInput, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<RunOutcome>
  dispose(): void
}

/** How long a new frame may take to say it is ready. */
export const READY_TIMEOUT_MS = 10_000
/** How much longer than a run's own limit the frame may take to answer before it is pulled down. */
export const FRAME_GRACE_MS = 2_000
/** A run's limit when none is given. */
export const DEFAULT_TIMEOUT_MS = 20_000

interface PendingRun {
  /** The frame's answer, as it came. */
  result(data: unknown): void
  /** The frame is gone: answer with this code and sentence. */
  drop(code: string, message: string): void
}

interface Frame {
  readonly iframe: HTMLIFrameElement
  readonly window: Window | null
  /** null once the frame has said ready and has the worker's text; else why it will not run anything. */
  readonly ready: Promise<ModelError | null>
  settleReady(problem: ModelError | null): void
  heard: boolean
  readyTimer: ReturnType<typeof setTimeout> | undefined
  readonly runs: Map<number, PendingRun>
  closed: boolean
}

const ABORTED = Symbol('aborted')

function problem(code: string, message: string): ModelError {
  return { code, message, site: null, step: null }
}

function failure(code: string, message: string, ms: number): RunOutcome {
  return { ok: false, error: problem(code, message), steps: [], ms }
}

/** Seconds for a sentence: 2000 → "2", 1500 → "1.5". */
function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10)
}

function textOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** The outcome the frame sent, checked, with the sandbox's own failures worded in the page language. */
function worded(data: unknown, limitMs: number, ms: number): RunOutcome {
  const outcome = checkOutcome(data)
  if (outcome === null) return failure(SANDBOX_CODES.worker, t('sandbox.badResult'), ms)
  if (outcome.ok) return outcome
  if (outcome.error.code === SANDBOX_CODES.timeout) {
    return { ...outcome, error: { ...outcome.error, message: t('sandbox.timeout', { seconds: seconds(limitMs) }) } }
  }
  if (outcome.error.code === SANDBOX_CODES.worker) {
    return { ...outcome, error: { ...outcome.error, message: t('sandbox.worker', { detail: outcome.error.message || '?' }) } }
  }
  return outcome
}

/** `p`'s value, or ABORTED when the signal goes first. */
function unlessAborted<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T | typeof ABORTED> {
  if (!signal) return p
  return new Promise(resolve => {
    const onAbort = (): void => resolve(ABORTED)
    signal.addEventListener('abort', onAbort, { once: true })
    void p.then(v => { signal.removeEventListener('abort', onAbort); resolve(v) })
  })
}

export function createSandbox(opts: { pageUrl: string; workerUrl: string }): Sandbox {
  let frame: Frame | null = null
  let workerText: Promise<string> | null = null
  let nextId = 1
  let listening = false

  function onMessage(event: MessageEvent): void {
    const f = frame
    if (f === null || f.window === null || event.source !== f.window) return
    const m = fromFrame(event.data)
    if (m === null) return
    if (m.type === 'ready') heard(f)
    else f.runs.get(m.id)?.result(m.outcome)
  }

  /** The worker's script, read once; read again after a failure. */
  function readWorker(): Promise<string> {
    if (workerText === null) {
      const p = fetch(opts.workerUrl).then(async r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.text()
      })
      p.catch(() => { if (workerText === p) workerText = null })
      workerText = p
    }
    return workerText
  }

  function post(f: Frame, message: ToFrame): void {
    f.window?.postMessage(message, '*')
  }

  function open(): Frame {
    if (!listening) {
      window.addEventListener('message', onMessage)
      listening = true
    }
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.tabIndex = -1
    iframe.title = 'bowerbird.modeling sandbox'
    iframe.referrerPolicy = 'no-referrer'
    iframe.dataset.modelingSandbox = ''
    iframe.style.display = 'none'
    iframe.src = opts.pageUrl
    ;(document.body ?? document.documentElement).appendChild(iframe)
    let resolveReady!: (problem: ModelError | null) => void
    const ready = new Promise<ModelError | null>(resolve => { resolveReady = resolve })
    let settled = false
    const f: Frame = {
      iframe,
      window: iframe.contentWindow,
      ready,
      settleReady: p => { if (!settled) { settled = true; resolveReady(p) } },
      heard: false,
      readyTimer: undefined,
      runs: new Map(),
      closed: false
    }
    readWorker().catch(() => undefined)                    // starts reading now; heard() waits for it
    f.readyTimer = setTimeout(() => {
      f.settleReady(problem(SANDBOX_CODES.sandbox, t('sandbox.notLoaded')))
      close(f)
    }, READY_TIMEOUT_MS)
    frame = f
    return f
  }

  /** The frame said ready: give it the worker's text. */
  function heard(f: Frame): void {
    if (f.heard || f.closed) return
    f.heard = true
    clearTimeout(f.readyTimer)
    readWorker().then(
      worker => {
        if (f.closed) return
        post(f, { type: 'init', worker })
        f.settleReady(null)
      },
      e => {
        f.settleReady(problem(SANDBOX_CODES.sandbox, t('sandbox.noWorker', { detail: textOf(e) })))
        close(f)
      }
    )
  }

  /** Pulls the frame down; whatever waited on it is answered with `code` and `message`. */
  function close(f: Frame, code: string = SANDBOX_CODES.sandbox, message: string = t('sandbox.restarted')): void {
    if (f.closed) return
    f.closed = true
    clearTimeout(f.readyTimer)
    f.settleReady(problem(code, message))
    f.iframe.remove()
    if (frame === f) frame = null
    for (const run of [...f.runs.values()]) run.drop(code, message)
    f.runs.clear()
  }

  async function run(input: RunInput, o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<RunOutcome> {
    const began = performance.now()
    const ms = (): number => Math.round(performance.now() - began)
    const limit = typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : DEFAULT_TIMEOUT_MS
    const signal = o.signal
    const cancelled = (): RunOutcome => failure(SANDBOX_CODES.cancelled, t('sandbox.cancelled'), ms())
    if (signal?.aborted) return cancelled()
    const f = frame ?? open()
    const waited = await unlessAborted(f.ready, signal)
    if (waited === ABORTED) return cancelled()
    if (waited !== null) return { ok: false, error: waited, steps: [], ms: ms() }
    if (f.closed) return failure(SANDBOX_CODES.sandbox, t('sandbox.restarted'), ms())
    if (signal?.aborted) return cancelled()

    const id = nextId++
    return new Promise<RunOutcome>(resolve => {
      let guard: ReturnType<typeof setTimeout> | undefined
      const finish = (outcome: RunOutcome): void => {
        if (!f.runs.has(id)) return
        f.runs.delete(id)
        clearTimeout(guard)
        signal?.removeEventListener('abort', onAbort)
        resolve(outcome)
      }
      const onAbort = (): void => {
        if (!f.runs.has(id)) return
        if (!f.closed) post(f, { type: 'cancel', id })
        finish(cancelled())
      }
      f.runs.set(id, {
        result: data => finish(worded(data, limit, ms())),
        drop: (code, message) => finish(failure(code, message, ms()))
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      guard = setTimeout(() => {
        finish(failure(SANDBOX_CODES.timeout, t('sandbox.timeout', { seconds: seconds(limit) }), ms()))
        close(f)
        open()                                              // made again, ready for the next run
      }, limit + FRAME_GRACE_MS)
      try {
        post(f, { type: 'run', id, input, timeoutMs: limit })
      } catch (e) {
        finish(failure(SANDBOX_CODES.worker, t('sandbox.worker', { detail: textOf(e) }), ms()))
      }
    })
  }

  function dispose(): void {
    if (frame !== null) close(frame, SANDBOX_CODES.cancelled, t('sandbox.cancelled'))
    if (listening) {
      window.removeEventListener('message', onMessage)
      listening = false
    }
  }

  return { run, dispose }
}
