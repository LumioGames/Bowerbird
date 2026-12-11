/**
 * The grid cell of a model (ADR-022, web-shell.md「网格」): its thumbnail; resting the pointer on it for about
 * half a second loads the model and turns it live; leaving stops it at once. One turntable at a time, drawn with
 * the page's single WebGL context and copied into the cell. Touch screens do not turn (ADR-032).
 * An animation does not turn: it plays its first clip in a loop, seen from the thumbnail's angle (ADR-087).
 * What another plugin draws on the same stage (a scene) moves its own way: it hands the cell a loader (`HoverGridCell`).
 */
import * as React from 'react'
import * as THREE from 'three'
import { useShell, type FileSource, type GridCellProps, type ShellApi } from '@bowerbird/plugin-sdk/web'
import type { AssetDetail } from '@bowerbird/schema'
import { frame, prepare, release, renderStill, thumbnailLook, type Prepared } from './thumbnail'
import { rememberShell } from './lookdev/shell'
import { pixelRatio } from './three/hub'
import { HOME } from './three/orbit'
import type { Framed } from './three/bounds'
import { isAnimationAsset, pairedModel } from './anim/partners'
import { modelSettings } from './settings'
import { ensureStyles } from './viewer/styles'
import { Icon, type IconName } from './icons'
import { useT } from './i18n'

export const HOVER_DELAY_MS = 500

/**
 * A hovered cell's asset, loaded and lit. `start` moves it in the canvas (`canvas()`: null once the cell is gone) and
 * gives its stop, or null when the thumbnail stays; a moment that cannot be drawn later calls `onFail`.
 */
export interface Hovered {
  start(canvas: () => HTMLCanvasElement | null, size: number, signal: AbortSignal, onFail: () => void): Promise<(() => void) | null>
  release(): void
}

/** Load an asset for hovering (kept for the next few cells, released when it falls out). */
export type HoverLoader = (source: FileSource, detail: AssetDetail, shell: ShellApi) => Promise<Hovered>

/** Recently turned models stay loaded, so going back to a cell starts at once. */
const CACHE_SIZE = 3
const cache = new Map<string, Promise<Hovered>>()

function cached(key: string, load: () => Promise<Hovered>): Promise<Hovered> {
  const hit = cache.get(key)
  if (hit) { cache.delete(key); cache.set(key, hit); return hit }
  const p = load()
  cache.set(key, p)
  p.catch(() => cache.delete(key))
  while (cache.size > CACHE_SIZE) {
    const [oldKey, old] = cache.entries().next().value as [string, Promise<Hovered>]
    cache.delete(oldKey)
    void old.then(x => x.release()).catch(() => {})
  }
  return p
}

let stopCurrent: (() => void) | null = null

/** Stop what turns or plays in a cell now (one at a time); `stop`: what replaces it, to clear when it stops. */
export function takeTurn(stop: () => void): void {
  stopCurrent?.()
  stopCurrent = stop
}

/** `stop` stopped: nothing turns any more, unless something else took the turn since. */
export function endTurn(stop: () => void): void {
  if (stopCurrent === stop) stopCurrent = null
}

/** The pixels a cell of `edge` CSS pixels draws (the machine's pixel ratio, at least 16). */
export const cellPixels = (edge: number): number => Math.max(16, Math.round(edge * pixelRatio(modelSettings().maxPixelRatio)))

function isTouch(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches
}

const UP = new THREE.Vector3(0, 1, 0)

/**
 * One fixed camera for the whole turn, as in the prototype's turntable: at the thumbnail's angle, zoomed and centred
 * so the bounding box fits at every rotation about the vertical axis through its centre (no zoom breathing).
 */
export function spinCamera(info: Pick<Framed, 'bounds' | 'center' | 'radius'>, steps = 24, fill = 0.88): THREE.PerspectiveCamera {
  const cam = frame(info, HOME.th, HOME.ph, 1, fill).camera
  cam.clearViewOffset(); cam.zoom = 1; cam.updateProjectionMatrix(); cam.updateMatrixWorld(true)
  const b = info.bounds, c = info.center, q = new THREE.Quaternion(), v = new THREE.Vector3()
  const ext = () => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let i = 0; i < steps; i++) {
      q.setFromAxisAngle(UP, (i / steps) * Math.PI * 2)
      for (let k = 0; k < 8; k++) {
        v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).sub(c).applyQuaternion(q).add(c).project(cam)
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y)
      }
    }
    return { x0, x1, y0, y1 }
  }
  const e = ext()
  cam.zoom = fill * Math.min(2 / Math.max(1e-3, e.x1 - e.x0), 2 / Math.max(1e-3, e.y1 - e.y0))
  cam.updateProjectionMatrix()
  const e2 = ext()
  cam.setViewOffset(1000, 1000, ((e2.x0 + e2.x1) / 2) * 500, (-(e2.y0 + e2.y1) / 2) * 500, 1000, 1000)
  cam.updateProjectionMatrix()
  return cam
}

/** Rotate `root` by `angle` about the vertical axis through `center`, from its original pose `p0`/`q0`. */
export function turnAbout(root: THREE.Object3D, center: THREE.Vector3, p0: THREE.Vector3, q0: THREE.Quaternion, angle: number): void {
  const q = new THREE.Quaternion().setFromAxisAngle(UP, angle)
  root.quaternion.copy(q).multiply(q0)
  root.position.copy(p0).sub(center).applyQuaternion(q).add(center)
  root.updateMatrixWorld(true)
}

