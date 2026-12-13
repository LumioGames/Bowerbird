/**
 * runSource: the page's one sandbox, the input gathered from the library, the time limit from the plugin's library
 * settings. The frame is played by the test (see host.test.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import type { RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { forgetFolders } from '@bowerbird/three-kit/web/lookdev/catalog'
import { disposeSharedSandbox, runSource, sandboxPageUrl, sandboxWorkerUrl } from '../run'

const DONE: RunOutcome = { ok: false, error: { code: 'NAME-005', message: 'x', site: null, step: 0 }, steps: [], ms: 1 }

function shell(settings: () => Promise<{ values: Record<string, unknown> }>, libraryId = 'lib/1'): ShellApi {
  return {
    library: { id: libraryId, name: 'x', isLocal: true, versionStore: null, hasCreators: false },
    lookdevContributions: () => [],
    api: {
      plugins: {
        routeUrl: (id: string, path: string) => `/api/v1/plugins/${id}/${path}`,
        librarySettings: vi.fn(async () => settings())
      },
      search: async () => ({ items: [] }),
      assets: { get: async () => { throw new Error('nothing to get') } }
    }
  } as unknown as ShellApi
}

const asset = { id: 'a1', path: 'furniture/stool.model.ts' } as AssetDetail
const TEXT = "import { defineModel } from 'bowerbird:modeling'\nexport default defineModel({ name: 'stool', build() { return null } })\n"

let fetches: string[]
beforeEach(() => {
  forgetFolders()
  fetches = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetches.push(String(url)); return { ok: true, status: 200, text: async () => 'WORKER' } }))
})
afterEach(() => {
  disposeSharedSandbox()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

/** Plays the frame: says ready, collects what the page posts. */
async function playFrame() {
  await vi.waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(1))
  const iframe = document.querySelector('iframe')!
  const posted: Array<Record<string, unknown>> = []
  ;(iframe.contentWindow as unknown as { postMessage: unknown }).postMessage = (m: Record<string, unknown>) => { posted.push(m) }
  const say = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow }))
  say({ type: 'ready' })
  return { iframe, posted, say }
}

describe('runSource', () => {
  it('the sandbox page is the plugin route with this library; the worker sits next to the web module', () => {
    const s = shell(async () => ({ values: {} }), 'lib/1 ü')
    expect(sandboxPageUrl(s)).toBe('/api/v1/plugins/bowerbird.modeling/sandbox?library=lib%2F1%20%C3%BC')
    expect(sandboxWorkerUrl()).toMatch(/\/sandbox-worker\.js$/)
    expect(new URL(sandboxWorkerUrl()).pathname.endsWith('/src/web/sandbox/sandbox-worker.js')).toBe(true)
  })

  it('runs the text in the page\'s sandbox with the library\'s time limit, params and step', async () => {
    const s = shell(async () => ({ values: { runTimeoutSeconds: 7 } }))
    const result = runSource(s, asset, TEXT, { params: { h: 0.4 }, untilStep: 2 })
    const f = await playFrame()
    expect(f.iframe.getAttribute('src')).toBe('/api/v1/plugins/bowerbird.modeling/sandbox?library=lib%2F1')
    await vi.waitFor(() => expect(f.posted.map(m => m.type)).toEqual(['init', 'run']))
    expect(fetches).toEqual([sandboxWorkerUrl()])
    const run = f.posted[1]!
    expect(run.timeoutMs).toBe(7000)
    expect(run.input).toEqual({ entry: asset.path, sources: { [asset.path]: TEXT }, files: {}, params: { h: 0.4 }, untilStep: 2 })
    f.say({ type: 'result', id: run.id, outcome: DONE })
    await expect(result).resolves.toEqual(DONE)
  })

  it.each([
    ['not a number', async () => ({ values: { runTimeoutSeconds: 'soon' } })],
    ['not set', async () => ({ values: {} })],
    ['not readable', async () => { throw new Error('offline') }]
  ])('the time limit is 20 seconds when the setting is %s', async (_what, settings) => {
    const result = runSource(shell(settings), asset, TEXT)
    const f = await playFrame()
    await vi.waitFor(() => expect(f.posted.map(m => m.type)).toEqual(['init', 'run']))
    expect(f.posted[1]!.timeoutMs).toBe(20_000)
    expect(f.posted[1]!.input).toEqual({ entry: asset.path, sources: { [asset.path]: TEXT }, files: {} })
    f.say({ type: 'result', id: f.posted[1]!.id, outcome: DONE })
    await result
  })

  it('one sandbox for the page: a second run uses the same frame', async () => {
    const s = shell(async () => ({ values: {} }))
    const first = runSource(s, asset, TEXT)
    const f = await playFrame()
    await vi.waitFor(() => expect(f.posted).toHaveLength(2))
    f.say({ type: 'result', id: f.posted[1]!.id, outcome: DONE })
    await first
    const second = runSource(s, asset, TEXT)
    await vi.waitFor(() => expect(f.posted).toHaveLength(3))
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
    f.say({ type: 'result', id: f.posted[2]!.id, outcome: DONE })
    await expect(second).resolves.toEqual(DONE)
  })

  it('files the source names that are not there: missing-file listing them, and nothing is run', async () => {
    const text = "import { defineMaterial } from 'bowerbird:modeling'\nimport { leg } from './legs.model.ts'\nexport const m = defineMaterial('oak', { colorMap: './oak.png' })\n"
    const out = await runSource(shell(async () => ({ values: {} })), asset, text)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error.code).toBe('missing-file')
    expect(out.error.message).toContain('furniture/legs.model.ts')
    expect(out.error.message).toContain('furniture/oak.png')
    expect(out.steps).toEqual([])
    expect(document.querySelectorAll('iframe')).toHaveLength(0)
  })

  it('an aborted signal is a cancelled outcome', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(runSource(shell(async () => ({ values: {} })), asset, TEXT, { signal: ac.signal }))
      .resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
  })
})
