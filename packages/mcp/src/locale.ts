import { DEFAULT_LOCALE, LOCALE_IDS, matchLocale, type Locale } from '@bowerbird/schema'

export function explicitLocale(lang: string): Locale {
  const locale = matchLocale([lang])
  if (!locale) throw new Error(`Unsupported language "${lang}". Supported languages are ${LOCALE_IDS.join(', ')}.`)
  return locale
}

/** Resolve once before building the CLI command tree or starting the stdio server. */
export function resolveLocale(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): Locale {
  let lang = env.BOWERBIRD_LANG?.trim() || undefined
  for (const [i, arg] of argv.entries()) {
    if (arg === '--') break
    if (arg === '--lang' || arg.startsWith('--lang=')) {
      lang = arg === '--lang' ? argv[i + 1] ?? '' : arg.slice(7)
      break
    }
  }
  if (lang !== undefined) return explicitLocale(lang)
  const system = env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale
  return matchLocale([system.split(/[.@]/)[0]!]) ?? DEFAULT_LOCALE
}
