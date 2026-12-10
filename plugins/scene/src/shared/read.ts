/**
 * Read a scene file of any version into the one structure everything else uses (version 3, objects with components;
 * scene-plugin.md「旧版本与升级」, ADR-115). Version 1 and 2 are checked by the legacy parser first — its errors stay
 * exactly as before — and then converted; version 3 is parsed directly.
 */
import { checkScene } from './scene/format.js'
import type { ComponentDecl } from './v3/components.js'
import { convertDetailed, type ConvertOptions, type LegacySceneJson, type Origin } from './v3/convert.js'
import { parseSceneV3 } from './v3/parse.js'
import type { SceneDocV3 } from './v3/types.js'

export interface ReadSceneOptions {
  /** Component types beyond the built-in five (contributed through `bowerbird.scene:components`). */
  components?: ComponentDecl[]
  /** The value a LookDev path has in the base file; needed to convert a shot `set` that cannot move onto its camera. */
  baseValue?: ConvertOptions['baseValue']
}

export interface ReadScene {
  doc: SceneDocV3
  sourceVersion: 1 | 2 | 3
  /** Where each object of a converted file came from (for writing edits back in the file's own version). */
  origins?: Map<string, Origin>
  /** Not errors: components of plugins that are not enabled, conversion notes. */
  notices: string[]
  /** LookDev paths of shot `set`s that could not be converted (no `baseValue`); the moment's look leaves them out. */
  unresolved: string[]
}

export function sceneVersion(json: unknown): number | undefined {
  const v = json && typeof json === 'object' ? (json as Record<string, unknown>).version : undefined
  return typeof v === 'number' ? v : undefined
}

export function readScene(json: unknown, file: string, opts: ReadSceneOptions = {}): ReadScene {
  if (sceneVersion(json) === 3) {
    const { doc, notices } = parseSceneV3(json, file, { components: opts.components })
    return { doc, sourceVersion: 3, notices, unresolved: [] }
  }
  checkScene(json)
  const version = sceneVersion(json) === 2 ? 2 : 1
  const { doc, origins, notes, unresolved } = convertDetailed(json as LegacySceneJson, version, { baseValue: opts.baseValue })
  const parsed = parseSceneV3(doc, file, { components: opts.components })
  return { doc: parsed.doc, sourceVersion: version, origins, notices: [...parsed.notices, ...notes.slice(1)], unresolved }
}
