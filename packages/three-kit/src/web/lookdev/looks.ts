/**
 * The LookDev scenes of one loaded model: built on demand for the presets on screen (the viewer's, and each
 * wipe or strip that picks another), rebuilt when a preset changes (an edit, a file on disk). While a rebuild
 * runs the last working one keeps drawing; a failed rebuild leaves it and reports the error.
 */
import type { RenderHub } from '../three/hub'
import { LookdevScene, type AssetInfo, type StageLike } from './runtime'
import { lookdevStore } from './store'
import type { Shell } from './catalog'
import { t, type T } from '../i18n'

export interface LooksOptions {
  /** Something new to draw. */
  onReady(): void
  /** A preset could not be built (the first time, or after a change). */
  onError(id: string, error: unknown): void
}

export class StageLooks {
  private scenes = new Map<string, LookdevScene>()
  private building = new Map<string, number>()
  private errors = new Map<string, unknown>()
  private wanted = new Set<string>()
  private seq = 0
  private off: () => void
  private disposed = false

  constructor(private hub: RenderHub, private stage: StageLike, private asset: AssetInfo, private shell: Shell, private opts: LooksOptions, private tr: T = t) {
    this.off = lookdevStore.subscribe(changed => {
      for (const id of this.wanted) if (changed.has(id) || changed.size === 0) { this.errors.delete(id); this.build(id) }
    })
  }

  /** Make sure these presets are built (others are kept: switching back is instant). */
  want(ids: Iterable<string>): void {
    for (const id of ids) {
      this.wanted.add(id)
      if (!this.scenes.has(id) && !this.building.has(id) && !this.errors.has(id)) this.build(id)
    }
  }

  /** Try again after an error (e.g. a retry from the error note). */
  retry(id: string): void { this.errors.delete(id); this.build(id) }

  get(id: string): LookdevScene | null { return this.scenes.get(id) ?? null }
  error(id: string): unknown { return this.errors.get(id) ?? null }
  isLoading(id: string): boolean { return this.building.has(id) && !this.scenes.has(id) }

  private build(id: string): void {
    const n = ++this.seq
    this.building.set(id, n)
    void (async () => {
      try {
        const r = await lookdevStore.get(this.shell, id, this.tr)
        if (this.disposed || this.building.get(id) !== n) return
        const scene = await LookdevScene.create(this.hub, this.stage, r, this.asset, this.shell.lookdevContributions?.() ?? [])
        if (this.disposed || this.building.get(id) !== n) { scene.dispose(); return }
        this.scenes.get(id)?.dispose()
        this.scenes.set(id, scene)
        this.errors.delete(id)
        this.building.delete(id)
        this.opts.onReady()
      } catch (e) {
        if (this.building.get(id) !== n) return
        this.building.delete(id)
        this.errors.set(id, e)
        this.opts.onError(id, e)
      }
    })()
  }

  /** A scene threw while drawing (a shader that does not compile): drop it and report. */
  failed(id: string, e: unknown): void {
    this.scenes.get(id)?.dispose()
    this.scenes.delete(id)
    this.errors.set(id, e)
    this.opts.onError(id, e)
  }

  dispose(): void {
    this.disposed = true
    this.off()
    for (const s of this.scenes.values()) s.dispose()
    this.scenes.clear()
  }
}
