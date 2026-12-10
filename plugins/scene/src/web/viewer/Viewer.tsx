/**
 * The 3D scene viewer: the model viewer (builtin-plugins.md「查看器功能」, prototype model.js) moved here with what a
 * `*.scene.json` adds (its members, timeline, cameras and look). Tool bar: what changes every few
 * seconds while checking (split mode, channel, projection, framing, turntable, size, output, options). On the
 * viewport: what is manipulated in place (orbit, view cube, wipe divider, strip channels, animation). The
 * 「查看选项」panel: what is set once per session and what is only read.
 * Quick look and the shell's side-by-side compare get the compact form: turntable, no chrome.
 *
 * The same viewer shows both formats (ADR-086): a model opens in its rest pose with every clip that can be played on
 * it — its own and those of the animation assets that point at it (ADR-088); an animation opens on its first clip,
 * on the mesh of the model it is paired with, or as bones.
 *
 * A scene opens as its file says (ADR-113, scenes.md「打开即所见」): its look, camera and time, playing its range,
 * the camera of each shot, a frame of `defaults.size`. What is changed here is temporary — kept in the page address
 * (`camera`, `t`, `look`, `shot`), with「回到场景默认」and「存为场景默认」. Every asset shows which look it previews
 * with and where that comes from, with「设为默认」(ADR-114). Quick look is the same code, writing no address.
 */
