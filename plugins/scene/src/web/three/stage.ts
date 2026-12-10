/**
 * The stage of a `*.scene.json` (the kit's `ModelStage` around the scene's combined model) with its members: whether
 * any of them is animated, and posing every member that plays its own `clip` on the shared clock (the version 1 meaning).
 */
import type { LoadedModel } from '@bowerbird/three-kit/web/three/load'
import type { ModelAnalysis } from '@bowerbird/three-kit/web/three/analyze'
import { ModelStage } from '@bowerbird/three-kit/web/three/stage'
import type { LoadedSceneItem } from './scene-load'
import { poseMember } from './scene-pose'

export class SceneStage extends ModelStage {
  private sceneItems: LoadedSceneItem[] = []

  constructor(model: LoadedModel, info: ModelAnalysis, sceneItems: LoadedSceneItem[] = []) {
    super(model, info)
    this.sceneItems = sceneItems
  }

  /** Some member of a `*.scene.json` is animated at some moment: its own `clip`, or an action track. */
  get hasSceneClips(): boolean { return this.sceneItems.some(it => it.clips.size > 0) }

  /**
   * Pose every member of a `*.scene.json` that has its own `clip` at the shared clock `time` (seconds, looping per
   * member) — the version 1 meaning, and what the timeline gives such a member (scene-pose.ts). Members posed only
   * by an action track are left as they are.
   */
  poseScene(time: number): void {
    for (const it of this.sceneItems) {
      if (it.item.clip === undefined || !it.mixer) continue
      poseMember(it, { clip: it.item.clip, clipFile: it.item.clipFile ?? null, time, loop: true, inPlace: false })
    }
  }
}
