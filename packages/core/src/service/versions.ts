/**
 * Version store commits (versioning.md「内核与版本插件的配合」): changes within a short window are merged into one
 * commit; asset files are committed together with their sidecars. Without a version store plugin nothing happens.
 *
 * A commit that fails is not dropped: its paths are handed over again with the next one, and the failure is reported
 * (a library issue, versioning.md「提交失败」) until the failed work itself succeeds.
 */
import { SIDECAR_SUFFIX, joinMessages, materializeMessage, messageOf, formatMessage, type LocalizedMessage } from '@bowerbird/schema'
import { msg } from './messages.en.js'
import type { CoreLogger, LibraryPlugins } from '../contracts.js'

/** The last commit (or set-up of the store) that failed and has not been made up for since. */
export interface CommitFailure { at: string; error: string; errorI18n?: LocalizedMessage; paths: number }

export interface CommitReport {
  /** A commit or the store's set-up failed: called again with what is true now each time it fails again. */
  failed(f: CommitFailure & { plugin: string; store: string; storeI18n?: LocalizedMessage }): void
  /** What failed has been made since. */
  succeeded(): void
}

function failureReason(e: unknown) {
  const reason = messageOf(e)
  return typeof reason === 'string' ? { error: reason } : { error: formatMessage(reason), errorI18n: materializeMessage(reason) }
}

function storeFields(plugins: LibraryPlugins | null, vs: { pluginId: string; displayName: string }) {
  const storeI18n = plugins?.manifestText?.(vs.pluginId, vs.displayName)
  return { plugin: vs.pluginId, store: vs.displayName, ...(storeI18n && { storeI18n }) }
}

export class VersionCommitter {
  private paths = new Set<string>()
  private actors = new Set<string>()
  private messages = new Set<string>()
  /** A batch whose commit failed: handed over again with the next one, until one succeeds. */
  private failedPaths = new Set<string>()
  private failedActors = new Set<string>()
  private failedMessages = new Set<string>()
  private setupFailure: CommitFailure | null = null
  private lastFailure: CommitFailure | null = null
  private timer: NodeJS.Timeout | null = null
  /** The commit under way, if any: commits go one after another, and `flush` waits for all of them (ADR-095). */
  private running: Promise<void> = Promise.resolve()

  constructor(
    private readonly plugins: () => LibraryPlugins | null,
    private readonly log: CoreLogger,
    private readonly windowMs = 5000,
    private readonly report?: CommitReport
  ) {}

  /** The last failure not made up for yet, including setup failures. */
  get failure(): CommitFailure | null { return this.lastFailure }

  /** Whether a batch that failed waits to be handed over again. */
  get waiting(): boolean { return this.failedPaths.size > 0 }

  /** Whether a change of this path waits in the window, not handed to the version store yet. */
  pending(path: string): boolean { return this.paths.has(path) }

  add(paths: string[], actor: string, message: string): void {
    const vs = this.plugins()?.versionStore()
    if (!vs) return
    for (const p of paths) { this.paths.add(p); if (!p.endsWith(SIDECAR_SUFFIX)) this.paths.add(p + SIDECAR_SUFFIX) }
    this.actors.add(actor)
    this.messages.add(message)
    if (!this.timer) {
      this.timer = setTimeout(() => { void this.flush() }, this.windowMs)
      this.timer.unref?.()
    }
  }

  /**
   * Keep other work of the version store in line, its `init` above all: a store may take its first copy of the
   * library there. Commits and `flush` wait for it, so nothing is overwritten before the store has it (ADR-095).
   */
  track(work: Promise<unknown>): void {
    const before = this.running
    this.running = Promise.all([before, work.then(() => {}, () => {})]).then(() => {})
  }

  /** Wait for what the version store is already doing, without handing over anything new. */
  async settled(): Promise<void> { await this.running }

