/**
 * A runtime's look drawn at each moment (scene-plugin.md「画面 volume」, scenes.md「画面设定」): built once from the
 * scene's own look, then given the look of each moment through the camera the picture comes from (`SceneRuntime.look`).
 * Values change in place (`LookdevScene.applyValues`); only another structure — another base, another shape of
 * document — builds a new LookDev scene. The version 3 counterpart of lookdev/scene-look.ts, which the viewer still uses.
 */
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import type { Resolved, Shell } from '@bowerbird/three-kit/web/lookdev/catalog'
import { LookdevScene, type AssetInfo, type StageLike } from '@bowerbird/three-kit/web/lookdev/runtime'
import { sameShape } from '../../shared/scene/compose'
import type { SceneRuntime } from './index'

/** How a LookDev scene is built (as the viewer does: `LookdevScene.create`); tests count the builds. */
export type BuildLook = typeof LookdevScene.create

/** Where the suns' shadows fall (`LookdevScene.setShadowRegion`). */
export type ShadowRegion = Parameters<LookdevScene['setShadowRegion']>[0]

export interface RuntimeLookArgs {
  hub: RenderHub
  stage: StageLike
  shell: Shell
  asset: AssetInfo
  signal?: AbortSignal
  /** What is done to every composed look before it is drawn (a thumbnail trims it: `trimmed`). */
  finish?(look: Resolved): Resolved
}

/**
 * Whether a scene is drawn on a look per moment: its own look, or — when something of it changes the look — the
 * preview look `preview` with its changes (null: no preview look to change, it is drawn as it is).
 */
export function drawsMomentLook(rt: SceneRuntime, preview: string | null): boolean {
  return rt.ownLook || (preview !== null && rt.changesLook)
}

export class RuntimeLook {
  private current: LookdevScene
  private resolved: Resolved
  private key: string
  private region: ShadowRegion = null
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false

  private constructor(private rt: SceneRuntime, private args: RuntimeLookArgs, first: Resolved, key: string, look: LookdevScene, private build: BuildLook) {
    this.resolved = first
    this.key = key
    this.current = look
  }

  /**
   * Build the scene's own look (no moment, no camera), the runtime's bases read for `preview` (`loadLooks`). Throws
   * `SceneLookDocError` naming the object and component.
   */
  static async create(rt: SceneRuntime, preview: string | null, args: RuntimeLookArgs, build: BuildLook = (...a) => LookdevScene.create(...a)): Promise<RuntimeLook> {
    // a scene with a look of its own needs no preview look
    await rt.loadLooks(rt.ownLook ? null : preview, args.signal)
    const composed = rt.look(null, null)
    const first = finished(args, composed)
    const look = await build(args.hub, args.stage, first, args.asset, args.shell.lookdevContributions?.() ?? [], args.signal)
    return new RuntimeLook(rt, args, first, composed.key, look, build)
  }

  /** The LookDev drawn now. */
  get look(): LookdevScene { return this.current }

  /** The LookDev of moment `t` through `camera`: the same object when only values changed, a new one after a rebuild. */
  at(t: number, camera: string | null): Promise<LookdevScene> {
    const run = this.queue.then(() => this.take(t, camera))
    this.queue = run.catch(() => undefined)
    return run
  }

  /** The key of the look of moment `t` through `camera` (equal keys: the same look), without composing it. */
  keyAt(t: number, camera: string | null): string { return this.rt.lookKey(t, camera) }

  /** Fix where the suns' shadows fall, on this look and every one built after it. `null`: follow what is on screen. */
  setShadowRegion(region: ShadowRegion): void {
    this.region = region
    this.current.setShadowRegion(region)
  }

  dispose(): void {
    this.disposed = true
    this.current.dispose()
  }

  private async take(t: number, camera: string | null): Promise<LookdevScene> {
    if (this.disposed || this.rt.lookKey(t, camera) === this.key) return this.current
    const composed = this.rt.look(t, camera)
    const next = finished(this.args, composed)
    if (sameShape(this.resolved.raw, next.raw) && this.current.applyValues(next)) {
      this.resolved = next
      this.key = composed.key
      return this.current
    }
    const { hub, stage, asset, shell } = this.args
    const built = await this.build(hub, stage, next, asset, shell.lookdevContributions?.() ?? [])
    if (this.disposed) { built.dispose(); return this.current }
    if (this.region) built.setShadowRegion(this.region)
    this.current.dispose()
    this.current = built
    this.resolved = next
    this.key = composed.key
    return built
  }
}

const finished = (args: RuntimeLookArgs, r: Resolved): Resolved => (args.finish ? args.finish(r) : r)
