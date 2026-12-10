/**
 * A scene's look at each moment of its timeline (ADR-113, scenes.md「画面设定」「时间轴」): the base and the scene's
 * changes, with a moment's `SceneState.set` on top. Values change in place (`LookdevScene.applyValues`); only a new
 * structure — another shape of document, or a switch the runtime cannot flip in place — builds a new LookDev scene.
 * The viewer and `bb render` call `at(state)` every frame.
 */
import type { RenderHub } from '../three/hub'
import { sameShape } from '../../shared/scene/compose'
import type { SceneDoc } from '../../shared/scene/format'
import type { SceneState } from '../../shared/scene/state'
import { composeSceneLook, resolveSceneBase, type Resolved, type Shell } from './catalog'
import { LookdevScene, type AssetInfo, type StageLike } from './runtime'
import { t, type T } from '../i18n'

/** How a LookDev scene is built (as the viewer does: `LookdevScene.create`); tests count the builds. */
export type BuildLook = typeof LookdevScene.create

/** Where the suns' shadows fall (`LookdevScene.setShadowRegion`). */
export type ShadowRegion = Parameters<LookdevScene['setShadowRegion']>[0]

export interface SceneLookArgs {
  hub: RenderHub
  stage: StageLike
  shell: Shell
  scenePath: string
  doc: SceneDoc
  asset: AssetInfo
  signal?: AbortSignal
  /** Language of the error sentences (default: the page's). */
  tr?: T
}

export class SceneLook {
  private current: LookdevScene
  /** The document drawn now (the composed look of the last moment taken). */
  private resolved: Resolved
  /** `JSON.stringify(state.set)` of the moment drawn now. */
  private key = JSON.stringify({})
  private region: ShadowRegion = null
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false

  private constructor(private args: SceneLookArgs, private base: Resolved, first: Resolved, look: LookdevScene, private build: BuildLook) {
    this.resolved = first
    this.current = look
  }

  /** Read the base and build the scene's own look (no moment's values yet). Throws `SceneLookDocError` naming the field. */
  static async create(args: SceneLookArgs, build: BuildLook = (...a) => LookdevScene.create(...a)): Promise<SceneLook> {
    const { doc, scenePath, shell, signal } = args
    if (doc.version !== 2 || !doc.lookdev) throw new Error(`${scenePath} has no lookdev of its own: its look is the preview look (previewLook)`)
    const tr = args.tr ?? t
    const base = await resolveSceneBase(shell, scenePath, doc.lookdev, signal, tr)
    const first = composeSceneLook(scenePath, base, doc, {}, tr)
    const look = await build(args.hub, args.stage, first, args.asset, shell.lookdevContributions?.() ?? [], signal)
    return new SceneLook(args, base, first, look, build)
  }

  /** The LookDev drawn now. */
  get look(): LookdevScene { return this.current }

  /** The LookDev for this moment: the same object when only values changed, a new one after a rebuild. */
  at(state: SceneState): Promise<LookdevScene> {
    const run = this.queue.then(() => this.take(state))
    this.queue = run.catch(() => undefined)
    return run
  }

  /**
   * Fix where the suns' shadows fall (e.g. over the whole timeline), on this look and on every one built after it,
   * so a rebuild does not lose it. `null`: follow what is on screen again.
   */
  setShadowRegion(region: ShadowRegion): void {
    this.region = region
    this.current.setShadowRegion(region)
  }

  dispose(): void {
    this.disposed = true
    this.current.dispose()
  }

  private async take(state: SceneState): Promise<LookdevScene> {
    const key = JSON.stringify(state.set)
    if (this.disposed || key === this.key) return this.current
    const { doc, scenePath } = this.args
    const next = composeSceneLook(scenePath, this.base, doc, { extraSet: state.set, fieldOf: p => this.fieldOf(p, state) }, this.args.tr ?? t)
    if (sameShape(this.resolved.raw, next.raw) && this.current.applyValues(next)) {
      this.resolved = next
      this.key = key
      return this.current
    }
    const { hub, stage, asset, shell } = this.args
    const built = await this.build(hub, stage, next, asset, shell.lookdevContributions?.() ?? [])
    if (this.disposed) { built.dispose(); return this.current }
    if (this.region) built.setShadowRegion(this.region)
    this.current.dispose()
    this.current = built
    this.resolved = next
    this.key = key
    return built
  }

  /** The place in the scene file a value of the moment comes from: its key track, the shot playing, or `lookdev.set`. */
  private fieldOf(path: string, state: SceneState): string {
    const tl = this.args.doc.timeline
    const track = tl?.tracks.findIndex(k => k.kind === 'lookdev' && k.path === path && k.keys.length > 0) ?? -1
    if (track >= 0) return `timeline.tracks[${track}]`
    const shot = state.shot === null ? -1 : tl?.shots.findIndex(s => s.name === state.shot) ?? -1
    if (shot >= 0 && Object.prototype.hasOwnProperty.call(tl!.shots[shot]!.set, path)) return `timeline.shots[${shot}].set[${JSON.stringify(path)}]`
    return `lookdev.set[${JSON.stringify(path)}]`
  }
}
