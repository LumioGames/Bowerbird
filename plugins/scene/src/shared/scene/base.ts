/**
 * What a scene's `lookdev.base` names (scenes.md「画面设定」), read the same way by the server (relations, render
 * inputs) and the web (the look it composes): `builtin:<name>`; `lib:<path>`, a library file from the root; a
 * `*.lookdev.json` or any other path without a `<plugin id>:` prefix, a library file relative to the scene (`/` from
 * the root); else `<plugin id>:<name>`, a plugin's preset. Pure.
 */
import { isLookdevPath, resolvePath } from '@bowerbird/three-kit/shared/lookdev/format'

export type SceneBase =
  | { kind: 'builtin'; id: string }
  /** `path`: the library path ('' when it names none, e.g. `lib:` alone) */
  | { kind: 'library'; path: string }
  | { kind: 'plugin'; id: string }

/** A `<plugin id>:` prefix: a letter, then letters, digits, `_`, `.` or `-`. */
const PLUGIN_PREFIX = /^[A-Za-z][\w.-]*:/

export function parseSceneBase(scenePath: string, base: string): SceneBase {
  const b = base.trim()
  if (b.startsWith('builtin:')) return { kind: 'builtin', id: b }
  if (b.startsWith('lib:')) return { kind: 'library', path: resolvePath('', '/' + b.slice(4)) }
  if (isLookdevPath(b) || !PLUGIN_PREFIX.test(b)) return { kind: 'library', path: resolvePath(scenePath, b) }
  return { kind: 'plugin', id: b }
}

/** The preset id of a base: `builtin:…` and `<plugin id>:<name>` as written, a library file as `lib:<library path>`. */
export function sceneBaseLookId(scenePath: string, base: string): string {
  const s = parseSceneBase(scenePath, base)
  return s.kind === 'library' ? 'lib:' + s.path : s.id
}
