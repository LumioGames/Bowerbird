/**
 * The model source's viewer is its editor (modeling-plugin.md「编辑器」), laid out as Blender lays its out: the
 * viewport in the middle, the outliner over the steps on the left, the properties on the right, the source along the
 * bottom (folds away; remembered in `shell.storage`). Quick look, compare and review get the viewport and its row only.
 *
 * What one does shows in all of them: a part clicked in the viewport is selected in the outliner (opened down to it),
 * the properties and the source (scrolled to the line of the step that made the face); a step clicked replays the model
 * up to it with that step's new faces lit; a line number clicked goes to the step on that line. The source runs again
 * half a second after typing stops, only ever in the sandbox (`runSource`); a failed run keeps the last good picture
 * under a veil, and the steps and the source mark the step and line. Saving writes the source, then its product (the
 * GLB next to it, `writeProducts`); a product behind its source shows「成品落后于源」with「重新生成」. The source changed
 * elsewhere is read again, or — with unsaved changes here — asked about. A past version is read-only; a source with no
 * default model shows only the source and says it is only for other sources to use.
 *
 * The design sheet the source points at (reference/load.ts: the turnaround and the ID map) is read when the editor
 * opens, and again when the source's relations or either picture change; the viewport's「参考」switch lays it over the
 * orthographic views. Which sheet and how see-through are remembered in `shell.storage`; choosing the ID map turns the
 * view to part ID, drawn in the parts list's colours.
 *
 * Marks for the browser tests: the root `data-model-editor` with `data-run="ok|error|running"`; the viewport
 * `data-view`, `data-shading`, `data-reference`.
 */
import * as React from 'react'
import type { AssetDetail } from '@bowerbird/schema'
import { Button, cn, useShell, type ViewerProps } from '@bowerbird/plugin-sdk/web'
import type { BuiltModel, ParamsSpec, PartStats, SourceSite } from '@bowerbird/modeling-kernel/contract'
import { partStats } from '@bowerbird/modeling-kernel/analyze/parts'
import { setParamDefault } from '@bowerbird/modeling-kernel/static/read-source'
import { Icon } from '@bowerbird/three-kit/web/icons'
import { Outliner, Properties, SourcePanel, StepList } from '../panels'
import { runSource } from '../sandbox/run'
import type { PickHit, Shading, ViewKey } from '../scene'
import { ID_MAP_ROLE, listColors, loadReference, TURNAROUND_ROLE, type Reference } from '../reference/load'
import { useT, type T } from '../i18n'
import { createEditorStore, INITIAL_STATE, type EditorDeps, type EditorState, type EditorStore, type Notice } from './state'
import { productPath, productState, readDiskText, saveSourceText, writeProduct } from './product'
import { REFERENCE_MODES, SHADINGS, Viewport, type ReferenceMode } from './Viewport'

const STORE_SOURCE_OPEN = 'editor.sourceOpen'
const STORE_SHADING = 'editor.shading'
const STORE_REFERENCE = 'editor.reference'
const STORE_REFERENCE_OPACITY = 'editor.referenceOpacity'
const DEFAULT_REFERENCE_OPACITY = 0.5
const NO_PARAMS: ParamsSpec = Object.freeze({})

function useEditorState(store: EditorStore | null): EditorState {
  const subscribe = React.useCallback((l: () => void) => (store ? store.subscribe(l) : () => {}), [store])
  const get = React.useCallback(() => (store ? store.getState() : INITIAL_STATE), [store])
  return React.useSyncExternalStore(subscribe, get, get)
}

/** The parts to show: none hidden (nor under a hidden one), and under the one viewed alone; null: all. */
export function visibleParts(model: BuiltModel | null, hidden: ReadonlySet<string>, solo: string | null): ReadonlySet<string> | null {
  if (!model || (hidden.size === 0 && solo === null)) return null
  const under = (p: string, a: string) => p === a || p.startsWith(a + '.')
  const out = new Set<string>()
  for (const n of model.nodes) {
    if (n.kind !== 'part') continue
    if ([...hidden].some(h => under(n.path, h))) continue
    if (solo !== null && !under(n.path, solo)) continue
    out.add(n.path)
  }
  return out
}

/** What of the source says which design sheet it has: its source relations to sheets, and its target size. */
function referenceKey(asset: AssetDetail): string {
  const rels = (asset.relations?.outgoing ?? []).filter(r => r.type === 'source' && (r.role === TURNAROUND_ROLE || r.role === ID_MAP_ROLE))
  return JSON.stringify([rels.map(r => [r.role, r.to, r.toHash ?? null]), asset.targetSize ?? null])
}

