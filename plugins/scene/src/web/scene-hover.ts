/**
 * The grid's hover preview of a scene (ADR-022, ADR-113, scenes.md「各处是否一致」). It starts from the shot its
 * thumbnail was taken with (`shootScene`): `defaults.time`, the look of that moment, the camera of that moment, the
 * thumbnail's aspect and pixels. A scene that moves (a timeline, or a member playing a clip) then plays on from there
 * as the viewer opens it: on the real clock, looping `defaults.range` (else the whole timeline; none: on and on), every
 * moment evaluated and put on the members, the look given that moment's values (one ask at a time, the latest wins),
 * seen through that moment's camera. With no camera the framing stays the thumbnail's. A scene that does not move
 * turns like a model when no camera draws it, and stays its thumbnail when one does: the thumbnail is that shot.
 */
import type { SceneDoc } from '../shared/scene/format'
import type { SceneState } from '../shared/scene/state'
import { evaluateScene } from '../shared/scene/timeline'
import { applySceneState } from './three/scene-pose'
import { advance, loopRange, sceneMoves } from './viewer/scene-view'
import { thumbnailView, type Prepared, type SceneShot, type StillView } from './thumbnail'

/** What resting the pointer on a scene's cell does: play its timeline, turn it, or nothing (the thumbnail is the shot). */
export type SceneHoverKind = 'play' | 'turn' | 'still'

export function sceneHoverKind(doc: SceneDoc): SceneHoverKind {
  if (sceneMoves(doc)) return 'play'
  const at = evaluateScene(doc, doc.defaults.time)
  return at.camera !== null && at.cameras[at.camera] ? 'still' : 'turn'
}

/** One moment of the hover: how to draw it, and its time (for shaders that read `time`). */
export interface HoverFrame extends StillView { time: number }

/** A scene playing in a grid cell. `moment` throws what posing a member throws; a look that fails goes to `onFail`. */
export class SceneHoverPlay {
  readonly doc: SceneDoc
  private readonly range: [number, number] | null
  /** The look values asked last (`JSON.stringify(state.set)`). */
  private key: string
  private busy = false
  private next: SceneState | null = null

  constructor(private p: Prepared, private s: SceneShot, private onFail: (e: unknown) => void) {
    if (!p.scene) throw new Error('SceneHoverPlay needs a prepared scene')
    this.doc = p.scene.doc
    this.range = loopRange(this.doc, null)
    this.key = JSON.stringify(s.shot.state?.set ?? {})
  }

  /** Where playing starts: the thumbnail's moment. */
  get start(): number { return this.doc.defaults.time }

  /** `elapsed` seconds later on the real clock (a long pause does not jump far), coming round within the range. */
  after(time: number, elapsed: number): number { return advance(time, Math.min(0.25, Math.max(0, elapsed)), this.range) }

  /** Put the scene at `time`: members placed and posed, the look asked for that moment's values; its camera and pixels. */
  moment(time: number, maxEdge: number): HoverFrame {
    const state = evaluateScene(this.doc, time)
    applySceneState(this.p.scene!, state, this.doc.coordinates)
    this.ask(state)
    const look = this.s.shot.sceneLook
    if (look) this.p.look = look.look
    return { ...thumbnailView(this.p, state, this.s.choice, maxEdge), time }
  }

  /** The scene at the thumbnail's moment again, the look's values included (before a hover plays, after one ends). */
  async rewind(): Promise<void> {
    const state = evaluateScene(this.doc, this.start)
    applySceneState(this.p.scene!, state, this.doc.coordinates)
    const look = this.s.shot.sceneLook
    if (!look) return
    this.key = JSON.stringify(state.set)
    this.p.look = await look.at(state)
  }

  private ask(state: SceneState): void {
    const look = this.s.shot.sceneLook
    if (!look) return
    const key = JSON.stringify(state.set)
    if (this.busy) { this.next = key === this.key ? null : state; return }
    if (key === this.key) return
    this.key = key
    this.busy = true
    look.at(state).then(l => {
      this.p.look = l
      this.busy = false
      const next = this.next
      this.next = null
      if (next) this.ask(next)
    }, e => {
      this.busy = false
      this.next = null
      this.onFail(e)
    })
  }
}
