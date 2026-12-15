import { z } from 'zod'
import { LOCALE_IDS, type Locale } from './locale.js'
import { fitsRecord, MAX_TEXT } from './message-syntax.js'

// Keep all schema construction in one pure call so web bundles using only the message helpers can drop zod.
function localizedMessageSchema() {
  const text = z.string().max(MAX_TEXT, { abort: true })
  const translations = Object.fromEntries(LOCALE_IDS.map(id => [id, text.optional()])) as Record<Locale, z.ZodOptional<typeof text>>
  return z.strictObject({
    source: text,
    sourceLocale: z.enum(LOCALE_IDS).optional(),
    translations: z.strictObject(translations)
  }).refine(fitsRecord, 'Message too large')
}

/** The source is Chinese unless the plugin explicitly writes in a different language. */
export const LocalizedMessage = /* @__PURE__ */ localizedMessageSchema()
export type LocalizedMessage = z.infer<typeof LocalizedMessage>
