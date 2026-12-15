import { LocalizedMessage, localizeMessage } from '@bowerbird/schema'
import { pluginText } from '../plugins/text'
import { getLocale } from './i18n'

type Field = 'message' | 'error' | 'creatorName' | 'note' | 'displayName' | 'store' | 'statusError'

/**
 * Read a saved sentence at display time (ADR-136). Issue details and older clients' version records are open
 * objects, so validate the optional companion before using it. Plain notes are user text, never translation keys.
 */
export function storedMessage<K extends Field>(record: Record<K, string>, field: K, pluginId?: string | null): string
export function storedMessage(record: object | null | undefined, field: Field, pluginId?: string | null): string | undefined
export function storedMessage(record: object | null | undefined, field: Field, pluginId?: string | null): string | undefined {
  if (!record) return
  const fields = record as Record<string, unknown>
  const companion = fields[`${field}I18n`]
  const message = companion ? LocalizedMessage.safeParse(companion).data : undefined
  if (message) return localizeMessage(message, getLocale())
  const source = fields[field]
  if (typeof source !== 'string') return
  if (field === 'note') return source
  const owner = fields.pluginId ?? fields.plugin ?? pluginId
  return pluginText(typeof owner === 'string' ? owner : undefined, source)
}

export function storeName(store: { id: string; displayName: string }): string {
  return storedMessage(store, 'displayName', store.id)
}
