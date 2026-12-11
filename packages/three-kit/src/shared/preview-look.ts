/**
 * The one way to pick an asset's preview look (ADR-114): the folder rows of `lookdevByFolder` (deepest wins),
 * then the library's `lookdev`, then the built-in studio. Pure — the viewers, thumbnails, `bb render` and the
 * server all call it. A scene's own look comes before this and is not decided here.
 */
import { legacyEnvironment, settingToId } from './lookdev/builtin.js'

export type ThumbnailMode = 'studio' | 'preview' | 'full'
export type LookSource = 'scene' | 'folder' | 'library' | 'builtin'
export interface FolderLook { folder: string; lookdev: string }
export interface PreviewLookSettings { lookdev: string | null; lookdevByFolder: FolderLook[] }
export interface PreviewLook { id: string; source: LookSource; /** the matching folder when source is 'folder' */ folder?: string }

export class PreviewLookError extends Error {
  constructor(readonly code: 'folderTwice', readonly detail: { folder: string }) {
    super(`lookdevByFolder lists folder ${detail.folder} twice`)
    this.name = 'PreviewLookError'
  }
}

const MODES: readonly string[] = ['studio', 'preview', 'full']

/**
 * Which thumbnails to draw: `thumbnails` as written; without it the old boolean `thumbnailLookdev` (`true` reads as
 * `preview`), else `studio`. The manifest gives `thumbnails` no default on purpose: the server's settings reader fills
 * defaults in, and an absent `thumbnails` has to stay absent for the old switch to be seen.
 */
export function thumbnailsSetting(values: Record<string, unknown> | undefined): ThumbnailMode {
  const t = values?.thumbnails
  if (typeof t === 'string' && MODES.includes(t)) return t as ThumbnailMode
  return values?.thumbnailLookdev === true ? 'preview' : 'studio'
}

/**
 * The library's settings as the plugin writes them back (ADR-114 §2): the old `thumbnailLookdev` is written as
 * `thumbnails` (`true` → `preview`; `false` keeps the default) unless `thumbnails` is there already, and the older
 * `defaultEnvironment` (ADR-075) as `lookdev` (the built-in preset of the same name) unless `lookdev` is there; the
 * old keys are dropped. Everything else stays as it is. Pure.
 */
export function upgradeSettings(values: Record<string, unknown>): Record<string, unknown> {
  const { thumbnailLookdev, defaultEnvironment, ...out } = values
  if (out.thumbnails === undefined && thumbnailLookdev === true) out.thumbnails = 'preview'
  if (out.lookdev === undefined && defaultEnvironment !== undefined) {
    const id = legacyEnvironment(defaultEnvironment)
    if (id) out.lookdev = id
  }
  return out
}

/**
 * The library's default look as its settings write it: `lookdev`; without it the older `defaultEnvironment`
 * (ADR-075: studio, sunset, overcast, night name the built-in preset of the same name); null when neither names one —
 * then the built-in studio applies, as no choice of the library's. The web and the server's cache key both read it
 * here. The manifest gives `lookdev` no default on purpose, as `thumbnails`: the server's settings reader fills
 * defaults in, and an absent `lookdev` has to stay absent for the old setting to be seen.
 */
export function libraryLookSetting(values: Record<string, unknown> | undefined): string | null {
  const v = values?.lookdev
  if (typeof v === 'string' && v.trim()) return v
  return legacyEnvironment(values?.defaultEnvironment)
}

const trimSlashes = (p: string): string => p.replace(/^\/+|\/+$/g, '')

/** The `lookdevByFolder` rows, folders normalised; rows without a text folder and look are dropped. */
export function folderLooks(values: Record<string, unknown> | undefined): FolderLook[] {
  const raw = values?.lookdevByFolder
  if (!Array.isArray(raw)) return []
  const out: FolderLook[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const { folder, lookdev } = r as Record<string, unknown>
    if (typeof folder !== 'string' || typeof lookdev !== 'string' || !lookdev.trim()) continue
    out.push({ folder: trimSlashes(folder.trim()), lookdev })
  }
  return out
}

/** The look for an asset that has no scene of its own. Throws `PreviewLookError` when a folder is listed twice. */
export function previewLookFor(assetPath: string, s: PreviewLookSettings): PreviewLook {
  const seen = new Set<string>()
  const rows: FolderLook[] = []
  for (const r of s.lookdevByFolder) {
    const folder = trimSlashes(r.folder.trim())
    if (seen.has(folder)) throw new PreviewLookError('folderTwice', { folder })
    seen.add(folder)
    rows.push({ folder, lookdev: r.lookdev })
  }
  const path = trimSlashes(assetPath)
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  let best: FolderLook | null = null
  for (const r of rows) {
    const hit = r.folder === '' || dir === r.folder || dir.startsWith(r.folder + '/')
    if (hit && (!best || r.folder.length > best.folder.length)) best = r
  }
  if (best) return { id: settingToId(best.lookdev), source: 'folder', folder: best.folder }
  if (typeof s.lookdev === 'string' && s.lookdev.trim()) return { id: settingToId(s.lookdev), source: 'library' }
  return { id: 'builtin:studio', source: 'builtin' }
}
