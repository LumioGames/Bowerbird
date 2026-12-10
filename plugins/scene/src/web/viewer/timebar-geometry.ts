/**
 * Where things sit along a scene's time bar (scenes.md「打开即所见」「底部时间条」), as fractions of the timeline from
 * 0 (its start) to 1 (`duration`): the ruler's ticks, a block per shot, and a row per track with its keys (key
 * tracks) or its segments (action tracks). Time on the bar moves in whole frames of `timeline.fps`. Pure.
 */
import type { Timeline } from '../../shared/scene/format'

const frac = (t: number, duration: number) => (duration > 0 ? Math.min(1, Math.max(0, t / duration)) : 0)

/** The frame a time falls on (nearest whole frame) and the time of a frame. */
export function frameOf(t: number, fps: number): number { return Math.round(t * fps) }
export function timeOfFrame(f: number, fps: number): number { return f / fps }

export interface Tick { t: number; major: boolean }

/** Numbered steps to choose from, seconds. */
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]

/**
 * The ruler under a bar `width` px wide: numbered (`major`) ticks at the finest step at least `gap` px apart, and
 * finer ticks between them (fifths, or quarters of a 2-step).
 */
export function rulerTicks(duration: number, width: number, gap = 64): { major: number; minor: number; ticks: Tick[] } {
  if (!(duration > 0) || !(width > 0)) return { major: 0, minor: 0, ticks: [] }
  const pps = width / duration
  const major = STEPS.find(s => s * pps >= gap) ?? STEPS[STEPS.length - 1]!
  const lead = Number(String(major).replace(/^0\.0*/, '')[0])
  const minor = major / (lead === 2 ? 4 : lead === 1 || lead === 5 ? 5 : 3)
  const per = Math.round(major / minor)
  const ticks: Tick[] = []
  for (let i = 0; ; i++) {
    const t = Math.round(i * minor * 1e9) / 1e9
    if (t > duration + 1e-9) break
    ticks.push({ t, major: i % per === 0 })
  }
  return { major, minor, ticks }
}

export interface ShotSegment { index: number; name: string; camera: string; from: number; to: number; x0: number; x1: number }

export function shotSegments(tl: Timeline): ShotSegment[] {
  return tl.shots.map((s, index) => ({ index, name: s.name, camera: s.camera, from: s.from, to: s.to, x0: frac(s.from, tl.duration), x1: frac(s.to, tl.duration) }))
}

export interface KeyRow {
  /** Into `timeline.tracks`. */
  track: number
  kind: 'item' | 'camera' | 'lookdev' | 'actions'
  /** The member, camera or LookDev path the track changes. */
  target: string
  property: string | null
  /** Where its keys are (key tracks). */
  keys: number[]
  /** Its segments (action tracks). */
  spans: Array<{ x0: number; x1: number; clip: string }>
}

export function keyRows(tl: Timeline): KeyRow[] {
  return tl.tracks.map((t, track): KeyRow => {
    const keys = t.kind === 'actions' ? [] : t.keys.map(k => frac(k.t, tl.duration))
    switch (t.kind) {
      case 'item': return { track, kind: 'item', target: t.item, property: t.property, keys, spans: [] }
      case 'camera': return { track, kind: 'camera', target: t.camera, property: t.property, keys, spans: [] }
      case 'lookdev': return { track, kind: 'lookdev', target: t.path, property: null, keys, spans: [] }
      case 'actions': return { track, kind: 'actions', target: t.item, property: null, keys, spans: t.actions.map(a => ({ x0: frac(a.from, tl.duration), x1: frac(a.to, tl.duration), clip: a.clip })) }
    }
  })
}
