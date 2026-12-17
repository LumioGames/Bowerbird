import { setDiscarded } from '../flows/discard'
import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { toAssetSummary } from '@bowerbird/schema'
import { Button } from '@bowerbird/plugin-sdk/web'
import { Icon } from '../components/Icon'
import { AssetThumb, DocCard, FilmstripThumb } from '../components/AssetThumb'
import { IssueMark, ReviewMark, StageMark } from '../components/marks'
import { api } from '../lib/api'
import { qk } from '../lib/keys'
import { t } from '../lib/i18n'
import { fmtSize } from '../lib/format'
import { createFileSource, PluginSlot, usePluginRegistry } from '../plugins/registry'
import { browseContext, hasRuntime, rt } from '../shell/runtime'
import { openAssetDetail } from '../detail/nav'
import { findSummaries, findSummary } from '../flows/cache'
import { badgeText } from '../plugins/text'

export interface QuickLookPin {
  x: number
  y: number
  text: string
}

export interface CandidateQuickLookItem {
  id: string
  title: string
  url: string
  kind: 'image' | 'model' | 'video' | 'audio' | 'doc'
  mime?: string
  fileName?: string
  meta?: Record<string, unknown>
  badge?: string
  picked?: boolean
  pins?: QuickLookPin[]
  onPick?: () => void
  onLocalEdit?: () => void
  onAddPin?: (pin: QuickLookPin) => void
}

/**
 * Quick look (space): a floating viewer over the page; ← → step through `ids` (or `candidates`); Esc / Space closes
 * and returns focus. Supports RGB/R/G/B/A channel inspection, 3×3 seamless tiling, 2×2 turnaround split, redline
 * pins, filmstrip switching, and candidate picking.
 */
export interface QuickLookOptions {
  ids: string[]
  index: number
  /** Optional transient items (e.g. waiting-pick generation candidates on the creation canvas). */
  candidates?: CandidateQuickLookItem[]
  /** Element the panel grows from / returns to. */
  origin?: HTMLElement | null
  /** Called when ← → moves (graph keeps its own highlight in sync). */
  onIndexChange?: (index: number) => void
  onClose?: () => void
  /** Element to return to for a given id after stepping (defaults to the grid cell `[data-asset-cell=id]`). */
  originFor?: (id: string) => HTMLElement | null
}
let impl: ((o: QuickLookOptions) => void) | null = null
export function openQuickLook(o: QuickLookOptions): void { impl?.(o) }
export function setQuickLookImpl(fn: (o: QuickLookOptions) => void): void { impl = fn }
let closeImpl: (() => void) | null = null
export function closeQuickLook(): void { closeImpl?.() }
let openFlag = false
export function isQuickLookOpen(): boolean { return openFlag }

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="slider"]'
/** A control inside the viewer that uses Space / Enter / arrows itself. */
function isControl(el: HTMLElement): boolean {
  if (/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(el.tagName) || el.isContentEditable) return true
  const role = el.getAttribute('role')
  return !!role && /^(slider|button|tab|switch|checkbox|radio|menuitem|option|spinbutton|textbox|combobox)$/.test(role)
}

function rectOf(el: HTMLElement | null | undefined): DOMRect | null {
  const thumb = el?.querySelector<HTMLElement>('[data-thumb]') ?? el
  return thumb ? thumb.getBoundingClientRect() : null
}

