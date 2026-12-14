/**
 * The editor in jsdom, on the stool sample run by the real kernel (the sandbox stood in for: `runSource` runs the
 * fixture's module with the parameters and step asked for; a text with `'topp'` in it fails like the kernel would).
 * There is no WebGL here, so the stage is a fake that records what it is told and answers picks as the test says. The
 * shell's API is a small in-memory library: the source, and the GLB once it is written.
 */
import * as React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail } from '@bowerbird/schema'
import { ShellContext, type AssetChangeEvent, type FileSource, type ShellApi, type ViewerProps } from '@bowerbird/plugin-sdk/web'
import type { RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { runModel } from '@bowerbird/modeling-kernel/run/run-model'
import { forgetFolders } from '@bowerbird/three-kit/web/lookdev/catalog'
import stool from '../../../../../../packages/modeling-kernel/fixtures/stool.model'
import type { ModelStage, PickHit } from '../../scene'
import type { Reference } from '../../reference/load'
import { cleanup, fire, render } from '../../panels/__tests__/render'

const FIXTURES = path.resolve(import.meta.dirname, '../../../../../../packages/modeling-kernel/fixtures')
const FILE = 'stool.model.ts'
/** The bevel's line in the sample (an error there is the one a misspelt edge name gives). */
const BEVEL_LINE = 13
const TEXT = fs.readFileSync(path.join(FIXTURES, FILE), 'utf8')

/* ───────────── the sandbox, the stage ───────────── */

const runs: Array<{ text: string; params?: Record<string, number>; untilStep?: number }> = []
vi.mock('../../sandbox/run', () => ({
  runSource: vi.fn(async (_shell: unknown, _asset: unknown, text: string, opts: { params?: Record<string, number>; untilStep?: number }) => {
    runs.push({ text, ...opts })
    if (text.includes("'topp'")) {
      return { ok: false, error: { code: 'NAME-005', message: 'seat 上没有叫 topp 的边', site: { file: FILE, line: BEVEL_LINE, column: 12 }, step: 1 }, steps: [], ms: 1 } satisfies RunOutcome
    }
    const r = runModel(stool, { entry: FILE, files: {}, params: opts.params, untilStep: opts.untilStep, sites: { prefix: FIXTURES + '/', lineOffset: 0 } })
    return { ...r, ms: 1 } as RunOutcome
  })
}))

const stage = {
  told: [] as string[],
  pickHit: null as PickHit | null,
  model: null as unknown
}
vi.mock('../../scene', async orig => ({
  ...(await orig<typeof import('../../scene')>()),
  createModelStage: vi.fn(async (): Promise<ModelStage> => ({
    setModel(m) { stage.model = m; stage.told.push('model') },
    setShading(s, colors) { stage.told.push('shading:' + s + (colors ? ' ' + JSON.stringify(colors) : '')) },
    setVisible(v) { stage.told.push('visible:' + (v ? [...v].sort().join(',') : 'all')) },
    setHighlight(h) { stage.told.push('highlight:' + JSON.stringify(h)) },
    view(k) { stage.told.push('view:' + k) },
    resize() {},
    pick: () => stage.pickHit,
    pickEdge: () => null,
    toPng: async () => new Blob(),
    dispose() {}
  }))
}))

/** The design sheet the source points at (loadReference stood in for); the overlay's drawing recorded. */
const sheetRef = { value: null as Reference | null }
vi.mock('../../reference/load', async orig => ({
  ...(await orig<typeof import('../../reference/load')>()),
  loadReference: vi.fn(async () => sheetRef.value)
}))
const drawn: Array<{ sheet: unknown; view: string; opacity: number; ruler: boolean }> = []
vi.mock('../../reference/overlay', () => ({
  drawReference: vi.fn((_canvas: unknown, o: { sheet: unknown; view: string; opacity: number; ruler: boolean }) => { drawn.push({ sheet: o.sheet, view: o.view, opacity: o.opacity, ruler: o.ruler }) }),
  clearReference: vi.fn()
}))

const { Viewer } = await import('../Viewer')
const { runSource } = await import('../../sandbox/run')
const { createModelStage } = await import('../../scene')

/* ───────────── the library ───────────── */

/** jsdom has no PointerEvent. */
;(globalThis as Record<string, unknown>).PointerEvent ??= class extends MouseEvent {
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0 }
}

