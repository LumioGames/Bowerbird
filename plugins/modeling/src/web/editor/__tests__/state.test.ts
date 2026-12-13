/**
 * The editor's state (state.ts), with the run, the save and the product written by fakes: every action, the half
 * second after an edit, a later run voiding an earlier one, writing a parameter back, saving with and without a good
 * run, a product that cannot be written, and the source changed elsewhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuiltModel, ModelError, RunOutcome, StepRecord } from '@bowerbird/modeling-kernel/contract'
import { createEditorStore, EDIT_DELAY_MS, type EditorDeps, type EditorStore, type ProductWritten, type RunRequest } from '../state'

const SOURCE = [
  "import { defineModel, box } from 'bowerbird:modeling'",
  'export default defineModel({',
  "  name: 'stool',",
  '  params: {',
  '    height: { default: 0.45, min: 0.3, max: 0.6 },',
  '    seat: { default: 0.32, min: 0.2, max: 0.5 },',
  '  },',
  '  build(p) {',
  "    return box('leg', 0.03, p.height, 0.03)",
  '  },',
  '})',
  ''
].join('\n')

/** A source with no default model (a material library): `readSourceInfo(...).hasDefaultModel` is false. */
const NO_MODEL = [
  "import { defineMaterial } from 'bowerbird:modeling'",
  "export const oak = defineMaterial({ name: 'oak', color: '#a0522d' })",
  ''
].join('\n')

const model = (name: string): BuiltModel => ({ name, params: {}, nodes: [], materials: [], images: [], bounds: { min: [0, 0, 0], max: [1, 1, 1] } }) as unknown as BuiltModel
const step = (index: number, line: number): StepRecord => ({ index, op: 'box', label: `box(${index})`, site: { file: 'm/stool.model.ts', line, column: 5 }, parts: ['leg'] })
const SPEC = { height: { default: 0.45, min: 0.3, max: 0.6 }, seat: { default: 0.32, min: 0.2, max: 0.5 } }
const ok = (name = 'stool', steps: StepRecord[] = [step(0, 9), step(1, 10)]): RunOutcome => ({ ok: true, model: model(name), steps, paramsSpec: SPEC, warnings: [], ms: 1 })
const fail = (message = 'NAME-005: no edge called topp', step: number | null = 1): RunOutcome => {
  const error: ModelError = { code: 'NAME-005', message, site: { file: 'm/stool.model.ts', line: 10, column: 3 }, step }
  return { ok: false, error, steps: [], ms: 1 }
}

interface Call { text: string; opts: RunRequest; resolve(o: RunOutcome): void }

/** A run that answers when the test says so; every call is kept. */
function fakes(answer?: (text: string, opts: RunRequest) => RunOutcome | undefined) {
  const calls: Call[] = []
  const saved: string[] = []
  const products: BuiltModel[] = []
  const deps: EditorDeps & { saveSource: ReturnType<typeof vi.fn>; writeProduct: ReturnType<typeof vi.fn> } = {
    run: (text, opts) => new Promise<RunOutcome>(resolve => {
      calls.push({ text, opts, resolve })
      const now = answer?.(text, opts)
      if (now) resolve(now)
    }),
    saveSource: vi.fn(async (text: string) => { saved.push(text) }),
    writeProduct: vi.fn(async (m: BuiltModel): Promise<ProductWritten> => { products.push(m); return { outcome: 'registered', path: 'm/stool.glb' } })
  }
  return { deps, calls, saved, products }
}

/** Let the promises in flight settle (timers stay as they are). */
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

let store: EditorStore | null = null
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { store?.dispose(); store = null; vi.useRealTimers() })

