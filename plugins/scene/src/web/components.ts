/**
 * Other plugins' components in the browser (scene-plugin.md「组件扩展点」, closeout finding 10 and the web half of the
 * extension point):
 *
 * - **Declarations** — what the enabled plugins' manifests put in `contributes["bowerbird.scene:components"]`
 *   (`shell.contributions`), read the same way the server reads them (shared/v3/declare.ts): display name, icon,
 *   animatable fields, `requires`, and the `fields` schema when it is written inline. A schema given as a file path
 *   cannot be read here: that declaration is `loose` (its values are not checked in the browser; the server checks).
 *   The runtime reads scene files with them, and the outliner, details and timeline name and draw them.
 * - **Web module parts** — what the enabled plugins' web modules contribute to the same point
 *   (`defineWebPlugin({ contributes: { "bowerbird.scene:components": [SceneComponentView, …] } })`, read with
 *   `shell.webContributions`): for one component type, an `Inspector` the details show instead of the generated
 *   fields, and a `gizmo(fields)` whose shapes the viewer draws for every object carrying it. Built-in components
 *   need neither.
 */
import type * as React from 'react'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { SCENE_PLUGIN_ID, type ComponentDecl } from '../shared/v3/components'
import { declOfEntry } from '../shared/v3/declare'
import type { Vec3 } from '../shared/v3/types'

export const COMPONENTS_POINT = `${SCENE_PLUGIN_ID}:components`

/**
 * The component declarations the enabled plugins' manifests contribute (the scene plugin's own five are built in).
 * A bad entry is left out (`warn` says which and why); null shell: none.
 */
export function componentDeclsOf(shell: Pick<ShellApi, 'contributions'> | null, warn: (message: string) => void = () => {}): ComponentDecl[] {
  if (!shell) return []
  let list: ReturnType<ShellApi['contributions']>
  try { list = shell.contributions(COMPONENTS_POINT) } catch { return [] }
  const out: ComponentDecl[] = []
  for (const c of list) {
    if (c.plugin === SCENE_PLUGIN_ID) continue
    c.items.forEach((item, i) => {
      const d = declOfEntry(c.plugin, item, () => null)
      if (typeof d === 'string') warn(`plugin ${c.plugin}, component declaration ${i + 1}: ${d}`)
      else out.push(d)
    })
  }
  return out
}

/** What a component's `Inspector` is given (read only in this phase). */
export interface ComponentInspectorProps {
  /** `<plugin>:<type>` as the scene file writes it. */
  type: string
  /** The object's path in the scene. */
  path: string
  /** The component's values at the current moment (keyed ones included). */
  values: Readonly<Record<string, unknown>>
  /** The timeline drives this field of the component. */
  driven(field: string): boolean
  /** A key of that field's track sits at the current moment. */
  keyAt(field: string): boolean
}

/**
 * A helper shape a component's `gizmo` returns, in the object's local space and the scene's coordinates (the viewer
 * converts them). `color` is `#RRGGBB`; the selected object's shapes take the viewer's highlight colour instead.
 */
export type GizmoShape =
  | { kind: 'point'; at: Vec3; color?: string }
  | { kind: 'line'; points: Vec3[]; color?: string }
  | { kind: 'box'; size: Vec3; center?: Vec3; color?: string }
  | { kind: 'sphere'; radius: number; center?: Vec3; color?: string }
  | { kind: 'arrow'; to: Vec3; from?: Vec3; color?: string }
  | { kind: 'text'; at: Vec3; text: string; color?: string }

/** One web module's part for one component type (an item of `contributes["bowerbird.scene:components"]` in a web module). */
export interface SceneComponentView {
  /** `<plugin>:<type>`; a bare type is the contributing plugin's. */
  type: string
  /** Shown in the details instead of the fields made from the declaration. */
  Inspector?: React.ComponentType<ComponentInspectorProps>
  /** Helper shapes drawn in the picture for each object carrying the component, from its values at the moment. */
  gizmo?(fields: Readonly<Record<string, unknown>>): GizmoShape[]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The web modules' parts by component type (the first contribution for a type wins; malformed items are left out). */
export function componentViewsOf(shell: Pick<ShellApi, 'webContributions'> | null): Map<string, SceneComponentView> {
  const out = new Map<string, SceneComponentView>()
  if (!shell) return out
  let list: ReturnType<ShellApi['webContributions']>
  try { list = shell.webContributions(COMPONENTS_POINT) } catch { return out }
  for (const c of list) {
    for (const item of c.items) {
      if (!isObj(item) || typeof item.type !== 'string' || !item.type) continue
      const type = item.type.includes(':') ? item.type : `${c.plugin}:${item.type}`
      const Inspector = typeof item.Inspector === 'function' || isObj(item.Inspector) ? item.Inspector as SceneComponentView['Inspector'] : undefined
      const gizmo = typeof item.gizmo === 'function' ? item.gizmo as SceneComponentView['gizmo'] : undefined
      if ((!Inspector && !gizmo) || out.has(type)) continue
      out.set(type, { type, ...(Inspector ? { Inspector } : {}), ...(gizmo ? { gizmo } : {}) })
    }
  }
  return out
}
