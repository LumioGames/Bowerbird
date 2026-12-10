/**
 * A scene's own look (ADR-113, scenes.md「画面设定」): the preset `scene:<scene path>` — its base with the scene's
 * changes on top, reading files as the base does — registered with the kit's catalog (`registerLookResolver`) and
 * preview looks (`registerOwnLook`), so the viewer, thumbnails, compare views and renders of this plugin read it.
 */
import { referencedFiles, resolvePath } from '@bowerbird/three-kit/shared/lookdev/format'
import {
  assetAt, check, LookdevFileError, readLibraryText, registerLookResolver, resolveLookdev, type Resolved, type Shell
} from '@bowerbird/three-kit/web/lookdev/catalog'
import { registerOwnLook } from '@bowerbird/three-kit/web/lookdev/preview-look'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { composeLookdev, SceneLookError } from '../../shared/scene/compose'
import { sceneBaseLookId } from '../../shared/scene/base'
import { FORMAT_SCENE, parseScene, SceneError, type SceneDoc, type SceneLookdev, type SetValue } from '../../shared/scene/format'
import { t, type Key, type T } from '../i18n'

/**
 * A scene whose look cannot be used: the scene file and its error — the scene does not check (`SceneError`) or its
 * look does not compose on the base (`SceneLookError`, a missing or unreadable base is `noBase`). The message is
 * the sentence (`scene.err.doc`: file, field, reason), so code that shows `message` says it right.
 */
export class SceneLookDocError extends Error {
  readonly retryable = false
  constructor(readonly source: string, readonly problem: SceneLookError | SceneError, tr: T = t) {
    super(sceneLookSentence(source, problem, tr))
    this.name = 'SceneLookDocError'
  }
}

export function sceneLookSentence(file: string, e: SceneLookError | SceneError, tr: T): string {
  const d: Record<string, string> = Object.fromEntries(Object.entries(e.detail).map(([k, v]) => [k, String(v)]))
  // I2 calls the base's light type `base`; the sentence says {type}
  if (e instanceof SceneLookError && e.code === 'lightType') d.type ??= d.base ?? ''
  const reason = e instanceof SceneLookError ? tr(`scene.err.look.${e.code}` as Key, d) : tr(`scene.err.${e.code}` as Key, d)
  return tr('scene.err.doc', { file, field: e.field || tr('ld.err.root'), reason })
}

/**
 * The preset id of a scene's `lookdev.base`: `builtin:…` and `<plugin id>:<name>` as written, a library path
 * (relative to the scene, or `/`-rooted; `lib:<path>` is from the root too) as `lib:<library path>` — the server
 * reads it the same way (`parseSceneBase`).
 */
export function sceneBaseId(scenePath: string, base: string): string { return sceneBaseLookId(scenePath, base) }

const isAbort = (e: unknown, signal?: AbortSignal) => !!signal?.aborted || (e as Error | null)?.name === 'AbortError'

/**
 * The base a scene's look starts from, read afresh. A base file that is not there is `noBase` on `lookdev.base`;
 * one that is there but cannot be used (not a LookDev, a file it needs, a scene named as a base) is `badBase`, with
 * the reason in the page's words — the server says the same sentence.
 */
export async function resolveSceneBase(shell: Shell, scenePath: string, look: SceneLookdev, signal?: AbortSignal, tr: T = t): Promise<Resolved> {
  const id = sceneBaseId(scenePath, look.base)
  const base = id.startsWith('lib:') ? id.slice(4) : id
  const problem = (code: 'noBase' | 'badBase', reason: string) => new SceneLookDocError(scenePath, new SceneLookError('lookdev.base', code, { base, reason }), tr)
  // a scene's look is no base (a scene naming itself would never end)
  if (id.startsWith('scene:')) throw problem('badBase', tr('scene.err.look.sceneBase'))
  try {
    return await resolveLookdev(shell, id, signal, tr)
  } catch (e) {
    if (isAbort(e, signal)) throw e
    if (e instanceof LookdevFileError && e.reason === 'missing' && e.file === base) throw problem('noBase', '')
    throw problem('badBase', describeLookdevError(e, tr))
  }
}

