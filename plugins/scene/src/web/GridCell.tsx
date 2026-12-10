/**
 * The grid cell of a scene (ADR-022, web-shell.md「网格」), the kit's hovering cell (`HoverGridCell`): resting the
 * pointer on it starts from its thumbnail's shot and plays its timeline from there as the viewer does
 * (scene-hover.ts); a scene that does not move turns like a model, or stays its thumbnail when a camera draws it.
 */
import type { GridCellProps } from '@bowerbird/plugin-sdk/web'
import { endTurn, HoverGridCell, spin, takeTurn, cellPixels, type HoverLoader } from '@bowerbird/three-kit/web/GridCell'
import { renderStill } from '@bowerbird/three-kit/web/thumbnail'
import { prepare, release, shootScene, type Prepared, type SceneShot } from './thumbnail'
import { SceneHoverPlay, sceneHoverKind } from './scene-hover'

/**
 * Play a scene in `canvas` until the returned stop is called (scene-hover.ts): the first frame is its thumbnail's
 * moment, the next ones its timeline on the real clock, each at that moment's camera and the thumbnail's aspect. A
 * moment that cannot be drawn stops it and goes to `onFail`.
 */
function playScene(p: Prepared, play: SceneHoverPlay, canvas: HTMLCanvasElement, edge: number, onFail: (e: unknown) => void): () => void {
  const long = cellPixels(edge)
  let time = play.start
  let last = performance.now()
  let raf = 0
  const draw = (): boolean => {
    try {
      const f = play.moment(time, long)
      renderStill(p, f.width, f.height, f.camera, canvas, f.time)
      return true
    } catch (e) { stop(); onFail(e); return false }
  }
  const tick = (now: number) => {
    time = play.after(time, (now - last) / 1000)
    last = now
    if (draw()) raf = requestAnimationFrame(tick)
  }
  const stop = () => {
    cancelAnimationFrame(raf)
    void play.rewind().catch(() => {})
    endTurn(stop)
  }
  takeTurn(stop)
  if (draw()) raf = requestAnimationFrame(tick)
  return stop
}

/** A scene as its thumbnail was shot (its moment, look and camera). */
const sceneHover: HoverLoader = async (source, detail, shell) => {
  const p = await prepare(source, detail, undefined, shell)
  let shot: SceneShot | null = null
  try {
    if (p.scene) shot = await shootScene(p, detail, shell)
  } catch (e) { release(p, null); throw e }
  return {
    start: async (canvas, size, _signal, onFail) => {
      const kind = shot && p.scene ? sceneHoverKind(p.scene.doc) : null
      if (kind === 'still') return null // a scene seen through a camera that does not move: its thumbnail is that shot
      if (kind === 'play') {
        // a moment that cannot be drawn (now or once its look is read): the thumbnail stays
        const play = new SceneHoverPlay(p, shot!, onFail)
        await play.rewind()
        const c = canvas()
        return c ? playScene(p, play, c, size, onFail) : null
      }
      const c = canvas()
      return c ? spin(p, c, size) : null
    },
    release: () => release(p, shot?.shot ?? null)
  }
}

export function SceneGridCell(props: GridCellProps) {
  return <HoverGridCell {...props} load={sceneHover} icon="layers" />
}
