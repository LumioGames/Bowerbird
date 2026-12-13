/**
 * renderThumbnail / renderSummary of a model source (R1 item 4): the source is run, its GLB handed to three-kit's own
 * thumbnail and summary functions (faked here) as a model asset next to the source, and the run's numbers added as tech.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileSource, RenderedSet, ShellApi, ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import type { AssetDetail } from '@bowerbird/schema'
import type { RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { runSource } from '../../sandbox/run'
import * as kit from '@bowerbird/three-kit/web/thumbnail'
import { renderSourceSummary, renderSourceThumbnail } from '../thumbnail'
import { asset, furniture, ok, SOURCE, textOf } from './fixtures'

vi.mock('../../sandbox/run', () => ({ runSource: vi.fn() }))
vi.mock('@bowerbird/three-kit/web/thumbnail', async orig => ({
  ...(await orig<typeof import('@bowerbird/three-kit/web/thumbnail')>()),
  renderThumbnail: vi.fn(),
  renderSummary: vi.fn(),
  // the real one first asks for WebGL; the shell is what matters here
  forWorker: vi.fn(async (options: ThumbnailOptions | undefined, work: (shell: ShellApi) => Promise<unknown>) => work(options!.shell!))
}))

const TEXT = "import { defineModel } from 'bowerbird:modeling'\n"
const shell = { library: { id: 'lib-1' }, locale: 'zh-CN' } as unknown as ShellApi
const options: ThumbnailOptions = { shell }

function source(text = TEXT): FileSource {
  return {
    url: '/api/v1/libraries/lib-1/assets/a1/file', version: null,
    fetch: vi.fn(async () => new TextEncoder().encode(text).buffer as ArrayBuffer),
    slotUrl: () => null, fetchSlot: async () => null, bundleUrl: () => ''
  }
}

/** What a promise that should fail failed with. */
async function failure(p: Promise<unknown>): Promise<Error & { retryable?: boolean }> {
  try { await p } catch (e) { return e as Error & { retryable?: boolean } }
  throw new Error('it did not fail')
}

const run = vi.mocked(runSource)
const kitThumb = vi.mocked(kit.renderThumbnail)
const kitSummary = vi.mocked(kit.renderSummary)
let urls: string[]
let revoked: string[]