export function QuickLookHost() {
  const [o, setO] = React.useState<QuickLookOptions | null>(null)
  const [index, setIndex] = React.useState(0)
  const [phase, setPhase] = React.useState<'from' | 'open' | 'closing'>('from')
  const panel = React.useRef<HTMLDivElement | null>(null)
  const prevFocus = React.useRef<Element | null>(null)

  React.useEffect(() => {
    setQuickLookImpl(opts => {
      prevFocus.current = document.activeElement
      const count = opts.candidates?.length ? opts.candidates.length : opts.ids.length
      setO(opts)
      setIndex(Math.max(0, Math.min(opts.index, Math.max(0, count - 1))))
      setPhase('from')
    })
    return () => setQuickLookImpl(() => {})
  }, [])
  openFlag = !!o && phase !== 'closing'

  const candidates = o?.candidates && o.candidates.length > 0 ? o.candidates : null
  const totalCount = candidates ? candidates.length : (o?.ids.length ?? 0)
  const cand = candidates ? candidates[index] : undefined
  const id = candidates ? cand?.id : o?.ids[index]
  const box = React.useMemo(() => {
    const vw = window.innerWidth, vh = window.innerHeight
    const w = Math.min(vw * 0.72, 1020), h = Math.min(vh * 0.86, 760)
    return { x: (vw - w) / 2, y: (vh - h) / 2, w, h }
  }, [o])

  const transformFrom = React.useCallback((forId: string | undefined) => {
    if (!o || !forId) return 'scale(0.9)'
    const startId = candidates ? candidates[o.index]?.id : o.ids[o.index]
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(forId) : forId.replace(/"/g, '\\"')
    const el = o.originFor?.(forId) ?? (forId === startId ? o.origin : null) ?? document.querySelector<HTMLElement>(`[data-asset-cell="${escaped}"]`)
    const r = rectOf(el)
    if (!r || !r.width) return 'scale(0.9)'
    return `translate(${r.left - box.x}px, ${r.top - box.y}px) scale(${r.width / box.w}, ${r.height / box.h})`
  }, [o, box, candidates])

  React.useLayoutEffect(() => {
    if (o && phase === 'from') { void panel.current?.offsetWidth; const raf = requestAnimationFrame(() => setPhase('open')); return () => cancelAnimationFrame(raf) }
  }, [o, phase])

  // the options currently shown: a close that finishes after quick look was opened again must not close the new one
  const current = React.useRef<QuickLookOptions | null>(null)
  current.current = o
  const closingTimers = React.useRef(new Set<ReturnType<typeof setTimeout>>())
  React.useEffect(() => {
    const timers = closingTimers.current
    return () => {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
  }, [])
  const close = React.useCallback(() => {
    if (!o) return
    setPhase('closing')
    const done = o.onClose
    const closing = o
    const timer = setTimeout(() => {
      closingTimers.current.delete(timer)
      done?.()
      if (current.current !== closing) return
      setO(null)
      if (!document.querySelector('[role="dialog"][aria-modal="true"]:not([data-quick-look])')) {
        (prevFocus.current as HTMLElement | null)?.focus?.()
      }
    }, 420)
    closingTimers.current.add(timer)
  }, [o])
  React.useEffect(() => { closeImpl = close; return () => { closeImpl = null } }, [close])

  const jumpTo = React.useCallback((j: number) => {
    if (!o || j < 0 || j >= totalCount) return
    setIndex(j)
    o.onIndexChange?.(j)
  }, [o, totalCount])

  const step = React.useCallback((d: number) => {
    jumpTo(index + d)
  }, [jumpTo, index])

  const primaryAction = React.useCallback(() => {
    if (cand) {
      if (cand.onPick) { cand.onPick(); close() }
      return
    }
    if (!id || !hasRuntime()) return
    const { navigate, lib } = rt()
    const b = browseContext()
    setO(null)
    openAssetDetail(navigate, lib, id, b ? { fromLabel: b.label, list: b.list() } : {})
  }, [cand, id, close])

  /* Keys: listened to after the viewer had its turn (bubble phase, not capture) — a plugin viewer's slider, field or
     button keeps its own Space, Enter and arrows; Escape always closes. Focus moves into the panel and stays there. */
  React.useEffect(() => {
    if (!o || phase === 'closing') return
    const on = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      const inPanel = !!target && !!panel.current?.contains(target)
      if (!inPanel && target?.closest?.('[role="dialog"],[role="alertdialog"],[role="menu"]')) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
      if (e.defaultPrevented) return
      if (inPanel && target !== panel.current && isControl(target!)) {
        if (!cand || target?.matches('input, textarea, select, [contenteditable]')) return
        if (e.key === 'Enter' && !target?.closest('[data-testid="ql-filmstrip"]')) return
      }
      if (e.key === ' ') { e.preventDefault(); close() }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); step(-1) }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); step(1) }
      else if (e.key === 'Enter') { e.preventDefault(); primaryAction() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [o, phase, close, step, primaryAction])
  React.useEffect(() => { if (o && phase === 'open') panel.current?.focus({ preventScroll: true }) }, [o, phase])
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !panel.current) return
    const f = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(x => !x.hasAttribute('disabled') && x.offsetParent !== null)
    if (!f.length) { e.preventDefault(); return }
    const first = f[0]!, last = f[f.length - 1]!
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  if (!o || !id) return null
  const open = phase === 'open'
  return (
    <div data-bb-overlay className="fixed inset-0 z-[32]" role="presentation">
      <div className="absolute inset-0 bg-material-scrim transition-opacity duration-fade ease-out-bb" style={{ opacity: open ? 1 : 0 }} onClick={close} />
      <div
        ref={panel}
        data-quick-look
        role="dialog"
        aria-modal
        aria-label={t('act.quicklook')}
        tabIndex={-1}
        onKeyDown={trap}
        className="absolute flex origin-top-left flex-col overflow-hidden rounded-xl bg-surface-raised shadow-dialog"
        style={{
          left: box.x, top: box.y, width: box.w, height: box.h,
          transform: open ? 'none' : transformFrom(id),
          opacity: phase === 'closing' ? 0 : open ? 1 : 0.4,
          transition: phase === 'from' ? 'none' : 'transform var(--duration-settle) var(--spring-settle), opacity var(--duration-fade) var(--ease-out)'
        }}
      >
        {cand
          ? <CandidateQuickLookBody item={cand} items={candidates!} activeIndex={index} onSelect={jumpTo} onClose={close} />
          : <QuickLookBody id={id} ids={o.ids} activeIndex={index} onSelect={jumpTo} onOpen={primaryAction} onClose={close} />}
      </div>
    </div>
  )
}

