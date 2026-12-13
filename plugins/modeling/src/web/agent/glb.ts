/**
 * Running a model source for the agent half and turning the model into its product: the source's text from its
 * `FileSource`, the run in the page's sandbox (`runSource`, never here), the GLB (`writeGlb`), the product's file name,
 * and the GLB as a `FileSource` of its own for three-kit to read.
 */
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { partStats } from '@bowerbird/modeling-kernel/analyze/parts'
import { runSource } from '../sandbox/run'
import { round4 } from './report'

const SUFFIX = '.model.ts'
export const GLB_TYPE = 'model/gltf-binary'

/** The product's file name: the source's with `.model.ts` swapped for `.glb` (`stool.model.ts` → `stool.glb`). */
export function glbName(sourceName: string): string {
  return (sourceName.endsWith(SUFFIX) ? sourceName.slice(0, -SUFFIX.length) : sourceName) + '.glb'
}

/** The source's text, as UTF-8. */
export async function sourceText(source: FileSource, signal?: AbortSignal): Promise<string> {
  return new TextDecoder('utf-8').decode(await source.fetch(signal))
}

/** Run the source in the page's sandbox with these values, up to this step (from 0). */
export async function runWith(shell: ShellApi, asset: AssetDetail, source: FileSource, params: Record<string, number>, untilStep: number | null, signal?: AbortSignal): Promise<RunOutcome> {
  const text = await sourceText(source, signal)
  return runSource(shell, asset, text, {
    params,
    ...(untilStep !== null ? { untilStep } : {}),
    ...(signal ? { signal } : {})
  })
}

/**
 * `bytes` as a file of their own while `use` runs: a `blob:` address (given back afterwards), no version, no slots
 * (the textures are inside the GLB), no bundle.
 */
export async function withGlbSource<R>(bytes: Uint8Array, use: (source: FileSource) => Promise<R>): Promise<R> {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: GLB_TYPE }))
  const source: FileSource = {
    url,
    version: null,
    fetch: async () => bytes.slice().buffer,
    slotUrl: () => null,
    fetchSlot: async () => null,
    bundleUrl: () => ''
  }
  try {
    return await use(source)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** What a thumbnail adds to the tech the server read: the overall size (metres), the parts, the triangles. */
export function modelTech(model: Extract<RunOutcome, { ok: true }>['model']): { sizeX: number; sizeY: number; sizeZ: number; parts: number; triangles: number } {
  const stats = partStats(model)
  const b = model.bounds
  return {
    sizeX: round4(b.max[0] - b.min[0]),
    sizeY: round4(b.max[1] - b.min[1]),
    sizeZ: round4(b.max[2] - b.min[2]),
    parts: stats.length,
    triangles: stats.reduce((n, p) => n + p.triangles, 0)
  }
}
