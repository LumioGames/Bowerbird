/**
 * The editor's state (modeling-plugin.md「编辑器」), without React, so it can be tested on its own: the text in the
 * source panel and the text on disk, the latest run and the latest good one, the step replayed to, what is selected,
 * hidden and viewed alone, the parameters being tried, and whether a run, a save or a product is under way.
 *
 * - An edit runs half a second after the last change; a parameter, a step or a write-back runs at once. A later run
 *   voids an earlier one: the earlier one's signal is aborted and what it answers is dropped.
 * - The step list is the one of the latest run to the end (a run up to a step only knows the steps before it).
 * - Saving writes the source, then — when a run of the saved text to the end, with its own defaults, is good — the
 *   product from that run's model (the latest run when it is that one, else a run of its own that is not shown). A
 *   failed run leaves the product as it was; a product that cannot be written leaves the source saved. Either way a
 *   notice says so. Products are made one at a time, in the order of the saves; one whose text is no longer the saved
 *   text by its turn (or by the end of its run) writes nothing and says nothing. Whether there is a product at all is
 *   read from the text being saved.
 * - The source changed elsewhere: read again when nothing here is unsaved; otherwise a prompt (`conflict`), nothing
 *   overwritten. The change this editor saved itself is not a change.
 *
 * Running, saving and writing the product come from outside (`EditorDeps`): the editor passes the sandbox, the shell's
 * API and the GLB writer; tests pass fakes.
 */
import type { BuiltModel, RunOutcome, StepRecord } from '@bowerbird/modeling-kernel/contract'
import { readSourceInfo, setParamDefault } from '@bowerbird/modeling-kernel/static/read-source'

/** How long after the last edit the source runs again. */
export const EDIT_DELAY_MS = 500

export type GoodOutcome = Extract<RunOutcome, { ok: true }>

export interface RunRequest {
  readonly params?: Readonly<Record<string, number>>
  readonly untilStep?: number
  readonly signal: AbortSignal
}

/** What `writeProducts` did with the product (`@bowerbird/schema/products`). */
export type ProductOutcome = 'registered' | 'replaced' | 'unchanged' | 'refused'
export interface ProductWritten { readonly outcome: ProductOutcome; readonly path: string }

export interface EditorDeps {
  run(text: string, opts: RunRequest): Promise<RunOutcome>
  saveSource(text: string): Promise<void>
  /** May throw (synchronously too): `writeGlb` throws a sentence for a model it cannot write. */
  writeProduct(model: BuiltModel): Promise<ProductWritten>
}

export interface EditorOptions {
  /** A past version, or a view with no source panel: nothing is edited or saved (a change on disk is still read). */
  readonly readOnly?: boolean
  /** false: the source has no default model (`tech.hasModel`): it is not run while edited. Whether a save makes a
   *  product is read from the text being saved. */
  readonly hasModel?: boolean
}

/** What the editor says once, as a toast. `id` grows with each one. */
export type Notice =
  | { readonly id: number; readonly kind: 'product'; readonly outcome: ProductOutcome; readonly path: string }
  /** The source was saved and makes no product (it has no default model). */
  | { readonly id: number; readonly kind: 'saved' }
  /** The source was saved; the product could not be written (`message`: why). */
  | { readonly id: number; readonly kind: 'product-failed'; readonly message: string }
  /** The source was saved; its run failed, so the product was left as it was (`message`: the run's error). */
  | { readonly id: number; readonly kind: 'product-untouched'; readonly message: string }
  | { readonly id: number; readonly kind: 'save-failed'; readonly message: string }
  /** The parameter's default in the source is not a plain number. */
  | { readonly id: number; readonly kind: 'write-back-failed'; readonly name: string }

export interface EditorState {
  /** The text in the source panel. */
  readonly text: string
  /** The text on disk, as this editor last read or wrote it. */
  readonly savedText: string
  /** The latest run (to a step, or with parameters being tried). */
  readonly outcome: RunOutcome | null
  /** The latest good run: what is drawn while the latest one failed. */
  readonly lastGood: GoodOutcome | null
  /** The steps of the latest run to the end. */
  readonly steps: readonly StepRecord[]
  /** The step replayed to (`StepRecord.index`); null: the end. */
  readonly step: number | null
  readonly selected: string | null
  readonly hidden: ReadonlySet<string>
  readonly solo: string | null
  /** Parameters being tried (not written): name → value. */
  readonly paramValues: Readonly<Record<string, number>>
  /** A run is under way. */
  readonly running: boolean
  readonly saving: boolean
  /** The product is being made (its run, then writing it). */
  readonly building: boolean
  /** The text on disk, changed elsewhere while this editor had unsaved changes; null: no prompt. */
  readonly conflict: string | null
  readonly notice: Notice | null
}