type ChannelMode = 'RGB' | 'R' | 'G' | 'B' | 'A'
const CHANNELS: ChannelMode[] = ['RGB', 'R', 'G', 'B', 'A']

/** Renders an isolated RGB / R / G / B / Alpha channel onto a canvas when channel !== 'RGB'. */
function ChannelImage({ src, alt, channel }: { src: string; alt: string; channel: ChannelMode }) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const [fallback, setFallback] = React.useState(false)

  React.useEffect(() => {
    setFallback(false)
    if (channel === 'RGB') return
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled || !canvasRef.current) return
      const c = canvasRef.current
      const w = img.naturalWidth || 512
      const h = img.naturalHeight || 512
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')
      if (!ctx) { setFallback(true); return }
      ctx.drawImage(img, 0, 0, w, h)
      try {
        const data = ctx.getImageData(0, 0, w, h)
        const px = data.data
        for (let i = 0; i < px.length; i += 4) {
          if (channel === 'R') { px[i + 1] = px[i]!; px[i + 2] = px[i]!; px[i + 3] = 255 }
          else if (channel === 'G') { px[i] = px[i + 1]!; px[i + 2] = px[i + 1]!; px[i + 3] = 255 }
          else if (channel === 'B') { px[i] = px[i + 2]!; px[i + 1] = px[i + 2]!; px[i + 3] = 255 }
          else if (channel === 'A') { const a = px[i + 3]!; px[i] = a; px[i + 1] = a; px[i + 2] = a; px[i + 3] = 255 }
        }
        ctx.putImageData(data, 0, 0)
      } catch {
        setFallback(true)
      }
    }
    img.onerror = () => { if (!cancelled) setFallback(true) }
    img.src = src
    return () => { cancelled = true }
  }, [src, channel])

  if (channel === 'RGB' || fallback) {
    return <img src={src} alt={alt} className="max-h-full max-w-full object-contain select-none" draggable={false} />
  }
  return <canvas ref={canvasRef} aria-label={`${alt} (${channel})`} className="max-h-full max-w-full object-contain" />
}

