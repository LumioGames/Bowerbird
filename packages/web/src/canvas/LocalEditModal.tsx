/**
 * Interactive dual-layer Local Edit Modal (ADR-108):
 * - For OpenAI `gpt-image-2.6-*`: draws a same-size transparent PNG `markup` layer AND defaults
 *   `compositeOutsideMask: true` (feathered outside-mask pixel lock based on experience with an in-house game project).
 * - For OpenAI `gpt-image-1.5`: exports an OpenAI-spec cutout alpha `mask` PNG (painted areas alpha=0).
 * - For Diffusion (`inpaint`): exports a binary mask PNG plus a `Denoise` strength slider (0.1..1.0).
 */
import * as React from 'react'
import type { DynamicParamSchema } from '@bowerbird/schema'
import { Button, Switch } from '@bowerbird/plugin-sdk/web'
import { t } from '../lib/i18n'
import { Icon } from '../components/Icon'

export interface LocalEditResult {
  mode: 'markup' | 'mask'
  dataUrl: string
  prompt: string
  compositeOutsideMask: boolean
  denoise?: number
}

export function LocalEditModal({
  open,
  imageUrl,
  title,
  editMaskMode,
  initialPrompt,
  onClose,
  onApply
}: {
  open: boolean
  imageUrl: string
  title: string
  editMaskMode: NonNullable<DynamicParamSchema['editMaskMode']>
  initialPrompt?: string
  onClose: () => void
  onApply: (result: LocalEditResult) => void
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const imgRef = React.useRef<HTMLImageElement | null>(null)
  const [drawMode, setDrawMode] = React.useState<'draw' | 'clear'>('draw')
  const [strokePx, setStrokePx] = React.useState(36)
  const [prompt, setPrompt] = React.useState(initialPrompt ?? '')
  const [compositeLock, setCompositeLock] = React.useState(true)
  const [denoise, setDenoise] = React.useState(0.65)
  const [loaded, setLoaded] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const [hasStroke, setHasStroke] = React.useState(false)
  const [dims, setDims] = React.useState<{ w: number; h: number }>({ w: 512, h: 512 })
  const drawingRef = React.useRef(false)
  const lastPtRef = React.useRef<{ x: number; y: number } | null>(null)

  React.useEffect(() => {
    if (!open) return
    setPrompt(initialPrompt ?? '')
    setHasStroke(false)
    setCompositeLock(true)
  }, [open, initialPrompt, imageUrl])

  const clearCanvas = React.useCallback(() => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')
    ctx?.clearRect(0, 0, c.width, c.height)
    setHasStroke(false)
  }, [])

  const onImgLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    const w = img.naturalWidth || 512
    const h = img.naturalHeight || 512
    setLoaded(true)
    setDims({ w, h })
    const c = canvasRef.current
    if (c) {
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')
      ctx?.clearRect(0, 0, w, h)
      setHasStroke(false)
    }
  }

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!
    const rect = c.getBoundingClientRect()
    const sx = c.width / (rect.width || 1)
    const sy = c.height / (rect.height || 1)
    return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy }
  }

  const strokeTo = (pt: { x: number; y: number }) => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const scale = Math.max(1, c.width / 512)
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = strokePx * scale
    if (drawMode === 'clear') {
      ctx.globalCompositeOperation = 'destination-out'
      ctx.strokeStyle = 'rgba(0,0,0,1)'
    } else {
      ctx.globalCompositeOperation = 'source-over'
      ctx.strokeStyle = editMaskMode === 'markup-png' ? '#f43f5e' : '#6366f1'
    }
    const prev = lastPtRef.current ?? pt
    ctx.beginPath()
    ctx.moveTo(prev.x, prev.y)
    ctx.lineTo(pt.x, pt.y)
    ctx.stroke()
    ctx.restore()
    lastPtRef.current = pt
    if (drawMode === 'draw') setHasStroke(true)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    if (!imgRef.current?.naturalWidth) return
    drawingRef.current = true
    const pt = getPoint(e)
    lastPtRef.current = pt
    strokeTo(pt)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return
    strokeTo(getPoint(e))
  }

  const onPointerUp = () => {
    drawingRef.current = false
    lastPtRef.current = null
  }

  const exportAndApply = () => {
    const srcCanvas = canvasRef.current
    if (!srcCanvas || !imgRef.current?.naturalWidth) return
    const isMarkup = editMaskMode === 'markup-png'
    let dataUrl = ''
    if (!hasStroke) {
      dataUrl = ''
    } else if (isMarkup) {
      // OpenAI gpt-image-2.6 `markup`: transparent PNG matching exact base image size with user's drawn marks
      dataUrl = srcCanvas.toDataURL('image/png')
    } else {
      // OpenAI 1.5 `mask` & Diffusion inpaint: opaque base where painted pixels become transparent (alpha = 0)
      const out = document.createElement('canvas')
      out.width = srcCanvas.width
      out.height = srcCanvas.height
      const ctx = out.getContext('2d')
      if (ctx) {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, out.width, out.height)
        ctx.globalCompositeOperation = 'destination-out'
        ctx.drawImage(srcCanvas, 0, 0)
      }
      dataUrl = out.toDataURL('image/png')
    }

    onApply({
      mode: isMarkup ? 'markup' : 'mask',
      dataUrl,
      prompt: prompt.trim(),
      compositeOutsideMask: compositeLock,
      ...(editMaskMode === 'mask-denoise' ? { denoise } : {})
    })
  }

  React.useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  const isMarkup = editMaskMode === 'markup-png'
  const isInpaint = editMaskMode === 'mask-denoise'

  return (
    <div className="fixed inset-0 z-[40] flex items-center justify-center bg-material-scrim p-4" role="dialog" aria-modal aria-label={t('canvas.localEdit')} data-testid="local-edit-modal">
      <div className="flex max-h-[90vh] w-full max-w-[860px] flex-col overflow-hidden rounded-xl border border-line-control bg-surface-raised shadow-dialog">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line-hairline px-4">
          <Icon name="edit" size={16} />
          <b className="font-semibold text-ink-1">{t('canvas.localEditTitle', { title })}</b>
          <span className="rounded bg-accent-soft px-2 py-0.5 text-[11px] text-accent-ink">
            {isMarkup ? t('canvas.markupMode') : isInpaint ? t('canvas.inpaintMode') : t('canvas.maskMode')}
          </span>
          <span className="ml-auto font-mono text-[11px] text-ink-3">{dims.w}×{dims.h}</span>
          <Button variant="ghost" size="icon" aria-label={t('canvas.closeEditor')} onClick={onClose}><Icon name="x" /></Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 md:flex-row">
          <div className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden rounded-lg border border-line-hairline bg-surface-well">
            <div className="relative inline-block max-h-[58vh] max-w-full">
              <img
                ref={imgRef}
                src={imageUrl}
                alt={title}
                onLoad={onImgLoad}
                onError={() => { setFailed(true); setLoaded(false) }}
                className="block max-h-[58vh] max-w-full select-none object-contain"
                draggable={false}
              />
              <canvas
                ref={canvasRef}
                data-testid="local-edit-canvas"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={onPointerUp}
                className="absolute inset-0 size-full cursor-crosshair touch-none opacity-75"
              />
            </div>
          </div>

          <div className="flex w-full shrink-0 flex-col gap-3 md:w-[260px]">
            <div>
              <div className="bb-cv-field-label">
                <span>{t('canvas.drawingTools')}</span>
              </div>
              <div className="bb-cv-seg">
                <button
                  type="button"
                  className={`bb-cv-seg-btn ${drawMode === 'draw' ? 'bb-cv-seg-btn--active' : ''}`}
                  onClick={() => setDrawMode('draw')}
                >
                  {t('canvas.brush')}
                </button>
                <button
                  type="button"
                  className={`bb-cv-seg-btn ${drawMode === 'clear' ? 'bb-cv-seg-btn--active' : ''}`}
                  onClick={() => setDrawMode('clear')}
                >
                  {t('canvas.eraser')}
                </button>
                <button type="button" className="bb-cv-seg-btn" onClick={clearCanvas}>
                  {t('common.clear')}
                </button>
              </div>
            </div>

            <div>
              <div className="bb-cv-field-label">
                <span>{t('canvas.brushSize')}</span>
                <span className="font-mono text-[11px] text-ink-3">{strokePx}px</span>
              </div>
              <input
                type="range"
                min={8}
                max={120}
                value={strokePx}
                onChange={e => setStrokePx(Number(e.target.value))}
                className="w-full accent-[var(--accent-fill)]"
              />
            </div>

            {(
              <div className="rounded-lg border border-line-hairline bg-surface-well/60 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-ink-1">{t('canvas.lockOutside')}</span>
                  <Switch checked={compositeLock} onCheckedChange={setCompositeLock} aria-label={t('canvas.lockOutside')} />
                </div>
                <p className="m-0 mt-1 text-[11px] leading-relaxed text-ink-3">
                  {t('canvas.lockHint')}
                </p>
              </div>
            )}

            {isInpaint && (
              <div>
                <div className="bb-cv-field-label">
                  <span>{t('canvas.denoise')}</span>
                  <span className="font-mono text-[11px] text-ink-3">{denoise.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={denoise}
                  aria-label={t('canvas.denoise')}
                  onChange={e => setDenoise(Number(e.target.value))}
                  className="w-full accent-[var(--accent-fill)]"
                />
              </div>
            )}

            <div className="flex flex-1 flex-col">
              <div className="bb-cv-field-label">
                <span>{t('canvas.editPrompt')}</span>
              </div>
              <textarea
                className="bb-cv-textarea flex-1"
                placeholder={t('canvas.editPlaceholder')}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line-hairline px-4 py-3">
          <span className="text-[11px] text-ink-3">
            {hasStroke ? t('canvas.marked') : t('canvas.markHint')}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            {failed && <span role="alert">{t('canvas.editImageMissing')}</span>}
            <Button variant="primary" disabled={!loaded} onClick={exportAndApply}>
              <Icon name="sparkles" size={12} />{t('canvas.applyEdit')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
