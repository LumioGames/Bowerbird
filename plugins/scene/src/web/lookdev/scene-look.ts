/**
 * A scene's look at each moment of its timeline (ADR-113, scenes.md「画面设定」「时间轴」): the base and the scene's
 * changes, with a moment's `SceneState.set` on top. Values change in place (`LookdevScene.applyValues`); only a new
 * structure — another shape of document, or a switch the runtime cannot flip in place — builds a new LookDev scene.
 * The viewer, thumbnails and `bb render` take it from `momentLook` (one rule for which scenes have one) and call
 * `at(state)` for the moment they draw.
 */
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { sameShape } from '../../shared/scene/compose'
import type { SceneDoc } from '../../shared/scene/format'
import type { SceneState } from '../../shared/scene/state'
import { resolveLookdev, type Resolved, type Shell } from '@bowerbird/three-kit/web/lookdev/catalog'
import { composeSceneLook, resolveSceneBase } from './catalog'
import { LookdevScene, type AssetInfo, type StageLike } from '@bowerbird/three-kit/web/lookdev/runtime'
import { t, type T } from '../i18n'

/* ───────────── which scenes have a look per moment ───────────── */

/** The timeline changes values of the look: a shot's `set`, or a key track on the look. */
export function timelineChangesLook(doc: SceneDoc): boolean {
  return !!doc.timeline && (doc.timeline.shots.some(s => Object.keys(s.set).length > 0) || doc.timeline.tracks.some(k => k.kind === 'lookdev'))
}

/**
 * The scene a look is composed from at each moment (scenes.md「画面设定」「时间轴」, ADR-114 §1): one rule for the
 * viewer, thumbnails and `bb render`, so they draw a moment the same way. A scene with its own `lookdev` is itself. A
 * scene without one whose timeline changes look values takes the look it previews with (`lookId`) as its base, with no
 * changes of its own; the moment's values go on top as usual (key tracks, then the shot's `set`, then the base). null:
 * nothing in the look changes over time — `lookId` is drawn as it is.
 */
export function momentScene(doc: SceneDoc, lookId: string | null): SceneDoc | null {
  if (doc.version === 2 && doc.lookdev) return doc
  if (lookId === null || !timelineChangesLook(doc)) return null
  return { ...doc, version: 2, lookdev: { base: lookId, lights: [], set: {} } }
}

/**
 * The preset id a scene's look per moment stands for in a viewer's choice of look: `scene:<path>` for its own look,
 * the preview look `lookId` when the timeline changes that one, null when there is no look per moment.
 */
export function momentLookId(doc: SceneDoc, scenePath: string, lookId: string | null): string | null {
  const m = momentScene(doc, lookId)
  return m === null ? null : m === doc ? `scene:${scenePath}` : lookId
}

/**
 * The scene's look per moment (`momentScene`), built; null when its look does not change over time. A scene drawn on
 * its preview look reads that look first, so a missing or broken one is said as itself (the scene has no
 * `lookdev.base` to name).
 */
export async function momentLook(args: Omit<SceneLookArgs, 'base'> & { lookId: string | null }, build?: BuildLook): Promise<SceneLook | null> {
  const doc = momentScene(args.doc, args.lookId)
  if (!doc) return null
  const base = doc === args.doc ? undefined : await resolveLookdev(args.shell, args.lookId!, args.signal, args.tr ?? t)
  return SceneLook.create({ ...args, doc, base }, build)
}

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
  /** The base, read already (else read from `doc.lookdev.base`). */
  base?: Resolved
  /**
   * What is done to every composed look before it is drawn (a thumbnail drops the background and the screen-wide
   * steps: `forThumbnail`). After the composition, so the scene's paths name the look as it is written.
   */
  finish?(look: Resolved): Resolved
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
    const base = args.base ?? await resolveSceneBase(shell, scenePath, doc.lookdev, signal, tr)
    const first = finished(args, composeSceneLook(scenePath, base, doc, {}, tr))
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
    const next = finished(this.args, composeSceneLook(scenePath, this.base, doc, { extraSet: state.set, fieldOf: p => this.fieldOf(p, state) }, this.args.tr ?? t))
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

const finished = (args: SceneLookArgs, r: Resolved): Resolved => (args.finish ? args.finish(r) : r)