const CHECKER_STYLE: React.CSSProperties = {
  backgroundImage: 'linear-gradient(45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(-45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--checker-a) 75%), linear-gradient(-45deg, transparent 75%, var(--checker-a) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
  backgroundColor: 'var(--checker-b)'
}

function ImageInspectStage({
  src,
  alt,
  channel,
  tiling,
  split,
  annotate,
  pins,
  onAddPin
}: {
  src: string
  alt: string
  channel: ChannelMode
  tiling: boolean
  split: boolean
  annotate: boolean
  pins: QuickLookPin[]
  onAddPin?: (pin: QuickLookPin) => void
}) {
  const [draftPin, setDraftPin] = React.useState<{ x: number; y: number } | null>(null)
  const [noteText, setNoteText] = React.useState('')
  const [aspect, setAspect] = React.useState(1)
  React.useEffect(() => {
    const img = new Image()
    img.onload = () => { if (img.naturalHeight) setAspect(img.naturalWidth / img.naturalHeight) }
    img.src = src
    return () => { img.onload = null }
  }, [src])
  const frame: React.CSSProperties = {
    width: `min(calc(100cqw - 24px), calc((100cqh - 54px) * ${aspect}))`, aspectRatio: aspect
  }
  const stage = 'relative grid size-full place-items-center overflow-hidden pb-8 [container-type:size]'

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotate || !onAddPin) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10
    setDraftPin({ x, y })
    setNoteText('')
  }

  const submitPin = (e: React.FormEvent) => {
    e.preventDefault()
    if (!draftPin || !noteText.trim() || !onAddPin) return
    onAddPin({ x: draftPin.x, y: draftPin.y, text: noteText.trim() })
    setDraftPin(null)
    setNoteText('')
  }

  if (tiling) {
    return (
      <div className={stage}>
        <div
          className="overflow-hidden rounded border border-line-hairline"
          data-testid="ql-tiling-grid"
          style={{
            backgroundImage: `url("${src}")`,
            ...frame, backgroundRepeat: 'repeat',
            backgroundSize: '33.333% 33.333%',
            backgroundPosition: 'center'
          }}
        />
      </div>
    )
  }

  if (split) {
    const quadrants = [
      { label: '正 Front', pos: '0% 0%' },
      { label: '侧 Side', pos: '100% 0%' },
      { label: '背 Back', pos: '0% 100%' },
      { label: '顶 Top', pos: '100% 100%' }
    ]
    return (
      <div className={stage}><div style={frame} className="grid grid-cols-2 grid-rows-2 gap-1" data-testid="ql-turnaround-split">
        {quadrants.map(q => (
          <div key={q.label} className="relative overflow-hidden rounded-lg border border-line-hairline" style={CHECKER_STYLE}>
            <div
              className="size-full"
              style={{
                backgroundImage: `url("${src}")`,
                backgroundSize: '200% 200%',
                backgroundPosition: q.pos,
                backgroundRepeat: 'no-repeat'
              }}
            />
            <span className="absolute top-2 left-2 rounded bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white">{q.label}</span>
          </div>
        ))}
      </div></div>
    )
  }

  return (
    <div className={stage}><div
      className={`relative grid place-items-center overflow-hidden [&>img]:size-full [&>canvas]:size-full ${annotate ? 'cursor-crosshair' : ''}`}
      style={{ ...CHECKER_STYLE, ...frame }}
      onClick={handleClick}
    >
      <ChannelImage src={src} alt={alt} channel={channel} />
      {pins.map((p, idx) => (
        <div
          key={`${p.x}-${p.y}-${idx}`}
          className="group absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${p.x}%`, top: `${p.y}%` }}
          onClick={e => e.stopPropagation()}
        >
          <span className="flex size-5 items-center justify-center rounded-full bg-rose-500 text-[11px] font-bold text-white shadow">
            {idx + 1}
          </span>
          <span className="pointer-events-none absolute top-6 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded bg-black/85 px-2 py-0.5 text-[11px] text-white opacity-95">
            {p.text}
          </span>
        </div>
      ))}
      {draftPin && (
        <form
          onSubmit={submitPin}
          onClick={e => e.stopPropagation()}
          className="absolute z-20 flex items-center gap-1 rounded-md border border-line-control bg-surface-raised p-1.5 shadow-popover"
          style={{ left: `${Math.min(72, Math.max(8, draftPin.x))}%`, top: `${Math.min(82, Math.max(8, draftPin.y))}%` }}
        >
          <input
            autoFocus
            className="h-6 w-40 rounded bg-fill-rest px-2 text-[12px] text-ink-1 outline-none"
            placeholder="输入修改批注…"
            value={noteText}
            onChange={e => setNoteText(e.target.value)}
          />
          <Button size="sm" variant="primary" type="submit">定住</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setDraftPin(null)}><Icon name="x" size={12} /></Button>
        </form>
      )}
    </div></div>
  )
}

