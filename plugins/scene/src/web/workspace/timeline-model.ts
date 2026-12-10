/**
 * What the timeline shows of a version 3 scene (scene-plugin.md「查看器：层级、检查器、时间轴」): the shots, then one
 * group per object that has tracks (in tree order), a row per bound property (transform first, then components in
 * the object's order) and a row per action track. Built once per document; the timeline component only draws it.
 * Labels go through i18n; the value at a moment and what a clip is (its length) come from the caller (`helpers`).
 */
import { BUILTIN_COMPONENTS, SCENE_PLUGIN_ID, TRANSFORM_PROPS, type ComponentDecl } from '../../shared/v3/components'
import type { SceneIndex } from '../../shared/v3/paths'
import { parseSetPath } from '../../shared/v3/setpath'
import { isClipTrack, type ClipSegmentV3, type SceneDocV3, type SceneObject } from '../../shared/v3/types'
import { DICTS, t as pageT, type Key, type T } from '../i18n'
import { declIcon, type WsIconName } from './icons'

export interface TimelineShot { name: string; /** The camera object's path. */ camera: string; from: number; to: number; color: string }

export interface TimelineClip {
  name: string
  from: number
  to: number
  /** Timeline seconds one loop of the clip takes (its length over the segment's speed): a thin line at each. */
  cycle?: number
  /** Timeline seconds of the first loop already played at `from` (the segment's `offset`): the first line comes `cycle - phase` after `from`. */
  phase?: number
  /** 「循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关」, or the time span when the clip's length is not known. */
  detail: string
}

export interface TimelineRow {
  /** `<object path>/<component>.<property>`, `<object path>/.<property>` for the transform, `<object path>/animator.clip` for actions. */
  id: string
  label: string
  /** Absent for the transform. */
  component?: string
  property?: string
  kind: 'keys' | 'clips'
  /** Key times, ascending. */
  keys?: number[]
  clips?: TimelineClip[]
  /** The value at a moment, as the row's header writes it. */
  valueAt?(t: number): string
}

export interface TimelineGroup {
  path: string
  label: string
  /** An icon of `./icons` (the object's main component). */
  icon: WsIconName
  rows: TimelineRow[]
  /** The colour of the shot that uses this camera, for its keys; absent: the text colour. */
  color?: string
}

export interface TimelineModel {
  duration: number
  fps: number
  /** `defaults.range`: time outside it is drawn pale. */
  range?: [number, number]
  shots: TimelineShot[]
  groups: TimelineGroup[]
}

export interface ClipInfo { duration?: number; posesPerSecond?: number; inPlace?: boolean }

export interface TimelineHelpers {
  /** The value of a property at time `t`, written for a row header (component `undefined`: the transform; actions ask for `animator` · `clip`). */
  valueAt?(path: string, component: string | undefined, property: string, t: number): string
  /** What a clip of the object's model is: its length (for loops and the lines between them), its poses per second, whether it walks in place. */
  clipDetail?(path: string, clip: string): ClipInfo
  /** The language labels and clip details are written in (default: the page language). */
  t?: T
}

/** Shot colours, cycled by the shot's place in the timeline. */
export const SHOT_COLOURS = ['#5b8def', '#e0a03a', '#4fb59a', '#c46bd1', '#e06464', '#8a9a5b']

/** The transform's key in `Details` values and in `driven` / `keyAt` (a track without `component`). */
export const TRANSFORM = 'transform'

export function trackId(path: string, component: string | undefined, property: string): string {
  return `${path}/${component ?? ''}.${property}`
}

const hasKey = (k: string): k is Key => Object.prototype.hasOwnProperty.call(DICTS['zh-CN'], k)
const BUILTIN = new Set(BUILTIN_COMPONENTS.map(d => d.type))

export function declOf(decls: readonly ComponentDecl[], type: string): ComponentDecl | undefined {
  return decls.find(d => d.type === type) ?? BUILTIN_COMPONENTS.find(d => d.type === type)
}

const isBuiltin = (type: string, decls: readonly ComponentDecl[]) => BUILTIN.has(type) && (declOf(decls, type)?.plugin ?? SCENE_PLUGIN_ID) === SCENE_PLUGIN_ID

/** A component's name: the built-ins in the UI language, another plugin's as it declares it, else its type. */
export function componentLabel(type: string, decls: readonly ComponentDecl[], tr: T): string {
  if (type === TRANSFORM) return tr('ws.transform')
  if (isBuiltin(type, decls) && hasKey(`ws.c.${type}`)) return tr(`ws.c.${type}` as Key)
  return declOf(decls, type)?.displayName ?? type
}

/**
 * A field's name — the one label source of the details and the timeline: the transform's and the built-in components'
 * fields in the UI language; a look's LookDev path as `lookPathLabel` writes it; another plugin's field as written.
 */
