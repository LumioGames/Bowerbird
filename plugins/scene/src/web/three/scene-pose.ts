/**
 * A scene at one moment, on its three.js objects (ADR-113, scenes.md「时间轴」「动作轨道」「阴影」): every member's
 * position, rotation, scale and visibility, and its pose — one clip at one clip time, or the rest pose — from a
 * `SceneState`. Everything is set outright: the same state gives the same picture whatever was shown before, so the
 * viewer can jump anywhere on the timeline and `bb render` draws a frame alone exactly as it draws it in a sequence.
 * Also the one region the shadow covers for a whole timeline.
 */
import * as THREE from 'three'
import type { Coordinates, Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import { toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import type { PoseState, SceneState } from '../../shared/scene/state'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import { applyItemTransform, clipKey, memberRootMotion, SceneMemberError, type LoadedScene, type LoadedSceneItem } from './scene-load'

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

/**
 * Put the scene as `state` says: every member's transform and visibility (in `coordinates`), then its pose. Members
 * not in `state` are left as they are.
 */
export function applySceneState(loaded: LoadedScene, state: SceneState, coordinates: Coordinates): void {
  for (const st of state.items) {
    const it = loaded.items[st.index]?.index === st.index ? loaded.items[st.index] : loaded.items.find(x => x.index === st.index)
    if (!it) continue
    applyItemTransform(it.wrapper, st, coordinates)
    if (!it.mixer && !st.pose) continue
    poseMember(it, st.pose, loaded.label)
    it.wrapper.updateMatrixWorld(true)
  }
}

/**
 * The region the shadow covers for the whole timeline (scenes.md「阴影」): every member's rest box at its static
 * rotation and scale, moved so its position sits at each of its sampled positions (`samples[i]` for `doc.items[i]`,
 * scene coordinates; none: where it stands), all joined; the sphere around that box.
 */
export function computeShadowRegion(loaded: LoadedScene, samples: Vec3[][], coordinates: Coordinates): { center: THREE.Vector3; radius: number } {
  const all = new THREE.Box3()
  const placed = new THREE.Object3D()
  const moved = new THREE.Box3()
  const by = new THREE.Vector3()
  for (const it of loaded.items) {
    if (it.restBox.isEmpty()) continue
    applyItemTransform(placed, it.item, coordinates)
    const box = it.restBox.clone().applyMatrix4(placed.matrixWorld)
    const at = toThreePos(it.item.position, coordinates)
    const list = samples[it.index]?.length ? samples[it.index]! : [it.item.position]
    for (const s of list) {
      const p = toThreePos(s, coordinates)
      all.union(moved.copy(box).translate(by.set(p[0] - at[0], p[1] - at[1], p[2] - at[2])))
    }
  }
  const f = framed(all)
  return { center: f.center, radius: f.radius }
}