function ImageInspectBar({
  channel, setChannel, tiling, setTiling, split, setSplit, annotate, setAnnotate, canAnnotate
}: {
  channel: ChannelMode
  setChannel: (c: ChannelMode) => void
  tiling: boolean
  setTiling: (v: boolean) => void
  split: boolean
  setSplit: (v: boolean) => void
  annotate: boolean
  setAnnotate: (v: boolean) => void
  canAnnotate: boolean
}) {
  return (
    <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line-hairline bg-material-popover/95 px-2 py-1 text-[11px] shadow-popover backdrop-chrome">
      {CHANNELS.map(c => (
        <button
          key={c}
          type="button"
          className={`rounded-full px-2 py-0.5 font-mono transition ${channel === c && !tiling && !split ? 'bg-accent-fill text-accent-on' : 'text-ink-2 hover:bg-fill-hover'}`}
          aria-pressed={channel === c && !tiling && !split}
          onClick={() => { setChannel(c); setTiling(false); setSplit(false) }}
        >
          {c}
        </button>
      ))}
      <span className="mx-0.5 h-3.5 w-px bg-line-hairline" />
      <button
        type="button"
        className={`rounded-full px-2 py-0.5 transition ${tiling ? 'bg-accent-fill text-accent-on' : 'text-ink-2 hover:bg-fill-hover'}`}
        aria-pressed={tiling}
        onClick={() => { setTiling(!tiling); setSplit(false); setAnnotate(false) }}
      >
        {t('ql.tiling')}
      </button>
      <button
        type="button"
        className={`rounded-full px-2 py-0.5 transition ${split ? 'bg-accent-fill text-accent-on' : 'text-ink-2 hover:bg-fill-hover'}`}
        aria-pressed={split}
        onClick={() => { setSplit(!split); setTiling(false); setAnnotate(false) }}
      >
        {t('ql.turnaround')}
      </button>
      {canAnnotate && (
        <>
          <span className="mx-0.5 h-3.5 w-px bg-line-hairline" />
          <button
            type="button"
            className={`rounded-full px-2 py-0.5 transition ${annotate ? 'bg-rose-500 text-white' : 'text-ink-2 hover:bg-fill-hover'}`}
            aria-pressed={annotate}
            onClick={() => { setAnnotate(!annotate); setTiling(false); setSplit(false) }}
          >
            {t('ql.annotate')}
          </button>
        </>
      )}
    </div>
  )
}

