import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi, ThumbnailOptions } from '@bowerbird/plugin-sdk/web'
import { renderSourceSummary, renderSourceThumbnail } from '../../agent/thumbnail'
import { ZH } from '../i18n'
import { READY_TIMEOUT_MS } from '../host'
import { disposeSharedSandbox } from '../run'

// Bypass the WebGL check, but exercise the real page sandbox and the render worker's error contract.
vi.mock('@bowerbird/three-kit/web/thumbnail', () => ({
  forWorker: (options: ThumbnailOptions, work: (shell: ShellApi) => Promise<unknown>) => work(options.shell!)
}))

const asset = { id: 'a', name: 'chair.model.ts', path: 'chair.model.ts' } as AssetDetail
const source = { fetch: async () => new TextEncoder().encode('export default {}').buffer } as FileSource
const shell = {
  library: { id: 'test' },
  api: { plugins: { routeUrl: () => '/sandbox', librarySettings: async () => ({ values: {} }) } }
} as unknown as ShellApi

beforeEach(() => {
  document.documentElement.lang = 'en'
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () => ({ ok: true, text: async () => 'WORKER' }))
})
afterEach(() => {
  document.documentElement.lang = 'zh-CN'
  disposeSharedSandbox()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('a sandbox page that never loads leaves the thumbnail retryable', async () => {
  const check = expect(renderSourceThumbnail(asset, source, { shell })).rejects.toMatchObject({
    retryable: true, message: expect.stringMatching(/沙箱页面没有加载出来.*浏览器扩展.*网络策略.*重试/),
    errorI18n: {
      source: expect.stringContaining('沙箱页面没有加载出来'),
      translations: { en: expect.stringContaining('did not load'), ja: expect.stringContaining('サンドボックス'), ko: expect.stringContaining('샌드박스') }
    }
  })
  await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS)
  await check
})

it.each([
  ['timeout', false, 'thumbnail'],
  ['timeout', false, 'summary'],
  ['worker', true, 'thumbnail'],
  ['sandbox-unsafe', true, 'thumbnail'],
  ['syntax', false, 'thumbnail'],
  ['thrown', false, 'thumbnail']
] as const)('a %s failure reaches the renderer with retryable=%s (%s)', async (code, retryable, kind) => {
  const render = kind === 'summary' ? renderSourceSummary : renderSourceThumbnail
  // escape.model.ts throws from build() after the sandbox blocked access. A failed sandbox self-check
  // (sandbox-unsafe) happens before any source runs and is a different failure.
  const site = code === 'thrown' ? { file: 'modeling/escape.model.ts', line: 37, column: 5 } : null
  const detail = code === 'sandbox-unsafe' ? ZH['sandbox.unsafe'].replace('{reason}', 'XMLHttpRequest 没被拦住')
    : site ? 'XMLHttpRequest 拦住了' : 'failure {detail} $&'
  const check = expect(render(asset, source, { shell })).rejects.toMatchObject({
    retryable,
    ...(code === 'worker' || code === 'timeout' || code === 'sandbox-unsafe' ? { errorI18n: {
      source: expect.stringContaining(code === 'worker' ? '沙箱的 Worker' : code === 'timeout' ? '运行超时' : '沙箱的断网'),
      translations: {
        en: expect.stringContaining(code === 'worker' ? detail : code === 'timeout' ? '20 s' : 'Access was allowed through XMLHttpRequest'),
        ja: expect.stringMatching(/[ぁ-ん]/), ko: expect.stringMatching(/[가-힣]/)
      }
    } } : { message: site ? 'modeling/escape.model.ts:37:5 XMLHttpRequest 拦住了' : detail })
  })
  await vi.advanceTimersByTimeAsync(0)
  const frame = document.querySelector('iframe')!.contentWindow!
  const say = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: frame }))
  frame.postMessage = message => {
    if (message.type !== 'run') return
    const error = { code, message: detail, site, step: null }
    say({ type: 'result', id: message.id, outcome: { ok: false, error, steps: [], ms: 1, retryable: !retryable } })
  }
  say({ type: 'ready' })
  await check
})