export interface SceneValues {
  /** A moment's overrides (`SceneState.set`), on top of the scene's own `lookdev.set`. */
  extraSet?: Record<string, SetValue>
  /** The place in the scene file an `extraSet` path comes from, for errors. */
  fieldOf?(path: string): string
}

/**
 * The scene's look on a base read by `resolveSceneBase`: the scene's `lights` and `set` (and a moment's values) on
 * top, as the preset `scene:<scene path>`. Reads files as the base does and shares its `watched` and `epoch`.
 */
export function composeSceneLook(scenePath: string, base: Resolved, doc: SceneDoc, values: SceneValues = {}, tr: T = t): Resolved {
  if (!doc.lookdev) throw new Error(`${scenePath} has no lookdev of its own`)
  let raw: Record<string, unknown>
  try {
    raw = composeLookdev(base.raw, doc.lookdev, {
      sceneCoordinates: doc.coordinates, baseName: base.path ?? base.id, scenePath, extraSet: values.extraSet, fieldOf: values.fieldOf
    })
  } catch (e) {
    if (e instanceof SceneLookError || e instanceof SceneError) throw new SceneLookDocError(scenePath, e, tr)
    throw e
  }
  const { plugin: _plugin, ...rest } = base
  return { ...rest, id: `scene:${scenePath}`, origin: 'scene', path: scenePath, raw, doc: check(raw, scenePath) }
}

/** The library path a file named in the base's document is read from, or null (a plugin's own file). */
function baseFilePath(base: Resolved, rel: string): string | null {
  if (rel.startsWith('builtin:')) return null
  if (base.origin === 'library' && base.path) return resolvePath(base.path, rel)
  if (base.origin === 'builtin' || rel.startsWith('/')) return resolvePath('', rel)
  return null
}

/** `scene:<path>`: the scene file, its base by `lookdev.base`, and the composed document. */
export async function resolveSceneLook(shell: Shell, scenePath: string, signal?: AbortSignal, tr: T = t): Promise<Resolved> {
  const file = await readLibraryText(shell, scenePath, signal)
  let doc: SceneDoc
  try { doc = parseScene(file.text) } catch (e) { if (e instanceof SceneError) throw new SceneLookDocError(scenePath, e, tr); throw e }
  if (doc.version !== 2 || !doc.lookdev) throw new Error(`${scenePath} has no lookdev of its own: its look is the preview look (previewLook)`)
  const base = await resolveSceneBase(shell, scenePath, doc.lookdev, signal, tr)
  const r = composeSceneLook(scenePath, base, doc, {}, tr)
  // `watched` is the base's (read afresh above, so this scene's alone): the scene, the base, and every library file
  // the composed document names; files read later through the base's readers land in it too
  r.watched.add(file.id)
  const found = await Promise.all(referencedFiles(r.doc).map(rel => baseFilePath(base, rel)).filter((p): p is string => !!p).map(p => assetAt(shell, p, signal)))
  for (const f of found) if (f) r.watched.add(f.id)
  return r
}

// `scene:<path>` presets resolve here. The kit hands over its own translator; it knows this plugin's words too
// (`extendMessages` in ../i18n), so it is used as this plugin's.
registerLookResolver('scene:', (shell, rest, signal, tr) => resolveSceneLook(shell, rest, signal, tr as T), { readsLibraryPaths: true })

/**
 * A scene's own look, when it has one (version 2 with `lookdev`): its file is read to see. A scene file that does not
 * check throws `SceneLookDocError`.
 */
registerOwnLook(FORMAT_SCENE, async (shell, asset, signal) => {
  const { text } = await readLibraryText(shell, asset.path, signal)
  let own = false
  try {
    const doc = parseScene(text)
    own = doc.version === 2 && doc.lookdev !== null
  } catch (e) {
    if (e instanceof SceneError) throw new SceneLookDocError(asset.path, e)
    throw e
  }
  return own ? { id: `scene:${asset.path}`, source: 'scene' } : null
})
