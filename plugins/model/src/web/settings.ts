/**
 * The plugin's settings (manifest): `lookdev` — the library's default LookDev preset (ADR-075 §9) — and
 * `lookdevByFolder` and `thumbnails` (with the library), `maxPixelRatio` (this machine). A library that still has the old
 * `defaultEnvironment` (工作室 / 日落 / 阴天 / 夜晚) opens on the built-in preset of the same name.
 * Read once through the API; until then (or when it fails) the defaults apply.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { legacyEnvironment, settingToId } from '../shared/lookdev/builtin'
import { folderLooks, thumbnailsSetting, type FolderLook, type ThumbnailMode } from '../shared/preview-look'

export const PLUGIN_ID = 'bowerbird.model'

export interface ModelSettings {
  /** Preset id: `builtin:…`, `lib:<path>` or `<plugin id>:<name>`. */
  lookdev: string
  /** Folder rows: the deepest one holding the asset wins over `lookdev` (ADR-114). */
  lookdevByFolder: FolderLook[]
  /** Which thumbnails to draw: the built-in studio, the preview look without a background, or as the viewer. */
  thumbnails: ThumbnailMode
  maxPixelRatio: number
  /** @deprecated K3 removes */
  thumbnailLookdev: boolean
}
export const DEFAULT_SETTINGS: ModelSettings = { lookdev: 'builtin:studio', lookdevByFolder: [], thumbnails: 'studio', maxPixelRatio: 2, thumbnailLookdev: false }

/** The preset a library's saved values name. */
export function lookdevSetting(values: Record<string, unknown> | undefined): string {
  const v = values?.lookdev
  if (typeof v === 'string' && v.trim()) return settingToId(v)
  return legacyEnvironment(values?.defaultEnvironment) ?? DEFAULT_SETTINGS.lookdev
}

let current: ModelSettings = { ...DEFAULT_SETTINGS }
let pending: Promise<ModelSettings> | null = null
let pendingLib: string | null = null

export function modelSettings(): ModelSettings { return current }

export function loadSettings(shell: Pick<ShellApi, 'api' | 'library'>): Promise<ModelSettings> {
  if (pending && pendingLib === shell.library.id) return pending
  pendingLib = shell.library.id
  pending = (async () => {
    const [lib, machine] = await Promise.all([
      shell.api.plugins.librarySettings(shell.library.id, PLUGIN_ID).catch(() => null),
      shell.api.plugins.machineSettings(PLUGIN_ID).catch(() => null)
    ])
    const pr = machine?.values?.maxPixelRatio
    const thumbnails = thumbnailsSetting(lib?.values)
    current = {
      lookdev: lookdevSetting(lib?.values),
      lookdevByFolder: folderLooks(lib?.values),
      thumbnails,
      maxPixelRatio: typeof pr === 'number' && pr > 0 ? pr : DEFAULT_SETTINGS.maxPixelRatio,
      thumbnailLookdev: thumbnails !== 'studio'
    }
    return current
  })()
  return pending
}
