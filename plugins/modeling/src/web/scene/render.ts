/**
 * The 3D view's entry points (V1): the interactive stage the editor draws in, one view as a PNG (with what lies under
 * a pixel), and the sheet — front, side, back, top at one scale in a 2 × 2 grid on the left, the perspective view in a
 * column on the right, 3:2. Rulers, size lines, the cross and the cells' titles are drawn on a 2D canvas over the
 * rendered pictures.
 */
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { requireHub } from '@bowerbird/three-kit/web/thumbnail'
import { lookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import { translate, type Key } from '../i18n'
import { partsIn } from './build'
import { orthoCamera, sharedScale, type OrthoKey, type ViewKey } from './framing'
import { rulerMarks, sheetLayout, SHEET_CELLS } from './layout'
import { previewLookId, shellFor, STUDIO } from './look'
import { drawCross, drawGrid, drawRuler, drawTitle } from './overlay'
import { Picker, type EdgeHit, type PickHit } from './pick'
import { BACKGROUND, encodePng, Viewport, type TargetCanvas } from './stage'
import type { ModelStage, Shading } from './types'

/** `only` names no part of the model. */
export class UnknownPartError extends Error {
  constructor(message: string, readonly part: string, readonly names: readonly string[]) {
    super(message)
    this.name = 'UnknownPartError'
  }
}

const size = (v: number) => Math.max(1, Math.round(Number.isFinite(v) ? v : 1))

function words(shell: ShellApi): (key: Key, params?: Record<string, string | number>) => string {
  return (key, params) => translate(shell.locale, key, params)
}

/**
 * The stage the editor draws in: `canvas` shows the model, redrawn once a frame after a change. The preview look is
 * the one for the folder the source at `path` is in (no path: the library's); settings that cannot be read leave the
 * built-in studio.
 */
export async function createModelStage(canvas: HTMLCanvasElement | OffscreenCanvas, opts: { shell: ShellApi; libraryId: string; path?: string }): Promise<ModelStage> {
  const hub = requireHub()
  const shell = shellFor(opts.shell, opts.libraryId)
  lookdevStore.attach(shell)
  const lookId = previewLookId(shell, opts.libraryId, opts.path).catch(e => {
    console.warn('[bowerbird.modeling] preview look settings could not be read; the built-in studio is used', e)
    return STUDIO
  })
  return new Viewport(canvas as TargetCanvas, hub, { shell, lookId, live: true, path: opts.path })
}

/** A stage that draws only when asked, for one picture or a sheet. `path`: the source's, for the folder's look. */
function stillStage(shell: ShellApi, libraryId: string, shading: Shading, path?: string): Viewport {
  const hub = requireHub()
  const bound = shellFor(shell, libraryId)
  lookdevStore.attach(bound)
  const lookId = shading === 'preview' ? previewLookId(bound, libraryId, path) : Promise.resolve(STUDIO)
  return new Viewport(document.createElement('canvas'), hub, { shell: bound, lookId, live: false, path })
}

/**
 * 一张视图。ruler：正交视图里画标尺和总尺寸线，数字是米。cross：在这个像素上画十字。
 * A part-ID picture (`shading: 'id'`) gets no ruler: its pixels are part colours or transparent, nothing else.
 * `only` names a part (or a group: every part under it); an unknown name is an `UnknownPartError`.
 * `path`: the source's path in the library; the preview look is the one for its folder (no path: the library's).
 */
export async function renderView(model: BuiltModel, opts: { shell: ShellApi; libraryId: string; path?: string; view: ViewKey; shading: Shading; width: number; height: number; ruler?: boolean; only?: string; idColors?: Readonly<Record<string, string>>; cross?: { x: number; y: number } }): Promise<{ png: Blob; pick(x: number, y: number): PickHit | null; pickEdge(x: number, y: number, radius?: number): EdgeHit | null }> {
  const w = size(opts.width), h = size(opts.height)
  const stage = stillStage(opts.shell, opts.libraryId, opts.shading, opts.path)
  try {
    stage.resize(w, h)
    stage.setShading(opts.shading, opts.idColors)
    stage.setModel(model)
    const built = stage.scene3d!
    if (opts.only !== undefined) {
      const parts = partsIn(built, new Set([opts.only]))
      if (!parts.length) {
        const tr = words(opts.shell)
        const names = built.parts.map(p => p.path)
        throw new UnknownPartError(names.length
          ? tr('scene.err.noPart', { model: model.name, part: opts.only, parts: names.join(tr('scene.sep')) })
          : tr('scene.err.noParts', { model: model.name, part: opts.only }), opts.only, names)
      }
      stage.setVisible(new Set(parts.map(p => p.path)))
      stage.frameOn(parts)
    }
    stage.view(opts.view)
    await stage.ready()
    stage.flush(true)
    const broken = opts.shading === 'preview' ? stage.checkPost() : null
    if (broken) throw broken
    const canvas = stage.target as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const ppm = stage.scale()
    if (opts.ruler && opts.view !== 'persp' && opts.shading !== 'id' && ppm) drawRuler(ctx, rulerMarks(stage.framing().bounds, opts.view, w, h, ppm), { x: 0, y: 0, w, h })
    if (opts.cross && Number.isFinite(opts.cross.x) && Number.isFinite(opts.cross.y)) drawCross(ctx, opts.cross.x, opts.cross.y, w, h)
    const png = await encodePng(canvas)
    const picker = new Picker(stage.shownParts(), stage.camera(), w, h, { radius: stage.framing().radius, seeThrough: opts.shading === 'wire' })
    return { png, pick: (x, y) => picker.pick(x, y), pickEdge: (x, y, radius) => picker.pickEdge(x, y, radius) }
  } finally {
    stage.dispose()
  }
}

const ORTHO: readonly OrthoKey[] = ['front', 'side', 'back', 'top']

/**
 * 拼图：左边 2×2 是正、侧、背、顶，右边一列是斜视图；宽高比 3:2。
 * The four orthographic views share one scale (each framed with a tenth to spare in the cell that needs it most), with
 * rulers; every cell has its title, with thin lines between the cells. A part-ID sheet (`shading: 'id'`) has none of
 * these and no background: like a single ID view, each pixel is a part's colour or transparent, for measuring.
 * `path`: the source's path in the library; the preview look is the one for its folder (no path: the library's).
 */
export async function renderSheet(model: BuiltModel, opts: { shell: ShellApi; libraryId: string; path?: string; shading: Shading; width: number; height: number; idColors?: Readonly<Record<string, string>> }): Promise<Blob> {
  const W = size(opts.width), H = size(opts.height)
  const cells = sheetLayout(W, H)
  const tr = words(opts.shell)
  const stage = stillStage(opts.shell, opts.libraryId, opts.shading, opts.path)
  try {
    stage.setShading(opts.shading, opts.idColors)
    stage.setModel(model)
    await stage.ready()
    const out = document.createElement('canvas')
    out.width = W
    out.height = H
    const ctx = out.getContext('2d')!
    const ids = opts.shading === 'id'
    if (!ids) {
      ctx.fillStyle = BACKGROUND
      ctx.fillRect(0, 0, W, H)
    }
    const f = stage.framing()
    const ppm = sharedScale(f.bounds, ORTHO.map(key => ({ key, w: cells[key].w, h: cells[key].h })))
    let checked = opts.shading !== 'preview'
    for (const key of SHEET_CELLS) {
      const c = cells[key]
      stage.resize(c.w, c.h)
      if (key === 'persp') stage.view('persp')
      else stage.useCamera(orthoCamera(f, key, c.w, c.h, ppm), key)
      stage.flush(true)
      if (!checked) {
        const broken = stage.checkPost()
        if (broken) throw broken
        checked = true
      }
      ctx.drawImage(stage.target as HTMLCanvasElement, c.x, c.y)
      if (key !== 'persp' && !ids) drawRuler(ctx, rulerMarks(f.bounds, key, c.w, c.h, ppm), c)
    }
    if (!ids) {
      drawGrid(ctx, SHEET_CELLS.map(k => cells[k]))
      for (const key of SHEET_CELLS) drawTitle(ctx, tr(`scene.view.${key}`), cells[key])
    }
    return await encodePng(out)
  } finally {
    stage.dispose()
  }
}
