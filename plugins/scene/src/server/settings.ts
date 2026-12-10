/**
 * The model plugin's library settings — `settings.plugins["bowerbird.model"]` in `.bowerbird/library.json` — read
 * the way the kernel reads a plugin's own (a library-scope key as saved, else its manifest default). A scene's
 * preview look and thumbnails follow the same settings as a model's (scenes.md「默认预览设定」), and they are the
 * model plugin's: the scene plugin declares none.
 *
 * Stop-gap: the plugin context's `settingsOf` (card P1) replaces this; until then the file is read each time, so a
 * change made through the API counts at once.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { PluginContext, SettingsReader } from '@bowerbird/plugin-sdk'

/** The plugin whose settings hold the preview look (the web part reads them as `librarySettings(lib, this)`). */
export const MODEL_PLUGIN = 'bowerbird.model'

/** Defaults of the model plugin's library-scope settings that have one (its manifest). */
const DEFAULTS: Record<string, unknown> = { thumbnailLookdev: false }

function saved(root: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, '.bowerbird', 'library.json'), 'utf8')) as { settings?: { plugins?: Record<string, unknown> } } | null
    const v = raw?.settings?.plugins?.[MODEL_PLUGIN]
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

/** The model plugin's library settings as a settings reader (machine-scope keys are not read). */
export function readModelSettings(ctx: Pick<PluginContext, 'library'>): SettingsReader {
  const get = (key: string): unknown => {
    const v = saved(ctx.library.root)[key]
    return v !== undefined ? v : DEFAULTS[key]
  }
  return {
    get: <T = unknown>(key: string) => get(key) as T | undefined,
    all: () => {
      const out: Record<string, unknown> = {}
      for (const k of new Set([...Object.keys(DEFAULTS), ...Object.keys(saved(ctx.library.root))])) { const v = get(k); if (v !== undefined) out[k] = v }
      return out
    }
  }
}