/** What the viewport lights: the faces the step replayed to made (on the first part that has some), else the selection. */
export function highlightOf(model: BuiltModel | null, step: number | null, selected: string | null): { part?: string; faces?: readonly number[] } | null {
  if (model && step !== null) {
    for (const n of model.nodes) {
      if (n.kind !== 'part' || !n.mesh) continue
      const faces: number[] = []
      n.mesh.faces.forEach((f, i) => { if (f.step === step) faces.push(i) })
      if (faces.length) return { part: n.path, faces }
    }
  }
  return selected !== null ? { part: selected } : null
}

function noticeToast(n: Notice, tr: T): { title: string; description?: string; kind: 'info' | 'success' | 'warning' | 'error' } {
  switch (n.kind) {
    case 'product':
      if (n.outcome === 'refused') return { title: tr('editor.product.refused'), description: tr('editor.product.refusedHint', { path: n.path }), kind: 'warning' }
      if (n.outcome === 'unchanged') return { title: tr('editor.product.unchanged', { path: n.path }), kind: 'info' }
      return { title: tr(n.outcome === 'registered' ? 'editor.product.registered' : 'editor.product.replaced', { path: n.path }), kind: 'success' }
    case 'saved': return { title: tr('editor.saved'), kind: 'success' }
    case 'product-failed': return { title: tr('editor.product.failed', { message: n.message }), kind: 'error' }
    case 'product-untouched': return { title: tr('editor.product.untouched'), description: n.message, kind: 'warning' }
    case 'save-failed': return { title: tr('editor.saveFailed', { message: n.message }), kind: 'error' }
    case 'write-back-failed': return { title: tr('editor.writeBackFailed', { name: n.name }), kind: 'warning' }
  }
}

/** A strip over the editor: what is the matter, and what can be done (`mark`: `data-banner`). */
function Banner({ mark, tone, title, hint, children }: { mark: string; tone: 'warning' | 'info'; title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div role="status" data-banner={mark}
      className={cn('flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-hairline px-3 py-1.5 text-xs',
        tone === 'warning' ? 'bg-warning-soft text-warning-ink' : 'bg-surface-panel text-ink-1')}>
      <Icon name={tone === 'warning' ? 'triangle-alert' : 'circle-alert'} size={14} className="shrink-0" />
      <span className="font-semibold">{title}</span>
      {hint && <span className="min-w-0 text-ink-2">{hint}</span>}
      <span className="flex-1" />
      {children}
    </div>
  )
}