/**
 * Turn a prepared model in `canvas` until the returned stop is called. The model turns on its own vertical axis;
 * camera, lights and environment stay still, so highlights stay put and the model visibly spins (prototype model.js `spin`).
 */
export function spin(p: Prepared, canvas: HTMLCanvasElement, edge: number): () => void {
  stopCurrent?.()
  const px = Math.max(16, Math.round(edge * pixelRatio(modelSettings().maxPixelRatio)))
  const t0 = performance.now()
  const cam = spinCamera(p.shot)
  const root = p.stage.root, p0 = root.position.clone(), q0 = root.quaternion.clone(), c = p.shot.center.clone()
  let raf = 0
  const tick = (now: number) => {
    turnAbout(root, c, p0, q0, ((now - t0) / 1000) * 1.1)
    renderStill(p, px, px, cam, canvas)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  const stop = () => {
    cancelAnimationFrame(raf)
    root.position.copy(p0); root.quaternion.copy(q0); root.updateMatrixWorld(true)
    if (stopCurrent === stop) stopCurrent = null
  }
  stopCurrent = stop
  return stop
}

/**
 * Play a prepared animation's first clip in `canvas`, in a loop, until the returned stop is called: one fixed
 * camera at the thumbnail's angle, sized to everything the clip sweeps, so nothing leaves the picture.
 */
function playClip(p: Prepared, canvas: HTMLCanvasElement, edge: number): () => void {
  stopCurrent?.()
  const px = Math.max(16, Math.round(edge * pixelRatio(modelSettings().maxPixelRatio)))
  const clip = p.stage.entries[0]!
  const sweep = p.stage.clipBounds(0, () => {})
  p.stage.focus = sweep
  const cam = frame(sweep, HOME.th, HOME.ph, 1).camera
  const t0 = performance.now()
  let raf = 0
  const tick = (now: number) => {
    p.stage.pose(0, clip.duration > 0 ? ((now - t0) / 1000) % clip.duration : 0)
    renderStill(p, px, px, cam, canvas)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  const stop = () => {
    cancelAnimationFrame(raf)
    p.stage.pose(0, clip.duration / 2)
    p.stage.focus = p.shot
    if (stopCurrent === stop) stopCurrent = null
  }
  stopCurrent = stop
  return stop
}

/** A model in the thumbnail's look: an animation plays its first clip, anything else turns. */
export const modelHover: HoverLoader = async (source, detail, shell) => {
  const p = await prepare(source, detail, undefined, shell)
  try {
    await thumbnailLook(p, detail, 'thumb', shell)
  } catch (e) { release(p); throw e }
  return {
    start: async (canvas, size) => {
      const c = canvas()
      if (!c) return null
      return isAnimationAsset(detail) && p.stage.entries[0] ? playClip(p, c, size) : spin(p, c, size)
    },
    release: () => release(p)
  }
}

export function ModelGridCell(props: GridCellProps) {
  return <HoverGridCell {...props} load={modelHover} icon="box" />
}

/** A cell that moves when the pointer rests on it, as `load` says; `icon` stands in before there is a thumbnail. */
export function HoverGridCell({ asset, size, hover, thumbnail, load, icon }: GridCellProps & { load: HoverLoader; icon: IconName }) {
  ensureStyles()
  const shell = useShell()
  rememberShell(shell)
  const tr = useT()
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const [spinning, setSpinning] = React.useState(false)

  React.useEffect(() => {
    if (!hover.active || !thumbnail || isTouch()) return
    const ac = new AbortController()
    let stop: (() => void) | null = null
    const timer = setTimeout(async () => {
      try {
        const detail = await shell.api.assets.get(shell.library.id, asset.id)
        if (ac.signal.aborted) return
        const source = shell.fileSource(detail)
        const h = await cached(`${asset.id}:${detail.hash}:${pairedModel(detail)?.to ?? ''}`, () => load(source, detail, shell))
        if (ac.signal.aborted || !canvasRef.current) return
        // a moment that cannot be drawn (now or once its look is read): the thumbnail stays
        let failed = false
        const fail = () => { failed = true; stop?.(); setSpinning(false) }
        const s = await h.start(() => (ac.signal.aborted ? null : canvasRef.current), size, ac.signal, fail)
        if (!s) return
        stop = s
        if (failed) return
        setSpinning(true)
      } catch { /* the thumbnail stays */ }
    }, HOVER_DELAY_MS)
    return () => { ac.abort(); clearTimeout(timer); stop?.(); setSpinning(false) }
  }, [hover.active, thumbnail, asset.id, asset.name, size, shell, load])

  return (
    <div className="relative size-full overflow-hidden">
      {thumbnail
        ? <img src={thumbnail} alt="" draggable={false} className={'absolute inset-0 size-full object-contain' + (spinning ? ' invisible' : '')} />
        : (
          <div className="absolute inset-0 grid place-items-center text-ink-3">
            <div className="grid justify-items-center gap-1.5">
              <Icon name={icon} size={24} />
              {(asset.thumbState === 'render' || asset.thumbState === 'pending') && <span className="text-[11px]">{tr('generatingThumb')}</span>}
            </div>
          </div>
        )}
      {/* contained like the thumbnail: a picture of another aspect keeps it */}
      <canvas ref={canvasRef} className={spinning ? 'bbm-cell3d pointer-events-none absolute inset-0 size-full object-contain' : 'hidden'} />
    </div>
  )
}
