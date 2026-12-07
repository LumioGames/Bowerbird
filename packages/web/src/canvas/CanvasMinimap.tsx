import * as React from 'react'
import { t } from '../lib/i18n'
import type { CanvasEdge, CanvasNode } from './types'

export function CanvasMinimap({ nodes, edges, selectedId, vp, stage, onPan }: {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  selectedId: string | null
  vp: { x: number; y: number; scale: number }
  stage: React.RefObject<HTMLDivElement | null>
  onPan: (x: number, y: number) => void
}) {
  const [size, setSize] = React.useState({ width: 0, height: 0 })
  React.useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [stage])
  const left = Math.min(...nodes.map(n => n.x)) - 48
  const top = Math.min(...nodes.map(n => n.y)) - 48
  const width = Math.max(...nodes.map(n => n.x + n.w)) + 48 - left
  const height = Math.max(...nodes.map(n => n.y + n.h)) + 48 - top
  const center = (x: number, y: number) => onPan(size.width / 2 - x * vp.scale, size.height / 2 - y * vp.scale)
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const transform = e.currentTarget.getScreenCTM()
    if (!transform) return
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse())
    center(point.x, point.y)
  }
  const byId = new Map(nodes.map(n => [n.id, n]))
  return (
    <svg className="bb-cv-minimap" role="group" aria-label={t('canvas.minimap')} viewBox={`${left} ${top} ${width} ${height}`}
      onPointerDown={e => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); move(e) }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e) }}>
      {edges.map(e => {
        const a = byId.get(e.from), b = byId.get(e.to)
        return a && b && <line key={e.id} x1={a.x + a.w} y1={a.y + a.h / 2} x2={b.x} y2={b.y + b.h / 2} />
      })}
      {nodes.map(n => <rect key={n.id} role="button" tabIndex={0} aria-label={n.title} data-active={n.id === selectedId}
        x={n.x} y={n.y} rx={10} width={n.w} height={n.h}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); center(n.x + n.w / 2, n.y + n.h / 2) } }} />)}
      <rect className="bb-cv-minimap-view" x={-vp.x / vp.scale} y={-vp.y / vp.scale}
        width={size.width / vp.scale} height={size.height / vp.scale} pointerEvents="none" />
    </svg>
  )
}
