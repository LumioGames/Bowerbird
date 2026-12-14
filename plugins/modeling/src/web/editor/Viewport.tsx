/**
 * The editor's viewport (modeling-plugin.md「编辑器」视口): the model on V1's stage (`createModelStage`, the preview
 * look of the source's folder), and the row over it — perspective, front, side, back, top; solid, wireframe, preview,
 * part ID. Dragging turns the view around the model (from an orthographic view it goes to perspective), the wheel
 * zooms, a double click goes back to the default framing. A click picks a part (or nothing); hovering names the face
 * under the pointer, or with Alt held the edge near it. A failed run keeps the last good picture under a veil with the
 * error's sentence. Sizes and pick coordinates handed to the stage are canvas pixels (CSS pixels × the pixel ratio).
 *
 * The reference (modeling-plugin.md「编辑器 · 参考图」): when the source points at a design sheet, the orthographic views
 * get a「参考」switch — off, the turnaround, the ID map — and an opacity slider; the chosen sheet's cell for the view is
 * laid over the model on a canvas of its own (reference/overlay.ts: target size, bottom edges and centres lined up,
 * with the view's rulers), following the zoom. The viewport is marked `data-reference="turnaround|id-map"` while it
 * shows. Part ID draws in the parts list's colours when there is a list.
 */
import * as React from 'react'
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { pixelRatio } from '@bowerbird/three-kit/web/three/hub'
import { Seg } from '@bowerbird/three-kit/web/viewer/ui'
import { createModelStage, type ModelStage, type PickHit, type Shading, type ViewKey } from '../scene'
import { defaultOrbit, frameOf, type Orbit } from '../scene/framing'
import { sheetCell } from '../reference/align'
import type { Reference } from '../reference/load'
import { clearReference, drawReference } from '../reference/overlay'
import { useT } from '../i18n'

export const VIEWS: readonly ViewKey[] = ['persp', 'front', 'side', 'back', 'top']
export const SHADINGS: readonly Shading[] = ['solid', 'wire', 'preview', 'id']
export type ReferenceMode = 'off' | 'turnaround' | 'id-map'
export const REFERENCE_MODES: readonly ReferenceMode[] = ['off', 'turnaround', 'id-map']

/** The design sheet the source points at, which of it is laid over the orthographic views, and how see-through. */
export interface ViewportReference {
  ref: Reference
  mode: ReferenceMode
  /** 0 to 1. */
  opacity: number
  onMode(mode: ReferenceMode): void
  onOpacity(opacity: number): void
}

/** Where an orthographic view looks from, as an orbit's angles (scene/framing.ts: yaw 0 from +Z, π/2 from +X). */
const FROM: Record<Exclude<ViewKey, 'persp'>, { yaw: number; pitch: number }> = {
  front: { yaw: 0, pitch: 0 }, side: { yaw: Math.PI / 2, pitch: 0 }, back: { yaw: Math.PI, pitch: 0 }, top: { yaw: 0, pitch: Math.PI / 2 }
}
/** Radians a CSS pixel of drag turns the view. */
const TURN = 0.008
/** A press that moves less than this (CSS pixels) is a click. */
const CLICK_SLOP = 4
const PITCH_MAX = Math.PI / 2 - 1e-3

/** The next frame (a timer where there are no frames). */
const nextFrame = (fn: () => void): (() => void) => {
  if (typeof requestAnimationFrame === 'function') { const id = requestAnimationFrame(fn); return () => cancelAnimationFrame(id) }
  const id = setTimeout(fn, 16)
  return () => clearTimeout(id)
}

export interface ViewportProps {
  shell: ShellApi
  /** The source's library path: the preview look is the one of its folder. */
  path: string
  model: BuiltModel | null
  view: ViewKey
  shading: Shading
  onView(view: ViewKey): void
  onShading(shading: Shading): void
  /** Part full names to show; null: all. */
  visible: ReadonlySet<string> | null
  highlight: { part?: string; faces?: readonly number[] } | null
  onPick(hit: PickHit | null): void
  /** The failed run's sentence: the picture is veiled. */
  error: string | null
  /** Words in the corner: running, saving… */
  status: string | null
  /** Things put on the right of the row (the source panel's switch). */
  tools?: React.ReactNode
  /** The design sheet; null or absent: no「参考」switch. */
  reference?: ViewportReference | null
  /** Part ID's colours by part name (the parts list's); null or absent: the stage's own. */
  idColors?: Readonly<Record<string, string>> | null
}

interface Drag { id: number; x: number; y: number; moved: boolean; start: Orbit }
interface Hover { x: number; y: number; text: string }

