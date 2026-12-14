/**
 * The report `bb render` and `bb build` print for a model source (modeling-plugin.md「给 Agent 的」报告): the overall
 * size against the design object's target size, each part (full name, material, width × height × depth, faces), what
 * is under the picked pixel, the checks — parts that touch nothing, pairs that go into each other — and the
 * part-by-part comparison with the design sheet (reference/compare.ts; its worst view per part). Text lines for people
 * and agents, the same in `data` for `--json`. Metres, four decimals. Information, not a verdict: it changes no review
 * status. A replay (`step`) shows parts not yet assembled, so it is neither checked nor compared.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { Locale } from '@bowerbird/schema/locale'
import type { RenderSummary } from '@bowerbird/plugin-sdk/web'
import type { Box3, ModelError, PartStats, RunOutcome, SourceSite } from '@bowerbird/modeling-kernel/contract'
import { floatingParts, intersectingParts, partStats } from '@bowerbird/modeling-kernel/analyze/parts'
import { translate, type Key } from '../i18n'
import type { EdgeHit, PickHit } from '../scene'
import type { PartCompare, PartDelta } from '../reference/compare'
import { SHEET_VIEWS, type SheetViewKey } from '../../shared/views'

/** At most this many parts get a line of their own. */
export const MAX_PART_LINES = 30

export interface ReportInput {
  asset: AssetDetail
  outcome: Extract<RunOutcome, { ok: true }>
  /**
   * The picked pixel (`at`), what lies under it and the named edge within 6 pixels of it. null: no pick was asked for
   * (data has no `pick`); `hit` null: asked, and no part is under that pixel (one line says so, `data.pick` is null).
   */
  pick: { at: { x: number; y: number }; hit: PickHit | null; edge: EdgeHit | null } | null
  /** The step the run was replayed to (`StepRecord.index`, from 0); null: the whole run. */
  step: number | null
  /**
   * The part-by-part comparison with the design sheet; null: the source points at no sheet (with the whole run, one
   * line says so). Always in `data`, null when there is none.
   */
  compare: PartCompare | null
  locale: Locale
}

interface Size { w: number; h: number; d: number }

/** Metres to four decimals, never −0. */
export function round4(n: number): number {
  const r = Math.round(n * 1e4) / 1e4
  return r === 0 ? 0 : r
}

const m4 = (n: number): string => round4(n).toFixed(4)
const signed = (n: number): string => { const r = round4(n); return r > 0 ? `+${m4(r)}` : m4(r) }

export function sizeOf(box: Box3): Size {
  return { w: round4(box.max[0] - box.min[0]), h: round4(box.max[1] - box.min[1]), d: round4(box.max[2] - box.min[2]) }
}

/** A share in per cent, one decimal, signed. */
const signedPercent = (n: number): string => { const r = Math.round(n * 10) / 10; return `${r > 0 ? '+' : ''}${(r === 0 ? 0 : r).toFixed(1)}%` }

/** The view a part is most off in: the least overlap, then the larger size difference, then sheet order. */
function worstView(views: Partial<Record<SheetViewKey, PartDelta>>): [SheetViewKey, PartDelta] | null {
  let worst: [SheetViewKey, PartDelta] | null = null
  const off = (d: PartDelta) => Math.max(Math.abs(d.dwPercent), Math.abs(d.dhPercent))
  for (const k of SHEET_VIEWS) {
    const d = views[k]
    if (!d) continue
    if (!worst || d.iou < worst[1].iou || (d.iou === worst[1].iou && off(d) > off(worst[1]))) worst = [k, d]
  }
  return worst
}

/** The comparison's lines and warnings. */
function compareLines(compare: PartCompare | null, tr: (key: Key, params?: Record<string, string | number>) => string, lines: string[], warnings: string[]): void {
  if (!compare) { lines.push(tr('agent.compare.none')); return }
  const sep = tr('agent.sep')
  const names = Object.keys(compare.parts)
  if (!names.length) {
    lines.push(tr('agent.compare.empty'))
  } else {
    lines.push(tr('agent.compare.head', { n: names.length }))
    for (const part of names.slice(0, MAX_PART_LINES)) {
      const worst = worstView(compare.parts[part]!)
      if (!worst) { lines.push(tr('agent.compare.partNone', { part })); continue }
      const [view, d] = worst
      lines.push(tr('agent.compare.part', {
        part, view: tr(`reference.view.${view}` as Key),
        dx: signed(d.dx), dy: signed(d.dy), dw: signed(d.dw), dh: signed(d.dh),
        dwp: signedPercent(d.dwPercent), dhp: signedPercent(d.dhPercent), iou: d.iou.toFixed(3)
      }))
    }
    if (names.length > MAX_PART_LINES) lines.push(tr('agent.moreParts', { n: names.length - MAX_PART_LINES }))
  }
  if (compare.missingInSource.length) warnings.push(tr('agent.compare.missingInSource', { names: compare.missingInSource.join(sep) }))
  if (compare.missingInSheet.length) warnings.push(tr('agent.compare.missingInSheet', { names: compare.missingInSheet.join(sep) }))
}

