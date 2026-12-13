/**
 * The preview look (V1): the model viewer's own preview settings (ADR-114), read the way three-kit's thumbnails read
 * them — the model plugin's library settings (this plugin's manifest declares `reads.settings: bowerbird.model`), then
 * `previewLookFor`, with the source's own path: the row of `lookdevByFolder` for the folder the source is in, else
 * `lookdev`, else the built-in studio — the same order as for the GLB next to it (S2a). Without a path, the library's.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { LookSettingsError } from '@bowerbird/three-kit/web/failure'
import { PLUGIN_ID } from '@bowerbird/three-kit/web/settings'
import { folderLooks, libraryLookSetting, previewLookFor } from '@bowerbird/three-kit/shared/preview-look'

/** The built-in studio, for a stage whose settings could not be read. */
export const STUDIO = 'builtin:studio'

/** The shell as the library `libraryId` sees it (the look's library files are read through `shell.library.id`). */
export function shellFor(shell: ShellApi, libraryId: string): ShellApi {
  if (!libraryId || shell.library.id === libraryId) return shell
  const bound = Object.create(shell) as ShellApi & { library: ShellApi['library'] }
  Object.defineProperty(bound, 'library', { value: { ...shell.library, id: libraryId }, enumerable: true })
  return bound
}

/**
 * The id of the preview look for the source at `path` in library `libraryId` (no path: the library's). Settings that
 * cannot be read are a `LookSettingsError` (as for thumbnails: never taken for「none set」); a folder listed twice is
 * three-kit's `PreviewLookError`.
 */
export async function previewLookId(shell: ShellApi, libraryId: string, path = ''): Promise<string> {
  let values: Readonly<Record<string, unknown>>
  try {
    values = await shell.settingsOf(libraryId, PLUGIN_ID)
  } catch {
    try {
      values = (await shell.api.plugins.librarySettings(libraryId, PLUGIN_ID))?.values ?? {}
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e
      throw new LookSettingsError('read', (e as Error)?.message ?? String(e))
    }
  }
  return previewLookFor(path, { lookdev: libraryLookSetting(values), lookdevByFolder: folderLooks(values) }).id
}
