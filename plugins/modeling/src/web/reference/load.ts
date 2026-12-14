/**
 * The design sheet a model source was made from (modeling-plugin.md「设计稿」): the turnaround and the ID map it points at
 * with source relations (roles `turnaround`, `id-map` — the blockout writes both), each picture fetched, decoded with
 * the canvas and measured on its own grid like the server measures it (shared/sheet-measure.ts); the ID map with its
 * parts list. The target size is the source's design object's, else the one a sheet belongs to. A relation whose
 * picture cannot be had, has no grid or cannot be decoded leaves that sheet out (null); with neither relation there
 * is no reference at all (null). The comparison, the agent's overlay and the editor's all read this.
 */
import type { AssetDetail, ViewGrid } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { readPartsList, type PartEntry } from '../../shared/parts'
import { measureSheet, type SheetMeasure } from '../../shared/sheet-measure'
import type { Target } from './align'
import { decodeImage, keepPixels } from './pixels'

/** The roles of the source relations from a model source to its sheets. */
export const TURNAROUND_ROLE = 'turnaround'
export const ID_MAP_ROLE = 'id-map'

export interface Sheet { asset: AssetDetail; image: ImageBitmap; grid: ViewGrid; measure: SheetMeasure }
export interface Reference {
  target: { w: number; h: number; d: number } | null
  turnaround: Sheet | null
  idMap: (Sheet & { parts: PartEntry[]; problems: string[] }) | null
}

/** The grid as the shared code reads it: a cell that names no view is ''. */
export function gridCellsOf(grid: ViewGrid): { rows: number; cols: number; cells: string[] } {
  return { rows: grid.rows, cols: grid.cols, cells: grid.cells.map(c => c ?? '') }
}

/** The asset a relation points at, its picture decoded and measured; null when any of that cannot be had. */
async function sheetAt(shell: ShellApi, id: string, parts: (detail: AssetDetail) => PartEntry[]): Promise<{ sheet: Sheet; detail: AssetDetail } | null> {
  try {
    const detail = await shell.api.assets.get(shell.library.id, id)
    if (!detail?.views) return null
    const bytes = await shell.fileSource(detail).fetch()
    const { image, picture } = await decodeImage(new Blob([bytes]))
    // the comparison and the overlay read the pixels that were measured
    keepPixels(image, picture)
    const measure = measureSheet(picture, gridCellsOf(detail.views), parts(detail))
    return { detail, sheet: { asset: detail, image, grid: detail.views, measure } }
  } catch (e) {
    console.warn(`[bowerbird.modeling] the design sheet ${id} could not be read`, e)
    return null
  }
}

const sizeOf = (t: AssetDetail['targetSize'] | undefined): Target | null => (t ? { w: t.w, h: t.h, d: t.d } : null)

export async function loadReference(shell: ShellApi, asset: AssetDetail): Promise<Reference | null> {
  const out = asset.relations?.outgoing ?? []
  const find = (role: string) => out.find(r => r.type === 'source' && r.role === role) ?? null
  const turn = find(TURNAROUND_ROLE), map = find(ID_MAP_ROLE)
  if (!turn && !map) return null
  let list: { parts: PartEntry[]; problems: string[] } = { parts: [], problems: [] }
  const [turnaround, idMap] = await Promise.all([
    turn ? sheetAt(shell, turn.to, () => []) : null,
    map ? sheetAt(shell, map.to, d => { list = readPartsList(d.fields); return list.parts }) : null
  ])
  return {
    target: sizeOf(asset.targetSize) ?? sizeOf(idMap?.detail.targetSize) ?? sizeOf(turnaround?.detail.targetSize),
    turnaround: turnaround?.sheet ?? null,
    idMap: idMap ? { ...idMap.sheet, parts: list.parts, problems: list.problems } : null
  }
}

/** The parts list's colours by part name (what `shading: 'id'` draws with), or null without a list. */
export function listColors(ref: Reference | null): Record<string, string> | null {
  const parts = ref?.idMap?.parts ?? []
  return parts.length ? Object.fromEntries(parts.map(p => [p.name, p.color])) : null
}
