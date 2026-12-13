/**
 * What the 3D view hands to the editor, the agent renders and the reference compare (V1 of the modeling plan; the
 * signatures are the plan's, word for word).
 */
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import type { ViewKey } from './framing'
import type { EdgeHit, PickHit } from './pick'

export type { ViewKey } from './framing'
export type { EdgeHit, PickHit } from './pick'

/**
 * `preview`: the model viewer's preview look (LookDev); `solid`: flat grey lit by one light that follows the camera,
 * whatever the look; `wire`: the mesh's edges (its triangles' when it has none), seen through; `id`: one unlit flat
 * colour a part, written to the pixels as it is (no anti-aliasing, no tone mapping) on a transparent background.
 */
export type Shading = 'preview' | 'solid' | 'wire' | 'id'

export interface ModelStage {
  setModel(model: BuiltModel | null): void
  setShading(mode: Shading, idColors?: Readonly<Record<string, string>>): void   // idColors：部件全名 → '#rrggbb'；没给的按全名排序后从 ID_PALETTE 里依次取
  setVisible(paths: ReadonlySet<string> | null): void                             // null：全部显示
  setHighlight(sel: { part?: string; faces?: readonly number[] } | null): void
  view(key: ViewKey, orbit?: { yaw: number; pitch: number; distance: number }): void
  resize(width: number, height: number): void
  pick(x: number, y: number): PickHit | null                                      // 画布像素
  pickEdge(x: number, y: number, radius?: number): EdgeHit | null                 // 离这个像素最近、且不超过 radius（默认 6）像素的边
  toPng(): Promise<Blob>
  dispose(): void
}
