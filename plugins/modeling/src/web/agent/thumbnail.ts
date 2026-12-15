/**
 * The grid thumbnail and the summary picture of a model source (ADR-114, R1 item 4). Not drawn here: the source is run
 * in the page's sandbox, its model written as the GLB it makes, and that GLB handed to the model plugin's own functions
 * (three-kit's `renderThumbnail`, `renderSummary`) as the model asset next to the source — so a source and its GLB look
 * the same, in the preview look of the source's folder (`path` is kept), with the library's `thumbnails` setting and
 * low-resolution looks as for any model. The run adds what only a run knows to the tech: size, parts, triangles.
 *
 * Failures follow the render worker's convention (an error with `message` and `retryable`, see
 * plugins/scene/src/web/failure.ts). Sandbox failures can be retried. Source errors and models that `writeGlb` cannot
 * write need a change to the source. What three-kit throws goes up as it is.
 * A source with no model of its own (only for other sources to import) gets a placeholder with its file name.
 */
import type { AssetDetail } from '@bowerbird/schema'
import { localizedMessage, type FileSource, type RenderedSet, type ShellApi, type ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import type { BuiltModel } from '@bowerbird/modeling-kernel/contract'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { forWorker, renderSummary as kitSummary, renderThumbnail as kitThumbnail, THUMB_EDGE } from '@bowerbird/three-kit/web/thumbnail'
import { RenderFailure } from '@bowerbird/three-kit/web/failure'
import { FORMAT_MODEL } from '@bowerbird/three-kit/shared/anim'
import { messages } from '../i18n'
import { runSource } from '../sandbox/run'
import { glbName, modelTech, sourceText, withGlbSource } from './glb'
import { runErrorSentence } from './report'

/** The summary picture's edge (three-kit's 2 × 2 sheet of 512 px cells). */
const SUMMARY_EDGE = 1024
const BACKGROUND = '#2a2c31'
const INK = '#c9ccd3'

/** The asset three-kit is given: the GLB the source makes, at the source's path (the folder's look). */
export function glbAsset(asset: AssetDetail): AssetDetail {
  return { ...asset, name: glbName(asset.name), format: FORMAT_MODEL }
}

const noModel = (asset: AssetDetail): boolean => asset.tech?.hasModel === false

/** Run the source and write its GLB, keeping the sandbox's retry decision. */
async function built(asset: AssetDetail, source: FileSource, shell: ShellApi): Promise<{ model: BuiltModel; bytes: Uint8Array }> {
  const outcome = await runSource(shell, asset, await sourceText(source))
  if (!outcome.ok) throw new RenderFailure(outcome.errorI18n ?? runErrorSentence(outcome.error), outcome.retryable === true)
  try {
    return { model: outcome.model, bytes: writeGlb(outcome.model) }
  } catch (e) {
    throw new RenderFailure((e as Error)?.message ?? String(e), false)
  }
}

/** The shell to run with: three-kit's own answer when there is none or no WebGL (its sentence, its `retryable`). */
const shellFor = (options: ThumbnailOptions | undefined): Promise<ShellApi> => forWorker(options, async shell => shell)

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new RenderFailure(localizedMessage(messages, 'agent.placeholder'), true))), type, 0.9)
  })
}

/** A flat picture with the file name in the middle, the font made smaller until the name fits. */
export async function placeholder(name: string, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new RenderFailure(localizedMessage(messages, 'agent.placeholder'), true)
  ctx.fillStyle = BACKGROUND
  ctx.fillRect(0, 0, width, height)
  let size = Math.round(width / 14)
  const fit = () => { ctx.font = `${size}px system-ui, sans-serif`; return ctx.measureText(name).width <= width * 0.86 }
  while (!fit() && size > 10) size -= 2
  ctx.fillStyle = INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(name, width / 2, height / 2)
  return encode(canvas, 'image/webp')
}

export async function renderSourceThumbnail(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<RenderedSet> {
  if (noModel(asset)) return { thumb: await placeholder(asset.name, THUMB_EDGE, THUMB_EDGE), aspect: 1 }
  const shell = await shellFor(options)
  const { model, bytes } = await built(asset, source, shell)
  const set = await withGlbSource(bytes, glb => kitThumbnail(glbAsset(asset), glb, options))
  return { ...set, tech: { ...(set.tech ?? {}), ...modelTech(model) } }
}

export async function renderSourceSummary(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<Blob> {
  if (noModel(asset)) return placeholder(asset.name, SUMMARY_EDGE, SUMMARY_EDGE)
  const shell = await shellFor(options)
  const { bytes } = await built(asset, source, shell)
  return withGlbSource(bytes, glb => kitSummary(glbAsset(asset), glb, options))
}