beforeEach(() => {
  urls = []
  revoked = []
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: vi.fn(() => { const u = `blob:test/${urls.length + 1}`; urls.push(u); return u }),
    revokeObjectURL: vi.fn((u: string) => { revoked.push(u) })
  }))
  run.mockReset()
  kitThumb.mockReset()
  kitSummary.mockReset()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('renderThumbnail', () => {
  it('runs the source and hands three-kit its GLB as <name>.glb, a model, at the source\'s path, with the options as they are', async () => {
    run.mockResolvedValue(ok())
    const seen: { asset?: AssetDetail; bytes?: Uint8Array; url?: string; slot?: unknown; bundle?: string; version?: unknown } = {}
    kitThumb.mockImplementation(async (a, s, o) => {
      expect(o).toBe(options)
      seen.asset = a
      seen.url = s.url
      seen.bytes = new Uint8Array(await s.fetch())
      seen.slot = [s.slotUrl('x.png'), await s.fetchSlot('x.png')]
      seen.bundle = s.bundleUrl('inner.png')
      seen.version = s.version
      return { thumb: new Blob(['webp']), aspect: 0.8 }
    })
    const src = source()
    const set = await renderSourceThumbnail(asset(), src, options)
    expect(run).toHaveBeenCalledWith(shell, asset(), TEXT)
    expect(seen.asset!.name).toBe('stool.glb')
    expect(seen.asset!.name.endsWith('.glb')).toBe(true)
    expect(seen.asset!.format).toBe('model')
    expect(seen.asset!.path).toBe(SOURCE)
    expect(seen.asset!.id).toBe(asset().id)
    expect(seen.bytes).toEqual(writeGlb(furniture()))
    expect(seen.url).toBe('blob:test/1')
    expect(seen.slot).toEqual([null, null])
    expect(seen.bundle).toBe('')
    expect(seen.version).toBeNull()
    // the blob: address is given back once three-kit is done
    expect(revoked).toEqual(['blob:test/1'])
    expect(set.thumb).toBeInstanceOf(Blob)
    expect(set.aspect).toBe(0.8)
  })

  it('adds the size (metres, four decimals), the part count and the triangles as tech', async () => {
    run.mockResolvedValue(ok())
    kitThumb.mockResolvedValue({ thumb: new Blob(['webp']), aspect: 1 })
    const set = await renderSourceThumbnail(asset(), source(), options)
    expect(set.tech).toEqual({ sizeX: 1.25, sizeY: 1.05, sizeZ: 0.4, parts: 4, triangles: 48 })
  })

  it('a run that fails: an error that is not tried again, with the file, line and column', async () => {
    run.mockResolvedValue({ ok: false, error: { code: 'NAME-005', message: '没有叫 tip 的面', site: { file: SOURCE, line: 12, column: 7 }, step: 3 }, steps: [], ms: 3 })
    const e = await failure(renderSourceThumbnail(asset(), source(), options))
    expect(e).toBeInstanceOf(Error)
    expect(e.message).toBe(`${SOURCE}:12:7 没有叫 tip 的面`)
    expect(e.retryable).toBe(false)
    expect(kitThumb).not.toHaveBeenCalled()
  })

  it('a model writeGlb cannot write: not tried again either, with its sentence', async () => {
    const broken = furniture()
    const bad = { ...broken, nodes: broken.nodes.map((n, i) => (i === 1 ? { ...n, material: 7 } : n)) }
    run.mockResolvedValue(ok(bad) as RunOutcome)
    const e = await failure(renderSourceThumbnail(asset(), source(), options))
    expect(e.retryable).toBe(false)
    expect(e.message).toMatch(/材质/)
    expect(kitThumb).not.toHaveBeenCalled()
  })

  it('what three-kit throws goes up as it is', async () => {
    run.mockResolvedValue(ok())
    const own = Object.assign(new Error('nothing was drawn'), { retryable: false })
    kitThumb.mockRejectedValue(own)
    await expect(renderSourceThumbnail(asset(), source(), options)).rejects.toBe(own)
    expect(revoked).toEqual(['blob:test/1'])
  })

  it('a source with no model of its own: a placeholder with its file name, nothing run', async () => {
    const drawn: string[] = []
    const ctx = { fillStyle: '', font: '', textAlign: '', textBaseline: '', fillRect: vi.fn(), fillText: vi.fn((s: string) => { drawn.push(s) }), measureText: (s: string) => ({ width: s.length * 10 }) }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, type?: string) { cb(new Blob([`${this.width}x${this.height}`], { type })) })
    const lib = asset({ name: 'helpers.model.ts', tech: { hasModel: false, params: 0, imports: 0 } })
    const set: RenderedSet = await renderSourceThumbnail(lib, source(), options)
    expect(run).not.toHaveBeenCalled()
    expect(kitThumb).not.toHaveBeenCalled()
    expect(drawn).toEqual(['helpers.model.ts'])
    expect(set.thumb!.type).toBe('image/webp')
    expect(await textOf(set.thumb!)).toBe('512x512')
    expect(set.aspect).toBe(1)
    const summary = await renderSourceSummary(lib, source(), options)
    expect(await textOf(summary)).toBe('1024x1024')
    vi.restoreAllMocks()
  })
})

describe('renderSummary', () => {
  it('three-kit\'s summary of the GLB, as it is', async () => {
    run.mockResolvedValue(ok())
    const pic = new Blob(['sheet'], { type: 'image/webp' })
    let seen: AssetDetail | undefined
    kitSummary.mockImplementation(async (a, s, o) => { seen = a; expect(o).toBe(options); expect(new Uint8Array(await s.fetch())).toEqual(writeGlb(furniture())); return pic })
    await expect(renderSourceSummary(asset(), source(), options)).resolves.toBe(pic)
    expect(seen).toMatchObject({ name: 'stool.glb', format: 'model', path: SOURCE })
    expect(revoked).toEqual(['blob:test/1'])
  })

  it('a run that fails is not tried again', async () => {
    run.mockResolvedValue({ ok: false, error: { code: 'timeout', message: '运行超时', site: null, step: null }, steps: [], ms: 20000 })
    const e = await failure(renderSourceSummary(asset(), source(), options))
    expect(e.message).toBe('运行超时')
    expect(e.retryable).toBe(false)
  })
})
