/**
 * Read a scene file of any version into the one structure everything else uses (version 3, objects with components;
 * scene-plugin.md「旧版本与升级」, ADR-115). Version 1 and 2 are checked by the legacy parser first — its errors stay
 * exactly as before — and then converted (a shot's `set` becomes step keys that end in `null`, so the file means what
 * it meant: convert.ts); version 3 is parsed directly.
 */
import { checkScene } from './scene/format.js'
import type { ComponentDecl } from './v3/components.js'
import { convertDetailed, type LegacySceneJson, type Origin, type TrackOrigin } from './v3/convert.js'
import type { LegacyPlaces } from './v3/look.js'
import { parseSceneV3, type ParseResult } from './v3/parse.js'
import type { SceneDocV3 } from './v3/types.js'

export interface ReadSceneOptions {
  /** Component types beyond the built-in five (contributed through `bowerbird.scene:components`). */
  components?: ComponentDecl[]
}

export interface ReadScene {
  doc: SceneDocV3
  sourceVersion: 1 | 2 | 3
  /** Where each object of a converted file came from (for writing edits back in the file's own version). */
  origins?: Map<string, Origin>
  /** Where each track of a converted file came from: a version 2 track, or shots' `set` (one per `doc.timeline.tracks`). */
  trackOrigins?: TrackOrigin[]
  /** Not errors: components of plugins that are not enabled, conversion notes. */
  notices: string[]
  disabledComponentTypes: ParseResult['disabledComponentTypes']
}

export function sceneVersion(json: unknown): number | undefined {
  const v = json && typeof json === 'object' ? (json as Record<string, unknown>).version : undefined
  return typeof v === 'number' ? v : undefined
}

export function readScene(json: unknown, file: string, opts: ReadSceneOptions = {}): ReadScene {
  if (sceneVersion(json) === 3) {
    return { ...parseSceneV3(json, file, { components: opts.components }), sourceVersion: 3 }
  }
  checkScene(json)
  const version = sceneVersion(json) === 2 ? 2 : 1
  const { doc, origins, tracks, notes } = convertDetailed(json as LegacySceneJson, version)
  const parsed = parseSceneV3(doc, file, { components: opts.components })
  return { ...parsed, sourceVersion: version, origins, trackOrigins: tracks, notices: [...parsed.notices, ...notes.slice(1)] }
}

/**
 * How a file read from version 1 or 2 names its own places (`lookdev.base`, `lookdev.lights[i]`, `timeline.tracks[i]`,
 * `timeline.shots[i].set["p"]`): errors about its look say the fields the file has, as before (ADR-115 §7). Null for
 * version 3, whose errors name the object and the component.
 */
export function legacyPlaces(read: Pick<ReadScene, 'sourceVersion' | 'origins' | 'trackOrigins'>): LegacyPlaces | null {
  if (read.sourceVersion === 3) return null
  return { version: read.sourceVersion, origins: read.origins ?? new Map(), tracks: read.trackOrigins ?? [] }
}
