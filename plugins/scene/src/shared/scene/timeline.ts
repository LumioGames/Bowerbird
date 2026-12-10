/**
 * Timeline evaluation (ADR-113, scenes.md「时间轴」): `evaluateScene(doc, t)` turns a scene document into the state of
 * the scene at one moment. Pure and deterministic — no clock, no randomness, input never mutated — because the viewer,
 * thumbnails and `bb render` all call it and must agree to the byte.
 */
import type { Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import { hexToRgb } from '@bowerbird/three-kit/shared/lookdev/space'
import type { ActionSegment, CameraDef, Interp, Key, SceneDoc, SceneItem, SetValue, Shot, Track } from './format.js'
import type { ItemState, PoseState, SceneState } from './state.js'

type Value = Vec3 | number | boolean | SetValue | number[]

// ---- interpolation -------------------------------------------------------------------------------------------------

function toComps(v: unknown): number[] {
  if (typeof v === 'number') return [v]
  if (typeof v === 'string') return hexToRgb(v).map(c => c * 255) as number[]
  return v as number[]
}

function fromComps(like: unknown, c: number[]): Value {
  if (typeof like === 'number') return c[0]!
  if (typeof like === 'string') return '#' + c.map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')
  return c
}

/** Monotone cubic tangents (Fritsch–Carlson) for one component over all keys. */
function tangents(ts: number[], ys: number[]): number[] {
  const n = ts.length
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1]! - ys[i]!) / (ts[i + 1]! - ts[i]!))
  const m: number[] = new Array(n).fill(0)
  m[0] = d[0]!
  m[n - 1] = d[n - 2]!
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2
  for (let i = 0; i < n - 1; i++) {
    const di = d[i]!
    if (di === 0) { m[i] = 0; m[i + 1] = 0; continue }
    const a = m[i]! / di
    const b = m[i + 1]! / di
    const s = a * a + b * b
    if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * di; m[i + 1] = k * b * di }
  }
  return m
}

/** Value of a key track at `t`. `keys` must be non-empty and ordered by time. */
function sampleKeys(keys: Array<Key<Value>>, trackInterp: Interp, t: number): Value {
  const first = keys[0]!
  const last = keys[keys.length - 1]!
  const held = (v: Value): Value => (typeof v === 'string' ? fromComps(v, toComps(v)) : v)
  if (t <= first.t) return held(first.value)
  if (t >= last.t) return held(last.value)
  let i = 0
  while (i < keys.length - 2 && t >= keys[i + 1]!.t) i++
  const a = keys[i]!
  const b = keys[i + 1]!
  const mode = typeof a.value === 'boolean' ? 'step' : (a.interp ?? trackInterp)
  if (mode === 'step') return held(a.value)
  const ca = toComps(a.value)
  const cb = toComps(b.value)
  const dt = b.t - a.t
  const u = (t - a.t) / dt
  if (mode === 'linear') return fromComps(a.value, ca.map((x, k) => x + (cb[k]! - x) * u))
  const ts = keys.map(k => k.t)
  const all = keys.map(k => toComps(k.value))
  const u2 = u * u
  const u3 = u2 * u
  const h00 = 2 * u3 - 3 * u2 + 1
  const h10 = u3 - 2 * u2 + u
  const h01 = -2 * u3 + 3 * u2
  const h11 = u3 - u2
  return fromComps(a.value, ca.map((x, k) => {
    const m = tangents(ts, all.map(c => c[k]!))
    return h00 * x + h10 * dt * m[i]! + h01 * cb[k]! + h11 * dt * m[i + 1]!
  }))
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
