/**
 * Plugin manifest: the `bowerbird` field of a plugin's package.json (plugin-system.md「清单」).
 * The kernel decides what to load from the manifest only; it never scans code.
 */
import { z } from 'zod'

export const PLUGIN_API_VERSION = 1 as const
/** The kernel supports the current and the previous API major. */
export const SUPPORTED_API_VERSIONS: readonly number[] = [1]

export const FormatContribution = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  /** Lower-case with dot: `.glb`. */
  extensions: z.array(z.string().regex(/^\.[a-z0-9]+$/)),
  priority: z.number().default(0),
  /** Where thumbnails are produced. */
  thumbnail: z.enum(['server', 'browser', 'none']).default('server')
})
export type FormatContribution = z.infer<typeof FormatContribution>

export const RelationTypeContribution = z.object({
  id: z.string(),
  name: z.string(),
  inverseName: z.string(),
  tracksVersion: z.boolean().default(false)
})
export type RelationTypeContribution = z.infer<typeof RelationTypeContribution>

/** Static declarations of runtime-registered extension points; presence of a key = contributes it. */
const Declared = z.array(z.object({ id: z.string() }).loose()).optional()

/** Id of an extension point a plugin defines (`extensionPoints[].id`). */
export const EXTENSION_POINT_ID = /^[a-z0-9][a-z0-9-]*$/
/** Plugin id rule, shared by `id`, `reads.settings` and namespaced contribution keys. */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/
/** A contribution key into a plugin-defined extension point: `<plugin-id>:<point-id>`. */
export function isNamespacedContributionKey(key: string): boolean {
  const at = key.lastIndexOf(':')
  return at > 0 && PLUGIN_ID_PATTERN.test(key.slice(0, at)) && EXTENSION_POINT_ID.test(key.slice(at + 1))
}

/** An extension point this plugin defines for other plugins to contribute to (ADR-116). */
export const ExtensionPointDecl = z.object({
  id: z.string().regex(EXTENSION_POINT_ID),
  description: z.string().optional()
})
export type ExtensionPointDecl = z.infer<typeof ExtensionPointDecl>

const ContributesFixed = z.object({
  formats: z.array(FormatContribution).optional(),
  searchProviders: Declared,
  enrichers: Declared,
  sources: Declared,
  creators: Declared,
  validators: Declared,
  templates: Declared,
  actions: Declared,
  ui: z.record(z.string(), z.unknown()).optional(),
  versionStore: z.object({ id: z.string(), displayName: z.string(), ignore: z.array(z.string()).optional() }).optional(),
  relationTypes: z.array(RelationTypeContribution).optional(),
  auth: Declared,
  /** JSON Schema; each property may carry `scope: 'library' | 'machine'` (default machine). */
  settings: z.record(z.string(), z.unknown()).optional()
})

/**
 * The fixed extension points plus any `<plugin-id>:<point-id>` key (contributions to a plugin-defined point; the kernel
 * does not look inside the items). Other unknown keys are dropped, as before.
 */
const Contributes = ContributesFixed.catchall(z.unknown()).transform((c, ctx) => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(c)) {
    if (k in ContributesFixed.shape) { out[k] = v; continue }
    if (!isNamespacedContributionKey(k)) continue
    if (!Array.isArray(v) || v.some(x => !x || typeof x !== 'object' || Array.isArray(x))) {
      ctx.addIssue({ code: 'custom', message: 'must be an array of objects', path: [k] })
      continue
    }
    out[k] = v
  }
  return out as z.infer<typeof ContributesFixed> & Record<string, unknown>
})

export const PluginManifest = z.object({
  /** Globally unique plugin id, e.g. `bowerbird.model`. */
  id: z.string().regex(PLUGIN_ID_PATTERN),
  displayName: z.string(),
  description: z.string().optional(),
  apiVersion: z.number().int(),
  /** Shipped inside built-in plugins/ but disabled until enabled per library (ADR-104). */
  optionalBuiltin: z.boolean().optional(),
  experimental: z.boolean().optional(),
  defaultVersionStore: z.boolean().optional(),
  /** Server entry (ES module exporting a ServerPlugin as default). */
  server: z.string().optional(),
  /** Web entry (ES module exporting a WebPlugin as default). */
  web: z.string().optional(),
  contributes: Contributes.default({}),
  /** Extension points this plugin defines; other plugins contribute to them under `contributes["<this id>:<point id>"]`. */
  extensionPoints: z.array(ExtensionPointDecl).optional(),
  /** Declared read-only access to other plugins' library-scope settings (`ctx.settingsOf`, `shell.settingsOf`). */
  reads: z.object({ settings: z.array(z.string().regex(PLUGIN_ID_PATTERN)).optional() }).optional(),
  requires: z.object({ tools: z.array(z.string()).default([]) }).default({ tools: [] }),
  /** Rate limit for jobs calling external services (per minute). */
  rateLimit: z.number().optional(),
  /**
   * Translations of the text this plugin hands to the shell (ADR-061): language → source text → translation, for the
   * manifest's own strings (`displayName`, `description`, format names, settings titles, descriptions and
   * `enumNames`, relation type names) and for what `activate()` registers (creator and action names, their parameter
   * forms and input roles, UI slot titles, job messages). Source texts may hold `{name}` placeholders. Optional:
   * text without a translation is shown as written. See `localizeText` in `@bowerbird/schema/locale`.
   */
  l10n: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** The language the plugin's own text is written in (a `LOCALES` id); default `zh-CN`. */
  sourceLocale: z.string().optional()
})
export type PluginManifest = z.infer<typeof PluginManifest>

/** The package.json shape the kernel reads. */
export const PluginPackageJson = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string().optional(),
  bowerbird: PluginManifest
}).loose()
export type PluginPackageJson = z.infer<typeof PluginPackageJson>

export const EXTENSION_POINT_KEYS = [
  'formats', 'searchProviders', 'enrichers', 'sources', 'creators', 'validators', 'templates',
  'actions', 'ui', 'versionStore', 'relationTypes', 'auth'
] as const
export type ExtensionPointKey = (typeof EXTENSION_POINT_KEYS)[number]

/** Kernel-reserved path segments under /plugins/{id}/ (plugin routes may not use them). */
export const RESERVED_PLUGIN_PATHS = ['web', 'settings', 'update', 'enable', 'disable', 'diagnose'] as const
