/**
 * What a model's, animation's or scene's browser-rendered thumbnail depends on besides the file (ADR-075 §11,
 * ADR-114): nothing while thumbnails use the built-in studio; otherwise the thumbnails mode and the preview look
 * the asset gets (its folder's, else the library's), with that LookDev's document and every library file it names.
 * The kernel puts their fingerprints in the cache key and re-renders when one of them changes.
 */
import fs from 'node:fs/promises'
import type { PluginContext, RenderInput } from '@bowerbird/plugin-sdk'
import { parseLookdev, referencedFiles, resolvePath } from '../shared/lookdev/format.js'
import { legacyEnvironment } from '../shared/lookdev/builtin.js'
import { PreviewLookError, folderLooks, previewLookFor, thumbnailsSetting, type ThumbnailMode } from '../shared/preview-look.js'

type Ctx = Pick<PluginContext, 'settings' | 'library'>

/** The settings the thumbnail look is decided from. */
export function previewSettingValues(ctx: Pick<PluginContext, 'settings'>): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const k of ['thumbnails', 'thumbnailLookdev', 'lookdev', 'lookdevByFolder']) values[k] = ctx.settings.get(k)
  return values
}

export function thumbnailMode(values: Record<string, unknown>): ThumbnailMode { return thumbnailsSetting(values) }

export async function renderInputs(ctx: Ctx, assetPath: string): Promise<RenderInput[]> {
  const values = previewSettingValues(ctx)
  const mode = thumbnailsSetting(values)
  if (mode === 'studio') return []
  const out: RenderInput[] = [{ value: `thumbnails:${mode}` }]
  const setting = values.lookdev
  const lookdev = typeof setting === 'string' && setting.trim() ? setting : legacyEnvironment(ctx.settings.get('defaultEnvironment'))
  let id: string
  try {
    id = previewLookFor(assetPath, { lookdev, lookdevByFolder: folderLooks(values) }).id
  } catch (e) {
    if (e instanceof PreviewLookError) { out.push({ value: 'look:invalid' }); return out }
    throw e
  }
  out.push({ value: `look:${id}` })
  if (!id.startsWith('lib:')) return out // built-in: the plugin version covers it; plugin presets: their plugin version
  const path = id.slice(4)
  out.push({ path })
  try {
    const a = await ctx.library.getByPath(path)
    const file = a ? await ctx.library.filePath(a.id) : null
    if (!file) return out
    const doc = parseLookdev(await fs.readFile(file, 'utf8'))
    for (const rel of referencedFiles(doc)) if (!rel.startsWith('builtin:')) out.push({ path: resolvePath(path, rel) })
  } catch { /* a broken document: its own fingerprint is in the key, fixing it re-renders */ }
  return out
}
