/**
 * What the viewer knows about a clip beyond its name and length (ADR-089): its frame rate (read from the keys),
 * frame numbers, whether it loops, where it comes from, the name people gave it, and the timeline of a transition
 * between two clips. Pure functions on three's AnimationClip — no scene, no WebGL.
 */
import * as THREE from 'three'
import { DEFAULT_FPS, lastFrame, snapFps } from '../../shared/anim'

/** Where a clip comes from: the file on screen (null) or an animation asset that points at this model (ADR-088). */
export interface ClipSource { id: string; name: string }

export interface ClipEntry {
  clip: THREE.AnimationClip
  /** The name in the file; null when it has none (shown as「动画 n」). */
  name: string | null
  duration: number
  fps: number
  /** Frames 0 … `last`. */
  last: number
  /** First and last key agree on every track. */
  loops: boolean
  source: ClipSource | null
  /** Tracks whose node this model does not have (they do nothing). */
  unbound: number
}

/**
 * Frames per second of a clip: the most common gap between two keys over all tracks (to 0.1 ms), snapped to a
 * common rate. `stated`: what the file says (FBX), used as it is. 30 when nothing can be read.
 */
export function clipFps(clip: THREE.AnimationClip, stated: number | null = null): number {
  if (stated && stated > 0) return stated
  const seen = new Map<number, number>()
  for (const tr of clip.tracks) {
    const t = tr.times
    for (let i = 1; i < t.length; i++) {
      const d = Math.round((t[i]! - t[i - 1]!) * 1e4)
      if (d > 0) seen.set(d, (seen.get(d) ?? 0) + 1)
    }
  }
  let best = 0, votes = 0
  for (const [d, n] of seen) if (n > votes || (n === votes && d < best)) { best = d; votes = n }
  return (best ? snapFps(1e4 / best) : null) ?? DEFAULT_FPS
}

const LOOP_EPSILON = 1e-3
/** Keys a track needs before its own frame-to-frame step says anything about the seam. */
const LOOP_MIN_KEYS = 4

/**
 * A clip loops when jumping from its last key back to its first is no bigger a step than the clip takes between
 * two neighbouring keys anyway — on every track. That covers both ways loops are exported: with the first frame
 * repeated at the end (the seam is zero) and without it (the seam is one ordinary frame). A walk that ends a metre
 * from where it began does not loop: that seam is thirty frames' worth. 「A step it takes anyway」 is the step nine
 * frames in ten stay under, so one frame that jumps (a switch from 0 to 1 that then holds) does not make a jump at
 * the seam look ordinary. Tracks with fewer than four keys must end exactly where they start. Rotations are
 * compared as rotations (q and −q are the same).
 */
export function clipLoops(clip: THREE.AnimationClip): boolean {
  if (!clip.tracks.length || !(clip.duration > 0)) return false
  for (const tr of clip.tracks) {
    const size = tr.getValueSize()
    const v = tr.values
    const n = tr.times.length
    if (n < 2) continue
    // cubic-spline tracks store in-tangent, value, out-tangent per key
    const stride = v.length / n
    const off = stride === size * 3 ? size : 0
    const quat = tr.ValueTypeName === 'quaternion' && size === 4
    const dist = (i: number, j: number): number => {
      const a = i * stride + off, b = j * stride + off
      let s = 0
      if (quat) {
        for (let k = 0; k < 4; k++) s += v[a + k]! * v[b + k]!
        return Math.sqrt(Math.max(0, 2 * (1 - Math.abs(s)))) // chord between the two rotations
      }
      for (let k = 0; k < size; k++) s += (v[a + k]! - v[b + k]!) ** 2
      return Math.sqrt(s)
    }
    let step = 0
    if (n >= LOOP_MIN_KEYS) {
      const steps: number[] = []
      for (let i = 1; i < n; i++) steps.push(dist(i - 1, i))
      steps.sort((x, y) => x - y)
      step = steps[Math.floor((steps.length - 1) * 0.9)]!
    }
    if (dist(n - 1, 0) > Math.max(LOOP_EPSILON, step * 1.5)) return false
  }
  return true
}

/** Tracks of `clip` that name a node `root` does not have. */
export function unboundTracks(clip: THREE.AnimationClip, root: THREE.Object3D): number {
  let n = 0
  for (const tr of clip.tracks) {
    let node: unknown = null
    try { node = THREE.PropertyBinding.findNode(root, THREE.PropertyBinding.parseTrackName(tr.name).nodeName) } catch { /* not a property path */ }
    if (!node) n++
  }
  return n
}

export function describeClip(clip: THREE.AnimationClip, root: THREE.Object3D, source: ClipSource | null, stated: number | null = null): ClipEntry {
  const fps = clipFps(clip, stated)
  return { clip, name: clip.name || null, duration: clip.duration, fps, last: lastFrame(clip.duration, fps), loops: clipLoops(clip), source, unbound: unboundTracks(clip, root) }
}

/* ───────────── frames ───────────── */