export interface EditorStore {
  getState(): EditorState
  subscribe(listener: () => void): () => void
  /** The source as read: the text and the saved text; runs it. */
  load(text: string): void
  edit(text: string): void
  setParam(name: string, value: number): void
  resetParams(): void
  /** The tried value becomes the default in the source (`setParamDefault`). */
  writeBack(name: string): void
  goToStep(n: number | null): void
  select(path: string | null): void
  toggleHidden(path: string): void
  setSolo(path: string | null): void
  save(): Promise<void>
  /** Make the product again from the saved source. */
  rebuild(): Promise<void>
  /** The text on disk now, after a change notice for this source. */
  externalChange(text: string): void
  /** The prompt's answer: take the text on disk, or keep the one here (unsaved). */
  resolveConflict(keep: 'disk' | 'mine'): void
  dispose(): void
}

interface Ran { readonly text: string; readonly params: Readonly<Record<string, number>> | undefined; readonly untilStep: number | undefined }

const EMPTY: ReadonlySet<string> = new Set()

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** A run that threw instead of answering, as an outcome. */
const thrown = (e: unknown): RunOutcome => ({ ok: false, error: { code: 'thrown', message: errorText(e), site: null, step: null }, steps: [], ms: 0 })

/** The state before the source is read. */
export const INITIAL_STATE: EditorState = Object.freeze({
  text: '', savedText: '', outcome: null, lastGood: null, steps: [], step: null, selected: null, hidden: EMPTY, solo: null,
  paramValues: {}, running: false, saving: false, building: false, conflict: null, notice: null
})

