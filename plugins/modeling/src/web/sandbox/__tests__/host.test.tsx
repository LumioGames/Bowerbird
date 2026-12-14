/**
 * host.ts against a stand-in frame: jsdom makes the <iframe> (it loads nothing), the test plays the frame's part by
 * reading what the host posts to the frame's window and posting `ready` / `result` from that window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { createSandbox, FRAME_GRACE_MS, READY_TIMEOUT_MS, type Sandbox } from '../host'

const PAGE = '/api/v1/plugins/bowerbird.modeling/sandbox?library=lib-1'
const WORKER = 'http://127.0.0.1/api/v1/plugins/bowerbird.modeling/sandbox-worker.js'

const INPUT: RunInput = { entry: 'a.model.ts', sources: { 'a.model.ts': 'export default 1' }, files: { 'oak.png': new Uint8Array([1, 2]) } }

const FAILED: RunOutcome = { ok: false, error: { code: 'NAME-005', message: '没有叫 top 的面', site: { file: 'a.model.ts', line: 3, column: 5 }, step: 1, names: ['side'], closest: 'side' }, steps: [], ms: 3 }
const BUILT: RunOutcome = {
  ok: true,
  model: {
    name: 'a', params: {},
    nodes: [{ name: 'a', path: 'a', parent: null, kind: 'group', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], mesh: null, material: null, joint: null }],
    materials: [], images: [], bounds: { min: [0, 0, 0], max: [1, 1, 1] }
  },
  steps: [{ index: 0, op: 'box', label: "box('a', 1, 1, 1)", site: { file: 'a.model.ts', line: 2, column: 3 }, parts: ['a'] }],
  paramsSpec: {}, warnings: [], ms: 9
}

interface Posted { message: Record<string, unknown>; origin: string }

let sandbox: Sandbox
let fetches: string[]

beforeEach(() => {
  vi.useFakeTimers()
  fetches = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetches.push(String(url)); return { ok: true, status: 200, text: async () => 'WORKER TEXT' } }))
  sandbox = createSandbox({ pageUrl: PAGE, workerUrl: WORKER })
})
afterEach(() => {
  sandbox.dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const frames = () => [...document.querySelectorAll('iframe')]

/** The one frame the host made, with what the host posts to it from now on. */
function theFrame(): { iframe: HTMLIFrameElement; posted: Posted[]; say(data: unknown): void } {
  const all = frames()
  expect(all).toHaveLength(1)
  const iframe = all[0]!
  const posted: Posted[] = []
  ;(iframe.contentWindow as unknown as { postMessage: unknown }).postMessage = (message: Record<string, unknown>, origin: string) => { posted.push({ message, origin }) }
  const say = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow }))
  return { iframe, posted, say }
}

/** Lets promises run (fake timers hold everything else). */
const settle = () => vi.advanceTimersByTimeAsync(0)

/** A run that has been posted to a ready frame. */
async function started(opts?: Parameters<Sandbox['run']>[1]) {
  const result = sandbox.run(INPUT, opts)
  const f = theFrame()
  f.say({ type: 'ready' })
  await settle()
  const run = f.posted.find(p => p.message.type === 'run')!
  expect(run).toBeTruthy()
  return { result, ...f, id: run.message.id as number }
}

