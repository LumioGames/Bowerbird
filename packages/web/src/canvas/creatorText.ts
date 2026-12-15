import { findText } from '@bowerbird/schema'
import { DICTS, getLocale, t, type Locale } from '../lib/i18n'
import { pluginText } from '../plugins/text'

const labels = new Map<Locale, Record<string, string>>()

/** The bundled generators currently translate their names but omit most form labels from their manifests. */
export function creatorLabel(pluginId: string | null | undefined, label: string): string {
  const locale = getLocale()
  if (locale === 'zh-CN' || (pluginId !== 'bowerbird.gen-image' && pluginId !== 'bowerbird.gen-model')) return label
  let table = labels.get(locale)
  if (!table) {
    table = Object.fromEntries(Object.entries(DICTS['zh-CN'])
      .filter(([key]) => key.startsWith('canvas.creator.'))
      .map(([key, source]) => [source, t(key)]))
    labels.set(locale, table)
  }
  const candidate = /^(.+) #(\d+)$/.exec(label)
  if (candidate && Object.hasOwn(table, candidate[1]!)) {
    return t('canvas.namedCandidate', { name: table[candidate[1]!]!, n: candidate[2]! })
  }
  return findText(table, label) ?? label
}

export function creatorText(pluginId: string | null | undefined, text: string): string {
  return creatorLabel(pluginId, pluginText(pluginId, text))
}
