/**
 * The grid's hover preview of a scene (ADR-022, ADR-113, scenes.md「各处是否一致」). It starts from the shot its
 * thumbnail was taken with (`shootScene`): `defaults.time`, the look of that moment, the camera of that moment, the
 * thumbnail's aspect and pixels. A scene that moves (a timeline, or an animator playing its own clip) then plays on
 * from there as the viewer opens it: on the real clock, looping `defaults.range` (else the whole timeline; none: on and
 * on), every moment put on the scene's runtime, the look given that moment through that moment's camera (one ask at a
 * time, the latest wins), seen through that camera. With no camera the framing stays the thumbnail's. A scene that does
 * not move turns like a model when no camera draws it, and stays its thumbnail when one does: the thumbnail is that shot.
 */
import { advance, loopRange, openingTime, sceneMoves } from '../shared/v3/evaluate'
import type { SceneRuntime } from './runtime/index'
import { thumbnailView, type Prepared, type SceneShot, type StillView } from './thumbnail'

/** What resting the pointer on a scene's cell does: play its timeline, turn it, or nothing (the thumbnail is the shot). */
export type SceneHoverKind = 'play' | 'turn' | 'still'

export function sceneHoverKind(rt: SceneRuntime): SceneHoverKind {
  if (sceneMoves(rt.doc, rt.index)) return 'play'
  return rt.cameraAt(openingTime(rt.doc)) !== null ? 'still' : 'turn'
}

/** One moment of the hover: how to draw it, and its time (for shaders that read `time`). */
export interface HoverFrame extends StillView { time: number }

/** A scene playing in a grid cell. `moment` throws what posing a member throws; a look that fails goes to `onFail`. */
export class SceneHoverPlay {
  readonly rt: SceneRuntime
  private readonly range: [number, number] | null
  /** The look asked last (`RuntimeLook.keyAt`). */
  private key: string | null = null
  private busy = false
  private next: number | null = null

  constructor(private p: Prepared, private s: SceneShot, private onFail: (e: unknown) => void) {
    if (!p.scene) throw new Error('SceneHoverPlay needs a prepared scene')
    this.rt = p.scene
    this.range = loopRange(this.rt.doc, null)
    const look = s.shot.sceneLook
    if (look) this.key = look.keyAt(this.start, this.rt.cameraAt(this.start))
  }

  /** Where playing starts: the thumbnail's moment. */
  get start(): number { return openingTime(this.rt.doc) }

  /** `elapsed` seconds later on the real clock (a long pause does not jump far), coming round within the range. */
  after(time: number, elapsed: number): number { return advance(time, Math.min(0.25, Math.max(0, elapsed)), this.range) }

  /** Put the scene at `time`: objects placed and posed, the look asked for that moment; its camera and pixels. */
  moment(time: number, maxEdge: number): HoverFrame {
    this.rt.setTime(time)
    this.ask(time)
    const look = this.s.shot.sceneLook
    if (look) this.p.look = look.look
    return { ...thumbnailView(this.p, time, this.s.choice, maxEdge), time }
  }

  /** The scene at the thumbnail's moment again, its look included (before a hover plays, after one ends). */
  async rewind(): Promise<void> {
    const start = this.start
    this.rt.setTime(start)
    const look = this.s.shot.sceneLook
    if (!look) return
    const camera = this.rt.cameraAt(start)
    this.key = look.keyAt(start, camera)
    this.p.look = await look.at(start, camera)
  }

  private ask(time: number): void {
    const look = this.s.shot.sceneLook
    if (!look) return
    const key = look.keyAt(time, this.rt.cameraAt(time))
    if (this.busy) { this.next = key === this.key ? null : time; return }
    if (key === this.key) return
    this.key = key
    this.busy = true
    look.at(time, this.rt.cameraAt(time)).then(l => {
      this.p.look = l
      this.busy = false
      const next = this.next
      this.next = null
      if (next !== null) this.ask(next)
    }, e => {
      this.busy = false
      this.next = null
      this.onFail(e)
    })
  }
}