describe('createSandbox', () => {
  it('makes one hidden frame, sandbox="allow-scripts" and nothing more, at the page address, on first use only', async () => {
    expect(frames()).toHaveLength(0)
    void sandbox.run(INPUT)
    const [iframe] = frames()
    expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe!.getAttribute('src')).toBe(PAGE)
    expect(iframe!.style.display).toBe('none')
    expect(iframe!.getAttribute('aria-hidden')).toBe('true')
  })

  it('waits for ready before it sends init (the worker text), then the run; target origin *', async () => {
    const result = sandbox.run(INPUT, { timeoutMs: 5000 })
    const f = theFrame()
    await settle()
    expect(fetches).toEqual([WORKER])
    expect(f.posted).toEqual([])                                  // the worker text is here, the frame has not said ready
    f.say({ type: 'ready' })
    await settle()
    expect(f.posted.map(p => p.message.type)).toEqual(['init', 'run'])
    expect(f.posted[0]).toEqual({ message: { type: 'init', worker: 'WORKER TEXT' }, origin: '*' })
    expect(f.posted[1]!.origin).toBe('*')
    expect(f.posted[1]!.message).toMatchObject({ type: 'run', input: INPUT, timeoutMs: 5000 })
    f.say({ type: 'result', id: f.posted[1]!.message.id, outcome: BUILT })
    await expect(result).resolves.toEqual(BUILT)
  })

  it('runs the next input in the same frame without another init', async () => {
    const first = await started()
    first.say({ type: 'result', id: first.id, outcome: FAILED })
    await expect(first.result).resolves.toEqual(FAILED)
    const second = sandbox.run(INPUT)
    await settle()
    expect(frames()).toHaveLength(1)
    expect(first.posted.map(p => p.message.type)).toEqual(['init', 'run', 'run'])
    const id = first.posted[2]!.message.id
    expect(id).not.toBe(first.id)
    first.say({ type: 'result', id, outcome: BUILT })
    await expect(second).resolves.toEqual(BUILT)
    expect(fetches).toHaveLength(1)
  })

  it('no ready within 10 s: a sandbox result that says the page did not load and to enable the plugin', async () => {
    const result = sandbox.run(INPUT)
    const f = theFrame()
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1)
    expect(f.posted).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    const out = await result
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error.code).toBe('sandbox')
    expect(out.error.message).toContain('沙箱页面没有加载出来')
    expect(out.error.message).toContain('启用建模插件')
    expect(frames()).toHaveLength(0)                              // given up; the next run tries again
    void sandbox.run(INPUT)
    expect(frames()).toHaveLength(1)
  })

  it('the frame silent for the run\'s limit and 2 s more: timeout, and the frame is pulled down and made again', async () => {
    const r = await started({ timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000 + FRAME_GRACE_MS - 1)
    let done = false
    void r.result.then(() => { done = true })
    await settle()
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const out = await r.result
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error.code).toBe('timeout')
    expect(out.error.message).toContain('运行超时')
    expect(out.error.message).toContain('1 秒')
    const now = frames()
    expect(now).toHaveLength(1)
    expect(now[0]).not.toBe(r.iframe)
    expect(r.iframe.isConnected).toBe(false)
  })

  it('the frame\'s own timeout and worker failure are worded here', async () => {
    const a = await started({ timeoutMs: 2000 })
    a.say({ type: 'result', id: a.id, outcome: { ok: false, error: { code: 'timeout', message: '运行超时', site: null, step: null }, steps: [], ms: 2001 } })
    const out = await a.result
    expect(!out.ok && out.error.message).toContain('运行超时：2 秒内没有做完')
    const b = sandbox.run(INPUT)
    await settle()
    const id = a.posted.at(-1)!.message.id
    a.say({ type: 'result', id, outcome: { ok: false, error: { code: 'worker', message: 'Uncaught RangeError', site: null, step: null }, steps: [], ms: 5 } })
    const out2 = await b
    expect(out2.ok).toBe(false)
    if (out2.ok) return
    expect(out2.error.code).toBe('worker')
    expect(out2.error.message).toContain('Uncaught RangeError')
    expect(out2.error.message).toContain('Worker 出错停下了')
  })

  it('does not take messages from other windows', async () => {
    const result = sandbox.run(INPUT)
    const f = theFrame()
    const other = document.createElement('iframe')
    document.body.appendChild(other)
    for (const source of [window, other.contentWindow, null]) {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'ready' }, source: source as Window | null }))
    }
    await settle()
    expect(f.posted).toEqual([])
    f.say({ type: 'ready' })
    await settle()
    const id = f.posted.find(p => p.message.type === 'run')!.message.id
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'result', id, outcome: BUILT }, source: window }))
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'result', id, outcome: BUILT }, source: other.contentWindow }))
    f.say({ type: 'result', id: (id as number) + 100, outcome: BUILT })
    let done = false
    void result.then(() => { done = true })
    await settle()
    expect(done).toBe(false)
    f.say({ type: 'result', id, outcome: FAILED })
    await expect(result).resolves.toEqual(FAILED)
  })

  it('what is not an outcome is dropped as a worker failure', async () => {
    const r = await started()
    r.say({ type: 'result', id: r.id, outcome: { ok: true, model: { name: 'fake' }, steps: [], ms: 1 } })
    const out = await r.result
    expect(out).toMatchObject({ ok: false, error: { code: 'worker' } })
    expect(!out.ok && out.error.message).toContain('结果不完整')
  })

  it('signal: cancel is sent with the run\'s id and the answer is cancelled', async () => {
    const ac = new AbortController()
    const r = await started({ signal: ac.signal })
    ac.abort()
    const out = await r.result
    expect(out).toMatchObject({ ok: false, error: { code: 'cancelled' }, steps: [] })
    expect(r.posted.at(-1)).toEqual({ message: { type: 'cancel', id: r.id }, origin: '*' })
    r.say({ type: 'result', id: r.id, outcome: BUILT })           // too late: nobody is waiting
    await settle()
    expect(frames()).toHaveLength(1)
  })

  it('signal aborted while the frame loads, or before: cancelled, nothing run', async () => {
    const ac = new AbortController()
    const result = sandbox.run(INPUT, { signal: ac.signal })
    const f = theFrame()
    ac.abort()
    await expect(result).resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
    f.say({ type: 'ready' })
    await settle()
    expect(f.posted.map(p => p.message.type)).toEqual(['init'])
    await expect(sandbox.run(INPUT, { signal: ac.signal })).resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
  })

  it('dispose pulls the frame down and answers what was waiting as cancelled', async () => {
    const r = await started()
    sandbox.dispose()
    await expect(r.result).resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
    expect(frames()).toHaveLength(0)
  })

  it('the worker text that cannot be read: a sandbox result, and it is read again next time', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetches.push(String(url)); return { ok: false, status: 404, text: async () => '' } }))
    const result = sandbox.run(INPUT)
    const f = theFrame()
    f.say({ type: 'ready' })
    const out = await result
    expect(out).toMatchObject({ ok: false, error: { code: 'sandbox' } })
    expect(!out.ok && out.error.message).toContain('404')
    expect(frames()).toHaveLength(0)
    void sandbox.run(INPUT)
    await settle()
    expect(fetches).toHaveLength(2)
  })
})
