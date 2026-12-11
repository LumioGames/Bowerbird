/**
 * Timeline evaluation (ADR-113, scenes.md「时间轴」): `evaluateScene(doc, t)` turns a scene document into the state of
 * the scene at one moment. Pure and deterministic — no clock, no randomness, input never mutated — because the viewer,
 * thumbnails and `bb render` all call it and must agree to the byte.
 */
import type { Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import type { ActionSegment, CameraDef, Interp, Key, SceneDoc, SceneItem, SetValue, Shot, Track } from './format.js'
import type { ItemState, PoseState, SceneState } from './state.js'
import { sampleKeys as sampleAt } from '../v3/evaluate.js'

type Value = Vec3 | number | boolean | SetValue | number[]

/** Value of a key track at `t`: the one interpolation of every version (shared/v3/evaluate.ts). */
function sampleKeys(keys: Array<Key<Value>>, trackInterp: Interp, t: number): Value {
  return sampleAt(keys, trackInterp, t)
}

// ---- evaluation ----------------------------------------------------------------------------------------------------

function activeShot(shots: Shot[], t: number): Shot | null {
  return shots.find(s => s.from <= t && t < s.to) ?? null
}

function activeSegment(segs: ActionSegment[], t: number): ActionSegment | null {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    if (s.from <= t && (t < s.to || (i === segs.length - 1 && t === s.to))) return s
  }
  return null
}

function poseAt(seg: ActionSegment, t: number): PoseState {
  const tq = seg.sample ? seg.from + Math.floor((t - seg.from) * seg.sample) / seg.sample : t
  return { clip: seg.clip, clipFile: seg.clipFile ?? null, time: seg.offset + (tq - seg.from) * seg.speed, loop: seg.loop, inPlace: seg.inPlace }
}

export function evaluateScene(doc: SceneDoc, t: number): SceneState {
  const tl = doc.timeline
  const tracks: Track[] = tl?.tracks ?? []
  const shots = tl?.shots ?? []

  const items: ItemState[] = doc.items.map((it: SceneItem, index) => {
    const st: ItemState = {
      index, position: [...it.position], rotation: [...it.rotation], scale: [...it.scale], visible: it.visible,
      pose: it.clip ? { clip: it.clip, clipFile: it.clipFile ?? null, time: t, loop: true, inPlace: false } : null,
    }
    for (const tr of tracks) {
      if (tr.kind === 'item' && tr.item === it.name && tr.keys.length > 0) {
        const v = sampleKeys(tr.keys, tr.interp, t)
        if (tr.property === 'visible') st.visible = v as boolean
        else st[tr.property] = v as Vec3
      } else if (tr.kind === 'actions' && tr.item === it.name) {
        const seg = activeSegment(tr.actions, t)
        st.pose = seg ? poseAt(seg, t) : null
      }
    }
    return st
  })

  const cameras: Record<string, CameraDef> = {}
  for (const [name, c] of Object.entries(doc.cameras)) cameras[name] = { ...c, position: [...c.position], target: [...c.target] } as CameraDef
  for (const tr of tracks) {
    if (tr.kind !== 'camera' || tr.keys.length === 0) continue
    const cam = cameras[tr.camera]
    if (!cam) continue
    ;(cam as unknown as Record<string, unknown>)[tr.property] = sampleKeys(tr.keys, tr.interp, t)
  }

  const shot = activeShot(shots, t)
  const set: Record<string, SetValue> = { ...(doc.lookdev?.set ?? {}), ...(shot?.set ?? {}) }
  for (const tr of tracks) if (tr.kind === 'lookdev' && tr.keys.length > 0) set[tr.path] = sampleKeys(tr.keys, tr.interp, t) as SetValue

  return { time: t, items, cameras, camera: shot ? shot.camera : doc.defaults.camera, shot: shot ? shot.name : null, set }
}

/** Per item: its position at `defaults.time`, then the value of every key of its `position` track (scene coordinates). */
export function itemPositionSamples(doc: SceneDoc): Vec3[][] {
  const base = evaluateScene(doc, doc.defaults.time)
  return doc.items.map((it, i) => {
    const out: Vec3[] = [base.items[i]!.position]
    for (const tr of doc.timeline?.tracks ?? []) {
      if (tr.kind === 'item' && tr.item === it.name && tr.property === 'position') for (const k of tr.keys) out.push([...(k.value as Vec3)] as Vec3)
    }
    return out
  })
}
