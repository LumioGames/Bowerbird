/**
 * Which moments `bb render` draws for a scene (scenes.md「出图」): one picture, `frames` pictures from `time`, a `range`
 * of the timeline, or named `shot`s one after another. Pure: every time a frame is drawn at comes from here — the
 * renderer only draws what this plans, so a frame of a sequence and a single picture of the same moment agree.
 *
 * - nothing asked: one frame at `time`, or `defaults.time`;
 * - `frames`: that many from `time` (or `defaults.time`); not with `range` or `shot`;
 * - `range`: `all` (the whole timeline), `default` (`defaults.range`, else all), `<from>..<to>` seconds;
 * - `shot`: a name or a list of names, their spans one after another in the order given;
 * - `fps`: the timeline's, without a timeline 12. A span `[a, b)` has `max(1, ceil((b − a) × fps − 1e-6))` frames at
 *   `a + i / fps` (worked out for each frame, never summed); at most `MAX_FRAMES` in all.
 * Every refusal is a `FramePlanError` with the message key it is said with.
 */
import type { SceneDoc } from '../shared/scene/format'
import { bindTracks } from '../shared/v3/evaluate'
import type { SceneIndex } from '../shared/v3/paths'
import type { SceneDocV3 } from '../shared/v3/types'
import { t, type Key } from './i18n'

/** A scene of any version: the plan reads only its defaults and timeline, which mean the same in each. */
export type PlanScene = SceneDoc | SceneDocV3

const openingOf = (doc: PlanScene): number => doc.defaults?.time ?? 0
const rangeOf = (doc: PlanScene): readonly [number, number] | null => doc.defaults?.range ?? null

export const MAX_FRAMES = 10000
export const DEFAULT_FPS = 12

export interface FramePlanParams { frames?: unknown; range?: unknown; shot?: unknown; fps?: unknown; time?: unknown }
export interface PlannedFrame { time: number; shot: string | null }

/** A request the plan cannot follow: the message key and its values (`message` is the sentence in the page language). */
export class FramePlanError extends Error {
  constructor(readonly key: Key, readonly params: Record<string, string | number> = {}) {
    super(t(key, params))
    this.name = 'FramePlanError'
  }
}

/** Given: not absent, null or blank (`--param x=` is not given). */
export function present(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

/** A number from a number or a numeric string (`--param` values are strings); anything else is NaN. */
function toNumber(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim()) return Number(v)
  return NaN
}

/** Whether these parameters ask for a sequence: any of `frames`, `range`, `shot` given. */
export function isSequence(params: FramePlanParams): boolean {
  return present(params.frames) || present(params.range) || present(params.shot)
}

/** Frames per second of a sequence: `fps` when given, else the timeline's, else 12. */
export function planFps(doc: PlanScene, params: FramePlanParams): number {
  if (!present(params.fps)) return doc.timeline?.fps ?? DEFAULT_FPS
  const f = toNumber(params.fps)
  if (!Number.isFinite(f) || f <= 0) throw new FramePlanError('render.badParam', { name: 'fps', allowed: '> 0' })
  return f
}

/** The shot playing at `t`, as the timeline evaluator finds it (shared/scene/timeline.ts). */
function shotAt(doc: PlanScene, t: number): string | null {
  return doc.timeline?.shots.find(s => s.from <= t && t < s.to)?.name ?? null
}

/** A `range` value as seconds, checked against the timeline of `duration` seconds. */
function parseRange(doc: PlanScene, v: unknown, duration: number): [number, number] {
  let r: [number, number] | null = null
  if (v === 'all') r = [0, duration]
  else if (v === 'default') { const d = rangeOf(doc); r = d ? [d[0], d[1]] : [0, duration] }
  else if (Array.isArray(v)) {
    if (v.length === 2 && v.every(x => typeof x === 'number' && Number.isFinite(x))) r = [v[0] as number, v[1] as number]
  } else if (typeof v === 'string') {
    const s = v.trim()
    const cut = s.indexOf('..')
    if (cut >= 0) {
      const a = s.slice(0, cut).trim(), b = s.slice(cut + 2).trim()
      const x = toNumber(a), y = toNumber(b)
      if (a && b && Number.isFinite(x) && Number.isFinite(y)) r = [x, y]
    }
  }
  if (!r || !(r[1] > r[0])) throw new FramePlanError('render.badRange')
  if (r[0] < 0 || r[1] > duration) throw new FramePlanError('render.rangeOut', { duration })
  return r
}

/** Frames of the span `[a, b)` at `fps`. */
function spanFrames(a: number, b: number, fps: number): number {
  return Math.max(1, Math.ceil((b - a) * fps - 1e-6))
}

