/**
 * How the shell shows the check `sheet-consistency` (server/sheet/validator.ts, ADR-061): a name for each rule in the
 * shell's language, and its sentence. In Chinese the server's own sentence stands (it names the turnaround and the
 * list's colours, which the values do not carry); in another language the sentence is rebuilt from the measured
 * values. When the values are not what this expects, no sentence: the shell shows the server's.
 */
import type { CheckView } from '@bowerbird/schema'
import type { ValidatorView } from '@bowerbird/plugin-sdk/web'
import { translate, type Key } from '../i18n'
import { SHEET_VIEWS, type SheetViewKey } from '../../shared/views'

export const SHEET_RULES = ['sheet-height', 'sheet-width', 'sheet-depth', 'sheet-parts-list', 'sheet-id-colors', 'sheet-id-outline'] as const
type Rule = typeof SHEET_RULES[number]
type Tr = (key: Key, params?: Record<string, string | number>) => string

const isRule = (r: string): r is Rule => (SHEET_RULES as readonly string[]).includes(r)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** A number for a sentence: at most one decimal, no trailing zero (as the server writes them). */
const num = (n: number): string => String(Math.round(n * 10) / 10)
const pct = (share: number): string => `${(share * 100).toFixed(1)}%`
const viewName = (tr: Tr, k: SheetViewKey) => tr(`reference.view.${k}` as Key)

/** The views of `values.views` in sheet order, each with what `pick` reads off it; null if any is not readable. */
function viewsOf<V>(values: Record<string, unknown>, pick: (v: unknown) => V | null): Array<[SheetViewKey, V]> | null {
  if (!isObj(values.views)) return null
  const out: Array<[SheetViewKey, V]> = []
  for (const k of Object.keys(values.views)) if (!(SHEET_VIEWS as readonly string[]).includes(k)) return null
  for (const k of SHEET_VIEWS) {
    if (!(k in values.views)) continue
    const v = pick(values.views[k])
    if (v === null) return null
    out.push([k, v])
  }
  return out
}

function toleranceOf(tr: Tr, v: Record<string, unknown>): string | null {
  return isNum(v.tolerance) && isNum(v.percent) ? tr('reference.tolerance', { px: num(v.tolerance), percent: num(v.percent) }) : null
}

function spreadMessage(rule: 'sheet-height' | 'sheet-width' | 'sheet-depth', pass: boolean, v: Record<string, unknown>, tr: Tr): string | null {
  const views = viewsOf(v, x => (isNum(x) ? x : null))
  const tolerance = toleranceOf(tr, v)
  if (!views || views.length < 2 || !tolerance || !isNum(v.spread)) return null
  const sep = tr('reference.sep')
  const names = views.map(([k]) => viewName(tr, k)).join(sep)
  let subject: string, list: string
  if (rule === 'sheet-depth') {
    subject = tr('reference.depths')
    list = views.map(([k, n]) => tr(k === 'side' ? 'reference.sideWidth' : 'reference.topHeight', { value: num(n) })).join(sep)
  } else {
    subject = tr(rule === 'sheet-height' ? 'reference.heights' : 'reference.widths', { views: names })
    list = views.map(([k, n]) => tr('reference.entry', { view: viewName(tr, k), value: num(n) })).join(sep)
  }
  return tr(pass ? 'reference.spreadPass' : 'reference.spreadWarn', { subject, list, spread: num(v.spread), tolerance })
}

function listMessage(pass: boolean, v: Record<string, unknown>, tr: Tr): string | null {
  const problems = v.problems
  if (!isNum(v.parts) || !Array.isArray(problems) || !problems.every(p => typeof p === 'string')) return null
  return pass && !problems.length
    ? tr('reference.listPass', { n: v.parts })
    : problems.length ? tr('reference.listWarn', { n: problems.length, problems: problems.join(tr('reference.problemSep')) }) : null
}

interface ColorView { unlisted: number; figurePixels: number; share: number; parts: string[] }
const colorView = (x: unknown): ColorView | null =>
  isObj(x) && isNum(x.unlisted) && isNum(x.figurePixels) && isNum(x.share) && Array.isArray(x.parts) && x.parts.every(p => typeof p === 'string')
    ? { unlisted: x.unlisted, figurePixels: x.figurePixels, share: x.share, parts: x.parts as string[] } : null

