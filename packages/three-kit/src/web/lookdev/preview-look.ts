/**
 * Which LookDev an asset previews with on the web (ADR-114, scenes.md「默认预览设定」): an asset's own look (a format
 * that has one registers how it is found, `registerOwnLook`: a scene's `scene:<path>`), else `previewLookFor` — the
 * deepest `lookdevByFolder` row, the library's `lookdev`, the built-in studio. The viewer, quick look, thumbnails, the
 * compare page and `bb render` all ask here.
 */
import type { AssetDetail } from '@bowerbird/schema'
import { folderLooks, libraryLookSetting, previewLookFor, type LookSource, type PreviewLookSettings } from '../../shared/preview-look'
import { PLUGIN_ID } from '../settings'
import type { Shell } from './catalog'

export interface AssetLook { id: string; source: LookSource; /** the matching folder when source is 'folder' */ folder?: string }

/** An asset's own look, when it has one (null: it previews with the library's look). */
export type OwnLook = (shell: Shell, asset: Pick<AssetDetail, 'path' | 'format'>, signal?: AbortSignal) => Promise<AssetLook | null>
const ownLooks = new Map<string, OwnLook>()

/** Assets of `format` may have a look of their own, found by `fn` (in this bundle: the plugin's views and renders). */
export function registerOwnLook(format: string, fn: OwnLook): void { ownLooks.set(format, fn) }

/** Whether assets of `format` may have a look of their own (drawn as it is, whatever `thumbnails` says). */
export function hasOwnLook(format: string): boolean { return ownLooks.has(format) }

/* ───────────── the library's settings ───────────── */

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
    .then(lib => ({ lookdev: libraryLookSetting(lib?.values), lookdevByFolder: folderLooks(lib?.values) }))
  cache.set(shell.library.id, { at: performance.now(), settings })
  return settings
}

/** Read the settings again next time (after they were changed here, e.g.「设为默认」). */
export function forgetLookSettings(): void { cache.clear() }

/* ───────────── the look ───────────── */

/**
 * The asset's preview look: its own look first, when its format has one (`registerOwnLook`). A folder listed twice in
 * `lookdevByFolder` throws `PreviewLookError` (the UI says `look.err.folderTwice`). `values`: the library's settings,
 * read already by the caller (a thumbnail, which must not take unreadable settings for none).
 */
export async function previewLook(shell: Shell, asset: Pick<AssetDetail, 'path' | 'format'>, signal?: AbortSignal, values?: Record<string, unknown>): Promise<AssetLook> {
  const ownLook = ownLooks.get(asset.format)
  if (ownLook) {
    const own = await ownLook(shell, asset, signal)
    if (own) return own
  }
  const settings = values ? { lookdev: libraryLookSetting(values), lookdevByFolder: folderLooks(values) } : await lookSettings(shell)
  return previewLookFor(asset.path, settings)
}