/** The bytes of what was uploaded: a File (jsdom's has no text()) or the `{ data, name }` the products code sends. */
function bytesOf(f: Blob | { data: Uint8Array }): Promise<Uint8Array> {
  if (!(f instanceof Blob)) return Promise.resolve(f.data)
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(f)
  })
}

interface Lib {
  disk: string
  glb: { id: string; path: string; stale: boolean; data: Uint8Array | null } | null
  notes: string[]
}

function relationTo(sourceId: string, stale: boolean) {
  return { type: 'source', from: 'glb1', to: sourceId, target: null, targetName: null, targetInTrash: false, role: 'model-source', broken: false, stale }
}

function makeShell(lib: Lib, asset: AssetDetail, initial: Record<string, unknown> = {}) {
  const listeners = new Set<(c: AssetChangeEvent) => void>()
  const stored = new Map<string, unknown>(Object.entries(initial))
  const toast = vi.fn()
  const api = {
    assets: {
      fileUrl: (_l: string, id: string) => `http://bb.test/file/${id}`,
      replaceContent: vi.fn(async (_l: string, id: string, file: File, note?: string) => {
        if (id === asset.id) { lib.disk = new TextDecoder().decode(await bytesOf(file)); lib.notes.push(note ?? '') }
        else if (lib.glb && id === lib.glb.id) lib.glb.data = await bytesOf(file)
        return { ...asset, hash: 'h' + Math.random() }
      }),
      get: vi.fn(async (_l: string, id: string) => {
        if (id === asset.id) return { ...asset, relations: { outgoing: [], incoming: [] } }
        if (lib.glb && id === lib.glb.id) return { id: lib.glb.id, path: lib.glb.path, hash: 'g', relations: { outgoing: [relationTo(asset.id, lib.glb.stale)], incoming: [] } }
        throw new Error('no asset ' + id)
      }),
      register: vi.fn(async (_l: string, meta: { folder: string; name: string; relations: unknown[] }, file: Blob | { data: Uint8Array }) => {
        lib.glb = { id: 'glb1', path: (meta.folder ? meta.folder + '/' : '') + meta.name, stale: false, data: await bytesOf(file) }
        return { asset: { id: 'glb1', path: lib.glb.path } }
      }),
      apply: vi.fn(async () => ({ results: [{}] }))
    },
    relations: { acknowledge: vi.fn(async () => { if (lib.glb) lib.glb.stale = false }) },
    search: vi.fn(async () => ({ items: [{ id: asset.id, path: asset.path, name: asset.name }, ...(lib.glb ? [{ id: lib.glb.id, path: lib.glb.path, name: 'stool.glb' }] : [])], cursor: null, total: 0 }))
  }
  const shell = {
    library: { id: 'lib', name: 'lib', isLocal: true, versionStore: null, hasCreators: false },
    api, locale: 'zh-CN', actor: 'user:test', theme: 'dark',
    storage: { get: (k: string) => stored.get(k), set: (k: string, v: unknown) => { stored.set(k, v) } },
    toast,
    onAssetChange: (h: (c: AssetChangeEvent) => void) => { listeners.add(h); return () => { listeners.delete(h) } },
    lookdevContributions: () => []
  } as unknown as ShellApi
  return { shell, api, toast, stored, emit: (c: AssetChangeEvent) => act(() => { for (const l of [...listeners]) l(c) }) }
}

function source(lib: Lib, version: FileSource['version'] = null): FileSource {
  return {
    url: 'http://bb.test/file/src1', version,
    fetch: async () => new TextEncoder().encode(lib.disk).buffer as ArrayBuffer,
    slotUrl: () => null, fetchSlot: async () => null, bundleUrl: () => ''
  }
}

/** Waits (up to 5 s) until `fn` passes, letting React draw between tries: each wait is a scope of its own. */
async function waitUntil(fn: () => void): Promise<void> {
  const end = Date.now() + 5000
  for (;;) {
    await act(() => new Promise(r => setTimeout(r, 20)))
    try { fn(); return } catch (e) { if (Date.now() > end) throw e }
  }
}

