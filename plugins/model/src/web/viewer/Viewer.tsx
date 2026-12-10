/**
 * The 3D model viewer (builtin-plugins.md「查看器功能」, prototype model.js). Tool bar: what changes every few
 * seconds while checking (split mode, channel, projection, framing, turntable, size, output, options). On the
 * viewport: what is manipulated in place (orbit, view cube, wipe divider, strip channels, animation). The
 * 「查看选项」panel: what is set once per session and what is only read.
 * Quick look and the shell's side-by-side compare get the compact form: turntable, no chrome.
 *
 * The same viewer shows both formats (ADR-086): a model opens in its rest pose with every clip that can be played on
 * it — its own and those of the animation assets that point at it (ADR-088); an animation opens on its first clip,
 * on the mesh of the model it is paired with, or as bones.
 */
import * as React from 'react'
import * as THREE from 'three'
import {
  Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, useShell, type ViewerProps
} from '@bowerbird/plugin-sdk/web'
import type { TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import { getHub, canvasToBlob, pixelRatio } from '../three/hub'
import { ModelLoadError, type LoadedModel } from '../three/load'
import { isSceneAsset, loadScene, type LoadedScene } from '../three/scene-load'
import { analyze, type ModelAnalysis } from '../three/analyze'
import { ModelStage } from '../three/stage'
import { ViewerEngine, initialState, PANEL_W, channelOnly, lookOf, type ViewState, type SplitMode } from './engine'
import { channelName, initialStrips, initialWipe, nextStrip, parseChannel, NO_CAPS } from '../lib/channels'
import { ChannelMenu } from './ChannelMenu'
import { WipeOverlay, StripsOverlay, Timeline, ClockBar, Note, LoadingRing, LookChoices, type TimelineHandle, type ClockBarHandle } from './Overlays'
import { AnimationSection, type ClipRow } from './AnimationSection'
import { SceneSection, itemsToDrafts, type SceneItemDraft } from './SceneSection'
import { animationsOf, isAnimationAsset, loadClipsOf, loadShown, pairedModel } from '../anim/partners'
import { clipNotes, FIELDS_NS, transitionPlan, withClipNote, type ClipNote } from '../anim/clips'
import { familyOf } from '../../shared/anim'
import { modelCameras, withModelCamera, withSceneCamera, withSceneItemTransform, type CameraDef } from '../../shared/scene/format'
import { Panel, type HdrAsset } from './Panel'
import { ShotDialog } from './ShotDialog'
import { drawGizmo, drawSize } from './frame-overlays'
import { ensureStyles } from './styles'
import { describeFailure, NoWebGLError } from '../failure'
import { useT } from '../i18n'
import { IconButton, Seg } from './ui'
import { Icon } from '../icons'
import { loadSettings, modelSettings } from '../settings'
import { LookdevSection } from './LookdevSection'
import { StageLooks } from '../lookdev/looks'
import { lookdevStore, baseOf, MODIFIED } from '../lookdev/store'
import { assetAt, type CatalogEntry, type Resolved } from '../lookdev/catalog'
import { describeLookdevError } from '../lookdev/errors'
import { withHdr } from '../lookdev/tune'
import { rememberShell } from '../lookdev/shell'

type LoadState =
  | { phase: 'loading'; loaded: number; total: number | null; ring: boolean; parsing: boolean }
  | { phase: 'ready' }
  | { phase: 'error'; error: unknown }

interface Loaded {
  model: LoadedModel
  analysis: ModelAnalysis
  stage: ModelStage
  borrowed: { id: string; name: string } | null
  failed: { id: string; name: string } | null
  scene: LoadedScene | null
}

type Fields = Record<string, Record<string, unknown>>

/**
 * Why the model is not shown, in the shell's language. Retry only where another try can differ (a fetch, or a
 * decode that may have been cut short); a Draco mesh or a browser without WebGL gives the same answer again.
 */
function Failure({ error, url, name, onRetry }: { error: unknown; url: string; name: string; onRetry(): void }) {
  const tr = useT()
  const { title, detail, raw } = describeFailure(error, tr)
  const noWebgl = error instanceof NoWebGLError
  const unsupported = error instanceof ModelLoadError && error.kind === 'unsupported'
  return (
    <div className="absolute inset-0 grid place-items-center p-6">
      <div role="alert" className="grid max-w-sm justify-items-center gap-2 text-center">
        <div className="grid size-10 place-items-center rounded-full bg-fill-rest text-ink-2"><Icon name={noWebgl || unsupported ? 'circle-alert' : 'triangle-alert'} size={24} /></div>
        <h3 className="text-sm font-medium text-ink-1">{title}</h3>
        {detail && <p className={cn('text-xs text-ink-2', raw ? 'font-mono break-all' : 'text-pretty')}>{detail}</p>}
        {!noWebgl && (
          <div className="mt-2 flex gap-2">
            {!unsupported && <Button size="sm" onClick={onRetry}><Icon name="refresh-cw" size={14} />{tr('retry')}</Button>}
            <Button size="sm" variant={unsupported ? 'secondary' : 'outline'} asChild><a href={url} download={name}><Icon name="download" size={14} />{tr('download')}</a></Button>
          </div>
        )}
      </div>
    </div>
  )
}

const STORE_PANEL = 'viewer.panel'
const STORE_SECTIONS = 'viewer.sections'

export function ModelViewer({ asset, source, mode = 'detail' }: ViewerProps) {
  ensureStyles()
  const shell = useShell()
  const tr = useT()
  const trRef = React.useRef(tr)
  trRef.current = tr
  const compact = mode === 'quicklook' || mode === 'compare'
  const animation = isAnimationAsset(asset)
  const sceneAsset = isSceneAsset(asset)
  const [st, setSt] = React.useState<ViewState>(() => ({
    // an animation opens on its first clip; in the compact form it plays instead of turning (ADR-085)
    ...initialState(compact, modelSettings().lookdev, animation ? 0 : -1),
    ...(animation && compact ? { play: true, turn: false } : {}),
    panel: !compact && !!shell.storage.get<boolean>(STORE_PANEL)
  }))
  // The shell keeps one viewer while people go from asset to asset (prev / next, a relation, the links in the「动作」
  // list): what is posed belongs to the asset, so it starts over — a model in its rest pose, an animation on its
  // first clip — before the new file is loaded. Versions of one asset keep the clip (ADR-085).
  const [posedFor, setPosedFor] = React.useState(asset.id)
  if (posedFor !== asset.id) {
    setPosedFor(asset.id)
    // (the compact form — quick look, compare — plays an animation and turns a model)
    setSt(s => ({ ...s, clip: animation ? 0 : -1, blend: null, loop: true, play: animation && compact, ...(compact ? { turn: !animation } : {}) }))
  }
  const set = React.useCallback((p: Partial<ViewState>) => setSt(s => ({ ...s, ...p })), [])
  const [load, setLoad] = React.useState<LoadState>({ phase: 'loading', loaded: 0, total: asset.size || null, ring: false, parsing: false })
  const [loaded, setLoaded] = React.useState<Loaded | null>(null)
  const [size, setSize] = React.useState({ W: 1, H: 1 })
  const [reload, setReload] = React.useState(0)
  const [sections, setSections] = React.useState<Record<string, boolean>>(() => shell.storage.get(STORE_SECTIONS) ?? {})
  const [hdrs, setHdrs] = React.useState<HdrAsset[] | null>(null)
  const [entries, setEntries] = React.useState<CatalogEntry[] | null>(null)
  const [resolved, setResolved] = React.useState<Resolved | null>(null)
  const [lookError, setLookError] = React.useState<{ id: string; text: string } | null>(null)
  const [storeVersion, setStoreVersion] = React.useState(lookdevStore.version)
  const [saving, setSaving] = React.useState(false)
  const [shotOpen, setShotOpen] = React.useState(false)
  const [activeCamera, setActiveCamera] = React.useState<string | null>(null)
  const [camSaving, setCamSaving] = React.useState(false)
  const [sceneCameras, setSceneCameras] = React.useState<Record<string, CameraDef>>({})
  const [clock, setClock] = React.useState({ active: false, playing: true })
  const [sceneDrafts, setSceneDrafts] = React.useState<SceneItemDraft[]>([])
  const [sceneSelected, setSceneSelected] = React.useState(-1)
  const [transformMode, setTransformModeState] = React.useState<TransformControlsMode>('translate')
  const [sceneDirty, setSceneDirty] = React.useState(false)
  const [sceneSaving, setSceneSaving] = React.useState(false)
  const sceneRawRef = React.useRef<Record<string, unknown> | null>(null)
  /** Bumped when clips of an animation asset were added to the stage. */
  const [clipsVersion, setClipsVersion] = React.useState(0)
  /** `fields` of the assets clips come from, as last read or written here: '' is this asset, else the source's id. */
  const [fieldsOf, setFieldsOf] = React.useState<Record<string, Fields>>({})
  /** The asset as read after pairing a model here (the shell's copy follows a moment later). */
  const [fresh, setFresh] = React.useState<typeof asset | null>(null)
  const current = fresh && fresh.id === asset.id ? fresh : asset
  const envTouched = React.useRef(false)
  const failedOnce = React.useRef<string | null>(null)

  const rootRef = React.useRef<HTMLDivElement>(null)
  const viewRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const dimsRef = React.useRef<HTMLDivElement>(null)
  const gizmoRef = React.useRef<SVGSVGElement>(null)
  const timelineRef = React.useRef<TimelineHandle>(null)
  const clockBarRef = React.useRef<ClockBarHandle>(null)
  const camInputRef = React.useRef<HTMLInputElement>(null)
  const engineRef = React.useRef<ViewerEngine | null>(null)
  const stRef = React.useRef(st)
  stRef.current = st

  const caps = loaded?.analysis.caps ?? NO_CAPS
  const shownWith = animation ? pairedModel(current)?.to ?? '' : sceneAsset || compact ? '' : animationsOf(current).map(a => a.id).join(' ')
  React.useEffect(() => { setFresh(null); setFieldsOf(f => ({ ...f, '': asset.fields })); setActiveCamera(null) }, [asset.id, asset.fields, asset.relations])
  /* the clip list: every clip on the stage with what people noted about it in its own file's .bmeta (ADR-089) */
  const clips = React.useMemo<ClipRow[]>(() => (loaded?.stage.entries ?? []).map((e, i) => {
    const note: ClipNote = (e.name ? clipNotes(fieldsOf[e.source?.id ?? ''])[e.name] : undefined) ?? {}
    const title = note.title ?? null
    return {
      index: i, name: e.name, label: title ?? e.name ?? tr('clipN', { n: i + 1 }), title,
      duration: e.duration, fps: e.fps, last: e.last, loops: note.loop ?? e.loops, source: e.source, unbound: e.unbound
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [loaded, clipsVersion, fieldsOf, tr])
  const clipsRef = React.useRef(clips)
  clipsRef.current = clips
  const plan = st.blend && clips[st.clip] && clips[st.blend.to] ? transitionPlan(clips[st.clip]!.duration, clips[st.blend.to]!.duration, st.blend.fade) : null
  const span = plan?.length ?? clips[st.clip]?.duration ?? 0

  /* settings: the library's default LookDev, unless the person already picked one */
  React.useEffect(() => {
    rememberShell(shell)
    lookdevStore.attach(shell)
    void loadSettings(shell).then(s => { if (!envTouched.current) setSt(p => ({ ...p, look: s.lookdev })); engineRef.current?.invalidate() })
    return lookdevStore.subscribe(() => setStoreVersion(lookdevStore.version))
  }, [shell])

  /* engine + loading; a new file (or a version) loads from scratch */
  React.useEffect(() => {
    const hub = getHub()
    const canvas = canvasRef.current
    if (!hub || !canvas) { setLoad({ phase: 'error', error: new NoWebGLError() }); return }
    const engine = new ViewerEngine(hub, canvas, stRef.current, {
      compact,
      pixelRatio: () => pixelRatio(modelSettings().maxPixelRatio),
      onFrame: f => {
        const s = stRef.current
        if (dimsRef.current) {
          if (s.dims && !compact) drawSize(dimsRef.current, f.cam as THREE.PerspectiveCamera, f.W, f.H, f.stage.shown, s.fov, trRef.current)
          else dimsRef.current.innerHTML = ''
        }
        if (gizmoRef.current && !compact) drawGizmo(gizmoRef.current, f.cam, trRef.current)
      },
      onTime: (t, playing) => {
        timelineRef.current?.setTime(t)
        if (!playing && stRef.current.play) setSt(s => ({ ...s, play: false }))
      },
      onClock: (t, active, playing) => {
        clockBarRef.current?.setTime(t)
        timelineRef.current?.setClockTime?.(t)
        setClock(c => (c.active === active && c.playing === playing ? c : { active, playing }))
      },
      onCameraCleared: () => setActiveCamera(null),
      onTurnChange: on => setSt(s => (s.turn === on ? s : { ...s, turn: on })),
      onDrawError: (e, s) => engine.looks?.failed(s.look, e),
      onSceneItemSelect: index => {
        setSceneSelected(index)
        engine.selectSceneItem(index)
      },
      onSceneItemChange: (index, t) => {
        setSceneDrafts(list => list.map((it, i) => (i === index ? { ...it, ...t } : it)))
        setSceneDirty(true)
      }
    })
    engineRef.current = engine
    // layout size, not getBoundingClientRect(): quick look opens this view scaled down from the grid cell (a CSS
    // transform), and a transformed size would leave the canvas at cell size, blurred and stretched
    const box = viewRef.current
    if (box) engine.resize(box.clientWidth, box.clientHeight)
    const ac = new AbortController()
    setLoaded(null)
    setActiveCamera(null)
    setSceneSelected(-1)
    setSceneDirty(false)
    setClock({ active: false, playing: true })
    setLoad({ phase: 'loading', loaded: 0, total: asset.size || null, ring: false, parsing: false })
    const ringTimer = setTimeout(() => setLoad(l => (l.phase === 'loading' ? { ...l, ring: true } : l)), 150)
    let last = 0
    const loadPromise: Promise<{ model: LoadedModel; borrowed: { id: string; name: string } | null; failed: { id: string; name: string } | null; scene: LoadedScene | null }> = sceneAsset
      ? loadScene(current, source, shell, { signal: ac.signal }).then(sc => ({ model: sc.model, borrowed: null, failed: null, scene: sc }))
      : loadShown(current, source, shell, {
        signal: ac.signal,
        sizeHint: asset.size,
        onProgress: (n, total, phase) => {
          const now = performance.now()
          if (phase === 'download' && now - last < 60) return
          last = now
          setLoad(l => (l.phase === 'loading' ? { ...l, loaded: n, total: total ?? l.total, parsing: phase === 'parse' } : l))
        }
      }).then(res => ({ ...res, scene: null }))
    loadPromise.then(({ model, borrowed, failed, scene: loadedScene }) => {
      if (ac.signal.aborted) { model.dispose(); return }
      const analysis = analyze(model)
      const stage = new ModelStage(model, analysis, loadedScene?.items ?? [])
      engine.looks = new StageLooks(hub, stage, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, shell, {
        onReady: () => engine.invalidate(),
        onError: (id, e) => {
          const text = describeLookdevError(e, trRef.current)
          if (id === stRef.current.look) setLookError({ id, text })
          shell.toast({ title: trRef.current('lookFailed'), description: text, kind: 'error' })
        }
      })
      engine.attach(stage, loadedScene)
      if (loadedScene) {
        sceneRawRef.current = loadedScene.raw
        setSceneCameras(loadedScene.doc.cameras)
        setSceneDrafts(itemsToDrafts(loadedScene.doc.items))
      } else {
        sceneRawRef.current = null
        setSceneCameras({})
        setSceneDrafts([])
      }
      setLoaded({ model, analysis, stage, borrowed, failed, scene: loadedScene })
      setLoad({ phase: 'ready' })
      failedOnce.current = null
      // a model's other clips: one animation asset after the other, each added as it arrives (ADR-088)
      if (!animation && !sceneAsset && !compact) void (async () => {
        for (const a of animationsOf(current)) {
          if (ac.signal.aborted) return
          try {
            const got = await loadClipsOf(shell, a.id, ac.signal)
            if (ac.signal.aborted) { got.model.dispose(); return }
            const first = stage.entries.length
            stage.addClips(got.model.animations, { id: a.id, name: got.detail.name }, got.model.frameRate)
            got.model.dispose()
            setFieldsOf(f => ({ ...f, [a.id]: got.detail.fields }))
            setClipsVersion(v => v + 1)
            engine.clipsChanged(got.model.animations.map((_, i) => first + i))
          } catch (e) {
            if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return
            shell.toast({ title: trRef.current('clipsFailed', { name: a.name }), description: (e as Error)?.message, kind: 'error' })
          }
        }
      })()
    }).catch((e: unknown) => {
      if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return
      const kind = e instanceof ModelLoadError ? e.kind : 'decode'
      if (failedOnce.current === kind) shell.toast({ title: trRef.current(kind === 'load' ? 'retryStillLoad' : 'retryStillDecode'), kind: 'error' })
      failedOnce.current = kind
      setLoad({ phase: 'error', error: e })
    }).finally(() => clearTimeout(ringTimer))
    return () => {
      ac.abort()
      clearTimeout(ringTimer)
      engine.dispose()
      engineRef.current = null
    }
    // the file to show is the source; asset fields only label it — except the relations that say what else is shown
    // with it: the model an animation is played on, the animations whose clips a model lists (ADR-088)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url, reload, compact, shownWith])

  React.useEffect(() => { engineRef.current?.setState(st) }, [st])

  /* the current preset's document, for the panel (again after an edit or a change on disk) */
  React.useEffect(() => {
    let live = true
    lookdevStore.get(shell, st.look, tr).then(r => { if (live) { setResolved(r); setLookError(e => (e?.id === st.look ? null : e)) } }).catch(e => {
      if (!live) return
      setResolved(null)
      const text = describeLookdevError(e, trRef.current)
      setLookError({ id: st.look, text })
    })
    return () => { live = false }
  }, [st.look, storeVersion, shell, tr])

  const loadLists = React.useCallback(() => {
    void lookdevStore.list(shell, trRef.current).then(setEntries).catch(() => setEntries([]))
    if (hdrs === null) {
      shell.api.search(shell.library.id, { filter: { format: ['unknown'] }, sort: 'name', limit: 1000 })
        .then(r => setHdrs(r.items.filter(a => /\.hdr$/i.test(a.name)).map(a => ({ id: a.id, name: a.name, path: a.path }))))
        .catch(() => setHdrs([]))
    }
  }, [shell, hdrs])
  React.useEffect(() => { if (!compact) loadLists() }, [storeVersion]) // eslint-disable-line react-hooks/exhaustive-deps

  /* tuning: an edit makes「（已修改）」; dragging a slider sends at most one edit a frame */
  const pendingEdit = React.useRef<{ id: string; raw: Record<string, unknown> } | null>(null)
  const editLook = React.useCallback((raw: Record<string, unknown>) => {
    const id = stRef.current.look
    const first = !pendingEdit.current
    pendingEdit.current = { id, raw }
    if (!id.endsWith(MODIFIED)) { envTouched.current = true; setSt(s => ({ ...s, look: baseOf(id) + MODIFIED })) }
    if (first) requestAnimationFrame(() => { const p = pendingEdit.current; pendingEdit.current = null; if (p) lookdevStore.edit(p.id, p.raw) })
  }, [])
  const saveLook = async () => {
    const r = resolved
    if (!r) return
    const text = JSON.stringify(r.raw, null, 2) + '\n'
    const lib = shell.library.id
    setSaving(true)
    try {
      if (r.origin === 'library' && r.path) {
        const a = await assetAt(shell, r.path, undefined, true)
        if (!a) throw new Error(r.path)
        await shell.api.assets.replaceContent(lib, a.id, new File([text], r.path.split('/').pop()!, { type: 'application/json' }), tr('ld.saveNote'))
        lookdevStore.saved(r.id)
        set({ look: 'lib:' + r.path })
        shell.toast({ title: tr('ld.savedTo', { path: r.path }), kind: 'success' })
      } else {
        const stem = (r.title.replace(/[（(].*$/, '').trim() || 'lookdev').replace(/[\\/:*?"<>|]+/g, '-')
        const res = await shell.api.assets.register(lib, { folder: 'lookdev', name: `${stem}.lookdev.json`, onConflict: 'keep-both' }, new File([text], `${stem}.lookdev.json`, { type: 'application/json' }))
        const path = res.asset?.path
        lookdevStore.saved(r.id)
        if (path) set({ look: 'lib:' + path })
        shell.toast({ title: tr('ld.savedTo', { path: path ?? 'lookdev/' }), kind: 'success' })
      }
    } catch (e) {
      shell.toast({ title: tr('ld.saveFailed'), description: (e as Error).message, kind: 'error' })
    } finally { setSaving(false) }
  }
  const revertLook = () => { const id = stRef.current.look; lookdevStore.revert(id); set({ look: baseOf(id) }) }
  const useHdr = (path: string) => { if (resolved) editLook(withHdr(resolved.raw, path)) }

  /* viewport size */
  React.useEffect(() => {
    const el = viewRef.current
    if (!el) return
    // contentRect is the layout size, unaffected by CSS transforms (quick look's grow-from-cell animation)
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e!.contentRect
      setSize({ W: width, H: height })
      engineRef.current?.resize(width, height)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const togglePanel = () => { const v = !st.panel; shell.storage.set(STORE_PANEL, v); set({ panel: v }) }
  const toggleSection = (id: string) => setSections(s => {
    const defaults: Record<string, boolean> = { env: true, cam: false, scene: true, struct: false, anim: true, info: false }
    const next = { ...s, [id]: !(s[id] ?? defaults[id]) }
    shell.storage.set(STORE_SECTIONS, next)
    return next
  })

  /* saved cameras (scene: `*.scene.json` `"cameras"`, single model: `.bmeta` `fields['bowerbird-model'].cameras`) */
  const sceneCoords = loaded?.scene?.doc.coordinates ?? 'gltf'
  const cameras = React.useMemo<Record<string, CameraDef>>(
    () => (sceneAsset ? sceneCameras : modelCameras(fieldsOf[''] ?? current.fields)),
    [sceneAsset, sceneCameras, fieldsOf, current.fields]
  )
  const applyCamera = (name: string) => {
    const def = cameras[name]
    if (!def || !engineRef.current) return
    engineRef.current.applyCamera(def, sceneCoords)
    setActiveCamera(name)
    set({
      ortho: def.projection === 'ortho',
      turn: false,
      ...(def.projection === 'persp' ? { fov: Math.round(def.fov) } : {})
    })
  }
  const writeCamera = async (name: string, def: CameraDef | null) => {
    const lib = shell.library.id
    setCamSaving(true)
    try {
      if (sceneAsset) {
        const base = sceneRawRef.current
        if (!base) return
        const nextRaw = withSceneCamera(base, name, def)
        const text = JSON.stringify(nextRaw, null, 2) + '\n'
        await shell.api.assets.replaceContent(lib, asset.id, new File([text], asset.name, { type: 'application/json' }), tr('cam.saveNote'))
        sceneRawRef.current = nextRaw
        setSceneCameras(prev => {
          const copy = { ...prev }
          if (def === null) delete copy[name]
          else copy[name] = def
          return copy
        })
      } else {
        const freshFields = (await shell.api.assets.get(lib, asset.id)).fields
        const ns = withModelCamera(freshFields, name, def)
        const r = await shell.api.assets.apply(lib, { items: [{ id: asset.id, fields: { [FIELDS_NS]: ns } }] })
        const err = r.results[0]?.error
        if (err) throw new Error(err.message)
        const nextFields: Fields = { ...freshFields }
        if (ns) nextFields[FIELDS_NS] = ns
        else delete nextFields[FIELDS_NS]
        setFieldsOf(f => ({ ...f, '': nextFields }))
      }
      if (def === null) {
        setActiveCamera(cur => (cur === name ? null : cur))
        shell.toast({ title: tr('cam.deletedToast', { name }), kind: 'success' })
      } else {
        setActiveCamera(name)
        shell.toast({ title: tr('cam.savedToast', { name }), kind: 'success' })
      }
    } catch (e) {
      shell.toast({ title: tr('cam.saveFailed'), description: (e as Error).message, kind: 'error' })
    } finally {
      setCamSaving(false)
    }
  }
  const saveCamera = (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const def = engineRef.current?.captureCamera(sceneCoords)
    if (!def) return
    void writeCamera(trimmed, def)
  }
  const deleteCamera = (name: string) => { void writeCamera(name, null) }
  const openSaveCamera = () => {
    if (!st.panel) togglePanel()
    setSections(s => {
      const next = { ...s, cam: true }
      shell.storage.set(STORE_SECTIONS, next)
      return next
    })
    setTimeout(() => camInputRef.current?.focus(), 60)
  }

  /* scene item selection, gizmo & save back to `*.scene.json` */
  const selectSceneItem = (index: number) => {
    setSceneSelected(index)
    engineRef.current?.selectSceneItem(index)
  }
  const setTransformMode = (m: TransformControlsMode) => {
    setTransformModeState(m)
    engineRef.current?.setTransformMode(m)
  }
  const editSceneItem = (index: number, patch: Partial<Pick<SceneItemDraft, 'position' | 'rotation' | 'scale' | 'visible'>>) => {
    setSceneDrafts(list => {
      const next = list.map((it, i) => (i === index ? { ...it, ...patch } : it))
      const updated = next[index]
      if (updated) engineRef.current?.updateSceneItem(index, updated)
      return next
    })
    setSceneDirty(true)
  }
  const saveScene = async () => {
    const base = sceneRawRef.current
    if (!base) return
    setSceneSaving(true)
    try {
      let nextRaw = base
      sceneDrafts.forEach((d, i) => {
        nextRaw = withSceneItemTransform(nextRaw, i, { position: d.position, rotation: d.rotation, scale: d.scale, visible: d.visible })
      })
      const text = JSON.stringify(nextRaw, null, 2) + '\n'
      await shell.api.assets.replaceContent(shell.library.id, asset.id, new File([text], asset.name, { type: 'application/json' }), tr('scene.saveNote'))
      sceneRawRef.current = nextRaw
      setSceneDirty(false)
      shell.toast({ title: tr('scene.savedToast', { name: asset.name }), kind: 'success' })
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: (e as Error).message, kind: 'error' })
    } finally {
      setSceneSaving(false)
    }
  }
  const revertScene = () => {
    if (!loaded?.scene) return
    const freshDrafts = itemsToDrafts(loaded.scene.doc.items)
    setSceneDrafts(freshDrafts)
    freshDrafts.forEach((d, i) => engineRef.current?.updateSceneItem(i, d))
    setSceneDirty(false)
  }

  /* shader / scene time clock */
  const toggleClock = () => engineRef.current?.setClockPlaying(!clock.playing)
  const resetClock = () => engineRef.current?.resetTime()
  const setMode = (m: SplitMode) => {
    if (m === st.mode) return
    const p: Partial<ViewState> = { mode: m }
    if (m === 'wipe') p.wipe = { ch: initialWipe(st.ch), x: (size.W - (st.panel ? PANEL_W : 0)) / 2 / Math.max(1, size.W), y: 0.5, ang: 0 }
    if (m === 'strips' && st.mode === 'single') p.strips = initialStrips(st.ch)
    set(p)
  }

  /* output */
  const shoot = React.useCallback((px: number, transparent: boolean) => engineRef.current!.capture(px, transparent), [])
  const titleOf = React.useCallback((id: string) => entries?.find(e => e.id === id)?.title ?? (resolved?.id === id ? resolved.title : id), [entries, resolved])
  const shotParams = React.useCallback(() => {
    const s = stRef.current, e = engineRef.current
    const cam = e?.camera(), target = e?.orbit?.target
    const r3 = (v: THREE.Vector3 | undefined) => (v ? [v.x, v.y, v.z].map(n => Math.round(n * 1000) / 1000) : null)
    const look = s.mode === 'single' ? lookOf(s.ch, s.look) : s.look
    return {
      channel: channelName(s.mode === 'single' ? channelOnly(s.ch) : 'full', caps.vcolSets, tr),
      camera: { projection: s.ortho ? 'orthographic' : 'perspective', fov: s.fov, position: r3(cam?.position), target: r3(target) },
      lookdev: { id: baseOf(look), name: titleOf(look), modified: look.endsWith(MODIFIED) }
    }
  }, [caps.vcolSets, tr, titleOf])
  const setThumbnail = async () => {
    const lib = shell.library.id
    try {
      const blob = await canvasToBlob(shoot(512, false), 'image/webp', 0.9)
      let prev: Blob | null = null
      if (asset.thumbnailManual) prev = await fetch(shell.api.assets.thumbnailUrl(lib, asset.id)).then(r => (r.ok ? r.blob() : null)).catch(() => null)
      await shell.api.assets.putThumbnail(lib, asset.id, blob)
      shell.toast({
        title: tr('thumbSet'), kind: 'success',
        undo: async () => { if (prev) await shell.api.assets.putThumbnail(lib, asset.id, prev); else await shell.api.assets.clearThumbnail(lib, asset.id) }
      })
    } catch (e) {
      shell.toast({ title: tr('thumbFailed'), description: (e as Error).message, kind: 'error' })
    }
  }

  /* pointer on the viewport: orbit, pan (Shift or right button), zoom, double-click to frame */
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    rootRef.current?.focus({ preventScroll: true })
    const claimed = engineRef.current?.pointerDown(e.clientX, e.clientY, e.shiftKey || e.button === 2)
    if (claimed) {
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* synthetic */ }
    }
  }
  React.useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const wheel = (e: WheelEvent) => { e.preventDefault(); engineRef.current?.wheel(e.deltaY) }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  /**
   * Play or pause; from the rest pose, playing starts the first clip (ADR-085). The bar's loop switch is the
   * viewer's, not the clip's: the「循环」column says whether a clip's ends meet, and most clips straight out of a tool
   * do not quite, though the game loops them — so the switch stays as the person set it (on to begin with, ADR-089).
   */
  const togglePlay = () => {
    if (!clips.length) return
    if (st.clip < 0) set({ clip: 0, blend: null, play: true })
    else set({ play: !st.play })
  }
  const stepFrame = (n: number) => { if (st.play) set({ play: false }); engineRef.current?.stepFrame(n) }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (compact || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === ' ' && !target.closest('input, textarea')) {
      if (clips.length) {
        e.preventDefault(); e.stopPropagation(); togglePlay()
        return
      }
      if (clock.active) {
        e.preventDefault(); e.stopPropagation(); toggleClock()
        return
      }
    }
    if (!clips.length) return
    // one frame back / forward (Shift: ten) while something is on the timeline; sliders and fields keep their arrows
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && span > 0 && !target.closest('input, textarea, [role="slider"], [role="menu"], [role="radiogroup"], [contenteditable="true"]')) {
      e.preventDefault(); e.stopPropagation()
      stepFrame((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1))
    }
  }

  /* what people note about a clip goes into the .bmeta of the file the clip is in (ADR-089) */
  const saveNote = async (row: ClipRow, patch: { title?: string | null; loop?: boolean | null }) => {
    if (row.name === null) return
    const name = row.name
    const key = row.source?.id ?? ''
    const id = row.source?.id ?? asset.id
    const merge = (fields: Fields): { ns: Record<string, unknown> | null; next: Fields } => {
      const ns = withClipNote(fields, name, patch)
      const next: Fields = { ...fields }
      if (ns) next[FIELDS_NS] = ns; else delete next[FIELDS_NS]
      return { ns, next }
    }
    // shown at once from what this viewer last read; written on top of what the .bmeta holds now, so a name someone
    // else gave another clip of the same file in the meantime is kept
    setFieldsOf(f => ({ ...f, [key]: merge(f[key] ?? {}).next }))
    let fresh: Fields | null = null
    try {
      fresh = (await shell.api.assets.get(shell.library.id, id)).fields
      const { ns, next } = merge(fresh)
      const r = await shell.api.assets.apply(shell.library.id, { items: [{ id, fields: { [FIELDS_NS]: ns } }] })
      const err = r.results[0]?.error
      if (err) throw new Error(err.message)
      setFieldsOf(f => ({ ...f, [key]: next }))
    } catch (e) {
      // back to what is on disk (read again when the first read failed too: leave what is shown)
      const disk = fresh ?? await shell.api.assets.get(shell.library.id, id).then(a => a.fields).catch(() => null)
      if (disk) setFieldsOf(f => ({ ...f, [key]: disk }))
      shell.toast({ title: tr('noteSaveFailed'), description: (e as Error).message, kind: 'error' })
    }
  }
  const setClipLoop = (row: ClipRow, loops: boolean) => { void saveNote(row, { loop: loops }) }

  /* an animation's model, chosen by hand: the relation keeps its slot, so the next probe leaves it alone (ADR-088) */
  const pickModel = async () => {
    const picked = await shell.pickAsset({ title: tr('pickModelTitle'), formats: ['model'], exclude: [asset.id] })
    if (!picked) return
    const old = current.relations.outgoing.filter(r => r.type === 'uses' && (r.target?.format === 'model' || (r.slot && /\.(glb|gltf|fbx)$/i.test(r.slot))))
    const slot = old.find(r => r.slot)?.slot ?? picked.name
    try {
      const r = await shell.api.assets.apply(shell.library.id, { items: [{
        id: asset.id,
        relations: { remove: old.map(o => ({ type: 'uses', to: o.to, ...(o.slot ? { slot: o.slot } : {}) })), add: [{ type: 'uses', to: picked.id, slot }] }
      }] })
      const err = r.results[0]?.error
      if (err) throw new Error(err.message)
      setFresh(await shell.api.assets.get(shell.library.id, asset.id))
      setReload(n => n + 1)
      // an FBX clip moves bones in centimetres, a glTF one in metres: across the two the names may fit and the sizes not
      const mixed = familyOf(picked.name) !== familyOf(asset.name)
      shell.toast({ title: tr('paired', { name: picked.name }), ...(mixed ? { description: tr('pairedMixed'), kind: 'warning' as const } : { kind: 'success' as const }) })
    } catch (e) {
      shell.toast({ title: tr('pairFailed'), description: (e as Error).message, kind: 'error' })
    }
  }

  const pw = st.panel && !compact ? PANEL_W : 0
  const viewBg: React.CSSProperties = { background: '#2a2c31' }
  const lookChoices = React.useMemo(() => ({
    looks: (entries ?? []).map(e => ({ id: e.id, title: e.title })),
    nameOf: (key: string) => {
      const at = key.indexOf('@')
      const name = channelName(channelOnly(key), caps.vcolSets, tr)
      return at >= 0 ? `${name} · ${titleOf(key.slice(at + 1))}` : name
    }
  }), [entries, caps.vcolSets, tr, titleOf])
  const vcolNote = st.mode === 'single' && parseChannel(st.ch).base === 'vcol' && caps.vcolSets === 0
  const missing = loaded?.model.missing ?? []
  const split = !compact && st.mode !== 'single'

  const ClipMenu = React.useCallback(({ children }: { children: React.ReactElement }) => (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        <DropdownMenuItem onSelect={() => set({ clip: -1, blend: null, play: false })}>
          <span className="inline-grid w-4 place-items-center">{stRef.current.clip < 0 && <Icon name="check" size={14} />}</span>{tr('restPose')}
        </DropdownMenuItem>
        {clips.map((c, i) => (
          <DropdownMenuItem key={i} onSelect={() => set({ clip: i, blend: null })}>
            <span className="inline-grid w-4 place-items-center">{i === stRef.current.clip && <Icon name="check" size={14} />}</span>{c.label} · {tr('seconds', { s: c.duration.toFixed(1) })}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ), [clips, set, tr])

  // the animation bar is centred on the stage (left of an open panel) and at most 560 px wide; the scale box sits in the
  // bottom-left corner (about 160 px with its margin): when they would meet, the scale box moves up (styles.ts)
  const timelineW = Math.min(560, size.W - pw - 32)
  const timelineLabel = st.clip < 0 || !clips[st.clip] ? tr('restPose')
    : st.blend && clips[st.blend.to] ? tr('blendLabel', { a: clips[st.clip]!.label, b: clips[st.blend.to]!.label }) : clips[st.clip]!.label
  const partner = pairedModel(current)
  const cameraNames = Object.keys(cameras)
  const liftScale = (clips.length > 0 || clock.active) && (size.W - pw) / 2 - timelineW / 2 < 172
  return (
    <div ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown} className="relative flex size-full flex-col overflow-hidden outline-none">
      {!compact && (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line-hairline px-2">
          {/* prototype order (model.js): channel menu, then 单视图 / 卷帘 / 多通道斜切 */}
          <ChannelMenu value={st.ch} caps={caps} onPick={k => set({ ch: channelOnly(k) })}>
            <button type="button" title={tr('channel')} aria-hidden={split} tabIndex={split ? -1 : 0}
              className={cn('inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-1 hover:bg-fill-hover', split && 'invisible')}>
              {channelName(st.ch, caps.vcolSets, tr)}<Icon name="chevron-down" size={12} className="text-ink-2" />
            </button>
          </ChannelMenu>
          <Seg<SplitMode> label={tr('splitMode')} value={st.mode} onChange={setMode}
            items={[{ value: 'single', icon: 'square', title: tr('single') }, { value: 'wipe', icon: 'square-split-horizontal', title: tr('wipe') }, { value: 'strips', icon: 'columns-3', title: tr('strips') }]} />
          <i className="mx-1 h-4 w-px bg-line-hairline" />
          <Seg label={tr('projection')} value={st.ortho ? 'ortho' : 'persp'} onChange={v => set({ ortho: v === 'ortho' })}
            items={[{ value: 'persp', label: tr('persp') }, { value: 'ortho', label: tr('ortho') }]} />
          <IconButton icon="focus" label={tr('frame')} onClick={() => engineRef.current?.frameAll()} />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={!loaded} title={tr('cam.saved')}
                className={cn('inline-flex h-7 max-w-36 items-center gap-1 rounded-md px-2 text-xs hover:bg-fill-hover disabled:opacity-40',
                  activeCamera ? 'bg-accent-soft text-accent-ink' : 'text-ink-1')}>
                <Icon name="video" size={12} className="shrink-0" />
                <span className="truncate">{activeCamera ?? tr('cam.menu')}</span>
                <Icon name="chevron-down" size={12} className="shrink-0 text-ink-2" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {cameraNames.length === 0 ? (
                <DropdownMenuItem disabled>{tr('cam.none')}</DropdownMenuItem>
              ) : cameraNames.map(name => (
                <DropdownMenuItem key={name} onSelect={() => applyCamera(name)}>
                  <span className="inline-grid w-4 place-items-center">{activeCamera === name && <Icon name="check" size={14} />}</span>{name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              {activeCamera && (
                <DropdownMenuItem onSelect={() => saveCamera(activeCamera)}>
                  <Icon name="save" size={14} />{tr('cam.updateCurrent', { name: activeCamera })}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={openSaveCamera}>
                <Icon name="plus" size={14} />{tr('cam.saveCurrent')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton icon="rotate-3d" label={tr('turntable')} pressed={st.turn} onClick={() => set({ turn: !st.turn })} />
          <IconButton icon="box" label={tr('dimsTitle')} pressed={st.dims} onClick={() => set({ dims: !st.dims })} />
          <span className="flex-1" />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={!loaded} className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-ink-1 hover:bg-fill-hover disabled:opacity-40">
                <Icon name="camera" size={12} />{tr('output')}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void setThumbnail()}><Icon name="image" size={14} />{tr('setThumb')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setShotOpen(true)}><Icon name="image-plus" size={14} />{tr('saveImage')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton icon="sliders-horizontal" label={tr('viewOptions')} pressed={st.panel} onClick={togglePanel} />
        </div>
      )}
      <div ref={viewRef} className={cn('relative min-h-0 flex-1 overflow-hidden', resolved?.doc.background.type === 'transparent' && 'bbm-checker', liftScale && 'bbm-lift-scale')} style={viewBg}>
        <canvas ref={canvasRef} className={cn('absolute inset-0 block size-full cursor-grab touch-none active:cursor-grabbing', load.phase === 'ready' && 'bbm-arrive')}
          onPointerDown={onPointerDown}
          onPointerMove={e => engineRef.current?.pointerMove(e.clientX, e.clientY)}
          onPointerUp={e => engineRef.current?.pointerUp(e.clientX, e.clientY)} onPointerCancel={() => engineRef.current?.pointerUp()}
          onDoubleClick={() => engineRef.current?.frameAll()} onContextMenu={e => e.preventDefault()} />
        <div ref={dimsRef} className={cn('pointer-events-none absolute inset-0', load.phase !== 'ready' && 'hidden')} />
        <LookChoices.Provider value={lookChoices}>
        {loaded && !compact && st.mode === 'wipe' && (
          <WipeOverlay W={size.W} H={size.H} pw={pw} wipe={st.wipe} caps={caps}
            onChange={w => setSt(s => ({ ...s, wipe: { ...s.wipe, ...w } }))}
            onPick={(i, k) => setSt(s => { const ch = [...s.wipe.ch] as [string, string]; ch[i] = k; return { ...s, wipe: { ...s.wipe, ch } } })} />
        )}
        {loaded && !compact && st.mode === 'strips' && (
          <StripsOverlay W={size.W} H={size.H} pw={pw} strips={st.strips} caps={caps}
            onPick={(i, k) => setSt(s => { const strips = [...s.strips]; strips[i] = k; return { ...s, strips } })}
            onRemove={i => setSt(s => ({ ...s, strips: s.strips.filter((_, j) => j !== i) }))}
            onAdd={() => setSt(s => { const n = nextStrip(s.strips, caps) ?? 'full'; return { ...s, strips: [...s.strips, n] } })} />
        )}
        </LookChoices.Provider>
        {loaded && !compact && clips.length > 0 && (
          <Timeline ref={timelineRef} pw={pw} label={timelineLabel} rest={span <= 0} span={span} fps={clips[st.clip]?.fps ?? 30}
            zone={plan ? { from: plan.lead, to: plan.lead + plan.fade } : null} playing={st.play} loop={st.loop}
            onPlay={togglePlay} onLoop={() => set({ loop: !st.loop })} onStep={stepFrame} onReset={resetClock}
            clockActive={clock.active} clockPlaying={clock.playing} onClockToggle={toggleClock}
            onSeek={t => { set({ play: false }); engineRef.current?.setTime(t) }} ClipMenu={ClipMenu} />
        )}
        {loaded && !compact && clips.length === 0 && clock.active && (
          <ClockBar ref={clockBarRef} pw={pw} playing={clock.playing} onToggle={toggleClock} onReset={resetClock} />
        )}
        {!compact && missing.length > 0 && (
          <Note pw={pw} error>
            <Icon name="unlink" size={12} className="text-danger-ink" />
            <span>{tr('missingBefore')} <b className="font-mono font-normal">{missing[0]}</b>{missing.length > 1 ? tr('missingMore', { n: missing.length }) : ''}</span>
            <Button size="xs" variant="secondary" className="rounded-full" onClick={() => shell.navigate({ to: 'asset', id: asset.id, tab: 'relations' })}>{tr('viewProblem')}</Button>
          </Note>
        )}
        {!compact && missing.length === 0 && vcolNote && <Note pw={pw}>{tr('noVcol')}</Note>}
        {!compact && loaded && animation && !loaded.borrowed && missing.length === 0 && !vcolNote && (
          <Note pw={pw} error={!!loaded.failed}>
            <span>{loaded.failed ? tr('modelFailed', { name: loaded.failed.name }) : tr('noModel')}</span>
            <Button size="xs" variant="secondary" className="-mr-2 rounded-full" onClick={() => void pickModel()}>{tr(partner ? 'changeModel' : 'pairModel')}</Button>
          </Note>
        )}
        {load.phase === 'loading' && load.ring && <LoadingRing pw={pw} loaded={load.loaded} total={load.parsing ? null : load.total} />}
        {load.phase === 'error' && <Failure error={load.error} url={source.url} name={asset.name} onRetry={() => setReload(n => n + 1)} />}
        {!compact && (
          <svg ref={gizmoRef} viewBox="0 0 72 72" aria-label={tr('viewCube')} role="group"
            className={cn('bbm-gizmo absolute size-[72px] transition-[top,right] duration-snappy ease-settle', load.phase !== 'ready' && 'hidden')}
            style={{ top: split ? 40 : 8, right: 8 + pw }}
            onClick={e => { const g = (e.target as Element).closest('[data-view]'); if (g) { engineRef.current?.setView(g.getAttribute('data-view')!); set({ turn: false }) } }} />
        )}
        {!compact && loaded && (
          <Panel open={st.panel} st={st} set={set} asset={asset} analysis={loaded.analysis} textures={loaded.model.textures}
            clips={clips} sections={sections} toggleSection={toggleSection}
            cameras={cameras} activeCamera={activeCamera} camInputRef={camInputRef} camSaving={camSaving}
            onApplyCamera={applyCamera} onSaveCamera={saveCamera} onDeleteCamera={deleteCamera}
            sceneSection={sceneAsset && (
              <SceneSection items={sceneDrafts} selected={sceneSelected} mode={transformMode}
                dirty={sceneDirty} saving={sceneSaving}
                onSelect={selectSceneItem} onMode={setTransformMode} onChange={editSceneItem}
                onSave={() => void saveScene()} onRevert={revertScene} />
            )}
            animation={(clips.length > 0 || animation) && (
              <AnimationSection st={st} set={set} rows={clips}
                partner={animation ? { model: loaded.borrowed, failed: loaded.failed, onOpen: id => shell.navigate({ to: 'asset', id }), onPick: () => void pickModel() } : null}
                onRename={(row, title) => void saveNote(row, { title: title || null })} onLoop={setClipLoop}
                onOpenSource={id => shell.navigate({ to: 'asset', id })} />
            )}
            lookdev={<LookdevSection current={st.look} entries={entries} hdrs={hdrs} loadLists={loadLists} resolved={resolved}
              error={lookError?.id === st.look ? lookError.text : null} saving={saving}
              onPick={id => { envTouched.current = true; set({ look: id }) }} onEdit={editLook} onUseHdr={useHdr}
              onSave={() => void saveLook()} onRevert={revertLook} />} />
        )}
      </div>
      {!compact && loaded && <ShotDialog open={shotOpen} onOpenChange={setShotOpen} asset={asset} shoot={shoot} params={shotParams} />}
    </div>
  )
}