function CandidateQuickLookBody({
  item,
  items,
  activeIndex,
  onSelect,
  onClose
}: {
  item: CandidateQuickLookItem
  items: CandidateQuickLookItem[]
  activeIndex: number
  onSelect: (index: number) => void
  onClose: () => void
}) {
  const [channel, setChannel] = React.useState<ChannelMode>('RGB')
  const [tiling, setTiling] = React.useState(false)
  const [split, setSplit] = React.useState(false)
  const [annotate, setAnnotate] = React.useState(false)
  const [pinsById, setPinsById] = React.useState<Record<string, QuickLookPin[]>>({})
  const localPins = pinsById[item.id] ?? item.pins ?? []

  React.useEffect(() => {
    setChannel('RGB')
    setTiling(false)
    setSplit(false)
    setAnnotate(false)
  }, [item.id, item.pins])

  const modelFormat = usePluginRegistry().formatView('model')
  const candidateViewer = item.kind === 'model' && modelFormat?.view.CandidateViewer
  const meta = item.meta ?? {}
  const dims = meta.width && meta.height ? `${meta.width}×${meta.height}` : null
  const warnings = Array.isArray(meta.warnings) ? meta.warnings.filter((w): w is string => typeof w === 'string') : []
  const alpha = (meta.alphaStats ?? meta.alpha) as { clear?: number } | undefined
  const seam = (meta.seamScore ?? meta.seam) as { x?: number; y?: number } | undefined
  const metrics: Array<[string, string]> = []
  if (item.kind === 'image') {
    if (typeof alpha?.clear === 'number') metrics.push([t('ql.transparency'), `${(alpha.clear * 100).toFixed(1)}%`])
    if (typeof seam?.x === 'number' && typeof seam.y === 'number') metrics.push([t('ql.seam'), `${seam.x.toFixed(2)} / ${seam.y.toFixed(2)}`])
  } else if (item.kind === 'model') {
    if (typeof meta.triangles === 'number') metrics.push([t('ql.triangles'), meta.triangles.toLocaleString()])
    if (typeof meta.materials === 'number') metrics.push([t('ql.materials'), meta.materials.toLocaleString()])
    if (typeof meta.topology === 'string') metrics.push([t('ql.topology'), meta.topology.toUpperCase()])
  }

  return (
    <>
      <div className="relative grid min-h-0 flex-1 place-items-center bg-surface-well">
        {item.kind === 'image' ? (
          <>
            <ImageInspectStage
              key={item.id} src={item.url}
              alt={item.title}
              channel={channel}
              tiling={tiling}
              split={split}
              annotate={annotate}
              pins={localPins}
              onAddPin={pin => {
                setPinsById(prev => ({ ...prev, [item.id]: [...(prev[item.id] ?? item.pins ?? []), pin] }))
                item.onAddPin?.(pin)
              }}
            />
            <ImageInspectBar
              channel={channel}
              setChannel={setChannel}
              tiling={tiling}
              setTiling={setTiling}
              split={split}
              setSplit={setSplit}
              annotate={annotate}
              setAnnotate={setAnnotate}
              canAnnotate={!!item.onAddPin}
            />
          </>
        ) : candidateViewer && modelFormat ? (
          <PluginSlot key={item.url} pluginId={modelFormat.pluginId} component={candidateViewer}
            props={{ url: item.url, name: item.fileName ?? (item.mime === 'model/gltf-binary' ? 'candidate.glb' : item.title) }} />
        ) : item.kind === 'video' ? (
          <video src={item.url} controls autoPlay className="max-h-full max-w-full" />
        ) : item.kind === 'audio' ? (
          <div className="flex flex-col items-center gap-3 p-6">
            <Icon name="audio-lines" size={24} className="text-ink-2" />
            <audio src={item.url} controls autoPlay />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 p-6 text-ink-2">
            <Icon name={item.kind === 'model' ? 'box' : 'file-text'} size={24} />
            <span className="font-mono text-[12px]">{item.title}</span>
            {item.badge && <span className="rounded bg-fill-rest px-2 py-0.5 text-[11px]">{item.badge}</span>}
          </div>
        )}
        {warnings.length > 0 && (
          <div className="absolute top-3 left-3 flex flex-col gap-1">
            {warnings.map((w, i) => (
              <span key={i} className="rounded bg-warning-soft px-2 py-0.5 text-[11px] text-warning-ink shadow">{w}</span>
            ))}
          </div>
        )}
      </div>

      {metrics.length > 0 && <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1 border-t border-line-hairline bg-surface-panel px-4 py-2 text-[11px]">
        {metrics.map(([label, value]) => <div key={label} className="flex items-baseline gap-2">
          <dt className="text-ink-3">{label}</dt><dd className="m-0 font-mono text-ink-1">{value}</dd>
        </div>)}
      </dl>}
      {items.length > 1 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-line-hairline bg-surface-panel px-3 py-2" data-testid="ql-filmstrip">
          {items.map((c, idx) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={idx === activeIndex}
              onClick={() => onSelect(idx)}
              className={`relative size-12 shrink-0 overflow-hidden rounded-md border-2 transition ${idx === activeIndex ? 'border-accent-fill' : 'border-transparent opacity-70 hover:opacity-100'}`}
              title={c.title}
            >
              {c.kind === 'image'
                ? <img src={c.url} alt={c.title} className="size-full object-cover" />
                : <span className="grid size-full place-items-center bg-surface-well text-[10px] text-ink-2">#{idx + 1}</span>}
              {c.picked && <span className="absolute top-0.5 right-0.5 rounded-full bg-accent-fill p-0.5 text-accent-on"><Icon name="check" size={12} /></span>}
            </button>
          ))}
        </div>
      )}

      <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line-hairline pr-3 pl-4">
        <b className="min-w-0 truncate font-semibold">{item.title}</b>
        {dims && <span className="rounded bg-fill-rest px-1.5 py-0.5 font-mono text-[11px] text-ink-2">{dims}</span>}
        {item.badge && <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent-ink">{item.badge}</span>}
        <span className="flex-1" />
        <small className="text-[12px] tabular-nums text-ink-3">{activeIndex + 1} / {items.length}</small>
        {item.kind === 'model' && <>
          {typeof meta.size === 'number' && <small className="text-ink-2">{fmtSize(meta.size)}</small>}
          <a className="rounded px-2 py-1 text-[12px] hover:bg-fill-hover" href={item.url.startsWith('/api/') ? item.url + (item.url.includes('?') ? '&' : '?') + 'download=1' : item.url} download>{t('ql.download')}</a>
        </>}
        {item.onLocalEdit && (
          <Button size="sm" variant="ghost" onClick={() => { onClose(); item.onLocalEdit?.() }}>
            <Icon name="edit" size={12} />{t('ql.localEdit')}
          </Button>
        )}
        {item.onPick && (
          <Button size="sm" variant="primary" onClick={() => { item.onPick?.(); onClose() }} title={`${t('ql.pick')} ↵`}>
            <Icon name="check" size={12} />{t('ql.pick')}
          </Button>
        )}
        <Button variant="ghost" size="icon" aria-label={t('ql.close')} title={`${t('ql.close')} ${t('common.space')}`} onClick={onClose}><Icon name="x" /></Button>
      </div>
    </>
  )
}

