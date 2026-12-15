/**
 * The W2 layout of the scene viewer (scene-plugin.md「查看器：层级、检查器、时间轴」, ADR-117): the picture as large as
 * it can be on the left, the timeline docked under it (never over it), and on the right「大纲」over「细节」. One
 * object is selected for all three and for the picture (`selected` / `onSelect`); the details follow it and the
 * moment the timeline is at. The parts themselves (workspace/) only show and say what was done; this wires them to a
 * scene's runtime.
 */
import * as React from 'react'
import { cn } from '@bowerbird/plugin-sdk/web'
import { baseSetValue } from '../../shared/scene/compose'
import { globalVolume } from '../../shared/v3/look'
import type { ComponentDecl } from '../../shared/v3/components'
import type { SceneObject } from '../../shared/v3/types'
import type { SceneComponentView } from '../components'
import type { SceneRuntime } from '../runtime/index'
import { useT } from '../i18n'
import type { SceneSettings } from '../settings'
import { Details, Outliner, Timeline, TRANSFORM, buildTimelineModel, type ClipInfo, type TransformPatch } from '../workspace'
import { shortValue } from '../workspace/fields'
import { WsIcon } from '../workspace/icons'
import { useMomentPart, type MomentStore } from './clock'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The fields of light `name` in a LookDev document, in the scene's coordinates (as the scene writes them). */
export function lightFields(raw: Obj | null, name: string, coords: Parameters<typeof baseSetValue>[2]): Obj | null {
  const light = Array.isArray(raw?.lights) ? (raw.lights as unknown[]).find(l => isObj(l) && l.id === name) as Obj | undefined : undefined
  if (!light || !raw) return null
  const out: Obj = {}
  for (const [k, v] of Object.entries(light)) {
    if (k === 'id') continue
    out[k] = baseSetValue(raw, `lights.${name}.${k}`, coords) ?? v
  }
  return out
}

/** A selected base light the file has no object for: `<global look object>/<light name>`; null when `path` is not one. */
export function baseLightOf(rt: SceneRuntime, path: string): string | null {
  if (rt.index.get(path)) return null
  const g = globalVolume(rt.index)
  if (!g || !path.startsWith(`${g.path}/`)) return null
  const name = path.slice(g.path.length + 1)
  return name.includes('/') ? null : name
}

export interface TimelineDock {
  /** The scene moves without a timeline: only the play bar. */
  clockOnly: boolean
  onSeek(t: number): void
  onPlay(): void
  onPause(): void
  onStep(frames: 1 | -1): void
  /** Looping one shot; null: no shots, no loop button. */
  loop: boolean | null
  onLoop(on: boolean): void
  /** As dragged (remembered per browser); null: the default, from the rows (Timeline `height`). */
  height: number | null
  onResize(h: number | null): void
  /** The scene's frame, width over height, when the picture shows it (the default height lets the picture keep it). */
  aspect?: number | null
  folded: boolean
  onFold(folded: boolean): void
}

export interface SceneWorkspaceProps {
  add?: React.ComponentProps<typeof Outliner>['add']
  /** null: the picture alone (loading, failed, quick look). */
  rt: SceneRuntime | null
  /** Changes whenever the runtime read the file again. */
  revision: number
  moments: MomentStore
  selected: string | null
  onSelect(path: string | null): void
  /** The object whose outliner row the pointer is over (its handle shows in the picture); null when it leaves. */
  onHover?(path: string | null): void
  /** A selected object's transform changed in the details; null: nothing can be changed here. */
  onEditTransform: ((path: string, patch: TransformPatch) => void) | null
  /** Transforms changed here and not written yet: shown over the file's. */
  pending: ReadonlyMap<string, TransformPatch>
  /** The bases of the look are read: the base's lights are listed. */
  looksReady: boolean
  /** The timeline under the picture; null: the scene does not move. */
  timeline: TimelineDock | null
  settings: SceneSettings
  /** Other plugins' web parts per component type (`componentViewsOf`): an `Inspector` the details show. */
  views?: ReadonlyMap<string, SceneComponentView>
  /** The picture (it takes the space left). */
  children: React.ReactNode
}

type Part = SceneWorkspaceProps & { rt: SceneRuntime }

export function SceneWorkspace(props: SceneWorkspaceProps) {
  const { rt, children } = props
  // one tree whatever is shown, so the picture (and its canvas) is never mounted again
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {children}
        {rt && props.timeline && <TimelinePart {...props} rt={rt} timeline={props.timeline} />}
      </div>
      {rt && <SidePart {...props} rt={rt} />}
    </div>
  )
}

