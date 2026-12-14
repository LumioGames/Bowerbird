/**
 * The check `sheet-consistency` (modeling-plugin.md「设计稿」, ADR-124) on every picture with a turnaround grid: do its
 * views agree with each other — the same height in front, side and back; the same width in front, back and top; the
 * side's width the top's height — and, for an ID map with a parts list, is the list right, is every listed colour on
 * the picture with few pixels off the list, and does each view's figure line up with the turnaround the map was made
 * from. Results only inform (ADR-020): a disagreement is a warning with the measured numbers; `values` holds each
 * cell's number. The tolerance is a library setting, in per cent of the figure's height.
 */
import type { AssetFile, AssetInfo, CheckResult, PluginContext, Validator } from '@bowerbird/plugin-sdk'
import { readPartsList, type PartEntry } from '../../shared/parts.js'
import { measureSheet, type SheetMeasure } from '../../shared/sheet-measure.js'
import { SHEET_VIEWS, type Rect, type SheetViewKey } from '../../shared/views.js'
import { decodePicture, gridOf, readPicture, VIEW_NAME } from './read.js'

export const SHEET_CHECK = 'sheet-consistency'
/** The setting (library scope) and its default. */
export const TOLERANCE_SETTING = 'sheetTolerancePercent'
export const DEFAULT_TOLERANCE_PERCENT = 2
/** At most this share of a view's figure may be in colours the parts list does not have. */
export const UNLISTED_LIMIT = 0.01
/** The role of the source relation from an ID map to the turnaround it was made from. */
export const TURNAROUND_ROLE = 'turnaround'

/** A number for a sentence: at most one decimal, no trailing zero. */
const num = (n: number): string => String(Math.round(n * 10) / 10)
const pct = (share: number): string => `${(share * 100).toFixed(1)}%`

function tolerancePercent(settings: PluginContext['settings']): number {
  const v = settings.get<unknown>(TOLERANCE_SETTING)
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_TOLERANCE_PERCENT
}

/** The figure height the tolerance is a share of: the tallest of front, side and back (else of any view). */
function referenceHeight(m: SheetMeasure): number {
  const of = (keys: readonly SheetViewKey[]) => Math.max(0, ...keys.map(k => m.views[k]?.figure?.h ?? 0))
  return of(['front', 'side', 'back']) || of(SHEET_VIEWS)
}

interface Tolerance { px: number; percent: number }
const tolText = (t: Tolerance) => `容差 ${num(t.px)} 像素（图形高的 ${num(t.percent)}%）`

/** One number per cell, compared: the largest difference against the tolerance. Null with fewer than two cells. */
function spreadRule(rule: string, subject: string, entries: Array<{ view: SheetViewKey; label: string; value: number }>, tol: Tolerance): CheckResult | null {
  if (entries.length < 2) return null
  const values = entries.map(e => e.value)
  const spread = Math.max(...values) - Math.min(...values)
  const ok = spread <= tol.px
  const list = entries.map(e => `${e.label} ${e.value} 像素`).join('、')
  return {
    rule,
    verdict: ok ? 'pass' : 'warn',
    message: ok
      ? `${subject}一致：${list}，相差 ${spread} 像素，不超过${tolText(tol)}`
      : `${subject}相差 ${spread} 像素，超过${tolText(tol)}：${list}`,
    values: { views: Object.fromEntries(entries.map(e => [e.view, e.value])), spread, tolerance: Math.round(tol.px * 100) / 100, percent: tol.percent }
  }
}

function sizeRules(m: SheetMeasure, tol: Tolerance): CheckResult[] {
  const fig = (k: SheetViewKey) => m.views[k]?.figure ?? null
  const pick = (keys: SheetViewKey[], dim: 'w' | 'h') =>
    keys.flatMap(view => { const f = fig(view); return f ? [{ view, label: VIEW_NAME[view], value: f[dim] }] : [] })
  const names = (e: Array<{ view: SheetViewKey }>) => e.map(x => VIEW_NAME[x.view]).join('、')
  const heights = pick(['front', 'side', 'back'], 'h')
  const widths = pick(['front', 'back', 'top'], 'w')
  const side = fig('side'), top = fig('top')
  const depths = [
    ...(side ? [{ view: 'side' as const, label: '侧面的宽', value: side.w }] : []),
    ...(top ? [{ view: 'top' as const, label: '顶面的高', value: top.h }] : [])
  ]
  return [
    spreadRule('sheet-height', `${names(heights)}里图形的高`, heights, tol),
    spreadRule('sheet-width', `${names(widths)}里图形的宽`, widths, tol),
    spreadRule('sheet-depth', '侧面图形的宽和顶面图形的高', depths, tol)
  ].filter((r): r is CheckResult => r !== null)
}

function partsListRule(parts: PartEntry[], problems: string[]): CheckResult {
  return problems.length
    ? { rule: 'sheet-parts-list', verdict: 'warn', message: `部件清单有 ${problems.length} 处问题：${problems.join('；')}`, values: { parts: parts.length, problems } }
    : { rule: 'sheet-parts-list', verdict: 'pass', message: `部件清单 ${parts.length} 项都合格`, values: { parts: parts.length, problems } }
}

