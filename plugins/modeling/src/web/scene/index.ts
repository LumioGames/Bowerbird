/**
 * The modeling plugin's 3D view (V1): draw a `BuiltModel`, render one view or the sheet, pick parts, faces and edges.
 * Used by the agent renders (R1), the editor (E2) and the reference compare (D2). No React, no sandbox.
 */
export type { EdgeHit, ModelStage, PickHit, Shading, ViewKey } from './types'
export { createModelStage, renderSheet, renderView } from './render'
export { toGeometry } from './geometry'
export { ID_PALETTE } from './palette'