/**
 * A report whose comparison could not be made (a picture not had or not read, a view not drawn): the line that says
 * there is no sheet is taken out (there is one), and why there is no comparison is a warning. `data.compare` stays null.
 */
export function compareFailed(report: RenderSummary, locale: Locale, reason: string): RenderSummary {
  const none = translate(locale, 'agent.compare.none')
  return {
    ...report,
    lines: report.lines.filter(l => l !== none),
    warnings: [...report.warnings, translate(locale, 'agent.compare.failed', { reason })]
  }
}

const roundBox = (b: Box3): Box3 => ({ min: [round4(b.min[0]), round4(b.min[1]), round4(b.min[2])], max: [round4(b.max[0]), round4(b.max[1]), round4(b.max[2])] })

/** `<file>:<line>`, as an agent would open it. */
const siteText = (s: SourceSite): string => `${s.file}:${s.line}`

/** A failed run in one sentence: `<file>:<line>:<column> <sentence>`, or the sentence alone when it says no place. */
export function runErrorSentence(error: ModelError): string {
  return error.site ? `${error.site.file}:${error.site.line}:${error.site.column} ${error.message}` : error.message
}

export function buildReport(input: ReportInput): RenderSummary {
  const { asset, outcome, pick, step, compare, locale } = input
  const tr = (key: Key, params?: Record<string, string | number>) => translate(locale, key, params)
  const sep = tr('agent.sep')
  const model = outcome.model
  const size = sizeOf(model.bounds)
  const stats = partStats(model)
  const parts: PartStats[] = stats.map(p => ({ ...p, bounds: roundBox(p.bounds) }))
  const faces = stats.reduce((n, p) => n + p.faces, 0)
  const lines: string[] = []
  const warnings: string[] = []
  const data: Record<string, unknown> = { model: model.name, size }

  const target = asset.targetSize
  if (target) {
    const diff = { w: round4(size.w - target.w), h: round4(size.h - target.h), d: round4(size.d - target.d) }
    data.target = { w: round4(target.w), h: round4(target.h), d: round4(target.d), diff }
    lines.push(tr('agent.sizeTarget', {
      w: m4(size.w), h: m4(size.h), d: m4(size.d), tw: m4(target.w), th: m4(target.h), td: m4(target.d),
      dw: signed(diff.w), dh: signed(diff.h), dd: signed(diff.d)
    }))
  } else {
    lines.push(tr('agent.size', { w: m4(size.w), h: m4(size.h), d: m4(size.d) }))
  }

  lines.push(tr('agent.parts', { n: stats.length, faces }))
  for (const p of stats.slice(0, MAX_PART_LINES)) {
    const s = sizeOf(p.bounds)
    const values = { path: p.path, w: m4(s.w), h: m4(s.h), d: m4(s.d), faces: p.faces }
    lines.push(p.material === null ? tr('agent.partNoMaterial', values) : tr('agent.part', { ...values, material: p.material }))
  }
  if (stats.length > MAX_PART_LINES) lines.push(tr('agent.moreParts', { n: stats.length - MAX_PART_LINES }))

  data.parts = parts
  data.steps = outcome.steps.length

  if (step === null) {
    const floating = floatingParts(model)
    const intersecting = intersectingParts(model)
    data.checks = { floating, intersecting }
    for (const part of floating) warnings.push(tr('agent.floating', { part }))
    for (const [a, b] of intersecting) warnings.push(tr('agent.intersecting', { a, b }))
    compareLines(compare, tr, lines, warnings)
  } else {
    data.checks = null
  }

  if (pick) {
    const { at, hit, edge } = pick
    if (hit) {
      const site = hit.step >= 0 ? outcome.steps.find(s => s.index === hit.step)?.site ?? null : null
      data.pick = { part: hit.part, face: [...hit.faceNames], edges: [...(edge?.names ?? [])], site, step: hit.step >= 0 ? hit.step : null }
      lines.push(tr('agent.pick', {
        x: at.x, y: at.y,
        part: hit.part,
        face: hit.faceNames.length ? hit.faceNames.join(sep) : tr('agent.pickUnnamed'),
        site: site ? siteText(site) : tr('agent.pickNoSite')
      }))
      if (edge) lines.push(tr('agent.pickEdge', { edge: edge.names.length ? edge.names.join(sep) : tr('agent.pickEdgeUnnamed') }))
    } else {
      data.pick = null
      lines.push(tr('agent.pickNone', { x: at.x, y: at.y }))
    }
  }

  data.compare = step === null ? compare : null
  data.ms = { run: outcome.ms }
  // `step` as given (from 0, as StepRecord.index), and the editor's step (from 1)
  if (step !== null) lines.push(tr('agent.replay', { step, n: step + 1 }))
  warnings.push(...outcome.warnings)
  return { lines, data, warnings }
}