import * as React from 'react'
import * as THREE from 'three'
import {
  Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, useShell, type ViewerProps
} from '@bowerbird/plugin-sdk/web'
import type { TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import { getHub, canvasToBlob, pixelRatio } from '@bowerbird/three-kit/web/three/hub'
import { ModelLoadError, type LoadedModel } from '@bowerbird/three-kit/web/three/load'
import { isSceneAsset, loadScene, type LoadedScene } from '../three/scene-load'
import { parseScene, type SceneDoc } from '../../shared/scene/format'
import { PreviewLookError } from '@bowerbird/three-kit/shared/preview-look'
import { analyze, type ModelAnalysis } from '@bowerbird/three-kit/web/three/analyze'
import { SceneStage } from '../three/stage'
import { initialState, PANEL_W, channelOnly, lookOf, type ViewState, type SplitMode } from '@bowerbird/three-kit/web/viewer/engine'
import { SceneViewerEngine, type SceneMoment } from './engine'
import { channelName, initialStrips, initialWipe, nextStrip, parseChannel, NO_CAPS } from '@bowerbird/three-kit/web/lib/channels'
import { ChannelMenu } from '@bowerbird/three-kit/web/viewer/ChannelMenu'
import { WipeOverlay, StripsOverlay, Timeline, ClockBar, Note, LoadingRing, LookChoices, type TimelineHandle, type ClockBarHandle } from '@bowerbird/three-kit/web/viewer/Overlays'
import { AnimationSection, type ClipRow } from '@bowerbird/three-kit/web/viewer/AnimationSection'
import { SceneSection, itemsToDrafts, type SceneItemDraft } from './SceneSection'
import { animationsOf, isAnimationAsset, loadClipsOf, loadShown, pairedModel } from '@bowerbird/three-kit/web/anim/partners'
import { clipNotes, FIELDS_NS, transitionPlan, withClipNote, type ClipNote } from '@bowerbird/three-kit/web/anim/clips'
import { familyOf } from '@bowerbird/three-kit/shared/anim'
import { modelCameras, withModelCamera, withSceneCamera, withSceneItemTransform, type CameraDef } from '../../shared/scene/format'
import {
  baseRefFor, fmtTime, frameRect, idToSetting, internalSize, isTemp, lookMismatches, loopRange, readTempView, sceneMoves, sceneSaveDiff,
  startTime, tempViewParams, withClipFile, withFolderLook, withLibraryLook, type CameraChoice, type SceneDefaultsWanted, type TempView
} from './scene-view'
import { Timebar, type TimebarHandle } from './Timebar'
import { LookSource, type ShownSource } from '@bowerbird/three-kit/web/viewer/LookSource'
import { Panel, type HdrAsset } from '@bowerbird/three-kit/web/viewer/Panel'
import { ShotDialog } from '@bowerbird/three-kit/web/viewer/ShotDialog'
import { drawGizmo, drawSize } from '@bowerbird/three-kit/web/viewer/frame-overlays'
import { ensureStyles } from '@bowerbird/three-kit/web/viewer/styles'
import { describeFailure, NoWebGLError } from '@bowerbird/three-kit/web/failure'
import { useT, type T } from '../i18n'
import { floatPill, IconButton, Seg } from '@bowerbird/three-kit/web/viewer/ui'
import { Icon } from '@bowerbird/three-kit/web/icons'
import { loadSettings, modelSettings, PLUGIN_ID } from '@bowerbird/three-kit/web/settings'
import { LookdevSection } from '@bowerbird/three-kit/web/viewer/LookdevSection'
import { StageLooks } from '@bowerbird/three-kit/web/lookdev/looks'
import { lookdevStore, baseOf, MODIFIED } from '@bowerbird/three-kit/web/lookdev/store'
import { assetAt, readLibraryText, type CatalogEntry, type Resolved } from '@bowerbird/three-kit/web/lookdev/catalog'
import { composeSceneLook, resolveSceneBase, SceneLookDocError } from '../lookdev/catalog'
import { forgetLookSettings, previewLook, type AssetLook } from '@bowerbird/three-kit/web/lookdev/preview-look'
import { momentLook, momentLookId } from '../lookdev/scene-look'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { withHdr } from '@bowerbird/three-kit/web/lookdev/tune'
import { rememberShell } from '@bowerbird/three-kit/web/lookdev/shell'

type LoadState =
  | { phase: 'loading'; loaded: number; total: number | null; ring: boolean; parsing: boolean }
  | { phase: 'ready' }
  | { phase: 'error'; error: unknown }

interface Loaded {
  model: LoadedModel
  analysis: ModelAnalysis
  stage: SceneStage
  borrowed: { id: string; name: string } | null
  failed: { id: string; name: string } | null
  scene: LoadedScene | null
}

type Fields = Record<string, Record<string, unknown>>

/** What went wrong, in the shell's language: a scene's look names the scene file and field, as its members do. */
function failureText(error: unknown, tr: T): { title: string; detail: string | null; raw?: boolean } {
  if (error instanceof SceneLookDocError) return { title: tr('scene.err.title'), detail: error.message }
  if (error instanceof PreviewLookError) return { title: tr('lookFailed'), detail: tr('look.err.folderTwice', { folder: error.detail.folder || '/' }) }
  return describeFailure(error, tr)
}

/** One line for a problem met after the scene was shown (the picture stays). */
function problemText(error: unknown, tr: T): string {
  const f = failureText(error, tr)
  return f.detail ?? f.title
}

/**
 * Why the model is not shown, in the shell's language. Retry only where another try can differ (a fetch, or a
 * decode that may have been cut short); a Draco mesh or a browser without WebGL gives the same answer again.
 */
function Failure({ error, url, name, onRetry }: { error: unknown; url: string; name: string; onRetry(): void }) {
  const tr = useT()
  const { title, detail, raw } = failureText(error, tr)
  const noWebgl = error instanceof NoWebGLError
  const unsupported = error instanceof ModelLoadError && error.kind === 'unsupported'
  return (
    <div className="absolute inset-0 grid place-items-center p-6">
      <div role="alert" data-viewer-failure className="grid max-w-sm justify-items-center gap-2 text-center">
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
const STORE_FRAME = 'viewer.frame'

/** What is changed here and not in the file (the look apart): kept in the page address. */
interface ViewChoice { camera: CameraChoice | null; time: number | null; shot: string | null }
const NO_CHOICE: ViewChoice = { camera: null, time: null, shot: null }

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

export function SceneViewer({ asset, source, mode = 'detail' }: ViewerProps) {
  ensureStyles()
  const shell = useShell()
  const tr = useT()
  const trRef = React.useRef(tr)
  trRef.current = tr
  const compact = mode === 'quicklook' || mode === 'compare'
  const animation = isAnimationAsset(asset)
  const sceneAsset = isSceneAsset(asset)
  // the page address (the detail page only: quick look, compare and the render page write none)
  const vp = mode === 'detail' ? shell.viewParams ?? null : null
  const vpRef = React.useRef(vp)
  vpRef.current = vp
  const envTouched = React.useRef(false)
  const [st, setSt] = React.useState<ViewState>(() => {
    const urlLook = vp?.get('look') ?? null
    if (urlLook) envTouched.current = true
    return {
      // an animation opens on its first clip; in the compact form it plays instead of turning (ADR-085); a scene
      // shows its own camera
      ...initialState(compact, urlLook ?? modelSettings().lookdev, animation ? 0 : -1),
      ...(animation && compact ? { play: true, turn: false } : {}),
      ...(sceneAsset ? { turn: false, dims: false } : {}),
      panel: !compact && !!shell.storage.get<boolean>(STORE_PANEL)
    }
  })
  // The shell keeps one viewer while people go from asset to asset (prev / next, a relation, the links in the「动作」
  // list): what is posed belongs to the asset, so it starts over — a model in its rest pose, an animation on its
  // first clip — before the new file is loaded. Versions of one asset keep the clip (ADR-085).
  const [posedFor, setPosedFor] = React.useState(asset.id)
  if (posedFor !== asset.id) {
    setPosedFor(asset.id)
    // (the compact form — quick look, compare — plays an animation and turns a model)
    setSt(s => ({ ...s, clip: animation ? 0 : -1, blend: null, loop: true, play: animation && compact, ...(compact ? { turn: !animation && !sceneAsset } : {}) }))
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
  const loadedSceneRef = React.useRef<LoadedScene | null>(null)
  /** Bumped when clips of an animation asset were added to the stage. */
  const [clipsVersion, setClipsVersion] = React.useState(0)
  /** `fields` of the assets clips come from, as last read or written here: '' is this asset, else the source's id. */
  const [fieldsOf, setFieldsOf] = React.useState<Record<string, Fields>>({})
  /** The asset as read after pairing a model here (the shell's copy follows a moment later). */
  const [fresh, setFresh] = React.useState<typeof asset | null>(null)
  const current = fresh && fresh.id === asset.id ? fresh : asset
  const failedOnce = React.useRef<string | null>(null)
  /** The look the asset previews with and where it comes from (null: not known yet; nothing is drawn till then). */
  const [lookInfo, setLookInfo] = React.useState<AssetLook | null>(null)
  const [lookProblem, setLookProblem] = React.useState<unknown>(null)
  /** Bumped after the look settings or the scene's look were written here: the asset's look is asked again. */
  const [lookVersion, setLookVersion] = React.useState(0)
  const [choice, setChoice] = React.useState<ViewChoice>(NO_CHOICE)
  /** The address was read for this load: from now on the view is written back to it. */
  const [viewRead, setViewRead] = React.useState(false)
  const [moment, setMoment] = React.useState<SceneMoment | null>(null)
  /** The scene file as written now (it changes when the viewer saves it). */
  const [sceneDoc, setSceneDoc] = React.useState<SceneDoc | null>(null)
  /** The scene's own look could not be built: nothing is drawn with it. */
  const [sceneLookFailed, setSceneLookFailed] = React.useState<unknown>(null)
  /** A problem met after the scene was shown (a moment, a broken file): the last picture stays. */
  const [sceneProblem, setSceneProblem] = React.useState<string | null>(null)
  const [frameOn, setFrameOn] = React.useState(() => shell.storage.get<boolean>(STORE_FRAME) ?? true)
  const [defaultsBusy, setDefaultsBusy] = React.useState(false)

  const rootRef = React.useRef<HTMLDivElement>(null)
  const viewRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const dimsRef = React.useRef<HTMLDivElement>(null)
  const gizmoRef = React.useRef<SVGSVGElement>(null)
  const timelineRef = React.useRef<TimelineHandle>(null)
  const timebarRef = React.useRef<TimebarHandle>(null)
  const stageBoxRef = React.useRef<HTMLDivElement>(null)
  const clockBarRef = React.useRef<ClockBarHandle>(null)
  const camInputRef = React.useRef<HTMLInputElement>(null)
  const engineRef = React.useRef<SceneViewerEngine | null>(null)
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

  /* settings (the pixel ratio, …); the look is the asset's preview look, below */
  React.useEffect(() => {
    rememberShell(shell)
    lookdevStore.attach(shell)
    void loadSettings(shell).then(() => engineRef.current?.invalidate())
    return lookdevStore.subscribe(() => setStoreVersion(lookdevStore.version))
  }, [shell])

  /*
   * The look the asset previews with (ADR-114): the scene's own, a folder's, the library's, the built-in studio —
   * shown unless one was picked here (or named in the address). Nothing is drawn until it is known.
   */
  React.useEffect(() => {
    const ac = new AbortController()
    previewLook(shell, current, ac.signal).then(info => {
      if (ac.signal.aborted) return
      setLookInfo(l => (l && l.id === info.id && l.source === info.source && l.folder === info.folder ? l : info))
      setLookProblem(null)
      if (!envTouched.current) setSt(p => (p.look === info.id ? p : { ...p, look: info.id }))
    }).catch((e: unknown) => {
      if (ac.signal.aborted || (e as Error)?.name === 'AbortError') return
      setLookProblem(e)
    })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell, asset.id, asset.path, current.format, lookVersion])
  React.useEffect(() => { setLookInfo(null); setLookProblem(null) }, [asset.id])
  const lookDecided = lookInfo !== null || (envTouched.current && !lookProblem)
  const lookDecidedRef = React.useRef(lookDecided)
  lookDecidedRef.current = lookDecided
  const lookInfoRef = React.useRef(lookInfo)
  lookInfoRef.current = lookInfo

  /* engine + loading; a new file (or a version) loads from scratch */
  React.useEffect(() => {
    const hub = getHub()
    const canvas = canvasRef.current
    if (!hub || !canvas) { setLoad({ phase: 'error', error: new NoWebGLError() }); return }
    const engine = new SceneViewerEngine(hub, canvas, stRef.current, {
      compact,
      pixelRatio: () => pixelRatio(modelSettings().maxPixelRatio),
      onFrame: f => {
        const s = stRef.current
        if (dimsRef.current) {
          if (s.dims && !compact) drawSize(dimsRef.current, f.cam as THREE.PerspectiveCamera, f.W, f.H, f.stage.shown, s.fov, trRef.current)
          else dimsRef.current.innerHTML = ''
        }
        if (gizmoRef.current && !compact) drawGizmo(gizmoRef.current, f.cam, trRef.current)
        // the height the look draws at (its `resolution`, else the picture's), for tests and people checking it
        stageBoxRef.current?.setAttribute('data-internal-height', String(internalSize(f.look?.doc.resolution, f.wd, f.hd).height))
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
      onCameraCleared: () => { setActiveCamera(null); setChoice(c => (c.camera ? { ...c, camera: null } : c)) },
      onTurnChange: on => setSt(s => (s.turn === on ? s : { ...s, turn: on })),
      onDrawError: (e, s) => engine.looks?.failed(s.look, e),
      onSceneItemSelect: index => {
        setSceneSelected(index)
        engine.selectSceneItem(index)
      },
      onSceneItemChange: (index, t) => {
        setSceneDrafts(list => list.map((it, i) => (i === index ? { ...it, ...t } : it)))
        setSceneDirty(true)
      },
      onSceneTime: m => timebarRef.current?.setMoment(m.time),
      onSceneChange: m => {
        setMoment(m)
        // the tool bar's projection and field of view follow the scene's camera
        const ortho = m.projection === 'ortho'
        setSt(s => (s.ortho === ortho && (ortho || s.fov === m.fov) ? s : { ...s, ortho, ...(ortho ? {} : { fov: m.fov }) }))
      },
      onSceneError: e => setSceneProblem(problemText(e, trRef.current)),
      onViewMoved: () => {
        // a scene's view moved by hand is a free camera, kept in the address where it came to rest
        if (!sceneAsset) return
        const def = engine.captureCamera(loadedSceneRef.current?.doc.coordinates ?? 'gltf')
        if (def) setChoice(c => ({ ...c, camera: { kind: 'free', def } }))
      }
    })
    engine.setLookDecided(lookDecidedRef.current)
    engineRef.current = engine
    // layout size, not getBoundingClientRect(): quick look opens this view scaled down from the grid cell (a CSS
    // transform), and a transformed size would leave the canvas at cell size, blurred and stretched
    const box = viewRef.current
    if (box) engine.resize(box.clientWidth, box.clientHeight)
    const ac = new AbortController()
    setLoaded(null)
    setActiveCamera(null)
    setViewRead(false)
    setMoment(null)
    setSceneLookFailed(null)
    setSceneProblem(null)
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
      const stage = new SceneStage(model, analysis, loadedScene?.items ?? [])
      engine.looks = new StageLooks(hub, stage, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, shell, {
        onReady: () => engine.invalidate(),
        onError: (id, e) => {
          const text = describeLookdevError(e, trRef.current)
          if (id === stRef.current.look) setLookError({ id, text })
          shell.toast({ title: trRef.current('lookFailed'), description: text, kind: 'error' })
        }
      })
      // a scene's look per moment is built below (momentLook); till it is there nothing is drawn, never another look
      const sceneLookId = loadedScene ? momentLookId(loadedScene.doc, asset.path, lookInfoRef.current?.id ?? null) : null
      engine.attach(stage, loadedScene, sceneLookId)
      loadedSceneRef.current = loadedScene
      const get = (k: string) => vpRef.current?.get(k) ?? null
      if (loadedScene) {
        const doc = loadedScene.doc
        sceneRawRef.current = loadedScene.raw
        setSceneDoc(doc)
        setSceneCameras(doc.cameras)
        setSceneDrafts(itemsToDrafts(doc.items))
        // the view the address asks for; none: the scene's default
        const temp = readTempView(get, { cameras: doc.cameras, shots: doc.timeline?.shots.map(x => x.name) ?? [], duration: doc.timeline?.duration ?? null, defaultLook: null })
        engine.startScene({ time: startTime(doc, temp), playing: temp.time === null, range: loopRange(doc, temp.shot), choice: temp.camera })
        setChoice({ camera: temp.camera, time: temp.time, shot: temp.shot })
      } else {
        sceneRawRef.current = null
        setSceneDoc(null)
        setSceneCameras({})
        setSceneDrafts([])
        // a single model takes its camera and time from the address too
        const cams = modelCameras(current.fields)
        const temp = readTempView(get, { cameras: cams, shots: [], duration: null, defaultLook: null })
        const named = temp.camera?.kind === 'named' ? temp.camera.name : null
        if (named) {
          const def = cams[named]!
          engine.applyCamera(def, 'gltf')
          setActiveCamera(named)
          setSt(s => ({ ...s, ortho: def.projection === 'ortho', turn: false, ...(def.projection === 'persp' ? { fov: Math.round(def.fov) } : {}) }))
        }
        if (temp.time !== null) { engine.setTime(temp.time); setSt(s => ({ ...s, play: false })) }
        setChoice({ camera: named ? { kind: 'named', name: named } : null, time: temp.time, shot: null })
      }
      setViewRead(true)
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

  /*
   * The scene's look per moment (momentLook, the one `bb render` and thumbnails take too): its own, or the preview
   * look with the timeline's values on it. Built once the scene is loaded and that look is known; built again when the
   * look, its base or the scene changes (on disk too). Failing the first time, the failure is shown; later, the one
   * drawn stays. (Before the state below, so the engine holds the picture rather than draw the look still.)
   */
  const momentId = sceneDoc ? momentLookId(sceneDoc, asset.path, lookInfo?.id ?? null) : null
  React.useEffect(() => {
    const doc = sceneDoc, stage = loaded?.stage, engine = engineRef.current, hub = getHub()
    if (!momentId || !doc || !stage || !engine || !hub) return
    const ac = new AbortController()
    let gen = 0
    const build = () => {
      const mine = ++gen
      const had = engine.sceneLookId === momentId && engine.sceneLook !== null
      if (!had) engine.setSceneLook(null, momentId)
      momentLook({ hub, stage, shell, scenePath: asset.path, doc, lookId: lookInfo?.id ?? null, asset: { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, signal: ac.signal, tr: trRef.current })
        .then(look => {
          if (ac.signal.aborted || mine !== gen || engineRef.current !== engine) { look?.dispose(); return }
          engine.setSceneLook(look, look ? momentId : null)
          setSceneLookFailed(null)
          setSceneProblem(null)
        })
        .catch((e: unknown) => {
          if (ac.signal.aborted || mine !== gen || (e as Error)?.name === 'AbortError') return
          if (had) setSceneProblem(problemText(e, trRef.current)); else setSceneLookFailed(e)
        })
    }
    build()
    const off = lookdevStore.subscribe(changed => { if (changed.has(momentId)) build() })
    return () => { ac.abort(); off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, sceneDoc, momentId, shell])

  React.useEffect(() => { engineRef.current?.setState(st) }, [st])
  // (after the state: the look asked for first is the one decided)
  React.useEffect(() => { engineRef.current?.setLookDecided(lookDecided) }, [lookDecided])

  /* the temporary view: what differs from the file (scenes.md「打开即所见」), written to the page address */
  const tempLook = lookInfo && st.look !== lookInfo.id ? st.look : null
  const temp: TempView = { look: tempLook, ...choice }
  // an edited look cannot go into an address: its file does
  const addressLook = tempLook && baseOf(tempLook) !== lookInfo?.id ? baseOf(tempLook) : null
  const paramsKey = JSON.stringify(tempViewParams({ ...temp, look: addressLook }))
  React.useEffect(() => {
    const v = vpRef.current
    if (!v || !viewRead || !lookInfo) return
    const p = JSON.parse(paramsKey) as Record<string, string | null>
    if (Object.entries(p).every(([k, x]) => v.get(k) === x)) return
    v.set(p)
  }, [paramsKey, viewRead, lookInfo])

  /* the scene file changed on disk: shown again when it works whole; when it does not, the last picture stays */
  const writingRaw = React.useRef<Record<string, unknown> | null>(null)
  React.useEffect(() => {
    if (!sceneAsset) return
    let busy = false
    const check = async () => {
      const { text } = await readLibraryText(shell, asset.path)
      let raw: unknown
      try { raw = JSON.parse(text) } catch { raw = undefined }
      const same = (x: unknown) => x !== null && raw !== undefined && JSON.stringify(raw) === JSON.stringify(x)
      if (same(sceneRawRef.current) || same(writingRaw.current)) return // what this viewer wrote
      const next = await loadScene(current, source, shell)
      try {
        const d = next.doc
        if (d.version === 2 && d.lookdev) composeSceneLook(asset.path, await resolveSceneBase(shell, asset.path, d.lookdev, undefined, trRef.current), d, {}, trRef.current)
      } finally { next.model.dispose() }
      setSceneProblem(null)
      setLookVersion(v => v + 1)
      setReload(n => n + 1)
    }
    return shell.onAssetChange(ch => {
      if (ch.kind !== 'updated' || ch.id !== asset.id || !ch.fields.includes('content') || busy) return
      busy = true
      check().catch((e: unknown) => setSceneProblem(`${trRef.current('sv.fileBroken')}: ${problemText(e, trRef.current)}`)).finally(() => { busy = false })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell, asset.id, asset.path, sceneAsset])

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
    // contentRect is the layout size, unaffected by CSS transforms (quick look's grow-from-cell animation);
    // the engine is sized from `size` by the frame effect below
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e!.contentRect
      setSize({ W: width, H: height })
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
    if (sceneAsset) { pickSceneCamera(name); return }
    engineRef.current.applyCamera(def, sceneCoords)
    setActiveCamera(name)
    setChoice(c => ({ ...c, camera: { kind: 'named', name } }))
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
        await writeSceneFile(nextRaw, tr('cam.saveNote'))
        setSceneCameras(prev => {
          const copy = { ...prev }
          if (def === null) delete copy[name]
          else copy[name] = def
          return copy
        })
        // the camera on screen, named now, is that camera
        if (def !== null && (choice.camera?.kind !== 'named' || choice.camera.name === name)) pickSceneCamera(name)
        else if (def === null && choice.camera?.kind === 'named' && choice.camera.name === name) { engineRef.current?.chooseCamera(null); setChoice(c => ({ ...c, camera: null })) }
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
      await writeSceneFile(nextRaw, tr('scene.saveNote'), true)
      setSceneDirty(false)
      shell.toast({ title: tr('scene.savedToast', { name: asset.name }), kind: 'success' })
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: (e as Error).message, kind: 'error' })
    } finally {
      setSceneSaving(false)
    }
  }
  const revertScene = () => {
    if (!sceneDoc) return
    setSceneDrafts(itemsToDrafts(sceneDoc.items))
    engineRef.current?.setSceneDoc(sceneDoc)
    setSceneDirty(false)
  }

  /**
   * Write the scene file (the moments are evaluated from what it now says). Members moved by hand and not saved stay
   * where they are, unless this writes them (`saved`).
   */
  const writeSceneFile = async (nextRaw: Record<string, unknown>, note: string, saved = false) => {
    const doc = parseScene(JSON.stringify(nextRaw))
    const text = JSON.stringify(nextRaw, null, 2) + '\n'
    writingRaw.current = nextRaw
    try {
      await shell.api.assets.replaceContent(shell.library.id, asset.id, new File([text], asset.name, { type: 'application/json' }), note)
    } finally { writingRaw.current = null }
    sceneRawRef.current = nextRaw
    setSceneDoc(doc)
    engineRef.current?.setSceneDoc(doc, !saved)
    return doc
  }

  /* ───────── a scene's view: camera, time, shot; back to its default; saved as its default ───────── */

  const pickSceneCamera = (name: string) => {
    engineRef.current?.chooseCamera({ kind: 'named', name })
    setChoice(c => ({ ...c, camera: { kind: 'named', name } }))
    set({ turn: false })
  }
  const toggleScenePlay = () => {
    const e = engineRef.current
    const m = e?.sceneMomentNow()
    if (!e || !m) return
    e.playScene(!m.playing)
    setChoice(c => ({ ...c, time: m.playing ? Math.round(e.time * 1000) / 1000 : null }))
  }
  const seekScene = (t: number) => {
    const e = engineRef.current
    if (!e) return
    e.playScene(false)
    e.seekScene(t)
    setChoice(c => ({ ...c, time: Math.round(e.time * 1000) / 1000 }))
  }
  const loopShot = (shot: string | null) => {
    const e = engineRef.current
    if (!e || !sceneDoc) return
    e.loopScene(loopRange(sceneDoc, shot))
    const from = shot ? sceneDoc.timeline?.shots.find(x => x.name === shot)?.from : undefined
    if (from !== undefined) e.seekScene(from)
    e.playScene(true)
    setChoice(c => ({ ...c, shot, time: null }))
  }
  const resetScene = () => {
    const e = engineRef.current
    if (!e || !sceneDoc) return
    e.chooseCamera(null)
    e.loopScene(loopRange(sceneDoc, null))
    e.seekScene(sceneDoc.defaults.time)
    e.playScene(sceneMoves(sceneDoc))
    setChoice(NO_CHOICE)
    if (lookInfo && st.look !== lookInfo.id) { envTouched.current = false; set({ look: lookInfo.id }) }
  }

  /**
   * 「存为场景默认」: the look as `lookdev.base`, the camera as `defaults.camera`, the stopped time as `defaults.time` —
   * only what changed. A free camera is named first; a base the scene's lights and values do not fit is not written.
   */
  const saveSceneDefaults = async (only?: 'look') => {
    const raw = sceneRawRef.current, doc = sceneDoc
    if (!raw || !doc) return
    const want: SceneDefaultsWanted = {}
    // (「设为默认 → 这个场景」writes the look on screen, temporary or not)
    const look = only === 'look' ? st.look : tempLook
    if (look) {
      if (baseRefFor(asset.path, look) === null) { shell.toast({ title: tr('sv.modifiedLook'), kind: 'warning' }); return }
      want.look = look
    }
    if (only !== 'look') {
      if (choice.camera?.kind === 'free') {
        openSaveCamera()
        shell.toast({ title: tr('sv.nameFree'), kind: 'info' })
        return
      }
      if (choice.camera?.kind === 'named') want.camera = choice.camera.name
      if (choice.time !== null) want.time = choice.time
    }
    setDefaultsBusy(true)
    try {
      if (want.look && doc.lookdev && (doc.lookdev.lights.length > 0 || Object.keys(doc.lookdev.set).length > 0)) {
        const base = await lookdevStore.get(shell, want.look, tr)
        const misses = lookMismatches(base.raw, doc.lookdev, doc.coordinates, baseRefFor(asset.path, want.look)!, asset.path)
        if (misses.length) {
          shell.toast({ title: tr('sv.mismatch', { base: base.title }), description: misses.map(m => new SceneLookDocError(asset.path, m.error, tr).message).join('\n'), kind: 'error' })
          return
        }
      }
      const { raw: next, changed } = sceneSaveDiff(raw, doc, asset.path, want)
      if (!changed.length) { shell.toast({ title: tr('sv.nothing') }); return }
      await writeSceneFile(next, tr('sv.saveNote'))
      shell.toast({ title: tr('sv.savedToast', { fields: changed.join(tr('listSep')) }), kind: 'success' })
      // what is shown is the default now: the scene opens again from its file, the address without parameters
      vpRef.current?.set({ camera: null, t: null, look: null, shot: null })
      setChoice(NO_CHOICE)
      envTouched.current = false
      setLookVersion(v => v + 1)
      setReload(n => n + 1)
    } catch (e) {
      shell.toast({ title: tr('sv.saveFailed'), description: problemText(e, tr), kind: 'error' })
    } finally { setDefaultsBusy(false) }
  }

  /** 「设为默认」for a folder (its `lookdevByFolder` row) or the whole library (`lookdev`): the library's settings. */
  const setLookDefault = async (where: 'folder' | 'library') => {
    const setting = idToSetting(st.look)
    if (!setting) { shell.toast({ title: tr('src.notHere'), kind: 'warning' }); return }
    const lib = shell.library.id
    const folder = folderOf(asset.path)
    setDefaultsBusy(true)
    try {
      const cur = (await shell.api.plugins.librarySettings(lib, PLUGIN_ID)).values ?? {}
      const values = where === 'folder' ? withFolderLook(cur, folder, setting) : withLibraryLook(cur, setting)
      await shell.api.plugins.putLibrarySettings(lib, PLUGIN_ID, values)
      forgetLookSettings()
      setLookVersion(v => v + 1)
      const name = titleOf(st.look)
      shell.toast({ title: where === 'folder' ? tr('src.savedFolder', { folder: folder || '/', name }) : tr('src.savedLibrary', { name }), kind: 'success' })
    } catch (e) {
      shell.toast({ title: tr('src.saveFailed'), description: (e as Error).message, kind: 'error' })
    } finally { setDefaultsBusy(false) }
  }

  /** A clip found in a paired file, written into the scene as `clipFile` (only that member or action segment). */
  const writeClipFile = async (src: { item: number; clip: string; file: string }) => {
    const raw = sceneRawRef.current, doc = sceneDoc
    if (!raw || !doc) return
    try {
      const { raw: next, changed } = withClipFile(raw, doc, asset.path, src)
      if (!changed.length) return
      await writeSceneFile(next, tr('sv.implicitNote'))
      shell.toast({ title: tr('sv.implicitDone', { clip: src.clip, file: src.file }), kind: 'success' })
      setReload(n => n + 1)
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: problemText(e, tr), kind: 'error' })
    }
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
    if (!st.play) setChoice(c => (c.time === null ? c : { ...c, time: null }))
  }
  const stepFrame = (n: number) => { if (st.play) set({ play: false }); engineRef.current?.stepFrame(n) }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (compact || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === ' ' && !target.closest('input, textarea')) {
      if (sceneDoc && sceneMoves(sceneDoc)) {
        e.preventDefault(); e.stopPropagation(); toggleScenePlay()
        return
      }
      if (clips.length) {
        e.preventDefault(); e.stopPropagation(); togglePlay()
        return
      }
      if (clock.active) {
        e.preventDefault(); e.stopPropagation(); toggleClock()
        return
      }
    }
    // a scene's timeline: one frame of `timeline.fps` back / forward (Shift: ten)
    const tl = sceneDoc?.timeline
    if (tl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !target.closest('input, textarea, [role="slider"], [role="menu"], [role="radiogroup"], [contenteditable="true"]')) {
      e.preventDefault(); e.stopPropagation()
      const n = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1)
      seekScene(Math.min(tl.duration, Math.max(0, (Math.round((engineRef.current?.time ?? 0) * tl.fps) + n) / tl.fps)))
      return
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
  const sceneBar = !compact && !!loaded && !!sceneDoc && sceneMoves(sceneDoc)
  // the bar shows where the time already is (it may have been set before the bar was there)
  React.useEffect(() => { const m = engineRef.current?.sceneMomentNow(); if (sceneBar && m) timebarRef.current?.setMoment(m.time) }, [sceneBar, loaded])
  const liftScale = (clips.length > 0 || clock.active || sceneBar) && (size.W - pw) / 2 - timelineW / 2 < 172

  /* the frame of a scene's `defaults.size`: the picture in its aspect, black bars outside (「查看选项」can turn it off) */
  const sceneSize = sceneDoc?.defaults.size ?? null
  const framed = !!sceneSize && frameOn
  const box = framed ? frameRect(Math.max(1, size.W - pw), size.H, sceneSize) : { x: 0, y: 0, w: size.W, h: size.H }
  const boxPw = framed ? 0 : pw
  React.useEffect(() => {
    const e = engineRef.current
    if (!e) return
    e.setFramed(framed)
    e.resize(box.w, box.h)
  }, [framed, box.w, box.h, loaded])

  /* a scene's projection or field of view changed by hand: the view leaves the scene's camera for a free one there */
  const setLens = (p: Partial<ViewState>) => {
    const e = engineRef.current
    if (sceneAsset && e && choice.camera?.kind !== 'free' && (p.ortho !== undefined || p.fov !== undefined)) {
      const def = e.captureCamera(sceneDoc?.coordinates ?? 'gltf')
      if (def) { e.chooseCamera({ kind: 'free', def }); setChoice(c => ({ ...c, camera: { kind: 'free', def } })) }
    }
    set(p)
  }

  /* the camera on screen: a scene's (the shot's, or picked), else the saved camera picked */
  const shownCamera = sceneAsset ? moment?.camera ?? null : activeCamera
  const freeScene = sceneAsset && choice.camera?.kind === 'free'
  const cameraLabel = shownCamera ?? (freeScene ? tr('sv.freeCam') : tr('cam.menu'))

  /* which look, from where; 「设为默认」 */
  const shownSource: ShownSource | null = lookInfo ? (st.look === lookInfo.id ? lookInfo.source : 'temp') : null
  const setting = idToSetting(st.look)
  const lookSource = shownSource && (
    <LookSource id={st.look} title={titleOf(st.look)} source={shownSource} folder={shownSource === 'folder' ? lookInfo?.folder : undefined}
      bar={compact}
      menu={compact ? null : {
        scene: sceneAsset ? { enabled: baseRefFor(asset.path, st.look) !== null && !defaultsBusy, onSelect: () => void saveSceneDefaults('look') } : null,
        folder: { folder: folderOf(asset.path), enabled: !!setting, onSelect: () => void setLookDefault('folder') },
        library: { enabled: !!setting, onSelect: () => void setLookDefault('library') },
        busy: defaultsBusy
      }} />
  )

  /* 「临时：…（场景默认：…）」 */
  let tempText: string | null = null
  if (sceneDoc && lookInfo && isTemp(temp)) {
    const now: string[] = [], def: string[] = []
    const hasShots = (sceneDoc.timeline?.shots.length ?? 0) > 0
    if (temp.look) { now.push(tr('sv.look', { name: titleOf(temp.look) })); def.push(tr('sv.look', { name: titleOf(lookInfo.id) })) }
    if (temp.camera) {
      now.push(temp.camera.kind === 'named' ? tr('sv.cam', { name: temp.camera.name }) : tr('sv.freeCam'))
      def.push(hasShots ? tr('sv.followShots') : sceneDoc.defaults.camera ? tr('sv.cam', { name: sceneDoc.defaults.camera }) : tr('sv.freeCam'))
    }
    if (temp.time !== null) {
      now.push(tr('sv.at', { t: fmtTime(temp.time) }))
      def.push(sceneMoves(sceneDoc) ? tr('sv.playing') : tr('sv.at', { t: fmtTime(sceneDoc.defaults.time) }))
    }
    if (temp.shot) { now.push(tr('sv.onlyShot', { shot: temp.shot })); def.push(tr('sv.allShots')) }
    tempText = tr('sv.temp', { now: now.join(' · '), def: def.join(' · ') })
  }

  /* clips found in a paired file without `clipFile` (once per member and clip) */
  const implicitClips = (loaded?.scene?.clipSources ?? []).filter((c, i, all) => c.implicit && all.findIndex(o => o.implicit && o.item === c.item && o.clip === c.clip) === i)
  const sceneNotes = implicitClips.length > 0 && (
    <div className="grid gap-1">
      {implicitClips.map(c => (
        <div key={`${c.item}:${c.clip}`} data-implicit-clip={c.clip} className="flex items-start gap-1.5 rounded-md bg-fill-rest p-1.5 text-[11px] text-ink-2">
          <span className="min-w-0 flex-1 text-pretty">{tr('sv.implicit', { clip: c.clip, file: c.file })}</span>
          <Button size="xs" variant="secondary" onClick={() => void writeClipFile(c)}>{tr('sv.implicitWrite')}</Button>
        </div>
      ))}
    </div>
  )

  /* nothing is drawn rather than a picture the file does not describe (scenes.md「报错」) */
  const failure = load.phase === 'error' ? load.error : load.phase === 'ready' ? (sceneLookFailed && st.look === momentId ? sceneLookFailed : lookProblem && !envTouched.current ? lookProblem : null) : null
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
          <Seg label={tr('projection')} value={st.ortho ? 'ortho' : 'persp'} onChange={v => setLens({ ortho: v === 'ortho' })}
            items={[{ value: 'persp', label: tr('persp') }, { value: 'ortho', label: tr('ortho') }]} />
          <IconButton icon="focus" label={tr('frame')} onClick={() => engineRef.current?.frameAll()} />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={!loaded} title={tr('cam.saved')} data-active-camera={shownCamera ?? ''}
                className={cn('inline-flex h-7 max-w-36 items-center gap-1 rounded-md px-2 text-xs hover:bg-fill-hover disabled:opacity-40',
                  shownCamera ? 'bg-accent-soft text-accent-ink' : 'text-ink-1')}>
                <Icon name="video" size={12} className="shrink-0" />
                <span className="truncate">{cameraLabel}</span>
                <Icon name="chevron-down" size={12} className="shrink-0 text-ink-2" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {cameraNames.length === 0 ? (
                <DropdownMenuItem disabled>{tr('cam.none')}</DropdownMenuItem>
              ) : cameraNames.map(name => (
                <DropdownMenuItem key={name} onSelect={() => applyCamera(name)}>
                  <span className="inline-grid w-4 place-items-center">{shownCamera === name && <Icon name="check" size={14} />}</span>{name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              {shownCamera && (
                <DropdownMenuItem onSelect={() => saveCamera(shownCamera)}>
                  <Icon name="save" size={14} />{tr('cam.updateCurrent', { name: shownCamera })}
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
      <div ref={viewRef} className={cn('relative min-h-0 flex-1 overflow-hidden', resolved?.doc.background.type === 'transparent' && !framed && 'bbm-checker', liftScale && 'bbm-lift-scale')}
        style={framed ? { background: '#000' } : viewBg}>
        {/* the picture: the whole stage, or the frame of the scene's size */}
        <div ref={stageBoxRef} data-stage-box className={cn('absolute', framed && resolved?.doc.background.type === 'transparent' && 'bbm-checker')}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h, ...(framed ? viewBg : {}) }}>
          <canvas ref={canvasRef} className={cn('absolute inset-0 block size-full cursor-grab touch-none active:cursor-grabbing', load.phase === 'ready' && !failure && 'bbm-arrive', failure !== null && 'invisible')}
            onPointerDown={onPointerDown}
            onPointerMove={e => engineRef.current?.pointerMove(e.clientX, e.clientY)}
            onPointerUp={e => engineRef.current?.pointerUp(e.clientX, e.clientY)} onPointerCancel={() => engineRef.current?.pointerUp()}
            onDoubleClick={() => engineRef.current?.frameAll()} onContextMenu={e => e.preventDefault()} />
          <div ref={dimsRef} className={cn('pointer-events-none absolute inset-0', (load.phase !== 'ready' || failure !== null) && 'hidden')} />
          <LookChoices.Provider value={lookChoices}>
          {loaded && !compact && st.mode === 'wipe' && (
            <WipeOverlay W={box.w} H={box.h} pw={boxPw} wipe={st.wipe} caps={caps}
              onChange={w => setSt(s => ({ ...s, wipe: { ...s.wipe, ...w } }))}
              onPick={(i, k) => setSt(s => { const ch = [...s.wipe.ch] as [string, string]; ch[i] = k; return { ...s, wipe: { ...s.wipe, ch } } })} />
          )}
          {loaded && !compact && st.mode === 'strips' && (
            <StripsOverlay W={box.w} H={box.h} pw={boxPw} strips={st.strips} caps={caps}
              onPick={(i, k) => setSt(s => { const strips = [...s.strips]; strips[i] = k; return { ...s, strips } })}
              onRemove={i => setSt(s => ({ ...s, strips: s.strips.filter((_, j) => j !== i) }))}
              onAdd={() => setSt(s => { const n = nextStrip(s.strips, caps) ?? 'full'; return { ...s, strips: [...s.strips, n] } })} />
          )}
          </LookChoices.Provider>
        </div>
        {/* quick look's title bar: which look, from where */}
        {compact && mode === 'quicklook' && lookSource && <div className="pointer-events-none absolute top-2 left-2 max-w-[70%]">{lookSource}</div>}
        {!compact && (tempText || sceneProblem) && (
          <div className="pointer-events-none absolute top-2 grid -translate-x-1/2 justify-items-center gap-1.5" style={{ left: `calc(50% - ${pw / 2}px)`, maxWidth: `calc(100% - ${pw}px - 112px)` }}>
            {tempText && (
              <div data-scene-temp className={cn('pointer-events-auto flex min-h-7 max-w-full items-center gap-1 py-0.5 pr-1 pl-3 text-xs', floatPill)}>
                <span className="min-w-0 truncate" title={tempText}>{tempText}</span>
                <Button size="xs" variant="ghost" className="shrink-0 rounded-full" onClick={resetScene}>{tr('sv.reset')}</Button>
                <Button size="xs" variant="secondary" className="shrink-0 rounded-full" disabled={defaultsBusy} onClick={() => void saveSceneDefaults()}>{tr('sv.saveDefault')}</Button>
              </div>
            )}
            {sceneProblem && (
              <div role="alert" data-scene-problem className={cn('pointer-events-auto flex max-w-full items-center gap-2 py-1 pr-1 pl-3 text-xs text-danger-ink', floatPill)}>
                <Icon name="triangle-alert" size={12} className="shrink-0" />
                <span className="min-w-0 text-pretty">{sceneProblem}</span>
                <button type="button" aria-label={tr('sv.dismiss')} onClick={() => setSceneProblem(null)} className="grid size-6 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-fill-hover"><Icon name="x" size={12} /></button>
              </div>
            )}
          </div>
        )}
        {sceneBar && (
          <Timebar ref={timebarRef} pw={pw} timeline={sceneDoc!.timeline} playing={moment?.playing ?? false} loopShot={choice.shot} shot={moment?.shot ?? null}
            onPlay={toggleScenePlay} onSeek={seekScene} onShot={loopShot} />
        )}
        {loaded && !compact && clips.length > 0 && (
          <Timeline ref={timelineRef} pw={pw} label={timelineLabel} rest={span <= 0} span={span} fps={clips[st.clip]?.fps ?? 30}
            zone={plan ? { from: plan.lead, to: plan.lead + plan.fade } : null} playing={st.play} loop={st.loop}
            onPlay={togglePlay} onLoop={() => set({ loop: !st.loop })} onStep={stepFrame} onReset={resetClock}
            clockActive={clock.active} clockPlaying={clock.playing} onClockToggle={toggleClock}
            onSeek={t => { set({ play: false }); engineRef.current?.setTime(t); setChoice(c => ({ ...c, time: Math.round(t * 1000) / 1000 })) }} ClipMenu={ClipMenu} />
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
        {failure !== null && <Failure error={failure} url={source.url} name={asset.name} onRetry={() => { setLookVersion(v => v + 1); setReload(n => n + 1) }} />}
        {!compact && (
          <svg ref={gizmoRef} viewBox="0 0 72 72" aria-label={tr('viewCube')} role="group"
            className={cn('bbm-gizmo absolute size-[72px] transition-[top,right] duration-snappy ease-settle', load.phase !== 'ready' && 'hidden')}
            style={{ top: split ? 40 : 8, right: 8 + pw }}
            onClick={e => { const g = (e.target as Element).closest('[data-view]'); if (g) { engineRef.current?.setView(g.getAttribute('data-view')!); set({ turn: false }) } }} />
        )}
        {!compact && loaded && (
          <Panel open={st.panel} st={st} set={setLens} asset={asset} analysis={loaded.analysis} textures={loaded.model.textures}
            clips={clips} sections={sections} toggleSection={toggleSection}
            cameras={cameras} activeCamera={shownCamera} camInputRef={camInputRef} camSaving={camSaving}
            onApplyCamera={applyCamera} onSaveCamera={saveCamera} onDeleteCamera={deleteCamera}
            frame={sceneSize ? { on: frameOn, onChange: v => { setFrameOn(v); shell.storage.set(STORE_FRAME, v) } } : null}
            sceneSection={sceneAsset && (
              <SceneSection items={sceneDrafts} selected={sceneSelected} mode={transformMode}
                dirty={sceneDirty} saving={sceneSaving}
                onSelect={selectSceneItem} onMode={setTransformMode} onChange={editSceneItem}
                onSave={() => void saveScene()} onRevert={revertScene} notes={sceneNotes} />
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
              onSave={() => void saveLook()} onRevert={revertLook} source={lookSource} />} />
        )}
      </div>
      {!compact && loaded && <ShotDialog open={shotOpen} onOpenChange={setShotOpen} asset={asset} shoot={shoot} params={shotParams} />}
    </div>
  )
}
