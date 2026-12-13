/**
 * The sandbox frame's script (src/server/sandbox/page.ts) run against stand-ins for the frame's window, Worker, Blob
 * and URL: what it answers to each message of protocol.ts. The real thing (a page with its own policy in a sandboxed
 * frame) is e2e/tests/m-modeling-sandbox.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sandboxPage } from '../../../server/sandbox/page'

const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(sandboxPage())![1]!

interface Posted { message: Record<string, unknown>; origin: string; transfer: unknown[] }

class FakeWorker {
  static all: FakeWorker[] = []
  posted: Array<{ data: unknown; transfer: unknown[] }> = []
  terminated = false
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: { message: string; preventDefault(): void }) => void) | null = null
  onmessageerror: (() => void) | null = null
  constructor(readonly url: string) { FakeWorker.all.push(this) }
  postMessage(data: unknown, transfer: unknown[] = []) { this.posted.push({ data, transfer }) }
  terminate() { this.terminated = true }
}

class FakeBlob {
  constructor(readonly parts: unknown[], readonly options: { type?: string }) {}
}

/** Runs the frame's script in a frame (or a top-level page) of its own and hands back what it can be told and said. */
function frame(opts: { topLevel?: boolean } = {}) {
  const toParent: Posted[] = []
  const host = { postMessage: (message: Record<string, unknown>, origin: string, transfer: unknown[] = []) => { toParent.push({ message, origin, transfer }) } }
  const listeners: Array<(e: { source: unknown; data: unknown }) => void> = []
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: { source: unknown; data: unknown }) => void) => { if (type === 'message') listeners.push(fn) }
  }
  win.parent = opts.topLevel ? win : host
  const blobs: FakeBlob[] = []
  const url = { createObjectURL: (b: FakeBlob) => { blobs.push(b); return `blob:null/${blobs.length}` }, revokeObjectURL: () => {} }
  // the script is a fixed string served as the frame's page; running it here is how its behaviour is tested
  new Function('window', 'Worker', 'URL', 'Blob', SCRIPT)(win, FakeWorker, url, FakeBlob)
  const say = (data: unknown, source: unknown = host) => { for (const fn of listeners) fn({ source, data }) }
  return { host, win, toParent, listeners, blobs, say }
}

const INPUT = () => ({
  entry: 'a.model.ts',
  sources: { 'a.model.ts': 'export default 1' },
  files: { 'oak.png': new Uint8Array([1, 2, 3]), 'base.glb': new Uint8Array([4]) }
})