export function Viewer({ asset, source, mode = 'detail' }: ViewerProps) {
  const shell = useShell()
  const tr = useT()
  const full = mode === 'detail'
  const pastVersion = source.version !== null
  const readOnly = pastVersion || !full
  const hasModel = asset.tech.hasModel !== false
  const versionKey = source.version?.hash ?? null

  const shellRef = React.useRef(shell)
  shellRef.current = shell
  const assetRef = React.useRef(asset)
  assetRef.current = asset
  const sourceRef = React.useRef(source)
  sourceRef.current = source
  const trRef = React.useRef(tr)
  trRef.current = tr

  /* the state, for this source (and version) */
  const [store, setStore] = React.useState<EditorStore | null>(null)
  /** The store whose source has been read. */
  const [loadedFor, setLoadedFor] = React.useState<EditorStore | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  React.useEffect(() => {
    const deps: EditorDeps = {
      run: (text, o) => runSource(shellRef.current, assetRef.current, text, o),
      saveSource: text => saveSourceText(shellRef.current, assetRef.current, text, trRef.current('editor.saveNote')),
      writeProduct: model => writeProduct(shellRef.current, assetRef.current, model)
    }
    const s = createEditorStore(deps, { readOnly, hasModel })
    setStore(s)
    setLoadError(null)
    const ac = new AbortController()
    sourceRef.current.fetch(ac.signal)
      .then(buf => {
        if (ac.signal.aborted) return
        s.load(new TextDecoder().decode(buf))
        setLoadedFor(s)
      })
      .catch(e => { if (!ac.signal.aborted) setLoadError(e instanceof Error ? e.message : String(e)) })
    return () => { ac.abort(); s.dispose() }
  }, [asset.id, versionKey, readOnly, hasModel])
  const st = useEditorState(store)
  const loaded = store !== null && loadedFor === store

  /* what is drawn: the latest run when it is good, else the last good one */
  const shown = st.outcome?.ok ? st.outcome : st.lastGood
  const model = shown?.model ?? null
  const error = st.outcome && !st.outcome.ok ? st.outcome.error : null
  const runState: 'ok' | 'error' | 'running' = st.running || !st.outcome ? 'running' : st.outcome.ok ? 'ok' : 'error'
  const own = (site: SourceSite | null | undefined): site is SourceSite => !!site && site.file === asset.path

  /* view and shading */
  const [view, setView] = React.useState<ViewKey>('persp')
  const [shading, setShadingState] = React.useState<Shading>(() => {
    const s = shell.storage.get<Shading>(STORE_SHADING)
    return s && SHADINGS.includes(s) ? s : 'solid'
  })
  const setShading = (s: Shading) => { setShadingState(s); shell.storage.set(STORE_SHADING, s) }
  const [sourceOpen, setSourceOpen] = React.useState(() => shell.storage.get<boolean>(STORE_SOURCE_OPEN) !== false)
  const toggleSource = (open = !sourceOpen) => { setSourceOpen(open); shell.storage.set(STORE_SOURCE_OPEN, open) }

  /* the design sheet: read for the editor (not for quick looks), again when the source's relations or a sheet change */
  const [sheet, setSheet] = React.useState<Reference | null>(null)
  const [sheetAsk, setSheetAsk] = React.useState(0)
  const sheetKey = referenceKey(asset)
  React.useEffect(() => {
    if (!full) { setSheet(null); return }
    let live = true
    loadReference(shellRef.current, assetRef.current)
      .then(r => { if (live) setSheet(r) })
      .catch(e => { if (live) { console.warn('[bowerbird.modeling] the design sheet could not be read', e); setSheet(null) } })
    return () => { live = false }
  }, [full, asset.id, sheetKey, sheetAsk])
  React.useEffect(() => {
    const ids = new Set([sheet?.turnaround?.asset.id, sheet?.idMap?.asset.id].filter((id): id is string => !!id))
    if (!ids.size) return
    return shell.onAssetChange(ch => { if (ch.kind === 'updated' && ids.has(ch.id)) setSheetAsk(n => n + 1) })
  }, [sheet, shell])
  const [referenceMode, setReferenceModeState] = React.useState<ReferenceMode>(() => {
    const m = shell.storage.get<ReferenceMode>(STORE_REFERENCE)
    return m && REFERENCE_MODES.includes(m) ? m : 'off'
  })
  const [referenceOpacity, setReferenceOpacityState] = React.useState<number>(() => {
    const o = shell.storage.get<number>(STORE_REFERENCE_OPACITY)
    return typeof o === 'number' && o >= 0 && o <= 1 ? o : DEFAULT_REFERENCE_OPACITY
  })
  const setReferenceMode = (m: ReferenceMode) => {
    setReferenceModeState(m)
    shell.storage.set(STORE_REFERENCE, m)
    // the ID map is looked at part by part: the view in part ID
    if (m === 'id-map') setShading('id')
  }
  const setReferenceOpacity = (o: number) => {
    const v = Math.max(0, Math.min(1, Number.isFinite(o) ? o : DEFAULT_REFERENCE_OPACITY))
    setReferenceOpacityState(v)
    shell.storage.set(STORE_REFERENCE_OPACITY, v)
  }
  const idColors = React.useMemo(() => listColors(sheet), [sheet])

  /* bringing a line of the source into view: null first, so the same line can be asked for again */
  const [scrollLine, setScrollLine] = React.useState<number | null>(null)
  const scrollTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollTo = React.useCallback((line: number) => {
    setScrollLine(null)
    if (scrollTimer.current !== null) clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => { scrollTimer.current = null; setScrollLine(line) }, 0)
  }, [])
  React.useEffect(() => () => { if (scrollTimer.current !== null) clearTimeout(scrollTimer.current) }, [])

  /** The line a pick pointed at, while that part stays selected. */
  const [picked, setPicked] = React.useState<{ part: string; line: number } | null>(null)

  const stepAt = (index: number) => st.steps.find(s => s.index === index) ?? null
  const stepLine = st.step !== null ? stepAt(st.step)?.site : null
  /** The site of the step that first made or changed the selected part. */
  const partSite = st.selected !== null ? st.steps.find(s => s.parts.includes(st.selected!))?.site ?? null : null
  const highlightLine = own(stepLine) ? stepLine.line
    : st.selected !== null ? (picked?.part === st.selected ? picked.line : own(partSite) ? partSite.line : null) : null

  const onPick = (hit: PickHit | null) => {
    if (!store) return
    store.select(hit?.part ?? null)
    const site = hit && hit.step >= 0 ? stepAt(hit.step)?.site : null
    if (hit && own(site)) { setPicked({ part: hit.part, line: site.line }); scrollTo(site.line) }
    else setPicked(null)
  }
  const onStep = (index: number | null) => {
    store?.goToStep(index)
    const site = index !== null ? stepAt(index)?.site : null
    if (own(site)) scrollTo(site.line)
  }
  const onLine = (line: number) => {
    const s = st.steps.find(x => own(x.site) && x.site.line === line)
    if (s) store?.goToStep(s.index)
  }
  const goToSite = (site: SourceSite) => {
    if (!own(site)) return
    if (!sourceOpen) toggleSource(true)
    scrollTo(site.line)
  }

  /* panels' inputs */
  const stats = React.useMemo<PartStats[]>(() => { try { return model ? partStats(model) : [] } catch { return [] } }, [model])
  const part = st.selected !== null ? stats.find(p => p.path === st.selected) ?? null : null
  const paramsSpec = st.lastGood?.paramsSpec ?? NO_PARAMS
  const dirtyParams = React.useMemo(() => new Set(Object.entries(st.paramValues).filter(([n, v]) => paramsSpec[n] && v !== paramsSpec[n]!.default).map(([n]) => n)),
    [st.paramValues, paramsSpec])
  const writable = React.useMemo(() => new Set(Object.entries(paramsSpec).filter(([n, p]) => setParamDefault(st.text, n, p.default) !== null).map(([n]) => n)),
    [st.text, paramsSpec])
  const visible = React.useMemo(() => visibleParts(model, st.hidden, st.solo), [model, st.hidden, st.solo])
  const highlight = React.useMemo(() => highlightOf(model, st.step, st.selected), [model, st.step, st.selected])

  /* notices, said once each */
  const said = React.useRef(0)
  React.useEffect(() => {
    const n = st.notice
    if (!n || n.id <= said.current) return
    said.current = n.id
    shell.toast(noticeToast(n, trRef.current))
  }, [st.notice, shell])

  /* the product next to the source: is it behind? (asked again after a save, a rebuild and changes to either) */
  const watchProduct = full && !pastVersion && hasModel
  const [product, setProduct] = React.useState<{ id: string; stale: boolean } | null>(null)
  const productRef = React.useRef(product)
  productRef.current = product
  const [productAsk, setProductAsk] = React.useState(0)
  React.useEffect(() => {
    if (!watchProduct || st.building) return
    const ac = new AbortController()
    const t = setTimeout(() => {
      productState(shellRef.current, assetRef.current, ac.signal)
        .then(p => { if (!ac.signal.aborted) setProduct(p) })
        .catch(() => { /* not known: say nothing */ })
    }, 200)
    return () => { clearTimeout(t); ac.abort() }
  }, [watchProduct, st.building, productAsk, asset.id])

  /* changes on disk: the source read again (store.externalChange decides what to do), the product asked about again */
  React.useEffect(() => {
    if (!store || pastVersion) return
    let reading = false
    let again = false
    const read = () => {
      if (reading) { again = true; return }
      reading = true
      readDiskText(shellRef.current, assetRef.current)
        .then(text => store.externalChange(text))
        .catch(() => { /* the next change reads again */ })
        .finally(() => { reading = false; if (again) { again = false; read() } })
    }
    const productFile = productPath(asset.path)
    return shell.onAssetChange(ch => {
      if (ch.kind === 'created') { if (ch.path === productFile) setProductAsk(n => n + 1); return }
      if (ch.id === productRef.current?.id) setProductAsk(n => n + 1)
      if (ch.kind !== 'updated' || ch.id !== asset.id) return
      setProductAsk(n => n + 1)
      if (ch.fields.includes('content')) read()
    })
  }, [store, shell, asset.id, asset.path, pastVersion])

  /* ⌘/Ctrl+S anywhere in the editor (the source panel says it first when it has the focus) */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || readOnly || !(e.metaKey || e.ctrlKey) || e.altKey || (e.key !== 's' && e.key !== 'S')) return
    e.preventDefault()
    void store?.save()
  }

  const status = st.saving ? tr('editor.saving') : st.building ? tr('editor.building') : st.running ? tr('editor.running') : null
  const dirty = st.text !== st.savedText

  if (loadError !== null) {
    return (
      <div data-model-editor data-run="error" className="flex h-full w-full items-center justify-center p-6 text-sm text-danger-ink">
        {tr('editor.loadFailed', { detail: loadError })}
      </div>
    )
  }
  if (!loaded) {
    return <div data-model-editor className="flex h-full w-full items-center justify-center text-xs text-ink-3">{tr('editor.loading')}</div>
  }

  const sourcePanel = (
    <SourcePanel text={st.text} onChange={t => store?.edit(t)} readOnly={readOnly}
      highlightLine={highlightLine} errorLine={error && own(error.site) ? error.site.line : null} errorMessage={error?.message ?? null}
      dirty={dirty} onSave={() => { void store?.save() }} onLine={onLine} scrollToLine={scrollLine} />
  )

  if (!hasModel) {
    return (
      <div data-model-editor className="flex h-full min-h-0 w-full flex-col bg-surface-canvas text-ink-1" onKeyDown={onKeyDown}>
        <Banner mark="no-model" tone="info" title={tr('editor.noModel')} hint={tr('editor.noModelHint')} />
        <div className="flex min-h-0 flex-1 flex-col">{sourcePanel}</div>
      </div>
    )
  }

  const viewport = (
    <Viewport shell={shell} path={asset.path} model={model} view={view} shading={shading} onView={setView} onShading={setShading}
      visible={visible} highlight={highlight} onPick={onPick} error={error?.message ?? null} status={status}
      idColors={idColors}
      reference={sheet ? { ref: sheet, mode: referenceMode, opacity: referenceOpacity, onMode: setReferenceMode, onOpacity: setReferenceOpacity } : null}
      tools={full ? (
        <button type="button" data-source-toggle aria-expanded={sourceOpen} onClick={() => toggleSource()}
          title={tr(sourceOpen ? 'editor.source.hide' : 'editor.source.show')} aria-label={tr(sourceOpen ? 'editor.source.hide' : 'editor.source.show')}
          className="grid size-6 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-fill-hover hover:text-ink-1">
          <Icon name="chevron-down" size={14} className={cn(!sourceOpen && 'rotate-180')} />
        </button>
      ) : undefined} />
  )

  if (!full) {
    return <div data-model-editor data-run={runState} className="h-full w-full min-h-0">{viewport}</div>
  }

  return (
    <div data-model-editor data-run={runState} data-dirty={dirty || undefined} onKeyDown={onKeyDown}
      className="flex h-full min-h-0 w-full flex-col bg-surface-canvas text-ink-1">
      {st.conflict !== null && (
        <Banner mark="conflict" tone="warning" title={tr('editor.conflict')} hint={tr('editor.conflictHint')}>
          <Button type="button" size="sm" variant="ghost" data-use-disk onClick={() => store?.resolveConflict('disk')}>{tr('editor.useDisk')}</Button>
          <Button type="button" size="sm" data-keep-mine onClick={() => store?.resolveConflict('mine')}>{tr('editor.keepMine')}</Button>
        </Banner>
      )}
      {product?.stale && !st.building && !pastVersion && (
        <Banner mark="stale" tone="warning" title={tr('editor.stale')} hint={tr('editor.staleHint', { path: productPath(asset.path) })}>
          <Button type="button" size="sm" data-rebuild onClick={() => { void store?.rebuild() }}>
            <Icon name="refresh-cw" size={13} />{tr('editor.rebuild')}
          </Button>
        </Banner>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-56 shrink-0 flex-col border-r border-line-hairline bg-surface-panel">
          <div className="flex min-h-0 flex-1 basis-0 flex-col">
            <Outliner model={model} selected={st.selected} hidden={st.hidden} solo={st.solo}
              onSelect={p => { store?.select(p); setPicked(null) }} onToggleHidden={p => store?.toggleHidden(p)} onSolo={p => store?.setSolo(p)} />
          </div>
          <div className="flex min-h-0 flex-1 basis-0 flex-col border-t border-line-hairline">
            <StepList steps={st.steps} current={st.step} error={error} onStep={onStep} />
          </div>
        </aside>
        <main className="relative min-h-0 min-w-0 flex-1">{viewport}</main>
        <aside className="flex w-64 shrink-0 flex-col border-l border-line-hairline bg-surface-panel">
          <Properties part={part} site={part ? partSite : null} paramsSpec={paramsSpec} values={st.paramValues} dirty={dirtyParams}
            canWriteBack={n => !readOnly && writable.has(n)} onParam={(n, v) => store?.setParam(n, v)} onWriteBack={n => store?.writeBack(n)}
            onResetParams={() => store?.resetParams()} onGoToSite={goToSite} />
        </aside>
      </div>
      {sourceOpen && (
        <div data-source-dock className="flex h-[36%] min-h-40 shrink-0 flex-col border-t border-line-hairline">{sourcePanel}</div>
      )}
    </div>
  )
}

export default Viewer
