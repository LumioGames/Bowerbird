/**
 * UI languages (ADR-061). Chinese is the source language: design/docs/copy.md is written in it and every dictionary
 * has every key in Chinese. A string missing in a language falls back to English, then Chinese.
 *
 * Adding a language: append it here, add the shell dictionaries (packages/web/src/i18n/<id>/), and give the
 * built-in plugins its strings. Until a plugin has them, the plugin shows its English (or Chinese) text.
 */
export const LOCALES = [
  { id: 'zh-CN', name: '简体中文' },
  { id: 'en', name: 'English' },
  { id: 'ja', name: '日本語' },
  { id: 'ko', name: '한국어' }
] as const
export type Locale = (typeof LOCALES)[number]['id']
export const LOCALE_IDS: readonly Locale[] = LOCALES.map(l => l.id)
/** The language every string is written in first. */
export const SOURCE_LOCALE: Locale = 'zh-CN'
/** The language used when the browser asks for none we have. */
export const DEFAULT_LOCALE: Locale = 'en'

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && (LOCALE_IDS as readonly string[]).includes(v)
}

/**
 * The first supported language for a list of language tags (e.g. `navigator.languages`): an exact match, else the
 * same language (`ja-JP` → `ja`, `zh-TW` → `zh-CN`, `en-GB` → `en`). Null when none fits.
 */
export function matchLocale(tags: readonly string[]): Locale | null {
  for (const raw of tags) {
    const tag = raw.trim()
    if (!tag) continue
    const exact = LOCALE_IDS.find(id => id.toLowerCase() === tag.toLowerCase())
    if (exact) return exact
    const lang = tag.toLowerCase().split(/[-_]/)[0]
    const same = LOCALE_IDS.find(id => id.toLowerCase().split('-')[0] === lang)
    if (same) return same
  }
  return null
}

/** Keep the legacy Chinese default. An explicit exclusion of all available choices yields no preference. */
export function parseAcceptLanguage(header?: string | null): Locale | undefined {
  if (!header) return SOURCE_LOCALE
  const explicit = new Set<Locale>()
  let unsupported = false
  let best: Locale | undefined
  let weight = 0, wildcard: number | undefined
  for (const item of header.split(',')) {
    const match = /^(\*|[a-z]{1,8}(?:[-_][a-z0-9]{1,8})*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?|\.\d{1,3}))?$/i.exec(item.trim())
    if (!match) continue
    const q = Number(match[2] ?? 1)
    if (match[1] === '*') { wildcard = Math.max(wildcard ?? 0, q); continue }
    const locale = matchLocale([match[1]!])
    if (!locale) { unsupported = true; continue }
    explicit.add(locale)
    if (q > weight) { best = locale; weight = q }
  }
  // A wildcard never re-enables an explicitly excluded language. Keep header order on equal explicit weights.
  if (wildcard !== undefined && wildcard > weight) {
    const other = LOCALE_IDS.find(id => !explicit.has(id))
    if (other) return other
  }
  if (best || wildcard === 0) return best
  if (unsupported && !explicit.has(DEFAULT_LOCALE)) return DEFAULT_LOCALE
  return LOCALE_IDS.find(id => !explicit.has(id))
}

/** Where to look a string up, in order: the language itself, then English, then Chinese. */
export function localeChain(locale: string): Locale[] {
  const first = isLocale(locale) ? locale : (matchLocale([locale]) ?? DEFAULT_LOCALE)
  return [...new Set<Locale>([first, 'en', SOURCE_LOCALE])]
}

const placeholder = /\{(\w+)(?:\|([^{}|]+)\|([^{}|]+))?\}/g

/** Fill ordinary placeholders and choose singular or plural forms. Leave missing parameters intact. */
export function fillPlaceholders(s: string, params?: Record<string, string | number>): string {
  if (!params) return s
  return s.replace(placeholder, (match, key: string, one: string | undefined, many: string) => {
    if (!(key in params)) return match
    const value = String(params[key])
    // Manifest patterns capture counts as strings, as do formatted UI counts.
    if (one === undefined) return value
    return value === '1' ? one : many
  })
}

/** Parameter names used by either placeholder form (dictionary checks). */
export function placeholdersOf(s: string): string[] {
  return [...new Set([...s.matchAll(placeholder)].map(m => m[1]!))].sort()
}

/**
 * Translations of the text a plugin hands to the shell (manifest strings, creator and action names, their parameter
 * forms, job messages): language → source text → translation, e.g. `{ en: { '音频': 'Audio' }, ja: { '音频': 'オーディオ' } }`.
 * A source text may hold `{name}` placeholders; it then matches any text of that shape and the translation gets the
 * matched parts (`'生成中 {pct}%': 'Generating {pct}%'` turns「生成中 35%」into "Generating 35%").
 */
export type TextTable = Readonly<Record<string, Readonly<Record<string, string>>>>

interface TextPattern { re: RegExp; names: string[]; to: string }
const patternCache = new WeakMap<object, TextPattern[]>()

function patternsOf(entries: Readonly<Record<string, string>>): TextPattern[] {
  let list = patternCache.get(entries)
  if (!list) {
    list = []
    for (const [from, to] of Object.entries(entries)) {
      if (!/\{\w+\}/.test(from)) continue
      const names: string[] = []
      const src = from.split(/(\{\w+\})/).map(part => {
        const m = /^\{(\w+)\}$/.exec(part)
        if (m) { names.push(m[1]!); return '([\\s\\S]+?)' }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      }).join('')
      list.push({ re: new RegExp(`^${src}$`), names, to })
    }
    patternCache.set(entries, list)
  }
  return list
}

/** The translation of `text` in one language's entries (exact, else the first matching placeholder pattern). */
export function findText(entries: Readonly<Record<string, string>> | undefined, text: string): string | undefined {
  if (!entries || typeof entries !== 'object') return undefined
  if (Object.hasOwn(entries, text) && typeof entries[text] === 'string') return entries[text]
  for (const p of patternsOf(entries)) {
    const m = p.re.exec(text)
    if (m) return fillPlaceholders(p.to, Object.fromEntries(p.names.map((n, i) => [n, m[i + 1]!])))
  }
  return undefined
}

/**
 * Plugin-provided text in a language: looked up in the language, then English, then Chinese, like every other
 * string — where the language the plugin wrote its text in (`sourceLocale`, Chinese unless the plugin says
 * otherwise) is the text itself. Text without a translation is shown as it is.
 */
export function localizeText(text: string, locale: string, table: TextTable | null | undefined, sourceLocale: string = SOURCE_LOCALE): string {
  if (!text || !table) return text
  for (const l of localeChain(locale)) {
    if (l === sourceLocale) return text
    const hit = findText(table[l], text)
    if (hit !== undefined) return hit
  }
  return text
}