export function fieldLabel(component: string | undefined, field: string, decls: readonly ComponentDecl[], tr: T): string {
  if (component === 'volume' && isBuiltin('volume', decls)) return field === 'lookdev' ? tr('ws.f.lookdev') : field === 'set' ? tr('ws.f.set') : lookPathLabel(field, tr)
  const builtin = component === undefined || component === TRANSFORM || (component !== 'volume' && isBuiltin(component, decls))
  if (builtin && hasKey(`ws.f.${field}`)) return tr(`ws.f.${field}` as Key)
  return field
}

/** The sections of a LookDev document a look's path starts with, by name. */
const LOOK_SECTIONS: Readonly<Record<string, Key>> = {
  resolution: 'ws.l.resolution', lights: 'ws.l.lights', post: 'ws.l.post', background: 'ws.l.background', shading: 'ws.l.shading'
}

/** A LookDev field's name: the look's own wording (`ws.lf.*`), else the components' (`ws.f.*`), else the LookDev panel's (`ld.*`), else as written. */
function lookFieldName(name: string, tr: T): string {
  for (const k of [`ws.lf.${name}`, `ws.f.${name}`, `ld.${name}`]) if (hasKey(k)) return tr(k)
  return name
}

/**
 * A LookDev path as the details and the timeline both write it: the section in the UI language, then what it names
 * inside as the file writes it (a light's id, a post step), then the field in the UI language — `resolution.height`
 * 「分辨率 · 高」, `lights.sun.strength`「灯 · sun · 强度」, `post.steps[1].ev`「后期 · steps[1] · 曝光」. Null for a
 * path whose section is not one of LookDev's (or that does not read): it is written as it is, in both places.
 */
export function lookPathParts(path: string, tr: T): { key: string; section: string; field: string } | null {
  const segs = parseSetPath(path)
  if (typeof segs === 'string' || segs.length < 2) return null
  const first = segs[0]!, last = segs[segs.length - 1]!
  if (!('key' in first) || !Object.prototype.hasOwnProperty.call(LOOK_SECTIONS, first.key) || !('key' in last)) return null
  const inside = segs.slice(1, -1).map((s, i) => ('index' in s ? `[${s.index}]` : i === 0 ? s.key : `.${s.key}`)).join('')
  return { key: first.key, section: tr(LOOK_SECTIONS[first.key]!), field: inside ? `${inside} · ${lookFieldName(last.key, tr)}` : lookFieldName(last.key, tr) }
}

/** `lookPathParts` in one: 「分辨率 · 高」; a path it does not know, as written. */
export function lookPathLabel(path: string, tr: T): string {
  const p = lookPathParts(path, tr)
  return p ? `${p.section} · ${p.field}` : path
}

/** An enum value's name (`persp` → 透视) for the built-ins; anything else as written. */
export function enumLabel(value: unknown, tr: T): string {
  const k = `ws.e.${String(value)}`
  return hasKey(k) ? tr(k) : String(value)
}

/** Which component's icon stands for an object: a camera, a light, a look, an action, a model, then any other. */
const PRIMARY = ['camera', 'light', 'volume', 'animator', 'model']

export function objectIcon(object: SceneObject, decls: readonly ComponentDecl[]): WsIconName {
  const types = Object.keys(object.components ?? {})
  const main = PRIMARY.find(p => types.includes(p)) ?? types[0]
  if (main) return declIcon(declOf(decls, main)?.icon ?? 'puzzle')
  return object.children?.length ? 'folder' : 'circle-dashed'
}

const fmt = (n: number) => n.toFixed(2)

function clipText(seg: ClipSegmentV3, info: ClipInfo | undefined, tr: T): Pick<TimelineClip, 'cycle' | 'phase' | 'detail'> {
  if (!info) return { detail: tr('ws.clipSpan', { from: fmt(seg.from), to: fmt(seg.to) }) }
  const speed = seg.speed ?? 1
  const loop = seg.loop !== false
  const length = info.duration !== undefined && info.duration > 0 ? info.duration : undefined
  const parts: string[] = []
  const out: Pick<TimelineClip, 'cycle' | 'phase' | 'detail'> = { detail: '' }
  if (loop && length !== undefined) {
    parts.push(tr('ws.clipCycles', { n: (((seg.to - seg.from) * speed) / length).toFixed(1) }))
    out.cycle = length / speed
    const lead = ((seg.offset ?? 0) % length + length) % length
    if (lead > 0) out.phase = lead / speed
  } else parts.push(tr(loop ? 'ws.clipLoop' : 'ws.clipOnce'))
  if (speed !== 1) parts.push(tr('ws.clipSpeed', { n: speed }))
  const poses = seg.sample ?? info.posesPerSecond
  if (poses !== undefined) parts.push(tr('ws.clipPoses', { n: poses }))
  parts.push(tr((seg.inPlace ?? info.inPlace) ? 'ws.inPlaceOn' : 'ws.inPlaceOff'))
  out.detail = parts.join(' · ')
  return out
}

