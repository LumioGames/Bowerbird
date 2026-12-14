/**
 * What `bb render`, `bb build`, the render worker and the inspector ask of a model source, spread into its
 * `FormatView` next to the viewer (../index.tsx): pictures and the report for agents (render.ts), the thumbnail and
 * summary picture (thumbnail.ts), the GLB (render.ts), and the tech rows, compare labels, grid badge and intro in the
 * page language.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { Locale } from '@bowerbird/schema/locale'
import type { FormatView } from '@bowerbird/plugin-sdk/web'
import { t, translate, type Key, type T } from '../i18n'
import { buildSource, renderSource, renderSourceStream } from './render'
import { renderSourceSummary, renderSourceThumbnail } from './thumbnail'

/**
 * Every tech key a model source gets: the size, parts and triangles a thumbnail's run adds, and what the server reads
 * from the text (parameters, imports, whether it has a model of its own).
 */
const TECH_KEYS = ['sizeX', 'sizeY', 'sizeZ', 'parts', 'triangles', 'params', 'imports', 'hasModel'] as const

const inLocale = (locale: string): T => (key, params) => translate(locale, key, params)

/** The compare table's labels in the page language. */
export function techLabels(tr: T = t): Record<string, string> {
  return Object.fromEntries(TECH_KEYS.map(k => [k, tr(`agent.tech.${k}` as Key)]))
}

const count = (n: number): string => n.toLocaleString('en-US')
const m4 = (n: number): string => n.toFixed(4)
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The inspector's「技术信息」: size, parts, triangles once a thumbnail has run the source; parameters and imports always. */
export function techRows(asset: AssetDetail, locale: Locale): Array<[string, string]> | null {
  const tr = inLocale(locale)
  const tech = asset.tech ?? {}
  const rows: Array<[string, string]> = []
  if (tech.hasModel === false) rows.push([tr('agent.tech.hasModel'), tr('agent.tech.noModel')])
  if (num(tech.sizeX) && num(tech.sizeY) && num(tech.sizeZ)) rows.push([tr('agent.tech.size'), tr('agent.tech.sizeValue', { w: m4(tech.sizeX), h: m4(tech.sizeY), d: m4(tech.sizeZ) })])
  if (num(tech.parts)) rows.push([tr('agent.tech.parts'), count(tech.parts)])
  if (num(tech.triangles)) rows.push([tr('agent.tech.triangles'), count(tech.triangles)])
  if (num(tech.params)) rows.push([tr('agent.tech.params'), count(tech.params)])
  if (num(tech.imports)) rows.push([tr('agent.tech.imports'), count(tech.imports)])
  return rows.length ? rows : null
}

/** The values a template's placeholders took in `text` (the template in Chinese, as the server writes it), or null. */
function matchTemplate(template: string, text: string): Record<string, string> | null {
  const names: string[] = []
  const pattern = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{(\w+)\\\}/g, (_, name: string) => { names.push(name); return '(\\d+)' })
  const m = new RegExp(`^${pattern}$`).exec(text)
  return m ? Object.fromEntries(names.map((n, i) => [n, m[i + 1]!])) : null
}

/** The server's badges (「只供引用」,「3 个参数」) in `locale`; any other badge unchanged. */
export function formatBadge(badge: string, locale: Locale): string {
  const zh = inLocale('zh-CN')
  if (badge === zh('agent.badge.refOnly')) return translate(locale, 'agent.badge.refOnly')
  const params = matchTemplate(zh('agent.badge.params', { n: '{n}' }), badge)
  if (params) return translate(locale, 'agent.badge.params', { n: params.n! })
  return badge
}

export const agentView: Omit<Partial<FormatView>, 'Viewer'> = {
  renderStream: renderSourceStream,
  render: renderSource,
  renderThumbnail: renderSourceThumbnail,
  renderSummary: renderSourceSummary,
  build: buildSource,
  get techLabels() { return techLabels() },
  techRows,
  formatBadge,
  intro: locale => translate(locale, 'agent.intro')
}