export function Viewport({ shell, path, model, view, shading, onView, onShading, visible, highlight, onPick, error, status, tools, reference = null, idColors = null }: ViewportProps) {
  const tr = useT()
  const boxRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const stageRef = React.useRef<ModelStage | null>(null)
  /** The stage drawn on now: what it is told follows each new one (state, so a new stage is never missed). */
  const [stage, setStage] = React.useState<ModelStage | null>(null)
  const shellRef = React.useRef(shell)
  shellRef.current = shell
  const libraryId = shell.library.id
  const [broken, setBroken] = React.useState(false)
  const [hover, setHover] = React.useState<Hover | null>(null)
  /** CSS size and the canvas pixels per CSS pixel. */
  const size = React.useRef({ w: 1, h: 1, ratio: 1 })
  const orbit = React.useRef<Orbit | null>(null)
  const drag = React.useRef<Drag | null>(null)
  const latest = React.useRef({ model, view, onPick, onView })
  latest.current = { model, view, onPick, onView }
  const overlayRef = React.useRef<HTMLCanvasElement>(null)
  /** Draws the reference over the view as things are now (also after a zoom and a resize); set below. */
  const redraw = React.useRef<() => void>(() => {})

  /* the stage: made once for this source (the shell object may change, its library does not); disposed with the view */
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let live = true
    let made: ModelStage | null = null
    createModelStage(canvas, { shell: shellRef.current, libraryId, path }).then(next => {
      if (!live) { next.dispose(); return }
      made = next
      stageRef.current = next
      const { w, h, ratio } = size.current
      next.resize(Math.round(w * ratio), Math.round(h * ratio))
      setStage(next)
    }).catch(e => {
      if (!live) return
      console.warn('[bowerbird.modeling] the viewport cannot draw', e)
      setBroken(true)
    })
    return () => {
      live = false
      made?.dispose()
      if (stageRef.current === made) stageRef.current = null
      setStage(null)
    }
  }, [libraryId, path])

  React.useEffect(() => { stage?.setShading(shading, shading === 'id' && idColors ? idColors : undefined) }, [stage, shading, idColors])
  React.useEffect(() => { stage?.setModel(model) }, [stage, model])
  React.useEffect(() => { stage?.setVisible(visible) }, [stage, visible, model])
  React.useEffect(() => { stage?.setHighlight(highlight) }, [stage, highlight, model])
  React.useEffect(() => { stage?.view(view, orbit.current ?? undefined) }, [stage, view])

  /* the size, in canvas pixels */
  React.useEffect(() => {
    const el = boxRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e!.contentRect
      const ratio = pixelRatio()
      size.current = { w: Math.max(1, width), h: Math.max(1, height), ratio }
      stageRef.current?.resize(Math.round(width * ratio), Math.round(height * ratio))
      redraw.current()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** Where the turning starts: the default framing's, from the view being looked through. */
  const startOrbit = (): Orbit => {
    if (orbit.current) return orbit.current
    const { w, h } = size.current
    const base = defaultOrbit(frameOf(latest.current.model?.bounds), w / h)
    const v = latest.current.view
    return v === 'persp' ? base : { ...FROM[v], distance: base.distance }
  }

  const look = (key: ViewKey, o: Orbit | null) => {
    orbit.current = o
    stageRef.current?.view(key, o ?? undefined)
    redraw.current()
  }

  /** A pointer position in canvas pixels, and in CSS pixels within the box. */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = boxRef.current!.getBoundingClientRect()
    const x = e.clientX - r.left, y = e.clientY - r.top
    const { w, h, ratio } = size.current
    const sx = (Math.round(w * ratio)) / w, sy = (Math.round(h * ratio)) / h
    return { x, y, px: x * sx, py: y * sy }
  }

  /** Cancels the hover pick waiting for the next frame. */
  const hoverFrame = React.useRef<(() => void) | null>(null)
  const describe = (e: { clientX: number; clientY: number; altKey: boolean }) => {
    const st = stageRef.current
    if (!st || !boxRef.current) return
    const p = at(e)
    const names = (list: readonly string[]) => (list.length ? list.join(tr('editor.sep')) : tr('editor.unnamed'))
    if (e.altKey) {
      const edge = st.pickEdge(p.px, p.py)
      setHover(edge ? { x: p.x, y: p.y, text: tr('editor.edge', { names: names(edge.names) }) } : null)
    } else {
      const hit = st.pick(p.px, p.py)
      setHover(hit && hit.face >= 0 ? { x: p.x, y: p.y, text: tr('editor.face', { names: names(hit.faceNames) }) } : null)
    }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !stageRef.current) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, start: startOrbit() }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (d && d.id === e.pointerId) {
      const dx = e.clientX - d.x, dy = e.clientY - d.y
      if (!d.moved && Math.hypot(dx, dy) < CLICK_SLOP) return
      if (!d.moved) { d.moved = true; setHover(null) }
      const o = { yaw: d.start.yaw - dx * TURN, pitch: Math.max(-PITCH_MAX, Math.min(PITCH_MAX, d.start.pitch + dy * TURN)), distance: d.start.distance }
      if (latest.current.view !== 'persp') latest.current.onView('persp')
      look('persp', o)
      return
    }
    const ev = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey }
    hoverFrame.current?.()
    hoverFrame.current = nextFrame(() => { hoverFrame.current = null; describe(ev) })
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    if (d.moved) return
    const st = stageRef.current
    if (!st) return
    const p = at(e)
    latest.current.onPick(st.pick(p.px, p.py))
  }

  React.useEffect(() => () => { hoverFrame.current?.() }, [])

  /* the wheel zooms (a listener of its own: React's wheel listener cannot hold the page still) */
  React.useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!stageRef.current) return
      e.preventDefault()
      const o = startOrbit()
      const k = Math.exp(Math.max(-200, Math.min(200, e.deltaY)) * 0.0015)
      look(latest.current.view, { ...o, distance: o.distance * k })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /* the reference: which sheets there are, which is shown over this view */
  const modes = reference ? REFERENCE_MODES.filter(m => m === 'off' || (m === 'turnaround' ? !!reference.ref.turnaround : !!reference.ref.idMap)) : []
  const mode: ReferenceMode = reference && modes.includes(reference.mode) ? reference.mode : 'off'
  const sheet = reference && mode !== 'off' ? (mode === 'turnaround' ? reference.ref.turnaround : reference.ref.idMap) : null
  const ortho = view !== 'persp' ? view : null
  const showing = !!(model && ortho && sheet && sheetCell(sheet, ortho))
  redraw.current = () => {
    const c = overlayRef.current
    if (!c) return
    if (!showing || !model || !ortho || !sheet || !reference) { clearReference(c); return }
    const { w, h, ratio } = size.current
    drawReference(c, {
      model, view: ortho, width: Math.round(w * ratio), height: Math.round(h * ratio), orbit: orbit.current,
      sheet, target: reference.ref.target, opacity: reference.opacity, ruler: true
    })
  }
  const opacity = reference?.opacity ?? 0
  React.useEffect(() => { redraw.current() }, [showing, model, ortho, sheet, opacity])

  const chooseView = (v: ViewKey) => {
    if (v === view) { look(v, null); return }
    orbit.current = null
    onView(v)
  }

  return (
    <section data-model-viewport data-view={view} data-shading={shading} data-reference={showing ? mode : undefined} aria-label={tr('editor.viewport')} className="flex h-full min-h-0 min-w-0 flex-col bg-surface-canvas">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-hairline px-2 py-1">
        <Seg<ViewKey> size="sm" label={tr('editor.views')} value={view} onChange={chooseView}
          items={VIEWS.map(v => ({ value: v, label: tr(`editor.view.${v}`), title: tr(`editor.view.${v}`) }))} />
        <Seg<Shading> size="sm" label={tr('editor.shadings')} value={shading} onChange={onShading}
          items={SHADINGS.map(s => ({ value: s, label: tr(`editor.shading.${s}`), title: tr(`editor.shading.${s}`) }))} />
        {reference && ortho && modes.length > 1 && (
          <span data-reference-switch className="flex shrink-0 items-center gap-1.5">
            <span className="text-[11px] text-ink-3">{tr('editor.reference')}</span>
            <Seg<ReferenceMode> size="sm" label={tr('editor.reference')} value={mode} onChange={reference.onMode}
              items={modes.map(m => ({ value: m, label: tr(`editor.reference.${m}`), title: tr(`editor.reference.${m}`) }))} />
            {mode !== 'off' && (
              <input type="range" data-reference-opacity min={0} max={1} step={0.05} value={reference.opacity}
                aria-label={tr('editor.referenceOpacity')} title={tr('editor.referenceOpacity')}
                onChange={e => reference.onOpacity(Number(e.currentTarget.value))}
                className="h-1 w-20 cursor-pointer accent-current text-ink-2" />
            )}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {status && <span data-status className="text-[11px] text-ink-3">{status}</span>}
          <span aria-hidden title={tr('editor.viewHint')} className="grid size-5 cursor-help place-items-center rounded-full text-[11px] text-ink-3 hover:text-ink-1">?</span>
          {tools}
        </span>
      </div>
      <div ref={boxRef} aria-label={tr('editor.viewHint')} role="application"
        className="relative min-h-0 flex-1 touch-none overflow-hidden select-none"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null }}
        onPointerLeave={() => setHover(null)}
        onDoubleClick={() => look(latest.current.view, null)}>
        <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full" />
        <canvas ref={overlayRef} data-reference-overlay aria-hidden hidden={!showing} className="pointer-events-none absolute inset-0 block h-full w-full" />
        {broken && (
          <p data-viewport-broken className="absolute inset-x-6 top-1/2 -translate-y-1/2 text-center text-xs text-ink-3">{tr('editor.noWebgl')}</p>
        )}
        {error !== null && (
          <div data-veil className="pointer-events-none absolute inset-0 flex items-end justify-center bg-surface-canvas/55 p-4">
            <div role="alert" className="flex max-w-[min(100%,40rem)] flex-col gap-0.5 rounded-md bg-surface-raised px-3 py-2 text-xs shadow-raise">
              <span className="break-words whitespace-pre-wrap text-danger-ink">{error}</span>
              {model && <span className="text-[11px] text-ink-3">{tr('editor.lastGood')}</span>}
            </div>
          </div>
        )}
        {hover && (
          <span data-hover-name className="pointer-events-none absolute z-[1] max-w-64 truncate rounded-xs bg-surface-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-1 shadow-raise"
            style={{ left: hover.x + 12, top: hover.y + 14 }}>{hover.text}</span>
        )}
      </div>
    </section>
  )
}