describe('editor state', () => {
  it('load: the text is the saved text, and it runs once with nothing changed', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    expect(store.getState()).toMatchObject({ text: SOURCE, savedText: SOURCE, running: true, step: null })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]!.text).toBe(SOURCE)
    expect(f.calls[0]!.opts.params).toBeUndefined()
    expect(f.calls[0]!.opts.untilStep).toBeUndefined()
    await settle()
    const s = store.getState()
    expect(s.running).toBe(false)
    expect(s.outcome?.ok).toBe(true)
    expect(s.lastGood).toBe(s.outcome)
    expect(s.steps.map(x => x.index)).toEqual([0, 1])
  })

  it('edit: runs half a second after the last change; three edits in a row run only the last', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + '// a\n')
    vi.advanceTimersByTime(200)
    store.edit(SOURCE + '// ab\n')
    vi.advanceTimersByTime(200)
    store.edit(SOURCE + '// abc\n')
    expect(store.getState().text).toBe(SOURCE + '// abc\n')
    vi.advanceTimersByTime(EDIT_DELAY_MS - 1)
    expect(f.calls).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1]!.text).toBe(SOURCE + '// abc\n')
    await settle()
    expect(store.getState().savedText).toBe(SOURCE)
  })

  it('a later run voids an earlier one: its signal is aborted and what it answers is dropped', async () => {
    const f = fakes()
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    store.setParam('height', 0.5)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[0]!.opts.signal.aborted).toBe(true)
    expect(f.calls[1]!.opts.signal.aborted).toBe(false)
    f.calls[1]!.resolve(ok('second'))
    await settle()
    f.calls[0]!.resolve(ok('first'))
    await settle()
    const s = store.getState()
    expect(s.outcome?.ok && s.outcome.model.name).toBe('second')
    expect(s.running).toBe(false)
  })

  it('setParam runs at once with the parameters; resetParams drops them', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.setParam('height', 0.5)
    expect(store.getState().paramValues).toEqual({ height: 0.5 })
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1]!.opts.params).toEqual({ height: 0.5 })
    await settle()
    store.resetParams()
    expect(store.getState().paramValues).toEqual({})
    expect(f.calls).toHaveLength(3)
    expect(f.calls[2]!.opts.params).toBeUndefined()
  })

  it('a parameter the source no longer declares, or out of its range, is not sent', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.setParam('height', 0.5)
    store.setParam('gone', 3)
    expect(f.calls.at(-1)!.opts.params).toEqual({ height: 0.5 })
    store.edit(SOURCE.replace('max: 0.6', 'max: 0.48'))
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    expect(f.calls.at(-1)!.opts.params).toBeUndefined()
  })

  it('writeBack: the default in the text becomes the tried value — only that number changes — and the change is cleared', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.setParam('height', 0.5)
    store.setParam('seat', 0.4)
    await settle()
    const runs = f.calls.length
    store.writeBack('height')
    const s = store.getState()
    expect(s.text).toBe(SOURCE.replace('default: 0.45', 'default: 0.5'))
    expect(s.text.length).toBe(SOURCE.length - 1)
    expect(s.paramValues).toEqual({ seat: 0.4 })
    expect(s.savedText).toBe(SOURCE)
    expect(f.calls).toHaveLength(runs + 1)
    expect(f.calls.at(-1)!.text).toBe(s.text)
    expect(f.calls.at(-1)!.opts.params).toEqual({ seat: 0.4 })
  })

  it('writeBack of a default that is not a plain number leaves the text and says so', async () => {
    const text = SOURCE.replace('default: 0.45', 'default: 0.4 + 0.05')
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(text)
    await settle()
    store.setParam('height', 0.5)
    store.writeBack('height')
    const s = store.getState()
    expect(s.text).toBe(text)
    expect(s.paramValues).toEqual({ height: 0.5 })
    expect(s.notice).toMatchObject({ kind: 'write-back-failed', name: 'height' })
  })

  it('goToStep runs up to that step; null runs to the end; the step list stays the one of the full run', async () => {
    const f = fakes((_t, o) => (o.untilStep === 0 ? ok('stool', [step(0, 9)]) : ok()))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.goToStep(0)
    expect(store.getState().step).toBe(0)
    expect(f.calls.at(-1)!.opts.untilStep).toBe(0)
    await settle()
    expect(store.getState().steps.map(x => x.index)).toEqual([0, 1])
    store.goToStep(null)
    expect(store.getState().step).toBeNull()
    expect(f.calls.at(-1)!.opts.untilStep).toBeUndefined()
  })

  it('an edit goes back to the end', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.goToStep(1)
    store.edit(SOURCE + ' ')
    expect(store.getState().step).toBeNull()
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    expect(f.calls.at(-1)!.opts.untilStep).toBeUndefined()
  })

  it('select, toggleHidden and setSolo', () => {
    store = createEditorStore(fakes(() => ok()).deps)
    store.select('seat')
    expect(store.getState().selected).toBe('seat')
    store.select(null)
    expect(store.getState().selected).toBeNull()
    store.toggleHidden('leg')
    expect([...store.getState().hidden]).toEqual(['leg'])
    store.toggleHidden('leg')
    expect([...store.getState().hidden]).toEqual([])
    store.setSolo('seat')
    expect(store.getState().solo).toBe('seat')
    store.setSolo(null)
    expect(store.getState().solo).toBeNull()
  })

  it('an error keeps the last good outcome', async () => {
    const f = fakes(t => (t.includes('topp') ? fail() : ok()))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    const good = store.getState().lastGood
    store.edit(SOURCE + "// 'topp'\n")
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await settle()
    const s = store.getState()
    expect(s.outcome?.ok).toBe(false)
    expect(s.lastGood).toBe(good)
  })

  it('a run that throws is an error outcome, not a stuck editor', async () => {
    const f = fakes()
    f.deps.run = async () => { throw new Error('collect failed') }
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    const s = store.getState()
    expect(s.running).toBe(false)
    expect(s.outcome).toMatchObject({ ok: false, error: { message: 'collect failed' } })
  })

  it('save: the source is written; with a good run of it the product is written from that run', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + ' ')
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await settle()
    const runs = f.calls.length
    await store.save()
    expect(f.saved).toEqual([SOURCE + ' '])
    expect(store.getState().savedText).toBe(SOURCE + ' ')
    expect(f.calls).toHaveLength(runs)
    expect(f.products).toHaveLength(1)
    expect(f.products[0]).toBe((store.getState().lastGood as Extract<RunOutcome, { ok: true }>).model)
    expect(store.getState().notice).toMatchObject({ kind: 'product', outcome: 'registered', path: 'm/stool.glb' })
  })

  it('save while trying parameters or a step: the product is made from a run of the source with its own defaults', async () => {
    const f = fakes((_t, o) => (o.params || o.untilStep !== undefined ? ok('tried') : ok('defaults')))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.setParam('height', 0.5)
    store.goToStep(0)
    await settle()
    await store.save()
    expect(f.calls.at(-1)!.opts.params).toBeUndefined()
    expect(f.calls.at(-1)!.opts.untilStep).toBeUndefined()
    expect(f.products.map(m => m.name)).toEqual(['defaults'])
    expect(store.getState().outcome?.ok && store.getState().outcome).toMatchObject({ model: { name: 'tried' } })
  })

  it('save when the run fails: only the source is saved, writeProduct is not called, and the notice says the product was left', async () => {
    const f = fakes(t => (t.includes('topp') ? fail('the sentence') : ok()))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + "// 'topp'\n")
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await settle()
    await store.save()
    expect(f.saved).toEqual([SOURCE + "// 'topp'\n"])
    expect(store.getState().savedText).toBe(SOURCE + "// 'topp'\n")
    expect(f.deps.writeProduct).not.toHaveBeenCalled()
    expect(store.getState().notice).toMatchObject({ kind: 'product-untouched', message: 'the sentence' })
  })

  it('save before the edit has run: the saved text is run for the product', async () => {
    const f = fakes(t => (t.includes('topp') ? fail() : ok()))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + "// 'topp'\n")
    await store.save()
    expect(f.calls.at(-1)!.text).toBe(SOURCE + "// 'topp'\n")
    expect(f.deps.writeProduct).not.toHaveBeenCalled()
  })

  it('writeProduct throws: the source stays saved, nothing is rolled back, and the notice has its sentence', async () => {
    const f = fakes(() => ok())
    f.deps.writeProduct.mockImplementation(() => { throw new Error('模型 stool 的部件 leg 没有三角形') })
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + ' ')
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await settle()
    await store.save()
    const s = store.getState()
    expect(s.savedText).toBe(SOURCE + ' ')
    expect(s.text).toBe(SOURCE + ' ')
    expect(s.notice).toMatchObject({ kind: 'product-failed', message: '模型 stool 的部件 leg 没有三角形' })
    expect(s.saving).toBe(false)
    expect(s.building).toBe(false)
  })

  it('a product of that name this source did not make is said as refused', async () => {
    const f = fakes(() => ok())
    f.deps.writeProduct.mockResolvedValue({ outcome: 'refused', path: 'm/stool.glb' })
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    await store.save()
    expect(store.getState().notice).toMatchObject({ kind: 'product', outcome: 'refused' })
  })

  it('the source cannot be saved: the saved text stays, no product, the notice says why', async () => {
    const f = fakes(() => ok())
    f.deps.saveSource.mockRejectedValue(new Error('disk full'))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + ' ')
    await store.save()
    expect(store.getState().savedText).toBe(SOURCE)
    expect(f.deps.writeProduct).not.toHaveBeenCalled()
    expect(store.getState().notice).toMatchObject({ kind: 'save-failed', message: 'disk full' })
  })

  it('rebuild: the product is made again from the saved source, not from unsaved changes', async () => {
    const f = fakes((t) => ok(t === SOURCE ? 'saved' : 'unsaved'))
    store = createEditorStore(f.deps)
    store.load(SOURCE)
    await settle()
    store.edit(SOURCE + ' ')
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await settle()
    await store.rebuild()
    expect(f.saved).toEqual([])
    expect(f.products.map(m => m.name)).toEqual(['saved'])
  })

  it('read-only (a past version): no edit, no save, no write-back', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps, { readOnly: true })
    store.load(SOURCE)
    await settle()
    store.edit('x')
    await store.save()
    store.setParam('height', 0.5)
    store.writeBack('height')
    expect(store.getState().text).toBe(SOURCE)
    expect(f.deps.saveSource).not.toHaveBeenCalled()
  })

  it('a source with no default model is never run; saving writes no product', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps, { hasModel: false })
    store.load(NO_MODEL)
    store.edit(NO_MODEL + ' ')
    vi.advanceTimersByTime(EDIT_DELAY_MS)
    await store.save()
    expect(f.calls).toHaveLength(0)
    expect(f.saved).toEqual([NO_MODEL + ' '])
    expect(f.deps.writeProduct).not.toHaveBeenCalled()
    expect(store.getState().notice).toMatchObject({ kind: 'saved' })
  })

  it('a source opened with no default model that gets one: the save that adds it makes the product', async () => {
    const f = fakes(() => ok())
    store = createEditorStore(f.deps, { hasModel: false })
    store.load(NO_MODEL)
    store.edit(SOURCE)
    await store.save()
    expect(f.saved).toEqual([SOURCE])
    expect(f.calls.map(c => c.text)).toEqual([SOURCE])
    expect(f.products).toHaveLength(1)
    expect(store.getState().notice).toMatchObject({ kind: 'product', outcome: 'registered' })
  })

  describe('products are made one at a time, in the order of the saves', () => {
    const A = SOURCE + '// a\n'
    const B = SOURCE + '// b\n'

    /** Runs of A and B answer when the test releases them (a release also answers a later call at once). */
    function gated() {
      const released = new Map<string, RunOutcome>()
      const f = fakes(t => (t === SOURCE ? ok('start') : released.get(t)))
      f.deps.writeProduct.mockImplementation(async (m: BuiltModel): Promise<ProductWritten> => { f.products.push(m); return { outcome: 'registered', path: `m/${m.name}.glb` } })
      const release = (t: string, o: RunOutcome) => { released.set(t, o); for (const c of f.calls) if (c.text === t) c.resolve(o) }
      return { f, release }
    }

    it('saved again while the first product is under way: the first, no longer the saved text, writes nothing; the second does', async () => {
      const { f, release } = gated()
      store = createEditorStore(f.deps)
      const notices: unknown[] = []
      store.subscribe(() => { const n = store!.getState().notice; if (n && n !== notices.at(-1)) notices.push(n) })
      store.load(SOURCE)
      await settle()
      store.edit(A)
      const saveA = store.save()                 // A has not run yet: its product needs a run of its own, which waits
      await settle()
      store.edit(B)
      const saveB = store.save()
      await settle()
      release(B, ok('b'))                        // the second save's run answers first…
      await settle()
      expect(store.getState().building).toBe(true)
      release(A, ok('a'))                        // …the first's after it
      await Promise.all([saveA, saveB])
      await settle()
      expect(f.saved).toEqual([A, B])
      expect(f.products.map(m => m.name)).toEqual(['b'])
      expect(notices).toEqual([expect.objectContaining({ kind: 'product', path: 'm/b.glb' })])
      expect(store.getState().building).toBe(false)
    })

    it('rebuild while a product is under way waits for it, then makes its own', async () => {
      const { f, release } = gated()
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      store.edit(A)
      const saveA = store.save()
      await settle()
      const rebuilt = store.rebuild()
      await settle()
      expect(f.calls.filter(c => c.text === A)).toHaveLength(1)   // not side by side
      release(A, ok('a'))
      await Promise.all([saveA, rebuilt])
      await settle()
      expect(f.calls.filter(c => c.text === A)).toHaveLength(2)
      expect(f.products.map(m => m.name)).toEqual(['a', 'a'])
      expect(store.getState().building).toBe(false)
    })
  })

  describe('the source changed elsewhere', () => {
    it('no unsaved changes: read again and run again', async () => {
      const f = fakes(() => ok())
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      const other = SOURCE.replace('0.45', '0.5')
      store.externalChange(other)
      const s = store.getState()
      expect(s).toMatchObject({ text: other, savedText: other, conflict: null })
      expect(f.calls.at(-1)!.text).toBe(other)
    })

    it('unsaved changes: nothing is overwritten, a prompt; using the disk one takes it and runs it', async () => {
      const f = fakes(() => ok())
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      store.edit(SOURCE + '// mine\n')
      const other = SOURCE.replace('0.45', '0.5')
      store.externalChange(other)
      expect(store.getState()).toMatchObject({ text: SOURCE + '// mine\n', savedText: SOURCE, conflict: other })
      store.resolveConflict('disk')
      expect(store.getState()).toMatchObject({ text: other, savedText: other, conflict: null })
      vi.advanceTimersByTime(EDIT_DELAY_MS)
      expect(f.calls.at(-1)!.text).toBe(other)
    })

    it('unsaved changes, keeping mine: the text stays, the disk one is what is saved now', async () => {
      const f = fakes(() => ok())
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      store.edit(SOURCE + '// mine\n')
      const other = SOURCE.replace('0.45', '0.5')
      store.externalChange(other)
      store.resolveConflict('mine')
      expect(store.getState()).toMatchObject({ text: SOURCE + '// mine\n', savedText: other, conflict: null })
    })

    it('the change this editor saved itself is not a change — during the save and after it', async () => {
      const f = fakes(() => ok())
      let release!: () => void
      f.deps.saveSource.mockImplementation(() => new Promise<void>(r => { release = r }))
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      store.edit(SOURCE + '// mine\n')
      const saving = store.save()
      await settle()
      store.externalChange(SOURCE + '// mine\n')       // the server's event comes before the answer
      expect(store.getState().conflict).toBeNull()
      release()
      await saving
      const runs = f.calls.length
      store.externalChange(SOURCE + '// mine\n')       // …or after it
      expect(store.getState().conflict).toBeNull()
      expect(store.getState().text).toBe(SOURCE + '// mine\n')
      expect(f.calls).toHaveLength(runs)
    })

    it('the disk text is what is being typed: no prompt, it is the saved text now', async () => {
      const f = fakes(() => ok())
      store = createEditorStore(f.deps)
      store.load(SOURCE)
      await settle()
      store.edit(SOURCE + ' ')
      store.externalChange(SOURCE + ' ')
      expect(store.getState()).toMatchObject({ conflict: null, savedText: SOURCE + ' ' })
    })
  })

  it('subscribers hear every change until they leave', async () => {
    store = createEditorStore(fakes(() => ok()).deps)
    const heard = vi.fn()
    const off = store.subscribe(heard)
    store.select('seat')
    expect(heard).toHaveBeenCalledTimes(1)
    off()
    store.select('leg')
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