const ASSET = { id: 'src1', name: FILE, path: FILE, tech: { hasModel: true } } as unknown as AssetDetail

async function open(over: { lib?: Partial<Lib>; asset?: Partial<AssetDetail>; props?: Partial<ViewerProps>; version?: FileSource['version']; stored?: Record<string, unknown> } = {}) {
  const lib: Lib = { disk: TEXT, glb: null, notes: [], ...over.lib }
  const asset = { ...ASSET, ...over.asset } as AssetDetail
  const s = makeShell(lib, asset, over.stored)
  const r = render(
    <ShellContext.Provider value={s.shell}>
      <Viewer asset={asset} source={source(lib, over.version ?? null)} {...over.props} />
    </ShellContext.Provider>
  )
  const root = () => r.container.querySelector<HTMLElement>('[data-model-editor]')!
  const parts = () => [...r.container.querySelectorAll<HTMLElement>('[data-part]')].map(e => e.dataset.part)
  const area = () => r.container.querySelector<HTMLTextAreaElement>('[data-model-source] textarea')!
  const until = waitUntil
  await until(() => expect(root().dataset.run).toBe('ok'))
  return { ...r, ...s, lib, asset, root, parts, area, until }
}

beforeEach(() => {
  sheetRef.value = null
  drawn.length = 0
  vi.mocked(runSource).mockClear()
  runs.length = 0
  stage.told = []
  stage.pickHit = null
  forgetFolders()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the editor', () => {
  it('opens the source: two parts, the steps, the run marked ok, the view and shading marked', async () => {
    const v = await open()
    expect(v.parts()).toEqual(['seat', 'leg'])
    expect(v.container.querySelectorAll('[data-step]').length).toBeGreaterThan(3)
    const vp = v.container.querySelector<HTMLElement>('[data-model-viewport]')!
    expect(vp.dataset.view).toBe('persp')
    expect(vp.dataset.shading).toBe('solid')
    expect(v.area().value).toBe(TEXT)
    expect(runs).toEqual([{ text: TEXT, signal: expect.any(AbortSignal) }])
  })

  it('a step clicked replays up to it, with that step lit; the outliner shows what is there then', async () => {
    const v = await open()
    fire.click(v.container.querySelector('[data-step="0"] button')!)
    expect(runs.at(-1)!.untilStep).toBe(0)
    await v.until(() => expect(v.parts()).toEqual(['seat']))
    expect(v.root().dataset.run).toBe('ok')
    expect(stage.told.some(t => t.startsWith('highlight:{"part":"seat","faces":['))).toBe(true)
  })

  it('a parameter tried changes the part\'s size; written back, only that number in the source changes', async () => {
    const v = await open()
    fire.click(v.container.querySelector('[data-part="leg"]')!)
    const height = () => v.container.querySelector('[data-prop="height"]')!.textContent
    expect(height()).toContain('0.420')
    const box = v.container.querySelector<HTMLInputElement>('[data-param="height"] input[type="text"]')!
    fire.focus(box)
    fire.input(box, '0.5')
    expect(runs.at(-1)!.params).toEqual({ height: 0.5 })
    await v.until(() => expect(height()).toContain('0.470'))
    fire.blur(box)
    fire.click(v.container.querySelector('[data-param="height"] [data-write-back]')!)
    expect(v.area().value).toBe(TEXT.replace('default: 0.45', 'default: 0.5'))
    expect(runs.at(-1)!.text).toBe(v.area().value)
    await v.until(() => expect(v.root().dataset.run).toBe('ok'))
    expect(v.container.querySelector('[data-param="height"]')!.getAttribute('data-dirty')).toBeNull()
  })

  it('save: the source through replaceContent with the note, then the GLB next to it with its source relation', async () => {
    const v = await open()
    fire.input(v.area(), TEXT + '// more\n')
    await v.until(() => expect(runs.at(-1)!.text).toBe(TEXT + '// more\n'))
    fire.keyDown(v.area(), 's', { metaKey: true })
    await v.until(() => expect(v.toast).toHaveBeenCalled())
    expect(v.lib.disk).toBe(TEXT + '// more\n')
    expect(v.lib.notes).toEqual(['在建模编辑器里保存'])
    expect(v.api.assets.replaceContent.mock.calls[0]![2]).toBeInstanceOf(File)
    expect((v.api.assets.replaceContent.mock.calls[0]![2] as File).name).toBe(FILE)
    const reg = v.api.assets.register.mock.calls[0]!
    expect(reg[1]).toMatchObject({ folder: '', name: 'stool.glb', relations: [{ type: 'source', to: 'src1', role: 'model-source' }], provenance: { method: 'bowerbird.modeling/build' } })
    expect(new TextDecoder().decode(v.lib.glb!.data!.slice(0, 4))).toBe('glTF')
    expect(v.toast.mock.calls[0]![0]).toMatchObject({ title: '已生成 stool.glb', kind: 'success' })
    expect(v.root().dataset.dirty).toBeUndefined()
  })

  it('an error: marked, the last picture kept under a veil, the line and step marked with the sentence', async () => {
    const v = await open()
    const model = stage.model
    fire.input(v.area(), TEXT.replace("'top'", "'topp'"))
    await v.until(() => expect(v.root().dataset.run).toBe('error'))
    expect(stage.model).toBe(model)
    expect(v.container.querySelector('[data-veil]')!.textContent).toContain('seat 上没有叫 topp 的边')
    expect(v.container.querySelector(`[data-model-source] [data-line="${BEVEL_LINE}"]`)!.getAttribute('data-mark')).toBe('error')
    expect(v.container.querySelector('[data-model-source] [data-source-error]')!.textContent).toContain('seat 上没有叫 topp 的边')
  })

  it('a part clicked in the viewport is selected, and the source goes to the line of the step that made the face', async () => {
    const v = await open()
    stage.pickHit = { part: 'seat', face: 0, faceNames: ['top'], step: 0, point: [0, 0, 0] }
    const canvasBox = v.container.querySelector('[data-model-viewport] canvas')!.parentElement!
    act(() => {
      canvasBox.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }))
      canvasBox.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }))
    })
    expect(v.container.querySelector('[data-part="seat"]')!.getAttribute('aria-selected')).toBe('true')
    expect(v.container.querySelector('[data-part-props="seat"]')).not.toBeNull()
    await v.until(() => expect(v.container.querySelector('[data-model-source] [data-mark="step"]')).not.toBeNull())
  })

  it('the source changed on disk with nothing unsaved: read again and run again', async () => {
    const v = await open()
    const next = TEXT + '// from elsewhere\n'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(next)))
    v.emit({ kind: 'updated', id: 'src1', fields: ['content'] })
    await v.until(() => expect(v.area().value).toBe(next))
    await v.until(() => expect(runs.at(-1)!.text).toBe(next))
    expect(v.container.querySelector('[data-banner="conflict"]')).toBeNull()
  })

  it('the source changed on disk with unsaved changes: a prompt, not overwritten; keeping mine leaves my text', async () => {
    const v = await open()
    fire.input(v.area(), TEXT + '// mine\n')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(TEXT + '// theirs\n')))
    v.emit({ kind: 'updated', id: 'src1', fields: ['content'] })
    await v.until(() => expect(v.container.querySelector('[data-banner="conflict"]')).not.toBeNull())
    expect(v.area().value).toBe(TEXT + '// mine\n')
    fire.click(v.container.querySelector('[data-keep-mine]')!)
    expect(v.container.querySelector('[data-banner="conflict"]')).toBeNull()
    expect(v.area().value).toBe(TEXT + '// mine\n')
  })

  it('this editor\'s own save is not a change from elsewhere', async () => {
    const v = await open()
    fire.input(v.area(), TEXT + '// mine\n')
    fire.keyDown(v.area(), 's', { ctrlKey: true })
    await v.until(() => expect(v.toast).toHaveBeenCalled())
    vi.stubGlobal('fetch', vi.fn(async () => new Response(v.lib.disk)))
    v.emit({ kind: 'updated', id: 'src1', fields: ['content'] })
    await act(() => new Promise(r => setTimeout(r, 50)))
    expect(v.container.querySelector('[data-banner="conflict"]')).toBeNull()
  })

  it('a product behind the source: the strip with「重新生成」, which writes it again', async () => {
    const v = await open({ lib: { glb: { id: 'glb1', path: 'stool.glb', stale: true, data: null } } })
    await v.until(() => expect(v.container.querySelector('[data-banner="stale"]')).not.toBeNull())
    expect(v.container.querySelector('[data-banner="stale"]')!.textContent).toContain('成品落后于源')
    fire.click(v.container.querySelector('[data-banner="stale"] button')!)
    await v.until(() => expect(v.api.relations.acknowledge).toHaveBeenCalledWith('lib', 'glb1', 'src1'))
    expect(v.lib.glb!.data).not.toBeNull()
    await v.until(() => expect(v.container.querySelector('[data-banner="stale"]')).toBeNull())
  })

  it('a new shell object for the same library keeps the stage, and the stage keeps the model', async () => {
    const v = await open()
    const made = vi.mocked(createModelStage).mock.calls.length
    const model = stage.model
    expect(model).not.toBeNull()
    v.rerender(
      <ShellContext.Provider value={{ ...v.shell }}>
        <Viewer asset={v.asset} source={source(v.lib)} />
      </ShellContext.Provider>
    )
    await v.until(() => expect(v.root().dataset.run).toBe('ok'))
    expect(vi.mocked(createModelStage).mock.calls.length).toBe(made)
    expect(stage.model).toBe(model)
  })

  it('a past version is read-only', async () => {
    const v = await open({ version: { n: 1, hash: 'old' } })
    expect(v.area().readOnly).toBe(true)
    expect(v.container.querySelector('[data-model-source]')!.getAttribute('data-readonly')).toBe('true')
  })

  it('quick look: the viewport and its row only', async () => {
    const v = await open({ props: { mode: 'quicklook' } })
    expect(v.container.querySelector('[data-model-viewport]')).not.toBeNull()
    expect(v.container.querySelector('[data-model-source]')).toBeNull()
    expect(v.container.querySelector('[data-model-outliner]')).toBeNull()
    expect(v.container.querySelector('[data-model-properties]')).toBeNull()
    expect(v.container.querySelector('[data-model-steps]')).toBeNull()
  })

  it('a source with no default model: the source and one sentence, never run', async () => {
    const lib: Lib = { disk: TEXT, glb: null, notes: [] }
    const asset = { ...ASSET, tech: { hasModel: false } } as AssetDetail
    const s = makeShell(lib, asset)
    const r = render(<ShellContext.Provider value={s.shell}><Viewer asset={asset} source={source(lib)} /></ShellContext.Provider>)
    await waitUntil(() => expect(r.container.querySelector('[data-model-source]')).not.toBeNull())
    expect(r.container.querySelector('[data-banner="no-model"]')!.textContent).toContain('这份源只能被别的源引用')
    expect(r.container.querySelector('[data-model-viewport]')).toBeNull()
    await act(() => new Promise(res => setTimeout(res, 50)))
    expect(runs).toEqual([])
    expect(runSource).not.toHaveBeenCalled()
  })
})

