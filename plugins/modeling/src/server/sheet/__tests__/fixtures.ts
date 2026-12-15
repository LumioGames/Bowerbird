/**
 * What the sheet tests share: pictures as PNG files, a library that answers for a few assets, a job that keeps what
 * it registers, and running a generated model source the way the sandbox's worker does (transform, link, the
 * kernel's runModel), here in the test process only. The server part never runs a source.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { expect } from 'vitest'
import type { AssetDetail, LocalizedMessage } from '@bowerbird/schema'
import type { AssetInfo, JobContext, LibraryReader, RegisterRequest } from '@bowerbird/plugin-sdk'
import { sampleDir } from '@bowerbird/plugin-sdk/testing'
import * as kernel from '@bowerbird/modeling-kernel'
import type { Box3, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { partNodes, worldBounds } from '@bowerbird/modeling-kernel/contract-util'
import { runModel } from '@bowerbird/modeling-kernel/run/run-model'
import { execute } from '../../../sandbox-worker/execute.js'
import type { Raster } from '../../../shared/__tests__/paint.js'

// sharp belongs to pipeline-kit, which the plugin depends on; the tests only use it to write PNG files.
const ROOT = path.resolve(import.meta.dirname, '../../../../../..')
interface Encoder { png(): Encoder; jpeg(): Encoder; toColourspace(space: string): Encoder; toBuffer(): Promise<Buffer> }
const sharp = createRequire(path.join(ROOT, 'packages/pipeline-kit/package.json'))('sharp') as (input: unknown, opts?: unknown) => Encoder

export async function png(img: Raster): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(img.rgba), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toBuffer())
}

/** A one-channel (grey) PNG. */
export async function greyPng(width: number, height: number, values: number[]): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(values), { raw: { width, height, channels: 1 } }).png().toBuffer())
}

/** A 16-bit RGB PNG of one colour, given in 8-bit values. */
export async function deepPng(width: number, height: number, rgb: readonly [number, number, number]): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).toColourspace('rgb16').png().toBuffer())
}

/** A three-channel JPEG (no alpha). */
export async function rgbJpeg(width: number, height: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: { r: 30, g: 60, b: 90 } } }).jpeg().toBuffer())
}

export const files = sampleDir('bb-sheet-')

export const guid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`

/** An asset's detail with only what the sheet code reads filled in. */
export function detail(over: Partial<AssetDetail> & { id: string; path: string }): AssetDetail {
  return {
    name: path.posix.basename(over.path), format: 'image', fields: {}, views: null, targetSize: null,
    relations: { outgoing: [], incoming: [] }, ...over
  } as AssetDetail
}

/** A library holding these assets; `files` maps an id to the file on disk. */
export function library(assets: AssetDetail[], paths: Record<string, string> = {}): LibraryReader {
  const byId = new Map(assets.map(a => [a.id, a]))
  return {
    id: 'lib', name: 'lib', root: files.dir,
    get: async id => byId.get(id) ?? null,
    getByPath: async p => assets.find(a => a.path === p) ?? null,
    search: async () => { throw new Error('not in this test') },
    filePath: async id => paths[id] ?? null,
    issues: async () => []
  }
}

/** A job that keeps what it was asked to register or replace; `replaceAssetId` as `--replace` gives it. */
export function job(opts: { replaceAssetId?: string; canReplace?: boolean } = {}): JobContext & {
  registered: RegisterRequest[]; replaced: Array<{ id: string; output: RegisterRequest }>; messages: Array<string | LocalizedMessage>
} {
  const registered: RegisterRequest[] = []
  const replaced: Array<{ id: string; output: RegisterRequest }> = []
  const messages: Array<string | LocalizedMessage> = []
  return {
    id: 'job-1',
    registered,
    replaced,
    messages,
    signal: new AbortController().signal,
    ...(opts.replaceAssetId ? { replaceAssetId: opts.replaceAssetId } : {}),
    progress: (_v, m) => {
      if (!m) return
      if (typeof m !== 'string') expect(m.translations.en).toMatch(/\S/)
      messages.push(m)
    },
    register: async out => { registered.push(out); return { id: guid(999), name: out.name ?? '', path: out.name ?? '' } as AssetInfo },
    ...(opts.canReplace === false ? {} : {
      replaceAsset: async (id: string, output: RegisterRequest) => { replaced.push({ id, output }); return { id, name: '', path: '' } as AssetInfo }
    })
  }
}

/** Run a model source's text as the sandbox's worker would, with the real kernel. */
export function runSource(entry: string, text: string): RunOutcome {
  return execute({ entry, sources: { [entry]: text }, files: {} }, {
    builtins: { 'bowerbird:modeling': kernel },
    runModel,
    now: () => 0,
    checkNetwork: () => ({ ok: true })
  })
}

/** Each part's box in model space, by its full name. */
export function partBounds(outcome: RunOutcome): Record<string, Box3> {
  if (!outcome.ok) throw new Error(`应当运行成功，实际报错 ${outcome.error.code}：${outcome.error.message}`)
  const m = outcome.model
  return Object.fromEntries(partNodes(m).map(i => [m.nodes[i]!.path, worldBounds(m, i)]))
}