beforeEach(() => { FakeWorker.all = []; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the sandbox frame script', () => {
  it('as a top-level page it does nothing: no ready, no listener', () => {
    const f = frame({ topLevel: true })
    expect(f.listeners).toHaveLength(0)
    expect(f.toParent).toHaveLength(0)
  })

  it('in a frame it says ready to its parent once, with the target origin *', () => {
    const f = frame()
    expect(f.toParent).toEqual([{ message: { type: 'ready' }, origin: '*', transfer: [] }])
    expect(f.listeners).toHaveLength(1)
  })

  it('takes the worker text from init and runs each input in a new Worker, typed arrays transferred', () => {
    const f = frame()
    f.say({ type: 'init', worker: 'WORKER TEXT' })
    expect(f.blobs).toHaveLength(1)
    expect(f.blobs[0]!.parts).toEqual(['WORKER TEXT'])
    expect(f.blobs[0]!.options.type).toBe('text/javascript')
    const input = INPUT()
    f.say({ type: 'run', id: 7, input, timeoutMs: 5000 })
    expect(FakeWorker.all).toHaveLength(1)
    const w = FakeWorker.all[0]!
    expect(w.url).toBe('blob:null/1')
    expect(w.posted).toHaveLength(1)
    expect(w.posted[0]!.data).toBe(input)
    expect(new Set(w.posted[0]!.transfer)).toEqual(new Set([input.files['oak.png'].buffer, input.files['base.glb'].buffer]))
    f.say({ type: 'run', id: 8, input: INPUT(), timeoutMs: 5000 })
    expect(FakeWorker.all).toHaveLength(2)
  })

  it('sends the Worker\'s answer to the parent with the run\'s id, transferred, and ends that Worker', () => {
    const f = frame()
    f.say({ type: 'init', worker: 'W' })
    f.say({ type: 'run', id: 3, input: INPUT(), timeoutMs: 5000 })
    const w = FakeWorker.all[0]!
    const positions = new Float32Array(9)
    const outcome = { ok: true, model: { nodes: [{ mesh: { positions } }] }, steps: [], ms: 4 }
    w.onmessage!({ data: outcome })
    expect(w.terminated).toBe(true)
    const last = f.toParent.at(-1)!
    expect(last.message).toEqual({ type: 'result', id: 3, outcome })
    expect(last.origin).toBe('*')
    expect(last.transfer).toEqual([positions.buffer])
    // a second message from that Worker is not passed on, and its timer is gone
    w.onmessage!({ data: { ok: true } })
    vi.advanceTimersByTime(10_000)
    expect(f.toParent).toHaveLength(2)
  })

  it('a Worker that fails on its own is a worker result', () => {
    const f = frame()
    f.say({ type: 'init', worker: 'W' })
    f.say({ type: 'run', id: 4, input: INPUT(), timeoutMs: 5000 })
    const w = FakeWorker.all[0]!
    const preventDefault = vi.fn()
    w.onerror!({ message: 'Uncaught RangeError: out of memory', preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(w.terminated).toBe(true)
    expect(f.toParent.at(-1)!.message).toMatchObject({
      type: 'result', id: 4,
      outcome: { ok: false, error: { code: 'worker', message: 'Uncaught RangeError: out of memory', site: null, step: null }, steps: [] }
    })
  })

  it('a Worker still going at the time limit is ended, and the answer is timeout', () => {
    const f = frame()
    f.say({ type: 'init', worker: 'W' })
    f.say({ type: 'run', id: 5, input: INPUT(), timeoutMs: 2000 })
    const w = FakeWorker.all[0]!
    vi.advanceTimersByTime(1999)
    expect(w.terminated).toBe(false)
    expect(f.toParent).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(w.terminated).toBe(true)
    const outcome = f.toParent.at(-1)!.message.outcome as { ok: boolean; error: { code: string }; ms: number }
    expect(f.toParent.at(-1)!.message.id).toBe(5)
    expect(outcome.ok).toBe(false)
    expect(outcome.error.code).toBe('timeout')
    expect(typeof outcome.ms).toBe('number')
  })

  it('cancel ends that Worker and says nothing', () => {
    const f = frame()
    f.say({ type: 'init', worker: 'W' })
    f.say({ type: 'run', id: 6, input: INPUT(), timeoutMs: 2000 })
    f.say({ type: 'run', id: 9, input: INPUT(), timeoutMs: 2000 })
    const [w6, w9] = FakeWorker.all
    f.say({ type: 'cancel', id: 6 })
    expect(w6!.terminated).toBe(true)
    expect(w9!.terminated).toBe(false)
    w6!.onmessage!({ data: { ok: true } })
    vi.advanceTimersByTime(1999)
    expect(f.toParent).toHaveLength(1)
  })

  it('listens to its parent only', () => {
    const f = frame()
    const stranger = { postMessage: () => {} }
    f.say({ type: 'init', worker: 'EVIL' }, stranger)
    f.say({ type: 'run', id: 1, input: INPUT(), timeoutMs: 1000 }, stranger)
    f.say({ type: 'run', id: 1, input: INPUT(), timeoutMs: 1000 }, null)
    expect(f.blobs).toHaveLength(0)
    expect(FakeWorker.all).toHaveLength(0)
    expect(f.toParent).toHaveLength(1)
  })

  it('a run before init is answered as a sandbox failure, without a Worker', () => {
    const f = frame()
    f.say({ type: 'run', id: 2, input: INPUT(), timeoutMs: 1000 })
    expect(FakeWorker.all).toHaveLength(0)
    expect(f.toParent.at(-1)!.message).toMatchObject({ type: 'result', id: 2, outcome: { ok: false, error: { code: 'sandbox' } } })
  })

  it('ignores messages that are not of the protocol', () => {
    const f = frame()
    for (const data of [null, 'run', 42, { type: 'run' }, { type: 'init', worker: 3 }, { type: 'cancel' }, { type: 'what' }]) f.say(data)
    expect(f.blobs).toHaveLength(0)
    expect(FakeWorker.all).toHaveLength(0)
    expect(f.toParent).toHaveLength(1)
  })
})
