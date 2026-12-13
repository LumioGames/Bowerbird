/**
 * `bb render` and `bb build` of a model source (ADR-123, R1 items 2 and 5), in the headless browser's render page.
 *
 * render: the parameters are checked first (params.ts), then the source runs in the page's sandbox with the `p.*`
 * values, up to `step`. One picture: the sheet (`renderSheet`) or one view (`renderView`, rulers on the orthographic
 * ones, `part` as `only`, `pick` as the cross), in the preview look of the source's folder, 1536 × 1024 for the sheet
 * and 1024 × 1024 for a view unless the caller gave a size. It goes to the sink as the one frame, and the report
 * (report.ts) is the summary. A run that fails throws `<file>:<line>:<column> <sentence>`, which the command reports
 * as `render_failed`.
 *
 * build: the same run with the `p.*` values, the model written as the GLB next to the source (`<name>.glb`, its
 * source relation's role `model-source`), with the same report. What `writeGlb` throws goes up as it is
 * (`build_failed`).
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { BuildOptions, BuildResult, FileSource, RenderOptions, RenderSink, RenderSummary, ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { t, translate } from '../i18n'
import { renderSheet, renderView, type EdgeHit, type PickHit } from '../scene'
import { GLB_TYPE, glbName, runWith } from './glb'
import { parseAgentParams, parseBuildParams } from './params'
import { buildReport, runErrorSentence } from './report'

/** The size when the caller gave none (`sizeGiven` false): the sheet is 3:2, a single view square. */
export const SHEET_SIZE = { width: 1536, height: 1024 } as const
export const VIEW_SIZE = { width: 1024, height: 1024 } as const
/** The role of the source relation the GLB points back at its source with. */
export const PRODUCT_ROLE = 'model-source'

function shellOf(shell: ShellApi | undefined): ShellApi {
  if (!shell) throw new Error(t('agent.noShell'))
  return shell
}

/** The outcome when it worked; else the run's sentence, with its place. */
function succeeded(outcome: RunOutcome): Extract<RunOutcome, { ok: true }> {
  if (!outcome.ok) throw new Error(runErrorSentence(outcome.error))
  return outcome
}

export async function renderSourceStream(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary> {
  const req = parseAgentParams(options.params ?? {})
  const shell = shellOf(options.shell)
  const outcome = succeeded(await runWith(shell, asset, source, req.params, req.step, options.signal))
  if (req.step !== null && req.step >= outcome.steps.length) {
    throw new Error(t('agent.stepRange', { n: outcome.steps.length, max: Math.max(0, outcome.steps.length - 1) }))
  }
  const sheet = req.view === 'sheet'
  const { width, height } = options.sizeGiven ? { width: options.width, height: options.height } : sheet ? SHEET_SIZE : VIEW_SIZE
  if (req.pick && (req.pick.x >= width || req.pick.y >= height)) throw new Error(t('agent.pickOutside', { w: width, h: height }))

  const common = { shell, libraryId: shell.library.id, path: asset.path, shading: req.shading, width, height }
  await sink.plan({ frames: 1, width, height, fps: null })
  let png: Blob
  let picked: { hit: PickHit | null; edge: EdgeHit | null } | null = null
  if (req.view === 'sheet') {
    png = await renderSheet(outcome.model, common)
  } else {
    const drawn = await renderView(outcome.model, {
      ...common,
      view: req.view,
      ruler: req.view !== 'persp',
      ...(req.part !== null ? { only: req.part } : {}),
      ...(req.pick ? { cross: req.pick } : {})
    })
    png = drawn.png
    if (req.pick) picked = { hit: drawn.pick(req.pick.x, req.pick.y), edge: drawn.pickEdge(req.pick.x, req.pick.y) }
  }
  await sink.frame(png, { time: 0 })

  const report = buildReport({
    asset, outcome, step: req.step, locale: shell.locale,
    pick: picked?.hit && req.pick ? { hit: picked.hit, edge: picked.edge, at: req.pick } : null
  })
  if (req.pick && !picked?.hit) {
    // asked, but nothing there: say so, in data as null (not asked: no pick at all)
    report.data.pick = null
    const at = report.lines.length - (req.step !== null ? 1 : 0)
    report.lines.splice(at, 0, translate(shell.locale, 'agent.pickNone', { x: req.pick.x, y: req.pick.y }))
  }
  return report
}

/** One picture the same way. */
export async function renderSource(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  let png: Blob | null = null
  await renderSourceStream(asset, source, options, { plan: async () => {}, frame: async b => { png = b } })
  return png!
}

export async function buildSource(asset: AssetDetail, source: FileSource, options: BuildOptions): Promise<BuildResult> {
  const params = parseBuildParams(options.params ?? {})
  const shell = shellOf(options.shell)
  const outcome = succeeded(await runWith(shell, asset, source, params, null, options.signal))
  const bytes = writeGlb(outcome.model)
  return {
    outputs: [{ name: glbName(asset.name), data: new Blob([bytes as BlobPart], { type: GLB_TYPE }), role: PRODUCT_ROLE }],
    summary: buildReport({ asset, outcome, pick: null, step: null, locale: shell.locale })
  }
}