export function frameAt(t: number, fps: number): number { return Math.round(t * fps) }

/**
 * The time `frames` whole frames away from `t` (negative: back), on the frame grid: a time between two frames first
 * goes to the nearer one in that direction. Clamped to 0 … `duration`; the last step lands on the clip's end.
 */
export function stepFrames(t: number, frames: number, fps: number, duration: number): number {
  const exact = t * fps
  const on = Math.abs(exact - Math.round(exact)) < 1e-4
  const from = on ? Math.round(exact) : frames > 0 ? Math.floor(exact) : Math.ceil(exact)
  return Math.min(duration, Math.max(0, (from + frames) / fps))
}

/**
 * The ruler under the time slider: a short tick every `minor` frames (at least 4 px apart), a long one with its
 * frame number every `major` frames (at least 44 px apart). Steps are 1, 2, 5, 10, 20, 50 …
 */
export function rulerSteps(last: number, width: number): { minor: number; major: number } {
  const per = last > 0 && width > 0 ? width / last : Infinity
  const nice = (min: number): number => {
    for (let p = 1; ; p *= 10) for (const k of [1, 2, 5]) if (k * p * per >= min || k * p >= Math.max(1, last)) return k * p
  }
  const minor = nice(4)
  let major = nice(44)
  if (major % minor) major = Math.ceil(major / minor) * minor
  return { minor, major: Math.max(major, minor) }
}

/* ───────────── a transition between two clips ───────────── */

export const FADE_MIN = 0.05, FADE_MAX = 1, FADE_DEFAULT = 0.3
const SHOULDER = 1

/**
 * The timeline of「A → B」: the last `lead` seconds of A alone, `fade` seconds of both, `tail` seconds of B alone.
 * `fade` is cut to the shorter clip.
 */
export interface Transition { lead: number; fade: number; tail: number; length: number }

export function transitionPlan(durationA: number, durationB: number, fade: number): Transition {
  const f = Math.max(0, Math.min(fade, durationA, durationB))
  const lead = Math.max(0, Math.min(SHOULDER, durationA - f))
  const tail = Math.max(0, Math.min(SHOULDER, durationB - f))
  return { lead, fade: f, tail, length: lead + f + tail }
}

/** Where both clips are at `tau` seconds into the transition, and how much of B shows (0 … 1). */
export function transitionAt(p: Transition, durationA: number, tau: number): { timeA: number; timeB: number; weightB: number } {
  const t = Math.min(p.length, Math.max(0, tau))
  const weightB = p.fade > 0 ? Math.min(1, Math.max(0, (t - p.lead) / p.fade)) : t >= p.lead ? 1 : 0
  return { timeA: Math.min(durationA, durationA - p.lead - p.fade + t), timeB: Math.max(0, t - p.lead), weightB }
}

/* ───────────── names people give clips (.bmeta `fields`, ADR-089) ───────────── */

/**
 * The plugin's namespace in a .bmeta's `fields`. By convention that is the plugin's id, but the kernel keeps every
 * namespace that starts with `bowerbird.` for itself (ADR-051) and refuses writes to them — and a built-in plugin's
 * id starts with just that. So: the id with a hyphen for the dot. It still says whose data it is, and no plugin id
 * of the usual `author.name` form can be the same.
 */
export const FIELDS_NS = 'bowerbird-model'

export interface ClipNote { title?: string; loop?: boolean }

/** `fields['bowerbird-model'].clips` of an asset, cleaned: clip name in the file → { title, loop }. */
export function clipNotes(fields: Record<string, Record<string, unknown>> | undefined): Record<string, ClipNote> {
  const raw = fields?.[FIELDS_NS]?.clips
  const out: Record<string, ClipNote> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const note: ClipNote = {}
    if (typeof o.title === 'string' && o.title.trim()) note.title = o.title.trim()
    if (typeof o.loop === 'boolean') note.loop = o.loop
    if (note.title !== undefined || note.loop !== undefined) out[name] = note
  }
  return out
}

/**
 * The plugin's namespace with one clip's note changed (`undefined` removes that part), ready for
 * `assets.apply({ fields: { [FIELDS_NS]: … } })`: null when nothing is left in the namespace.
 */
export function withClipNote(fields: Record<string, Record<string, unknown>> | undefined, clip: string, patch: { title?: string | null; loop?: boolean | null }): Record<string, unknown> | null {
  const ns = { ...(fields?.[FIELDS_NS] ?? {}) }
  const notes = clipNotes(fields)
  const next: ClipNote = { ...(notes[clip] ?? {}) }
  if (patch.title !== undefined) { if (patch.title && patch.title.trim()) next.title = patch.title.trim(); else delete next.title }
  if (patch.loop !== undefined) { if (patch.loop === null) delete next.loop; else next.loop = patch.loop }
  if (next.title === undefined && next.loop === undefined) delete notes[clip]
  else notes[clip] = next
  if (Object.keys(notes).length) ns.clips = notes
  else delete ns.clips
  return Object.keys(ns).length ? ns : null
}
