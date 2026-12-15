/** Messages outside the shell (ADR-136). Templates stay in process. Only completed sentences cross the wire. */
import { z } from 'zod'
import { fillPlaceholders, localeChain, LOCALE_IDS, placeholdersOf, SOURCE_LOCALE, type Locale } from './locale.js'

const PREFIX = '@bb-msg:1:'
// Bound both individual strings and escaped JSON (UTF-16 code units). Legacy text is never truncated.
const MAX_RECORD = 65_536
const text = z.string().max(16_384, { abort: true })
const translations = Object.fromEntries(LOCALE_IDS.map(id => [id, text.optional()])) as Record<Locale, z.ZodOptional<typeof text>>

/** The source is Chinese unless the plugin explicitly writes in a different language. */
export const LocalizedMessage = z.strictObject({
  source: text,
  sourceLocale: z.enum(LOCALE_IDS).optional(),
  translations: z.strictObject(translations)
}).refine(m => PREFIX.length + JSON.stringify(m).length <= MAX_RECORD, 'Message too large')
export type LocalizedMessage = z.infer<typeof LocalizedMessage>

/** Plain text (including dry-run JSON) is opaque. Decode storage columns explicitly before displaying them. */
export function localizeMessage(value: string | LocalizedMessage, locale: string = SOURCE_LOCALE): string {
  if (typeof value === 'string') return value
  for (const id of localeChain(locale)) {
    if (id === (value.sourceLocale ?? SOURCE_LOCALE)) return value.source
    const translated = value.translations[id]
    if (typeof translated === 'string') return translated
  }
  return value.source
}

/** Chinese template → English template, with the same numbered placeholders in either order. */
export type MessageDictionary = Readonly<Record<string, string>>
export type MessageArg = string | number | bigint | boolean | null | undefined | MessageTemplate | LocalizedMessage | Error
export interface MessageTemplate {
  readonly template: string
  readonly args: readonly MessageArg[]
  /** Only the matching entry travels with an error, even across separately bundled packages. */
  readonly en?: string
}

/** Unbound source tag. Packages with translations export their own `const msg = createMessageTag(en)`. */
export function msg(parts: TemplateStringsArray, ...args: MessageArg[]): MessageTemplate {
  const template = parts.reduce((s, part, i) => s + `{${i - 1}}` + part)
  return { template, args }
}

/** Bind once per dictionary, without process-wide registration or a global current language. */
export function createMessageTag(english: MessageDictionary): typeof msg {
  for (const [key, translation] of Object.entries(english)) {
    if (placeholdersOf(key).join(',') !== placeholdersOf(translation).join(',')) {
      throw new TypeError(`Mismatched message placeholders: ${key}`)
    }
  }
  return (parts, ...args) => {
    const value = msg(parts, ...args)
    return Object.hasOwn(english, value.template) ? { ...value, en: english[value.template] } : value
  }
}

/** Foreign errors can have unrelated properties with the same names. Reject malformed and cyclic templates. */
function isTemplate(value: unknown, parents = new Set<object>()): value is MessageTemplate {
  if (!value || typeof value !== 'object' || parents.has(value)) return false
  const t = value as Partial<MessageTemplate>
  if (typeof t.template !== 'string' || !Array.isArray(t.args) || (t.en !== undefined && typeof t.en !== 'string')) return false
  parents.add(value)
  const valid = t.args.every((arg: unknown) => {
    if (arg === null || typeof arg !== 'object') return true
    if ('message' in arg && typeof arg.message === 'string') {
      return !('messageTemplate' in arg) || arg.messageTemplate === undefined || isTemplate(arg.messageTemplate, parents)
    }
    // The size limits apply to the completed record only. Even an oversized list must retain its source text.
    if ('source' in arg) return typeof arg.source === 'string' && 'translations' in arg &&
      arg.translations !== null && typeof arg.translations === 'object'
    return isTemplate(arg, parents)
  })
  parents.delete(value)
  return valid
}

/** Structural error contract for CoreError, HttpError and plugin errors from other bundles. */
export function messageOf(error: unknown): string | MessageTemplate | LocalizedMessage {
  if (error && typeof error === 'object') {
    if ('messageTemplate' in error && isTemplate(error.messageTemplate)) return error.messageTemplate
    if ('errorI18n' in error) {
      const parsed = LocalizedMessage.safeParse(error.errorI18n)
      if (parsed.success) return parsed.data
    }
    if ('message' in error && typeof error.message === 'string') return error.message
  }
  return String(error)
}

/** Substitute once, after choosing the language. User-supplied text is never looked up or interpolated again. */
export function formatMessage(value: MessageArg, locale: string = SOURCE_LOCALE): string {
  if (value == null || typeof value !== 'object') return String(value)
  if ('message' in value) return formatMessage(messageOf(value), locale)
  if ('source' in value) return localizeMessage(value, locale)
  const english = localeChain(locale)[0] !== SOURCE_LOCALE && value.en !== undefined
  const params: Record<string, string> = Object.create(null)
  value.args.forEach((arg, i) => { params[i] = formatMessage(arg, english ? locale : SOURCE_LOCALE) })
  return fillPlaceholders(english ? value.en! : value.template, params)
}

/** Store only translations that differ from their fallback. */
function collect(render: (locale: Locale) => string): LocalizedMessage {
  const source = render(SOURCE_LOCALE)
  const en = render('en')
  const translations: LocalizedMessage['translations'] = {}
  if (en !== source) translations.en = en
  for (const id of LOCALE_IDS) {
    if (id === SOURCE_LOCALE || id === 'en') continue
    const translated = render(id)
    if (translated !== en) translations[id] = translated
  }
  return { source, translations }
}

/** Resolve all arguments while the producer's translations are available. */
export function materializeMessage(value: MessageArg): LocalizedMessage {
  if (value && typeof value === 'object' && !('message' in value) && 'source' in value) return value
  return collect(locale => formatMessage(value, locale))
}

/** A list or multi-line action result, with a separator that can itself be translated. */
export function joinMessages(values: readonly MessageArg[], separator: MessageArg = '\n'): LocalizedMessage {
  return collect(locale => values.map(value => formatMessage(value, locale)).join(formatMessage(separator, locale)))
}

/** TEXT column format. The strict schema writes fields in declaration order and translations in LOCALE_IDS order. */
export function encodeMessage(value: string | MessageTemplate | LocalizedMessage): string {
  if (typeof value === 'string') return value
  const message = isTemplate(value) ? materializeMessage(value) : value
  const parsed = LocalizedMessage.safeParse(message)
  if (parsed.success) return PREFIX + JSON.stringify(parsed.data)
  return typeof message?.source === 'string' ? message.source : ''
}

/** Only v1 with a valid, bounded payload is a message. Preserve unknown versions and corrupt input verbatim. */
export function decodeMessage(stored: string): string | LocalizedMessage {
  if (!stored.startsWith(PREFIX) || stored.length > MAX_RECORD) return stored
  try {
    const parsed = LocalizedMessage.safeParse(JSON.parse(stored.slice(PREFIX.length)))
    return parsed.success ? parsed.data : stored
  } catch { return stored }
}

/** Stable comparison for pipeline failures across legacy rows and changes to translations. */
export function messageSource(value: string | LocalizedMessage): string {
  const message = typeof value === 'string' ? decodeMessage(value) : value
  if (typeof message === 'string') return message
  if (!message.sourceLocale || message.sourceLocale === SOURCE_LOCALE) return message.source
  return message.translations[SOURCE_LOCALE] ?? message.source
}
