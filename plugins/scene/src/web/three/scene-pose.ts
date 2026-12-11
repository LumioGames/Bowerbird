/**
 * A member's pose at one moment (ADR-113, scenes.md「时间轴」「动作轨道」): one clip at one clip time, or the rest
 * pose. Set outright: the same pose gives the same picture whatever was shown before, so the viewer can jump anywhere
 * on the timeline and `bb render` draws a frame alone exactly as it draws it in a sequence (the runtime calls it).
 */
import type * as THREE from 'three'
import type { PoseState } from '../../shared/scene/state'
import { clipKey, memberRootMotion, SceneMemberError, type LoadedSceneItem } from './scene-load'

/** Seconds into a clip of `duration` for an unwrapped `time`: around and around when `loop`, else held at the ends. */
export function clipTime(time: number, duration: number, loop: boolean): number {
  if (!(duration > 0)) return 0
  if (loop) return ((time % duration) + duration) % duration
  return Math.min(Math.max(time, 0), duration)
}

/**
 * The `inPlace` correction last written into a member's root node. The mixer writes a node only when the value it
 * computes changes, so before anything else the node gets back the value the mixer believes it holds.
 */
const shifted = new WeakMap<LoadedSceneItem, { node: THREE.Object3D; by: [number, number, number] }>()

/**
 * Pose one member: `pose` null is the rest pose (the file's own node transforms); otherwise the clip at its clip
 * time, alone at full weight, evaluated once at that time (nothing accumulates between calls). `scene` names the
 * scene in errors: a clip the scene did not load (`noClip`), `inPlace` without root motion.
 */
export function poseMember(it: LoadedSceneItem, pose: PoseState | null, scene = ''): void {
  const undo = shifted.get(it)
  if (undo) {
    undo.node.position.x += undo.by[0]
    undo.node.position.y += undo.by[1]
    undo.node.position.z += undo.by[2]
    shifted.delete(it)
  }
  const use = pose ? it.clips.get(clipKey(pose.clip, pose.clipFile)) : undefined
  if (pose && !use) throw new SceneMemberError(scene, it.item.name, it.item.file, it.asset.path, 'noClip', pose.clip)
  // stopping an action gives its nodes back the values they had before it started: the rest pose
  for (const c of it.clips.values()) if (c.action !== use?.action && c.action.isScheduled()) c.action.stop()
  if (!pose || !use || !it.mixer) return
  const a = use.action
  if (!a.isScheduled()) { a.reset(); a.play() }
  a.paused = true
  a.setEffectiveWeight(1)
  const d = use.clip.duration
  const tau = clipTime(pose.time, d, pose.loop)
  a.time = tau
  it.mixer.update(0)
  if (pose.inPlace && d > 0) {
    const rm = memberRootMotion(scene, it, use.clip, pose.clip)
    const k = tau / d
    const by: [number, number, number] = [rm.drift[0] * k, rm.drift[1] * k, rm.drift[2] * k]
    rm.node.position.x -= by[0]
    rm.node.position.y -= by[1]
    rm.node.position.z -= by[2]
    shifted.set(it, { node: rm.node, by })
  }
}