describe('the reference (D2)', () => {
  const cell = (x: number) => ({ cell: { x, y: 0, w: 100, h: 100 }, figure: { x: x + 20, y: 10, w: 60, h: 80 }, parts: {}, unlisted: 0, figurePixels: 4800 })
  const sheetOf = (id: string) => ({
    asset: { id, path: `sheet/${id}.png` } as AssetDetail, image: {} as ImageBitmap,
    grid: { rows: 1, cols: 2, cells: ['front', 'side'] as Array<'front' | 'side'> }, measure: { views: { front: cell(0), side: cell(100) } }
  })
  const REF: Reference = {
    target: { w: 0.32, h: 0.45, d: 0.32 },
    turnaround: sheetOf('turn'),
    idMap: { ...sheetOf('idmap'), parts: [{ color: '#D9482B', name: 'seat' }, { color: '#2B6FD9', name: 'leg' }], problems: [] }
  }
  const radio = (root: ParentNode, name: string) => root.querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`)!
  const viewport = (v: { container: HTMLElement }) => v.container.querySelector<HTMLElement>('[data-model-viewport]')!

  it('only on an orthographic view, and only when the source points at a sheet', async () => {
    const none = await open()
    fire.click(radio(viewport(none), '正'))
    expect(viewport(none).dataset.view).toBe('front')
    expect(none.container.querySelector('[data-reference-switch]')).toBeNull()
    cleanup()

    sheetRef.value = REF
    const v = await open()
    expect(v.container.querySelector('[data-reference-switch]')).toBeNull()
    fire.click(radio(viewport(v), '正'))
    await v.until(() => expect(v.container.querySelector('[data-reference-switch]')).not.toBeNull())
    const sw = v.container.querySelector('[data-reference-switch]')!
    expect([...sw.querySelectorAll('[role="radio"]')].map(e => e.getAttribute('aria-label'))).toEqual(['关', '四视图', 'ID 图'])
    expect(viewport(v).dataset.reference).toBeUndefined()
    expect(drawn).toEqual([])
  })

  it('the turnaround laid over the view, with its rulers; the opacity slider; both remembered', async () => {
    sheetRef.value = REF
    const v = await open()
    fire.click(radio(viewport(v), '侧'))
    await v.until(() => expect(v.container.querySelector('[data-reference-switch]')).not.toBeNull())
    fire.click(radio(v.container.querySelector('[data-reference-switch]')!, '四视图'))
    await v.until(() => expect(viewport(v).dataset.reference).toBe('turnaround'))
    expect(v.stored.get('editor.reference')).toBe('turnaround')
    await v.until(() => expect(drawn.at(-1)).toEqual({ sheet: REF.turnaround, view: 'side', opacity: 0.5, ruler: true }))
    const slider = v.container.querySelector<HTMLInputElement>('[data-reference-opacity]')!
    fire.input(slider, '0.3')
    expect(v.stored.get('editor.referenceOpacity')).toBe(0.3)
    await v.until(() => expect(drawn.at(-1)!.opacity).toBe(0.3))
    // shading is left as it was
    expect(viewport(v).dataset.shading).toBe('solid')
    // in perspective the sheet is not shown (and the switch is gone)
    fire.click(radio(viewport(v), '透视'))
    await v.until(() => expect(viewport(v).dataset.reference).toBeUndefined())
    expect(v.container.querySelector('[data-reference-switch]')).toBeNull()
  })

  it('the ID map: the view goes to part ID in the list\'s colours', async () => {
    sheetRef.value = REF
    const v = await open()
    fire.click(radio(viewport(v), '正'))
    await v.until(() => expect(v.container.querySelector('[data-reference-switch]')).not.toBeNull())
    fire.click(radio(v.container.querySelector('[data-reference-switch]')!, 'ID 图'))
    await v.until(() => expect(viewport(v).dataset.reference).toBe('id-map'))
    expect(viewport(v).dataset.shading).toBe('id')
    expect(v.stored.get('editor.shading')).toBe('id')
    await v.until(() => expect(stage.told).toContain('shading:id {"seat":"#D9482B","leg":"#2B6FD9"}'))
    expect(drawn.at(-1)).toMatchObject({ sheet: REF.idMap, view: 'front' })
  })

  it('what was chosen last time comes back, on a view that sheet has a cell for', async () => {
    sheetRef.value = REF
    const v = await open({ stored: { 'editor.reference': 'turnaround', 'editor.referenceOpacity': 0.8 } })
    // the sheet has no top cell: the switch is there, nothing is laid over
    fire.click(radio(viewport(v), '顶'))
    await v.until(() => expect(v.container.querySelector('[data-reference-switch]')).not.toBeNull())
    expect(viewport(v).dataset.reference).toBeUndefined()
    fire.click(radio(viewport(v), '正'))
    await v.until(() => expect(viewport(v).dataset.reference).toBe('turnaround'))
    await v.until(() => expect(drawn.at(-1)).toMatchObject({ opacity: 0.8, view: 'front' }))
  })
})