function QuickLookBody({
  id,
  ids,
  activeIndex,
  onSelect,
  onOpen,
  onClose
}: {
  id: string
  ids: string[]
  activeIndex: number
  onSelect: (index: number) => void
  onOpen: () => void
  onClose: () => void
}) {
  const lib = hasRuntime() ? rt().lib : ''
  const summary = hasRuntime() ? findSummary(rt().qc, lib, id) : null
  const detail = useQuery({ queryKey: qk.asset(lib, id), queryFn: () => api.assets.get(lib, id), enabled: !!lib })
  const reg = usePluginRegistry()
  const a = detail.data ?? summary
  const strip = new Map((lib && ids.length > 1 ? findSummaries(rt().qc, lib, ids.slice(0, 24)) : []).map(item => [item.id, item]))
  const fv = a ? reg.formatView(a.format) : null
  const source = React.useMemo(() => (detail.data ? createFileSource(lib, detail.data) : null), [lib, detail.data])
  const [channel, setChannel] = React.useState<ChannelMode>('RGB')
  const [tiling, setTiling] = React.useState(false)
  const [split, setSplit] = React.useState(false)

  React.useEffect(() => {
    setChannel('RGB')
    setTiling(false)
    setSplit(false)
  }, [id])

  if (!a) return <div className="grid flex-1 place-items-center text-ink-3"><Icon name="loader" className="bb-spin" /></div>
  const isImage = a.format === 'image'
  const fileUrl = lib ? (source?.url ?? api.assets.fileUrl(lib, id)) : (a.thumbnail ?? '')
  const inspectingImage = isImage && (channel !== 'RGB' || tiling || split)

  return (
    <>
      <div className="relative grid min-h-0 flex-1 place-items-center bg-surface-well">
        {inspectingImage && fileUrl ? (
          <ImageInspectStage
            src={fileUrl}
            alt={a.name}
            channel={channel}
            tiling={tiling}
            split={split}
            annotate={false}
            pins={[]}
          />
        ) : fv && detail.data && source ? (
          <div data-quick-look-viewer={id} className="flex size-full min-h-0"><PluginSlot pluginId={fv.pluginId} component={fv.view.Viewer} props={{ asset: detail.data, source, mode: 'quicklook' as const }} /></div>
        ) : a.cellText && !a.thumbnail ? (
          <DocCard large title={a.cellText.title ?? a.name} excerpt={a.cellText.excerpt} />
        ) : (
          <AssetThumb asset={a} fit="contain" className="bg-transparent" />
        )}
        {isImage && fileUrl && (
          <ImageInspectBar
            channel={channel}
            setChannel={setChannel}
            tiling={tiling}
            setTiling={setTiling}
            split={split}
            setSplit={setSplit}
            annotate={false}
            setAnnotate={() => {}}
            canAnnotate={false}
          />
        )}
      </div>
      {ids.length > 1 && lib && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-line-hairline bg-surface-panel px-3 py-1.5" data-testid="ql-filmstrip">
          {ids.slice(0, 24).map((aid, idx) => (
            <button
              key={aid}
              type="button"
              onClick={() => onSelect(idx)}
              className={`size-10 shrink-0 overflow-hidden rounded border-2 bg-surface-well transition ${idx === activeIndex ? 'border-accent-fill' : 'border-transparent opacity-65 hover:opacity-100'}`}
              title={`#${idx + 1}`}
            >
              <FilmstripThumb asset={aid === id ? (a ? toAssetSummary(a) : undefined) : strip.get(aid)} />
            </button>
          ))}
        </div>
      )}
      <div className="flex h-12 shrink-0 items-center gap-3 pr-3 pl-4">
        <b className="min-w-0 truncate font-semibold">{a.name}</b>
        <StageMark stage={a.stage} label="short" />
        <ReviewMark review={a.review} label />
        {a.issueLevel && <IssueMark level={a.issueLevel} flags={a.flags} label corner={false} />}
        <span className="flex-1" />
        <small className="text-[12px] tabular-nums text-ink-2">{[badgeText(reg, a), fmtSize(a.size)].filter(Boolean).join(' · ')}</small>
        <Button size="sm" onClick={() => { onClose(); void setDiscarded([id], !a.discarded) }}>{t(a.discarded ? 'act.undiscard' : 'act.discard')}</Button>
        <Button size="sm" onClick={onOpen} title={`${t('ql.open')} ↵`}>{t('ql.open')}</Button>
        <Button variant="ghost" size="icon" aria-label={t('ql.close')} title={`${t('ql.close')} ${t('common.space')}`} onClick={onClose}><Icon name="x" /></Button>
      </div>
    </>
  )
}