/** The right column:「大纲」over「细节」. */
function SidePart(props: Part) {
  const { rt, revision, selected, onSelect, onHover, looksReady } = props
  const doc = rt.doc, index = rt.index
  const animated = React.useMemo(() => {
    const out = new Set<string>()
    for (const t of doc.timeline?.tracks ?? []) { try { out.add(index.resolve(t.object).path) } catch { /* named nothing */ } }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rt, revision])
  const lookLights = React.useMemo(() => (looksReady && globalVolume(index) ? rt.lookLights() : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rt, revision, looksReady])
  return (
    <aside data-scene-side className="flex w-[300px] shrink-0 flex-col border-l border-line-hairline bg-surface-panel">
      <div className="flex h-[42%] min-h-[120px] flex-col overflow-hidden">
        <Outliner {...(props.add ? { add: props.add } : {})} doc={doc} index={index} selected={selected} onSelect={onSelect} {...(onHover ? { onHover } : {})} decls={rt.components as ComponentDecl[]} animated={animated} {...(lookLights ? { lookLights } : {})} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col border-t border-line-hairline">
        <DetailsPart {...props} />
      </div>
    </aside>
  )
}

/** The timeline docked under the picture: it follows the moment (and re-renders with it, not the whole viewer). */
function TimelinePart({ rt, revision, moments, selected, onSelect, settings, timeline }: Part & { timeline: TimelineDock }) {
  const tr = useT()
  const time = useMomentPart(moments, m => m.time)
  const playing = useMomentPart(moments, m => m.playing)
  const model = React.useMemo(() => buildTimelineModel(rt.doc, rt.index, rt.components, {
    t: tr,
    valueAt(path, component, property, t) {
      try {
        const v = rt.valuesAt(t, path)
        const now = component === 'volume' ? (isObj(v.volume?.set) ? (v.volume.set as Obj)[property] : undefined) : v[component ?? TRANSFORM]?.[property]
        return now === undefined ? '' : shortValue(now)
      } catch { return '' }
    },
    clipDetail(path, clip): ClipInfo {
      const m = rt.members[rt.memberPaths.indexOf(path)]
      for (const c of m?.clips.values() ?? []) if (c.clip.name === clip) return { duration: c.clip.duration }
      return {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [rt, revision, tr])
  return (
    <Timeline model={model} time={time} playing={playing} onSeek={timeline.onSeek} onPlay={timeline.onPlay} onPause={timeline.onPause}
      onStep={timeline.onStep} selectedPath={selected} onSelect={onSelect} timeDisplay={settings.timeDisplay} wheel={settings.wheel}
      height={timeline.height} onResize={timeline.onResize} aspect={timeline.aspect ?? null} folded={timeline.folded} onFold={timeline.onFold}
      clockOnly={timeline.clockOnly} {...(timeline.loop !== null ? { loop: timeline.loop, onLoop: timeline.onLoop } : {})} />
  )
}

const NOTHING = () => false

/**
 * The details of the selected object at the moment the timeline is at: its values then (a change not written yet on
 * top), which are driven and keyed, and the base its look builds on. A base light the file has no object for is shown
 * from the look of that moment, read only.
 */
function DetailsPart({ rt, revision, moments, selected, onEditTransform, pending, looksReady, views }: Part) {
  const time = useMomentPart(moments, m => m.time)
  const camera = useMomentPart(moments, m => m.camera)
  const coords = rt.doc.coordinates
  const path = selected
  const entry = path ? rt.index.get(path) : undefined
  const baseLight = path && !entry ? baseLightOf(rt, path) : null

  const data = React.useMemo(() => {
    if (!path) return null
    if (baseLight !== null) {
      // read only, as the look of this moment through this camera has it
      let fields: Obj | null = null
      if (looksReady) { try { fields = lightFields(rt.look(time, camera).raw as Obj, baseLight, coords) } catch { fields = null } }
      const object: SceneObject = { name: baseLight, components: { light: fields ?? {} } }
      return { object, values: {}, driven: NOTHING, keyAt: NOTHING, lookBase: undefined as Obj | undefined, editable: false }
    }
    if (!entry) return null
    const object = entry.object
    let values: Record<string, Record<string, unknown>>
    try { values = rt.valuesAt(time, path) } catch { values = {} }
    const mine = pending.get(path)
    if (mine) values = { ...values, [TRANSFORM]: { ...values[TRANSFORM], ...mine } }
    let lookBase: Obj | undefined
    const comps = object.components ?? {}
    if (looksReady && comps.volume) {
      const raw = rt.baseLook(path)
      if (raw) {
        const keys = new Set([...Object.keys(isObj(comps.volume.set) ? comps.volume.set : {}), ...Object.keys(isObj(values.volume?.set) ? values.volume.set as Obj : {})])
        lookBase = {}
        for (const k of keys) { const v = baseSetValue(raw, k, coords); if (v !== undefined) lookBase[k] = v }
      }
    } else if (looksReady && comps.light) {
      lookBase = lightFields(rt.baseLook(null), entry.name, coords) ?? undefined
    }
    return {
      object, values, lookBase, editable: !!onEditTransform,
      driven: (component: string, property: string) => rt.driven(path, component, property),
      keyAt: (component: string, property: string) => rt.keyAt(time, path, component, property)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rt, revision, path, entry, baseLight, time, camera, pending, looksReady, onEditTransform, coords])

  return (
    <Details path={data ? path : null} object={data?.object ?? null} decls={rt.components as ComponentDecl[]} {...(views ? { views } : {})} values={data?.values ?? {}}
      driven={data?.driven ?? NOTHING} keyAt={data?.keyAt ?? NOTHING} {...(data?.lookBase ? { lookBase: data.lookBase } : {})}
      editable={{ transform: !!data?.editable }}
      onEditTransform={patch => { if (path && data?.editable) onEditTransform?.(path, patch) }} />
  )
}

/* ───────────── handles: cameras and lights in the picture ───────────── */

export interface HandlesApi {
  /** Put every handle where `at` says (CSS px in the picture); null: not shown (behind, or the camera looking). */
  place(at: (path: string) => { x: number; y: number } | null): void
}

/** The objects that can have a handle in the picture: every camera and light the file has (they have nothing else to click). */
export function handlePaths(rt: SceneRuntime): string[] {
  return rt.index.order.filter(p => { const c = rt.index.get(p)!.object.components; return !!(c?.camera || c?.light) })
}

/**
 * The handles shown now (scene-plugin.md「查看器」): only the selected object's and the one whose outliner row the
 * pointer is over — none when nothing is selected or hovered — and only for a camera or a light.
 */
export function shownHandles(all: readonly string[], selected: string | null, hovered: string | null): string[] {
  return all.filter(p => p === selected || p === hovered)
}

/** A handle's glyph: what kind of object it is (a camera, else a light). */
export function handleIcon(object: SceneObject): 'video' | 'sun' {
  return object.components?.camera ? 'video' : 'sun'
}

/**
 * The selected camera or light (and the one hovered in the outliner) as a small icon of its kind over the picture,
 * where it is: clicking it selects it, its gizmo is on it. A model is clicked on itself. Placed every frame by the
 * viewer (`place`), outside React.
 */
export const SceneHandles = React.forwardRef<HandlesApi, { rt: SceneRuntime; revision: number; selected: string | null; hovered?: string | null; onSelect(path: string): void }>(
  function SceneHandles({ rt, revision, selected, hovered = null, onSelect }, ref) {
    const tr = useT()
    const els = React.useRef(new Map<string, HTMLButtonElement>())
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const all = React.useMemo(() => handlePaths(rt), [rt, revision])
    const paths = shownHandles(all, selected, hovered)
    /** Where the last frame put the handles: a handle that just appeared (a row hovered) is placed at once, not next frame. */
    const lastAt = React.useRef<((path: string) => { x: number; y: number } | null) | null>(null)
    const place = React.useCallback((at: (path: string) => { x: number; y: number } | null) => {
      lastAt.current = at
      for (const [p, el] of els.current) {
        const xy = at(p)
        if (!xy) { el.style.visibility = 'hidden'; continue }
        el.style.visibility = ''
        el.style.transform = `translate(${Math.round(xy.x)}px, ${Math.round(xy.y)}px) translate(-50%, -50%)`
      }
    }, [])
    React.useImperativeHandle(ref, () => ({ place }), [place])
    const shownKey = paths.join('\n')
    React.useLayoutEffect(() => { if (lastAt.current) place(lastAt.current) }, [shownKey, place])
    return (
      <div data-scene-handles className="pointer-events-none absolute inset-0 overflow-hidden">
        {paths.map(p => {
          const o = rt.index.get(p)!.object
          return (
            <button key={p} type="button" data-scene-handle data-path={p} aria-pressed={selected === p}
              aria-label={tr('sv.handle', { name: p })} title={p}
              ref={el => { if (el) els.current.set(p, el); else els.current.delete(p) }}
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); onSelect(p) }}
              style={{ visibility: 'hidden' }}
              data-kind={handleIcon(o) === 'video' ? 'camera' : 'light'}
              className={cn('pointer-events-auto absolute top-0 left-0 grid size-6 place-items-center rounded-full border shadow-sm transition-colors',
                selected === p ? 'border-accent-ring bg-accent-fill text-accent-on' : 'border-line-control bg-surface-raised text-ink-1 hover:bg-fill-hover')}>
              <WsIcon name={handleIcon(o)} size={13} />
            </button>
          )
        })}
      </div>
    )
  }
)
