import type { AssetDetail, VersionView } from '@bowerbird/schema'
import { t } from '../lib/i18n'
import { confirmWithNote } from '../overlays/dialogs'
import { confirmRestore } from './restore'

/**
 * 恢复为当前版本… with one thing more said when it matters (versioning.md「恢复」): restoring writes old content over
 * the file, and what is there now can only be brought back if the version store holds it. When it does not — the
 * current version was never saved (a record from before the plugin, a read-only store that never committed it) —
 * the confirmation says so:「当前内容没有保存在版本历史里，恢复后找不回来。」
 */
export function unsavedCurrent(versions: Pick<VersionView, 'current' | 'hasContent'>[]): boolean {
  const cur = versions.find(v => v.current) ?? versions[versions.length - 1]
  return !!cur && !cur.hasContent
}

export function restoreAsking(lib: string, asset: AssetDetail, versions: VersionView[], n: number, after?: () => void): Promise<number | null> {
  return confirmWithNote(unsavedCurrent(versions) ? t('ver.restoreUnsaved') : null, () => confirmRestore(lib, asset, versions, n, after))
}
