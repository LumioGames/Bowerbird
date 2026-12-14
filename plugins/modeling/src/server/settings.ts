/**
 * The model plugin's library settings (`ctx.settingsOf('bowerbird.model')`, declared in this plugin's manifest
 * `reads.settings`) as a settings reader, written like the scene plugin's. A model source's thumbnail follows the same
 * preview look and thumbnail mode as the GLB next to it (ADR-114); those settings are the model plugin's.
 * Read at each call, so a change made through the API counts at once.
 */
import type { PluginContext, SettingsReader } from '@bowerbird/plugin-sdk'

/** The plugin whose settings hold the preview look (the web part reads them as `shell.settingsOf(lib, 'bowerbird.model')`). */
export const MODEL_PLUGIN = 'bowerbird.model'

export function modelSettings(ctx: Pick<PluginContext, 'settingsOf'>): SettingsReader {
  const values = (): Readonly<Record<string, unknown>> => ctx.settingsOf(MODEL_PLUGIN)
  return {
    get: <T = unknown>(key: string) => values()[key] as T | undefined,
    all: () => ({ ...values() })
  }
}
