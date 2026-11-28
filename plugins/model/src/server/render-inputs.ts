/**
 * What a model's browser-rendered thumbnail depends on besides the file (ADR-075 §11): nothing while thumbnails use
 * the built-in studio; with `thumbnailLookdev` on, the default LookDev's document and every library file it names.
 * The kernel puts their fingerprints in the cache key and re-renders when one of them changes.
 */
import fs from 'node:fs/promises'
import type { PluginContext, RenderInput } from '@bowerbird/plugin-sdk'
import { parseLookdev, referencedFiles, resolvePath } from '../shared/lookdev/format.js'
import { legacyEnvironment, settingToId } from '../shared/lookdev/builtin.js'

export async function renderInputs(ctx: Pick<PluginContext, 'settings' | 'library'>): Promise<RenderInput[]> {
  if (ctx.settings.get('thumbnailLookdev') !== true) return []
  const setting = ctx.settings.get<string>('lookdev')
  const id = typeof setting === 'string' && setting.trim() ? settingToId(setting) : legacyEnvironment(ctx.settings.get('defaultEnvironment')) ?? 'builtin:studio'
  const out: RenderInput[] = [{ value: `thumbnailLookdev:${id}` }]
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