/** The moments to draw, in order, each with the shot playing then. Throws `FramePlanError`. */
export function planFrames(doc: PlanScene, params: FramePlanParams): PlannedFrame[] {
  let start = openingOf(doc)
  if (present(params.time)) {
    start = toNumber(params.time)
    if (!Number.isFinite(start) || start < 0) throw new FramePlanError('render.badParam', { name: 'time', allowed: '≥ 0' })
  }
  if (!isSequence(params)) {
    if (present(params.fps)) throw new FramePlanError('render.badParam', { name: 'fps', allowed: 'frames | range | shot' })
    return [{ time: start, shot: shotAt(doc, start) }]
  }
  const hasFrames = present(params.frames), hasRange = present(params.range), hasShot = present(params.shot)
  if (hasFrames && (hasRange || hasShot)) throw new FramePlanError('render.seqConflict')
  if (hasRange && hasShot) throw new FramePlanError('render.badParam', { name: 'range, shot', allowed: 'range | shot' })
  const fps = planFps(doc, params)

  // the spans to draw, one after another: [from, to) and how many frames
  const spans: Array<{ from: number; count: number }> = []
  if (hasFrames) {
    const n = toNumber(params.frames)
    if (!Number.isInteger(n) || n < 1) throw new FramePlanError('render.badParam', { name: 'frames', allowed: `1..${MAX_FRAMES}` })
    spans.push({ from: start, count: n })
  } else {
    const tl = doc.timeline
    if (!tl) throw new FramePlanError('render.noTimeline', { name: hasRange ? 'range' : 'shot' })
    if (hasRange) {
      const [a, b] = parseRange(doc, params.range, tl.duration)
      spans.push({ from: a, count: spanFrames(a, b, fps) })
    } else {
      const names = (Array.isArray(params.shot) ? params.shot : [params.shot]).map(x => String(x).trim())
      for (const name of names) {
        const shot = tl.shots.find(s => s.name === name)
        if (!shot) {
          throw tl.shots.length
            ? new FramePlanError('render.noShot', { shot: name, shots: tl.shots.map(s => s.name).join(', ') })
            : new FramePlanError('render.noShots', { shot: name })
        }
        spans.push({ from: shot.from, count: spanFrames(shot.from, shot.to, fps) })
      }
    }
  }

  const total = spans.reduce((n, s) => n + s.count, 0)
  if (total > MAX_FRAMES) throw new FramePlanError('render.tooManyFrames', { max: MAX_FRAMES, n: total })
  const out: PlannedFrame[] = []
  for (const s of spans) {
    for (let i = 0; i < s.count; i++) {
      const time = s.from + i / fps
      out.push({ time, shot: shotAt(doc, time) })
    }
  }
  return out
}

/* ───────────── what the summary says ───────────── */

/** Every place a scene changes its look: `lookdev.lights` (by id), `lookdev.set`, each shot's `set`, the look's key tracks. */
export interface LookChanges { lights: string[]; set: string[]; shots: Record<string, string[]>; tracks: string[]; count: number }

export function lookChanges(doc: SceneDoc): LookChanges {
  const lights = doc.lookdev?.lights.map(l => l.id) ?? []
  const set = Object.keys(doc.lookdev?.set ?? {})
  const shots: Record<string, string[]> = {}
  for (const s of doc.timeline?.shots ?? []) { const keys = Object.keys(s.set); if (keys.length) shots[s.name] = keys }
  const tracks = (doc.timeline?.tracks ?? []).flatMap(t => (t.kind === 'lookdev' ? [t.path] : []))
  const count = lights.length + set.length + Object.values(shots).reduce((n, k) => n + k.length, 0) + tracks.length
  return { lights, set, shots, tracks, count }
}

/** One run of frames drawn in a row with the same shot and camera. */
export interface ShotRun { shot: string | null; camera: string | null; from: number; to: number; frames: number }

export function shotRuns(frames: ReadonlyArray<{ time: number; shot: string | null; camera: string | null }>): ShotRun[] {
  const out: ShotRun[] = []
  for (const f of frames) {
    const last = out[out.length - 1]
    if (last && last.shot === f.shot && last.camera === f.camera) { last.to = f.time; last.frames++ } else out.push({ shot: f.shot, camera: f.camera, from: f.time, to: f.time, frames: 1 })
  }
  return out
}

/**
 * Members whose own file has clips (`clips[i]` for `doc.items[i]`) that the scene never plays: no `clip`, no action
 * track. Worth a reminder: an animated character standing still is usually a forgotten track.
 */
export function idleClips(doc: SceneDoc, clips: ReadonlyArray<readonly string[]>): Array<{ item: string; clips: string[] }> {
  const acting = new Set((doc.timeline?.tracks ?? []).flatMap(t => (t.kind === 'actions' ? [t.item] : [])))
  const out: Array<{ item: string; clips: string[] }> = []
  doc.items.forEach((it, i) => {
    const own = clips[i] ?? []
    if (own.length && it.clip === undefined && !acting.has(it.name)) out.push({ item: it.name, clips: [...own] })
  })
  return out
}

/**
 * The version 3 reading of `idleClips`: members (objects with a `model`, `clips[i]` for `memberPaths[i]`) whose own
 * file has clips that the scene never plays — no `animator` with a `clip`, no clip track. `nameOf` names a member as
 * its file does.
 */
export function idleClipsV3(
  doc: SceneDocV3, index: SceneIndex, memberPaths: readonly string[], clips: ReadonlyArray<readonly string[]>, nameOf: (path: string) => string
): Array<{ item: string; clips: string[] }> {
  const acting = bindTracks(doc, index).clips
  const out: Array<{ item: string; clips: string[] }> = []
  memberPaths.forEach((path, i) => {
    const own = clips[i] ?? []
    const a = index.get(path)!.object.components?.animator
    if (own.length && a?.clip === undefined && !acting.has(path)) out.push({ item: nameOf(path), clips: [...own] })
  })
  return out
}
