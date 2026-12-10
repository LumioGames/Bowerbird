/**
 * Which LookDev an asset previews with on the web (ADR-114, scenes.md「默认预览设定」): a scene's own `lookdev`
 * (`scene:<path>`), else `previewLookFor` — the deepest `lookdevByFolder` row, the library's `lookdev`, the built-in
 * studio. The viewer, quick look, thumbnails, the compare page and `bb render` all ask here.
 */
import type { AssetDetail } from '@bowerbird/schema'
import { legacyEnvironment } from '../../shared/lookdev/builtin'
import { folderLooks, previewLookFor, type LookSource, type PreviewLookSettings } from '../../shared/preview-look'
import { FORMAT_SCENE, parseScene, SceneError } from '../../shared/scene/format'
import { PLUGIN_ID } from '../settings'
import { readLibraryText, SceneLookDocError, type Shell } from './catalog'

export interface AssetLook { id: string; source: LookSource; /** the matching folder when source is 'folder' */ folder?: string }

/* ───────────── the library's settings ───────────── */

/** The library's `lookdev` as written (or the old `defaultEnvironment`); null when it names none. */
function libraryLook(values: Record<string, unknown> | undefined): string | null {
  const v = values?.lookdev
  if (typeof v === 'string' && v.trim()) return v
  return legacyEnvironment(values?.defaultEnvironment)
}

interface Cached { at: number; settings: Promise<PreviewLookSettings> }
const cache = new Map<string, Cached>()
const FRESH_MS = 3000

/**
 * The look settings of the library, read through the API as `web/settings.ts` reads them (failing: none set), kept a
 * few seconds so a page of thumbnails asks once. Unlike `modelSettings().lookdev` an unset `lookdev` stays null: it is
 * the built-in studio, not the library's choice.
 */
function lookSettings(shell: Shell): Promise<PreviewLookSettings> {
  const hit = cache.get(shell.library.id)
  if (hit && performance.now() - hit.at < FRESH_MS) return hit.settings
  const settings = shell.api.plugins.librarySettings(shell.library.id, PLUGIN_ID).catch(() => null)
    .then(lib => ({ lookdev: libraryLook(lib?.values), lookdevByFolder: folderLooks(lib?.values) }))
  cache.set(shell.library.id, { at: performance.now(), settings })
  return settings
}

/** Read the settings again next time (after they were changed here, e.g.「设为默认」). */
export function forgetLookSettings(): void { cache.clear() }

/* ───────────── the look ───────────── */

/**
 * The asset's preview look. A scene's file is read to see whether it has a look of its own (version 2 with
 * `lookdev`); a scene file that does not check throws `SceneLookDocError`. A folder listed twice in
 * `lookdevByFolder` throws `PreviewLookError` (the UI says `look.err.folderTwice`). `values`: the library's settings,
 * read already by the caller (a thumbnail, which must not take unreadable settings for none).
 */
export async function previewLook(shell: Shell, asset: Pick<AssetDetail, 'path' | 'format'>, signal?: AbortSignal, values?: Record<string, unknown>): Promise<AssetLook> {
  if (asset.format === FORMAT_SCENE) {
    const { text } = await readLibraryText(shell, asset.path, signal)
    let own = false
    try {
      const doc = parseScene(text)
      own = doc.version === 2 && doc.lookdev !== null
    } catch (e) {
      if (e instanceof SceneError) throw new SceneLookDocError(asset.path, e)
      throw e
    }
    if (own) return { id: `scene:${asset.path}`, source: 'scene' }
  }
  const settings = values ? { lookdev: libraryLook(values), lookdevByFolder: folderLooks(values) } : await lookSettings(shell)
  return previewLookFor(asset.path, settings)
}
