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
 * The design sheet (D2): the turnaround and ID map the source points at (reference/load.ts). `shading=id` draws in
 * the parts list's colours when there is a list; `overlay=reference` lays the turnaround's cell over the one view
 * (an error, before anything is drawn, when there is no turnaround or no drawn cell for that view). The whole run
 * (no `step`) is compared part by part with the ID map (reference/compare.ts), each view drawn in part-ID colours at
 * 1024 × 1024; its result is the report's `data.compare`. A comparison that cannot be made — the pictures not had or
 * not read, a view not drawn — is a warning, never a failed render or build.
 *
 * build: takes no parameters (ADR-129): any given is refused before anything runs. The source runs to the end with the
 * defaults it declares — the product the editor's save makes too — and the model is written as the GLB next to the
 * source (`<name>.glb`, its source relation's role `model-source`), with the same report and the same comparison.
 * What `writeGlb` throws goes up as it is (`build_failed`).
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { BuildOptions, BuildResult, FileSource, RenderOptions, RenderSink, RenderSummary, ShellApi } from '@bowerbird/plugin-sdk/web'
import type { BuiltModel, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { t, type Key } from '../i18n'
import { renderSheet, renderView, type EdgeHit, type PickHit } from '../scene'
import { sheetCell } from '../reference/align'
import { compareParts, type PartCompare } from '../reference/compare'
import { listColors, loadReference, type Reference } from '../reference/load'
import { layReference } from '../reference/overlay'
import { pngPixels } from '../reference/pixels'
import { GLB_TYPE, glbName, runWith } from './glb'
import { parseAgentParams, parseBuildParams } from './params'
import { buildReport, compareFailed, runErrorSentence } from './report'

/** The size when the caller gave none (`sizeGiven` false): the sheet is 3:2, a single view square. */
export const SHEET_SIZE = { width: 1536, height: 1024 } as const
export const VIEW_SIZE = { width: 1024, height: 1024 } as const
/** The role of the source relation the GLB points back at its source with. */
export const PRODUCT_ROLE = 'model-source'

function shellOf(shell: ShellApi | undefined): ShellApi {
  if (!shell) throw new Error(t('agent.noShell'))
  return shell
}

/** The see-through of the turnaround laid over a view for an agent. */
export const OVERLAY_OPACITY = 0.5

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The design sheet, or why it could not be had. */
async function referenceOf(shell: ShellApi, asset: AssetDetail): Promise<{ ref: Reference | null; error: string | null }> {
  try {
    return { ref: await loadReference(shell, asset), error: null }
  } catch (e) {
    return { ref: null, error: reasonOf(e) }
  }
}

/**
 * The part-by-part comparison with the ID map: each view drawn in part-ID colours and read back. Null when there is
 * no sheet; `{ error }` when it could not be made.
 */
async function comparison(shell: ShellApi, asset: AssetDetail, model: BuiltModel, sheet: { ref: Reference | null; error: string | null }): Promise<{ compare: PartCompare | null; error: string | null }> {
  if (sheet.error !== null) return { compare: null, error: sheet.error }
  if (!sheet.ref) return { compare: null, error: null }
  try {
    const compare = await compareParts(model, sheet.ref, async (view, idColors) => {
      const drawn = await renderView(model, { shell, libraryId: shell.library.id, path: asset.path, view, shading: 'id', width: VIEW_SIZE.width, height: VIEW_SIZE.height, idColors })
      return pngPixels(drawn.png)
    })
    return { compare, error: null }
  } catch (e) {
    return { compare: null, error: reasonOf(e) }
  }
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

  // the sheet is read when something uses it: the comparison (the whole run), the overlay, the list's colours
  const sheetOf = req.step === null || req.overlay || req.shading === 'id' ? await referenceOf(shell, asset) : { ref: null, error: null }
  const ref = sheetOf.ref
  if (req.overlay && req.view !== 'sheet' && req.view !== 'persp') {
    const turnaround = ref?.turnaround
    if (!turnaround) throw new Error(t('agent.overlayNoSheet'))
    if (!sheetCell(turnaround, req.view)) throw new Error(t('agent.overlayNoCell', { path: turnaround.asset.path, view: t(`reference.view.${req.view}` as Key) }))
  }
  const colors = req.shading === 'id' ? listColors(ref) : null

  const common = { shell, libraryId: shell.library.id, path: asset.path, shading: req.shading, width, height, ...(colors ? { idColors: colors } : {}) }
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
    if (req.overlay && req.view !== 'persp' && ref?.turnaround) {
      png = await layReference(png, {
        model: outcome.model, view: req.view, width, height,
        ...(req.part !== null ? { only: req.part } : {}),
        sheet: ref.turnaround, target: ref.target, opacity: OVERLAY_OPACITY
      })
    }
  }
  await sink.frame(png, { time: 0 })

  // a replay shows parts not yet assembled: not compared
  const compared = req.step === null ? await comparison(shell, asset, outcome.model, sheetOf) : { compare: null, error: null }
  const report = buildReport({
    asset, outcome, step: req.step, compare: compared.compare, locale: shell.locale,
    pick: req.pick ? { at: req.pick, hit: picked?.hit ?? null, edge: picked?.edge ?? null } : null
  })
  return compared.error !== null ? compareFailed(report, shell.locale, compared.error) : report
}

/** One picture the same way. */
export async function renderSource(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  let png: Blob | null = null
  await renderSourceStream(asset, source, options, { plan: async () => {}, frame: async b => { png = b } })
  return png!
}

export async function buildSource(asset: AssetDetail, source: FileSource, options: BuildOptions): Promise<BuildResult> {
  parseBuildParams(options.params ?? {})
  const shell = shellOf(options.shell)
  const outcome = succeeded(await runWith(shell, asset, source, {}, null, options.signal))
  const bytes = writeGlb(outcome.model)
  const compared = await comparison(shell, asset, outcome.model, await referenceOf(shell, asset))
  const report = buildReport({ asset, outcome, pick: null, step: null, compare: compared.compare, locale: shell.locale })
  return {
    outputs: [{ name: glbName(asset.name), data: new Blob([bytes as BlobPart], { type: GLB_TYPE }), role: PRODUCT_ROLE }],
    summary: compared.error !== null ? compareFailed(report, shell.locale, compared.error) : report
  }
}