export function createEditorStore(deps: EditorDeps, opts: EditorOptions = {}): EditorStore {
  const readOnly = opts.readOnly === true
  const hasModel = opts.hasModel !== false
  let state: EditorState = INITIAL_STATE
  const listeners = new Set<() => void>()
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The run being shown next, and what it was asked. */
  let current: { ac: AbortController; ran: Ran } | null = null
  /** What the latest outcome is a run of. */
  let ran: Ran | null = null
  /** The text being written now (its change notice is this editor's own). */
  let savingText: string | null = null
  let notices = 0
  /** Runs of their own (for a product), stopped on dispose. */
  const side = new Set<AbortController>()

  const set = (patch: Partial<EditorState>): void => {
    if (disposed) return
    state = { ...state, ...patch }
    for (const l of [...listeners]) l()
  }
  const say = (n: DistributiveOmit<Notice, 'id'>): void => set({ notice: { ...n, id: ++notices } as Notice })

  const clearTimer = (): void => { if (timer !== null) { clearTimeout(timer); timer = null } }

  /** The parameters to send for `text`: those it declares, within their range (others would fail the run). */
  const paramsFor = (text: string): Record<string, number> | undefined => {
    const spec = readSourceInfo(text).params ?? state.lastGood?.paramsSpec ?? null
    const out: Record<string, number> = {}
    for (const [name, v] of Object.entries(state.paramValues)) {
      const p = spec?.[name]
      if (spec && (!p || !(v >= p.min && v <= p.max))) continue
      out[name] = v
    }
    return Object.keys(out).length ? out : undefined
  }

  const call = async (text: string, req: RunRequest): Promise<RunOutcome> => {
    try { return await deps.run(text, req) } catch (e) { return thrown(e) }
  }

  /** Run what is in the panel now, with the parameters and step; voids the run before it. */
  const runNow = (): void => {
    clearTimer()
    if (!hasModel || disposed) return
    current?.ac.abort()
    const ac = new AbortController()
    const text = state.text
    const req: Ran = { text, params: paramsFor(text), untilStep: state.step ?? undefined }
    const mine = { ac, ran: req }
    current = mine
    set({ running: true })
    void call(text, { ...(req.params ? { params: req.params } : {}), ...(req.untilStep !== undefined ? { untilStep: req.untilStep } : {}), signal: ac.signal })
      .then(outcome => {
        if (current !== mine || ac.signal.aborted || disposed) return
        current = null
        ran = req
        set({
          outcome,
          running: false,
          lastGood: outcome.ok ? outcome : state.lastGood,
          steps: req.untilStep === undefined ? outcome.steps : state.steps
        })
      })
  }

  const runLater = (): void => {
    clearTimer()
    if (!hasModel) return
    timer = setTimeout(() => { timer = null; runNow() }, EDIT_DELAY_MS)
  }

  /** A run of `text` to the end with its own defaults: the latest when it is that one, else one of its own. */
  const productRun = async (text: string): Promise<RunOutcome> => {
    if (ran && ran.text === text && !ran.params && ran.untilStep === undefined && state.outcome && !current) return state.outcome
    const ac = new AbortController()
    side.add(ac)
    try { return await call(text, { signal: ac.signal }) } finally { side.delete(ac) }
  }

  /** The product of the saved `text`: written when its run is good; a notice either way. Skipped, silently, once `text`
   *  is no longer the saved text (a later save's product is on its way and is the one written). */
  const makeProduct = async (text: string): Promise<void> => {
    if (disposed || text !== state.savedText) return
    const outcome = await productRun(text)
    if (disposed || text !== state.savedText) return
    if (!outcome.ok) { say({ kind: 'product-untouched', message: outcome.error.message }); return }
    let written: ProductWritten
    try {
      written = await deps.writeProduct(outcome.model)
    } catch (e) {
      say({ kind: 'product-failed', message: errorText(e) })
      return
    }
    say({ kind: 'product', outcome: written.outcome, path: written.path })
  }

  /** Products are made one at a time, in the order asked: two saves in a row never write side by side, so the product
   *  on disk is never an older text's while its relation says it is the source's current one. */
  let products: Promise<void> = Promise.resolve()
  let queued = 0
  const build = (text: string): Promise<void> => {
    if (disposed) return Promise.resolve()
    queued++
    set({ building: true })
    const mine = products.then(() => makeProduct(text)).finally(() => { if (--queued === 0) set({ building: false }) })
    products = mine.catch(() => {})
    return mine
  }

  const store: EditorStore = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    load(text) {
      set({ text, savedText: text, conflict: null, step: null })
      runNow()
    },

    edit(text) {
      if (readOnly || text === state.text) return
      set({ text, step: null })
      runLater()
    },

    setParam(name, value) {
      if (!Number.isFinite(value)) return
      set({ paramValues: { ...state.paramValues, [name]: value } })
      runNow()
    },

    resetParams() {
      if (!Object.keys(state.paramValues).length) return
      set({ paramValues: {} })
      runNow()
    },

    writeBack(name) {
      const value = state.paramValues[name]
      if (readOnly || value === undefined) return
      const next = setParamDefault(state.text, name, value)
      if (next === null) { say({ kind: 'write-back-failed', name }); return }
      const { [name]: _gone, ...rest } = state.paramValues
      set({ text: next, paramValues: rest })
      runNow()
    },

    goToStep(n) {
      set({ step: n })
      runNow()
    },

    select(path) { set({ selected: path }) },

    toggleHidden(path) {
      const next = new Set(state.hidden)
      if (!next.delete(path)) next.add(path)
      set({ hidden: next })
    },

    setSolo(path) { set({ solo: path }) },

    async save() {
      if (readOnly || state.saving || disposed) return
      const text = state.text
      savingText = text
      set({ saving: true })
      try {
        await deps.saveSource(text)
      } catch (e) {
        set({ saving: false })
        say({ kind: 'save-failed', message: errorText(e) })
        return
      } finally {
        savingText = null
      }
      set({ saving: false, savedText: text, conflict: null })
      // The text being saved says whether there is a product, not what the asset said when the editor opened: the save
      // that adds `export default defineModel(…)` makes it.
      if (!readSourceInfo(text).hasDefaultModel) { say({ kind: 'saved' }); return }
      await build(text)
    },

    async rebuild() {
      await build(state.savedText)
    },

    externalChange(text) {
      if (disposed) return
      if (text === state.savedText || text === savingText) return        // nothing new, or this editor's own save
      if (text === state.text) { set({ savedText: text, conflict: null }); return }
      if (state.text === state.savedText) {
        set({ text, savedText: text, conflict: null, step: null })
        runNow()
        return
      }
      set({ conflict: text })
    },

    resolveConflict(keep) {
      const disk = state.conflict
      if (disk === null) return
      if (keep === 'mine') { set({ savedText: disk, conflict: null }); return }
      set({ text: disk, savedText: disk, conflict: null, step: null })
      runNow()
    },

    dispose() {
      clearTimer()
      current?.ac.abort()
      current = null
      for (const ac of side) ac.abort()
      side.clear()
      disposed = true
      listeners.clear()
    }
  }
  return store
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
