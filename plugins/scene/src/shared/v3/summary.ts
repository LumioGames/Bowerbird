/** What an upgrade would do to a file, one Chinese line per change, for the confirmation list before writing (scene-plugin.md「升级动作」). */
import { convertDetailed, type ConvertOptions, type LegacySceneJson } from './convert.js'

export function describeUpgrade(legacy: LegacySceneJson, version: 1 | 2, opts: ConvertOptions = {}): string[] {
  return convertDetailed(legacy, version, opts).notes
}