function colorsRule(m: SheetMeasure, parts: PartEntry[]): CheckResult {
  const seen = new Set<string>()
  const views: Record<string, { unlisted: number; figurePixels: number; share: number; parts: string[] }> = {}
  const over: string[] = []
  let worst: { view: SheetViewKey; share: number } | null = null
  for (const k of SHEET_VIEWS) {
    const v = m.views[k]
    if (!v) continue
    for (const n of Object.keys(v.parts)) seen.add(n)
    const share = v.figurePixels ? v.unlisted / v.figurePixels : 0
    views[k] = { unlisted: v.unlisted, figurePixels: v.figurePixels, share: Math.round(share * 10000) / 10000, parts: Object.keys(v.parts) }
    if (share > UNLISTED_LIMIT) over.push(`${VIEW_NAME[k]} ${pct(share)}（${v.unlisted} / ${v.figurePixels} 像素）`)
    if (!worst || share > worst.share) worst = { view: k, share }
  }
  const missing = parts.filter(p => !seen.has(p.name))
  const values = { views, missing: missing.map(p => p.name), limit: UNLISTED_LIMIT }
  const problems = [
    ...(missing.length ? [`清单里有 ${missing.length} 种颜色在哪一格都找不到：${missing.map(p => `${p.name} ${p.color}`).join('、')}`] : []),
    ...(over.length ? [`清单外的颜色超过图形的 ${pct(UNLISTED_LIMIT)}：${over.join('、')}`] : [])
  ]
  if (problems.length) return { rule: 'sheet-id-colors', verdict: 'warn', message: problems.join('；'), values }
  const most = worst && worst.share > 0 ? `，清单外的颜色最多占${VIEW_NAME[worst.view]}图形的 ${pct(worst.share)}` : '，没有清单外的颜色'
  return { rule: 'sheet-id-colors', verdict: 'pass', message: `清单里 ${parts.length} 种颜色都在图上${most}`, values }
}

/** The four edges of `b` (in its own picture) against `a`, after scaling `b` to `a`'s picture: the largest gap. */
function offsetOf(a: Rect, b: Rect, sx: number, sy: number): { scaled: Rect; offset: number } {
  const scaled = { x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }
  const offset = Math.max(
    Math.abs(a.x - scaled.x), Math.abs(a.y - scaled.y),
    Math.abs(a.x + a.w - (scaled.x + scaled.w)), Math.abs(a.y + a.h - (scaled.y + scaled.h))
  )
  return { scaled: { x: Math.round(scaled.x * 10) / 10, y: Math.round(scaled.y * 10) / 10, w: Math.round(scaled.w * 10) / 10, h: Math.round(scaled.h * 10) / 10 }, offset: Math.round(offset * 10) / 10 }
}

async function outlineRule(ctx: Pick<PluginContext, 'library'>, asset: AssetFile, mine: SheetMeasure, size: { width: number; height: number }, tol: Tolerance): Promise<CheckResult | null> {
  const rel = asset.relations.find(r => r.type === 'source' && r.role === TURNAROUND_ROLE)
  if (!rel) return null
  const sheet = await ctx.library.get(rel.to)
  if (!sheet?.views) return null
  const picture = await readPicture(ctx.library, sheet.id)
  if (!picture) return null
  const theirs = measureSheet(picture, gridOf(sheet.views), [])
  const sx = size.width / picture.width, sy = size.height / picture.height
  const views: Record<string, { idMap: Rect | null; turnaround: Rect | null; offset: number | null }> = {}
  const off: string[] = []
  let largest = 0
  for (const k of SHEET_VIEWS) {
    const a = mine.views[k], b = theirs.views[k]
    if (!a || !b) continue
    if (!a.figure && !b.figure) continue
    if (!a.figure || !b.figure) {
      views[k] = { idMap: a.figure, turnaround: b.figure, offset: null }
      off.push(`${VIEW_NAME[k]}只有${a.figure ? ' ID 图' : '四视图'}上画了东西`)
      continue
    }
    const { scaled, offset } = offsetOf(a.figure, b.figure, sx, sy)
    views[k] = { idMap: a.figure, turnaround: scaled, offset }
    largest = Math.max(largest, offset)
    if (offset > tol.px) off.push(`${VIEW_NAME[k]}差 ${num(offset)} 像素`)
  }
  if (!Object.keys(views).length) return null
  const values = { turnaround: sheet.id, views, tolerance: Math.round(tol.px * 100) / 100, percent: tol.percent }
  return off.length
    ? { rule: 'sheet-id-outline', verdict: 'warn', message: `和四视图 ${sheet.name} 的图形对不上：${off.join('、')}，${tolText(tol)}`, values }
    : { rule: 'sheet-id-outline', verdict: 'pass', message: `和四视图 ${sheet.name} 各格的图形对得上：最多差 ${num(largest)} 像素，不超过${tolText(tol)}`, values }
}

export function sheetValidator(ctx: Pick<PluginContext, 'library' | 'settings'>): Validator {
  return {
    id: SHEET_CHECK,
    appliesTo: (asset: AssetInfo) => asset.format === 'image' && asset.hasViews === true,
    async check(asset) {
      if (!asset.views) return []
      const picture = await decodePicture(await asset.read())
      const detail = await ctx.library.get(asset.id)
      const list = readPartsList(detail?.fields)
      const m = measureSheet(picture, gridOf(asset.views), list.parts)
      const percent = tolerancePercent(ctx.settings)
      const tol = { px: (referenceHeight(m) * percent) / 100, percent }
      const out = sizeRules(m, tol)
      if (!list.parts.length && !list.problems.length) return out
      out.push(partsListRule(list.parts, list.problems))
      if (list.parts.length) out.push(colorsRule(m, list.parts))
      const outline = await outlineRule(ctx, asset, m, picture, tol)
      if (outline) out.push(outline)
      return out
    }
  }
}
