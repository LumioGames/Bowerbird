/**
 * What a scene looks like at one moment (ADR-113, scenes.md「时间轴」): the timeline evaluated at `time`. Only types:
 * the evaluator (`shared/scene/timeline.ts`) builds a `SceneState` from a `SceneDoc`, and the viewer and `bb render`
 * apply it to the loaded scene and its look.
 */
import type { Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import type { CameraDef, SetValue } from './format.js'

export interface PoseState {
  clip: string
  clipFile: string | null
  /** Seconds into the clip before wrapping: the runtime wraps (loop) or clamps (not loop) against the clip's duration. */
  time: number
  loop: boolean
  inPlace: boolean
}

export interface ItemState {
  /** Into `doc.items`. */
  index: number
  /** Scene coordinates; rotation in degrees. */
  position: Vec3
  rotation: Vec3
  scale: Vec3
  visible: boolean
  /** `null`: the rest pose. */
  pose: PoseState | null
}

export interface SceneState {
  time: number
  /** Same order and length as `doc.items`. */
  items: ItemState[]
  /** Every named camera with its keys applied at `time`. */
  cameras: Record<string, CameraDef>
  /** Active: the shot's camera, else `defaults.camera`, else null (free camera). */
  camera: string | null
  shot: string | null
  /** Everything that overrides the base LookDev at `time`, merged: lookdev.set < shot.set < lookdev keys. */
  set: Record<string, SetValue>
}