/** Where in its clip an action track is at `t`: 「walk 0.73 s」 (the clip's name alone without its length; empty between segments). */
function clipMoment(segs: ClipSegmentV3[], infos: Array<ClipInfo | undefined>, t: number): string {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    const lastOne = i === segs.length - 1
    if (t < s.from || t > s.to || (t === s.to && !lastOne)) continue
    const length = infos[i]?.duration
    if (length === undefined || !(length > 0)) return s.clip
    let local = (s.offset ?? 0) + (t - s.from) * (s.speed ?? 1)
    local = s.loop === false ? Math.min(local, length) : ((local % length) + length) % length
    return `${s.clip} ${local.toFixed(2)} s`
  }
  return ''
}

/** Resolve an object reference (a path, or a name only one object has); one that does not resolve is kept as written. */
function pathOf(index: SceneIndex, ref: string): string {
  try { return index.resolve(ref).path } catch { return ref }
}

export function buildTimelineModel(doc: SceneDocV3, index: SceneIndex, decls: readonly ComponentDecl[], helpers: TimelineHelpers = {}): TimelineModel {
  const tr = helpers.t ?? pageT
  const tl = doc.timeline
  const range = doc.defaults?.range
  if (!tl) return { duration: 0, fps: 30, ...(range ? { range: [range[0], range[1]] as [number, number] } : {}), shots: [], groups: [] }

  const shots: TimelineShot[] = tl.shots.map((s, i) => ({
    name: s.name, camera: pathOf(index, s.camera), from: s.from, to: s.to, color: SHOT_COLOURS[i % SHOT_COLOURS.length]!
  }))

  /** Sorted by section (0 transform, 1 components), then place (transform property / component in the object), then file order. */
  type Pending = { order: [number, number, number]; row: TimelineRow }
  const byPath = new Map<string, Pending[]>()
  tl.tracks.forEach((track, fileOrder) => {
    const path = pathOf(index, track.object)
    const object = index.get(path)?.object
    const compOrder = Object.keys(object?.components ?? {})
    const list = byPath.get(path) ?? []
    byPath.set(path, list)
    if (isClipTrack(track)) {
      const infos = track.clips.map(c => helpers.clipDetail?.(path, c.clip))
      const clips: TimelineClip[] = track.clips.map((c, i) => ({ name: c.clip, from: c.from, to: c.to, ...clipText(c, infos[i], tr) }))
      const valueAt = helpers.valueAt
        ? (t: number) => helpers.valueAt!(path, 'animator', 'clip', t)
        : helpers.clipDetail ? (t: number) => clipMoment(track.clips, infos, t) : undefined
      const at = compOrder.indexOf('animator')
      list.push({
        order: [1, at < 0 ? compOrder.length : at, fileOrder],
        row: { id: trackId(path, 'animator', 'clip'), label: componentLabel('animator', decls, tr), component: 'animator', property: 'clip', kind: 'clips', clips, ...(valueAt ? { valueAt } : {}) }
      })
      return
    }
    const { component, property } = track
    const keys = track.keys.map(k => k.t).sort((a, b) => a - b)
    const label = component === undefined
      ? `${tr('ws.transform')} · ${fieldLabel(undefined, property, decls, tr)}`
      : `${componentLabel(component, decls, tr)} · ${fieldLabel(component, property, decls, tr)}`
    const transformAt = Object.keys(TRANSFORM_PROPS).indexOf(property)
    const at = component === undefined ? -1 : compOrder.indexOf(component)
    const order: Pending['order'] = component === undefined
      ? [0, transformAt < 0 ? 99 : transformAt, fileOrder]
      : [1, at < 0 ? compOrder.length : at, fileOrder]
    list.push({
      order,
      row: {
        id: trackId(path, component, property), label, ...(component !== undefined ? { component } : {}), property, kind: 'keys', keys,
        ...(helpers.valueAt ? { valueAt: (t: number) => helpers.valueAt!(path, component, property, t) } : {})
      }
    })
  })

  const ordered = [...index.order.filter(p => byPath.has(p)), ...[...byPath.keys()].filter(p => !index.get(p))]
  const groups: TimelineGroup[] = ordered.map(path => {
    const object = index.get(path)?.object
    const shot = shots.find(s => s.camera === path)
    return {
      path,
      label: path,
      icon: object ? objectIcon(object, decls) : 'circle-dashed',
      rows: byPath.get(path)!.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2]).map(p => p.row),
      ...(shot ? { color: shot.color } : {})
    }
  })

  return {
    duration: tl.duration,
    fps: tl.fps,
    ...(range ? { range: [range[0], range[1]] as [number, number] } : {}),
    shots,
    groups
  }
}

/** All keys of a group's rows, each moment once, ascending: what its own row shows. */
export function groupKeys(group: TimelineGroup): number[] {
  const all: number[] = []
  for (const r of group.rows) if (r.keys) for (const k of r.keys) all.push(k)
  all.sort((a, b) => a - b)
  const out: number[] = []
  for (const k of all) if (out.length === 0 || k - out[out.length - 1]! > 1e-9) out.push(k)
  return out
}
