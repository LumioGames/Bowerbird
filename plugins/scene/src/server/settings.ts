/**
 * The model plugin's library settings (`ctx.settingsOf('bowerbird.model')`, declared in this plugin's manifest
 * `reads.settings`) as a settings reader. A scene's preview look and thumbnails follow the same settings as a model's
 * (scene-plugin.md「场景插件的设置」); they are the model plugin's and the scene plugin declares none of them.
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