function colorsMessage(pass: boolean, v: Record<string, unknown>, tr: Tr): string | null {
  const views = viewsOf(v, colorView)
  const missing = v.missing
  if (!views || !isNum(v.limit) || !Array.isArray(missing) || !missing.every(m => typeof m === 'string')) return null
  const limit = v.limit
  const sep = tr('reference.sep')
  if (pass) {
    const seen = new Set(views.flatMap(([, c]) => c.parts))
    let worst: [SheetViewKey, number] | null = null
    for (const [k, c] of views) if (!worst || c.share > worst[1]) worst = [k, c.share]
    const most = worst && worst[1] > 0 ? tr('reference.colorsMost', { view: viewName(tr, worst[0]), share: pct(worst[1]) }) : tr('reference.colorsNoneOff')
    return tr('reference.colorsPass', { n: seen.size + missing.length, most })
  }
  const over = views.filter(([, c]) => c.share > limit)
  const problems = [
    ...(missing.length === 1 ? [tr('reference.colorsMissingOne', { names: missing[0]! })] : []),
    ...(missing.length > 1 ? [tr('reference.colorsMissing', { n: missing.length, names: missing.join(sep) })] : []),
    ...(over.length ? [tr('reference.colorsOver', {
      limit: pct(limit),
      views: over.map(([k, c]) => tr('reference.colorsOverView', { view: viewName(tr, k), share: pct(c.share), unlisted: c.unlisted, pixels: c.figurePixels })).join(sep)
    })] : [])
  ]
  return problems.length ? problems.join(tr('reference.problemSep')) : null
}

interface OutlineView { idMap: boolean; turnaround: boolean; offset: number | null }
const outlineView = (x: unknown): OutlineView | null =>
  isObj(x) && (x.offset === null || isNum(x.offset)) ? { idMap: isObj(x.idMap), turnaround: isObj(x.turnaround), offset: x.offset as number | null } : null

function outlineMessage(pass: boolean, v: Record<string, unknown>, tr: Tr): string | null {
  const views = viewsOf(v, outlineView)
  const tolerance = toleranceOf(tr, v)
  if (!views || !views.length || !tolerance || !isNum(v.tolerance)) return null
  const tol = v.tolerance
  if (pass) return tr('reference.outlinePass', { px: num(Math.max(0, ...views.map(([, o]) => o.offset ?? 0))), tolerance })
  const off = views.flatMap(([k, o]) => {
    const view = viewName(tr, k)
    if (o.offset === null) return [tr(o.idMap ? 'reference.outlineOnlyIdMap' : 'reference.outlineOnlyTurnaround', { view })]
    return o.offset > tol ? [tr('reference.outlineOff', { view, px: num(o.offset) })] : []
  })
  return off.length ? tr('reference.outlineWarn', { views: off.join(tr('reference.sep')), tolerance }) : null
}

export function sheetCheckMessage(check: Pick<CheckView, 'rule' | 'verdict' | 'values'>, tr: Tr): string | null {
  if (!isRule(check.rule) || !isObj(check.values)) return null
  const pass = check.verdict === 'pass', v = check.values
  switch (check.rule) {
    case 'sheet-height': case 'sheet-width': case 'sheet-depth': return spreadMessage(check.rule, pass, v, tr)
    case 'sheet-parts-list': return listMessage(pass, v, tr)
    case 'sheet-id-colors': return colorsMessage(pass, v, tr)
    case 'sheet-id-outline': return outlineMessage(pass, v, tr)
  }
}

const inLocale = (locale: string): Tr => (key, params) => translate(locale, key, params)

/** How the shell shows the check (`WebPlugin.validators['sheet-consistency']`). */
export const sheetCheckView: ValidatorView = {
  label: (check, locale) => (isRule(check.rule) ? inLocale(locale)(`reference.check.${check.rule}` as Key) : null),
  message: (check, locale) => (locale.startsWith('zh') ? null : sheetCheckMessage(check, inLocale(locale)))
}