  /**
   * The store's set-up (`init`) failed or succeeded. A failed one is reported like a failed commit (a store may
   * commit there, ADR-095); a successful one makes up for an earlier failure only when no failed batch waits.
   */
  setUp(ok: boolean, error?: unknown): void {
    const plugins = this.plugins()
    const vs = plugins?.versionStore()
    if (ok) {
      this.setupFailure = null
      if (!this.failedPaths.size && this.lastFailure) { this.lastFailure = null; this.report?.succeeded() }
      return
    }
    if (!vs) return
    this.setupFailure = this.lastFailure = { at: new Date().toISOString(), ...failureReason(error), paths: this.failedPaths.size }
    this.report?.failed({ ...this.lastFailure, ...storeFields(plugins, vs) })
  }

  /** The version store changed or went away: what failed for the old one is not handed to the new one. */
  reset(): void {
    this.setupFailure = null
    this.failedPaths.clear(); this.failedActors.clear(); this.failedMessages.clear()
    if (this.lastFailure) { this.lastFailure = null; this.report?.succeeded() }
  }

  /**
   * Hand over what is waiting — the window's changes and a batch that failed before — and return once the version
   * store has it, including a commit the timer started earlier and the store's own set-up: a caller about to
   * overwrite a file must not race what is still reading it. Never rejects: a failure is kept and reported.
   */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.paths.size && !this.failedPaths.size) { await this.running; return }
    const plugins = this.plugins()
    const vs = plugins?.versionStore()
    const paths = [...new Set([...this.failedPaths, ...this.paths])]
    const actors = [...new Set([...this.failedActors, ...this.actors])]
    const actor = actors[0] ?? 'system:scanner'
    // everyone who changed something in this window is named (P2-14)
    const changes = [...new Set([...this.failedMessages, ...this.messages])].join('; ')
    const messageI18n = materializeMessage(msg`${changes}（执行者：${joinMessages(actors.length ? actors : [actor], msg`、`)}）`)
    const retried = { paths: [...this.failedPaths], actors: [...this.failedActors], messages: [...this.failedMessages] }
    const fresh = { actors: [...this.actors], messages: [...this.messages] }
    this.paths.clear(); this.actors.clear(); this.messages.clear()
    if (!vs || !plugins) return
    const at = new Date().toISOString()
    const run = this.running.then(async () => {
      try {
        const meta = { actor, message: messageI18n.source, messageI18n, at }
        await plugins.invoke(vs.pluginId, 'versionStore.commit', () => vs.store.commit({ paths }, meta))
        // only what this commit carried: a batch that failed while it waited is still to be made
        for (const p of retried.paths) this.failedPaths.delete(p)
        for (const a of retried.actors) this.failedActors.delete(a)
        for (const m of retried.messages) this.failedMessages.delete(m)
        if (!this.failedPaths.size && this.setupFailure) {
          this.lastFailure = this.setupFailure
          this.report?.failed({ ...this.lastFailure, ...storeFields(plugins, vs) })
        } else if (!this.failedPaths.size && this.lastFailure) { this.lastFailure = null; this.report?.succeeded() }
      } catch (e) {
        const subset = (e as { failedPaths?: unknown } | null)?.failedPaths
        const failed = Array.isArray(subset) ? new Set(subset) : null
        const retry = failed ? paths.filter(p => failed.has(p)) : []
        for (const p of retried.paths) this.failedPaths.delete(p)
        for (const p of retry.length ? retry : paths) this.failedPaths.add(p)
        for (const a of fresh.actors) this.failedActors.add(a)
        for (const m of fresh.messages) this.failedMessages.add(m)
        this.lastFailure = { at, ...failureReason(e), paths: this.failedPaths.size }
        this.log.warn('version commit failed', { error: String(e), paths: this.failedPaths.size })
        this.report?.failed({ ...this.lastFailure, ...storeFields(plugins, vs) })
      }
    })
    this.running = run
    await run
  }
}
