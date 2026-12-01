/**
 * Version store commits (versioning.md「内核与版本插件的配合」): changes within a short window are merged into one
 * commit; asset files are committed together with their sidecars. Without a version store plugin nothing happens.
 */
import { SIDECAR_SUFFIX } from '@bowerbird/schema'
import type { CoreLogger, LibraryPlugins } from '../contracts.js'

export class VersionCommitter {
  private paths = new Set<string>()
  private actors = new Set<string>()
  private messages = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  /** The commit under way, if any: commits go one after another, and `flush` waits for all of them (ADR-095). */
  private running: Promise<void> = Promise.resolve()

  constructor(private readonly plugins: () => LibraryPlugins | null, private readonly log: CoreLogger, private readonly windowMs = 5000) {}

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
   * Hand over what is waiting and return once the version store has it, including a commit the timer started
   * earlier and the store's own set-up: a caller about to overwrite a file must not race what is still reading it.
   */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.paths.size) { await this.running; return }
    const plugins = this.plugins()
    const vs = plugins?.versionStore()
    const paths = [...this.paths]
    const actors = [...this.actors]
    const actor = actors[0] ?? 'system:scanner'
    // everyone who changed something in this window is named (P2-14)
    const message = `${[...this.messages].join('; ')}（执行者：${actors.join('、') || actor}）`
    this.paths.clear(); this.actors.clear(); this.messages.clear()
    if (!vs || !plugins) return
    const at = new Date().toISOString()
    const run = this.running.then(async () => {
      try {
        await plugins.invoke(vs.pluginId, 'versionStore.commit', () => vs.store.commit({ paths }, { actor, message, at }))
      } catch (e) {
        this.log.warn('version commit failed', { error: String(e) })
      }
    })
    this.running = run
    await run
  }
}
