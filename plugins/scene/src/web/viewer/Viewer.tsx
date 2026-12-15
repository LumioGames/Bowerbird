/**
 * The 3D scene viewer, W2 (scene-plugin.md「查看器：层级、检查器、时间轴」, ADR-117): the picture as large as it can
 * be, the timeline docked under it, and on the right「大纲」over「细节」— one object selected in all of them and in
 * the picture (a model by clicking it, a camera or a light by its handle). The tool bar keeps what changes every few
 * seconds while checking (channel, split mode, projection, framing, the camera, the gizmo, output, options); the
 * 「查看选项」panel what is set once and what is only read (the look and where it comes from, cameras, structure).
 *
 * A scene opens as its file says (ADR-113, scenes.md「打开即所见」): its look, camera and time, playing its range, the
 * camera of each shot, a frame of `defaults.size` — every version through the one runtime (runtime/index.ts), as
 * `bb render` draws it. What is changed here is temporary — kept in the page address (`camera`, `t`, `look`, `shot`),
 * with「回到场景默认」and「存为场景默认」. What is edited (an object's or a camera's transform where no track drives
 * it, a camera's lens, a camera added or taken out) is written back through `applyEdit`: in the file's own version
 * when it holds the change, else as version 3, which people are told once. Nothing is drawn rather than a picture the
 * file does not describe (scenes.md「报错」). Quick look and compare get the picture alone.
 */
import * as React from 'react'
import * as THREE from 'three'
import {
  Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, useShell, type ViewerProps
} from '@bowerbird/plugin-sdk/web'
import type { TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import { getHub, canvasToBlob, pixelRatio } from '@bowerbird/three-kit/web/three/hub'
import { ModelLoadError } from '@bowerbird/three-kit/web/three/load'
import { PreviewLookError } from '@bowerbird/three-kit/shared/preview-look'
import { analyze, type ModelAnalysis } from '@bowerbird/three-kit/web/three/analyze'
import { initialState, PANEL_W, channelOnly, lookOf, type ViewState, type SplitMode } from '@bowerbird/three-kit/web/viewer/engine'
import { channelName, initialStrips, initialWipe, nextStrip, parseChannel, NO_CAPS } from '@bowerbird/three-kit/web/lib/channels'
import { ChannelMenu } from '@bowerbird/three-kit/web/viewer/ChannelMenu'
import { WipeOverlay, StripsOverlay, ClockBar, LoadingRing, LookChoices, type ClockBarHandle } from '@bowerbird/three-kit/web/viewer/Overlays'
import { LookSource, type ShownSource } from '@bowerbird/three-kit/web/viewer/LookSource'
import { Panel, type HdrAsset } from '@bowerbird/three-kit/web/viewer/Panel'
import { ShotDialog } from '@bowerbird/three-kit/web/viewer/ShotDialog'
import { drawGizmo, drawSize } from '@bowerbird/three-kit/web/viewer/frame-overlays'
import { ensureStyles } from '@bowerbird/three-kit/web/viewer/styles'
import { describeFailure, NoWebGLError } from '@bowerbird/three-kit/web/failure'
import { floatPill, IconButton, Seg } from '@bowerbird/three-kit/web/viewer/ui'
import { FoldGrow, FoldRow, folded, MoreMenu } from '@bowerbird/three-kit/web/viewer/fold'
import { Icon } from '@bowerbird/three-kit/web/icons'
import { loadSettings, modelSettings } from '@bowerbird/three-kit/web/settings'
import { LookdevSection } from '@bowerbird/three-kit/web/viewer/LookdevSection'
import { StageLooks } from '@bowerbird/three-kit/web/lookdev/looks'
import { lookdevStore, baseOf, MODIFIED } from '@bowerbird/three-kit/web/lookdev/store'
import { assetAt, readLibraryText, type CatalogEntry, type Resolved } from '@bowerbird/three-kit/web/lookdev/catalog'
import { previewLook, type AssetLook } from '@bowerbird/three-kit/web/lookdev/preview-look'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { withHdr } from '@bowerbird/three-kit/web/lookdev/tune'
import { rememberShell } from '@bowerbird/three-kit/web/lookdev/shell'
import type { CameraDef } from '@bowerbird/three-kit/shared/camera'
import { momentLook as composeMomentLook, SceneLookError } from '../../shared/scene/compose'
import { parseScene, SceneError, withSceneCamera } from '../../shared/scene/format'
import { legacyPlaces, readScene } from '../../shared/read'
import { loopRange, sceneMoves } from '../../shared/v3/evaluate'
import { indexObjects } from '../../shared/v3/paths'
import type { CameraComponent, SceneObject } from '../../shared/v3/types'
import { edits, type CameraPatch, type TransformPatch } from '../../shared/v3/write'
import { SceneStage } from '../three/stage'
import { createSceneRuntime, readSceneJson, type SceneRuntime } from '../runtime/index'
import { drawsMomentLook, RuntimeLook } from '../runtime/look'
import { SceneLookDocError } from '../lookdev/catalog'
import { useT, type T } from '../i18n'
import { useSceneSettings } from '../settings'
import { TIMELINE_MIN_HEIGHT } from '../workspace'
import { SceneViewerEngine, type HeldTransform } from './engine'
import { MomentStore, type SceneMoment } from './clock'
import { SceneHandles, SceneWorkspace, type HandlesApi, type TimelineDock } from './SceneWorkspace'
import { gizmoTop, notesNeed, pillNeed, topNotesBox } from './overlay-layout'
import { modelObject, SceneFile } from './writer'
import { LookDefaults } from './LookDefaults'
import { componentViewsOf } from '../components'
import {
  baseRefFor, defaultsChange, editFile, fmtTime, frameRect, internalSize, isTemp, newCameraParent, readTempView, startTime, tempViewParams,
  withClipFile, withClipFileV3, withoutCameraV3, type CameraChoice, type DefaultsWanted, type TempView
} from './scene-view'

type LoadState =
  | { phase: 'loading'; ring: boolean }
  | { phase: 'ready' }
  | { phase: 'error'; error: unknown }

interface Loaded {
  rt: SceneRuntime
  analysis: ModelAnalysis
  stage: SceneStage
  file: SceneFile
}

type Obj = Record<string, unknown>

/** What went wrong, in the shell's language: a scene's look names the scene file and field, as its objects do. */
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
 * Why the scene is not shown, in the shell's language. Retry only where another try can differ (a fetch, or a decode
 * that may have been cut short); a browser without WebGL gives the same answer again.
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
const STORE_TL_HEIGHT = 'scene.timeline.height'
const STORE_TL_FOLDED = 'scene.timeline.folded'
/** A change typed in the details is written this long after the last key (the picture follows at once). */
const SAVE_DELAY = 600
/**
 * What a narrow toolbar folds, first to last (scene-plugin.md「查看器」): 转台 and 尺寸 into「⋯」, then 单视图/卷帘/斜切,
 * 出图 down to its icon, 透视/正交 and 拖动方式 into「⋯」, then the camera and the channel down to their icons; last,
 * 出图 and 查看选项 into「⋯」too, so nothing is out of reach however narrow the viewer.
 */
const TOOLBAR_FOLDS = ['extras', 'split', 'output', 'projection', 'gizmo', 'camera', 'channel', 'end'] as const

/** What is changed here and not in the file (the look apart): kept in the page address. */
interface ViewChoice { camera: CameraChoice | null; time: number | null; shot: string | null }
const NO_CHOICE: ViewChoice = { camera: null, time: null, shot: null }


/**
 * The preset id the scene's look per moment stands for: its own (`scene:<path>`), the preview look it changes over
 * time, or null (drawn as a still preset).
 */
export function momentIdOf(rt: SceneRuntime, scenePath: string, preview: string | null): string | null {
  if (rt.ownLook) return `scene:${scenePath}`
  return drawsMomentLook(rt, preview) ? preview : null
}

/** Every camera as the file names it, at the moment the runtime is at. */
function cameraDefsOf(rt: SceneRuntime): Record<string, CameraDef> {
  const out: Record<string, CameraDef> = {}
  for (const [name, path] of Object.entries(rt.cameras())) {
    try { out[name] = rt.cameraDef(rt.time, path) } catch { /* shown by the moment that needs it */ }
  }
  return out
}

/** A camera definition as the fields of a `camera` component (`position` is the object's). */
function cameraComponent(def: CameraDef): CameraComponent {
  return {
    projection: def.projection,
    ...(def.projection === 'persp' ? { fov: Math.round(def.fov * 100) / 100 } : { height: def.height }),
    target: def.target,
    ...(def.near !== undefined ? { near: def.near } : {}),
    ...(def.far !== undefined ? { far: def.far } : {})
  }
}

/** The gizmo can move `path` in `mode`: no track drives that, and a camera that looks at a target is only moved. */
function gizmoFits(rt: SceneRuntime, path: string, mode: TransformControlsMode): boolean {
  const e = rt.index.get(path)
  if (!e) return false
  const prop = mode === 'translate' ? 'position' : mode === 'rotate' ? 'rotation' : 'scale'
  if (rt.driven(path, 'transform', prop)) return false
  const cam = e.object.components?.camera
  if (cam && mode !== 'translate') {
    if (mode === 'scale') return false
    try { if (rt.valuesAt(rt.time, path).camera?.target !== undefined) return false } catch { return false }
  }
  return true
}

export function SceneViewer({ asset, source, mode = 'detail' }: ViewerProps) {
  ensureStyles()
  const shell = useShell()
  const tr = useT()
  const trRef = React.useRef(tr)
  trRef.current = tr
  const compact = mode === 'quicklook' || mode === 'compare'
  // other plugins' web parts for their components (an inspector, a gizmo), read once per viewer
  const views = React.useMemo(() => componentViewsOf(shell), [shell])
  const viewsRef = React.useRef(views)
  viewsRef.current = views
  // the page address (the detail page only: quick look, compare and the render page write none)
  const vp = mode === 'detail' ? shell.viewParams ?? null : null
  const vpRef = React.useRef(vp)
  vpRef.current = vp
  const envTouched = React.useRef(false)
  const [st, setSt] = React.useState<ViewState>(() => {
    const urlLook = vp?.get('look') ?? null
    if (urlLook) envTouched.current = true
    return { ...initialState(compact, urlLook ?? modelSettings().lookdev, -1), turn: false, dims: false, panel: !compact && !!shell.storage.get<boolean>(STORE_PANEL) }
  })
  const set = React.useCallback((p: Partial<ViewState>) => setSt(s => ({ ...s, ...p })), [])
  const [load, setLoad] = React.useState<LoadState>({ phase: 'loading', ring: false })
  const [loaded, setLoaded] = React.useState<Loaded | null>(null)
  const loadedRef = React.useRef(loaded)
  loadedRef.current = loaded
  /** Bumped whenever the runtime read the file again in place (an edit written here, a change on disk). */
  const [revision, setRevision] = React.useState(0)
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
  const [camSaving, setCamSaving] = React.useState(false)
  const [clock, setClock] = React.useState({ active: false, playing: true })
  const selectOnLoad = React.useRef<{ id: string; path: string } | null>(null)
  const [selected, setSelected] = React.useState<string | null>(null)
  const [transformMode, setTransformModeState] = React.useState<TransformControlsMode>('translate')
  /** Transforms changed here and not written yet (shown at once, written a moment later). */
  const [pending, setPending] = React.useState<ReadonlyMap<string, TransformPatch>>(() => new Map())
  const pendingRef = React.useRef(new Map<string, TransformPatch>())
  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const failedOnce = React.useRef<string | null>(null)
  /** The look the asset previews with and where it comes from (null: not known yet; nothing is drawn till then). */
  const [lookInfo, setLookInfo] = React.useState<AssetLook | null>(null)
  const [lookProblem, setLookProblem] = React.useState<unknown>(null)
  /** Bumped after the look settings or the scene's look were written here: the asset's look is asked again. */
  const [lookVersion, setLookVersion] = React.useState(0)
  const [choice, setChoice] = React.useState<ViewChoice>(NO_CHOICE)
  /** The address was read for this load: from now on the view is written back to it. */
  const [viewRead, setViewRead] = React.useState(false)
  /** Where the scene is (what changes when it plays, the camera, the shot); every frame goes to `moments`. */
  const [moment, setMoment] = React.useState<SceneMoment | null>(null)
  const moments = React.useMemo(() => new MomentStore(), [])
  /** The scene's own look could not be built: nothing is drawn with it. */
  const [sceneLookFailed, setSceneLookFailed] = React.useState<unknown>(null)
  /** The bases of the scene's look are read (the base lights can be listed). */
  const [looksReady, setLooksReady] = React.useState(false)
  /** A problem met after the scene was shown (a moment, a broken file): the last picture stays. */
  const [sceneProblem, setSceneProblem] = React.useState<string | null>(null)
  const [frameOn, setFrameOn] = React.useState(() => shell.storage.get<boolean>(STORE_FRAME) ?? true)
  const [defaultsBusy, setDefaultsBusy] = React.useState(false)
  const settings = useSceneSettings(shell)
  /** The timeline's height as dragged (per browser); null: its default, from its rows (Timeline `height`). */
  const [tlHeight, setTlHeight] = React.useState<number | null>(() => {
    const h = shell.storage.get<number | null>(STORE_TL_HEIGHT)
    return typeof h === 'number' && Number.isFinite(h) ? Math.max(TIMELINE_MIN_HEIGHT, h) : null
  })
  /** The object whose outliner row the pointer is over: its handle shows in the picture too. */
  const [hovered, setHovered] = React.useState<string | null>(null)
  const [tlFoldedPref, setTlFoldedPref] = React.useState<boolean | null>(() => shell.storage.get<boolean>(STORE_TL_FOLDED) ?? null)
  const tlFolded = tlFoldedPref ?? settings.timelinePanel === 'folded'

  const rootRef = React.useRef<HTMLDivElement>(null)
  const viewRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const dimsRef = React.useRef<HTMLDivElement>(null)
  const gizmoRef = React.useRef<SVGSVGElement>(null)
  const stageBoxRef = React.useRef<HTMLDivElement>(null)
  const clockBarRef = React.useRef<ClockBarHandle>(null)
  const camInputRef = React.useRef<HTMLInputElement>(null)
  /**
   * How wide the temporary-switch pill's text is on one line and how wide each of its buttons is (overlay-layout.ts:
   * the pill never cuts them). Measured on the pill's elements; a width not measurable now (the buttons while the pill
   * is an icon) keeps the last one.
   */
  const [tempW, setTempW] = React.useState<{ text: number; buttons: number[] }>({ text: 0, buttons: [] })
  const tempObs = React.useRef<{ disconnect(): void } | null>(null)
  const tempPillRef = React.useCallback((el: HTMLDivElement | null) => {
    tempObs.current?.disconnect()
    tempObs.current = null
    if (!el) return
    const measure = () => setTempW(prev => {
      const textEl = el.querySelector<HTMLElement>('[data-measure]')
      const text = textEl?.offsetWidth || prev.text
      const found = [...el.querySelectorAll<HTMLElement>('[data-temp-action]')].map(b => b.offsetWidth)
      const buttons = found.length && found.every(w => w > 0) ? found : prev.buttons
      return text === prev.text && buttons.length === prev.buttons.length && buttons.every((b, i) => b === prev.buttons[i]) ? prev : { text, buttons }
    })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    const watch = () => { ro.disconnect(); ro.observe(el); for (const c of el.querySelectorAll('[data-measure], [data-temp-action]')) ro.observe(c) }
    watch()
    // the buttons come and go with the pill's mode: watch the ones there now
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); measure() })
    mo?.observe(el, { childList: true, subtree: true })
    tempObs.current = { disconnect() { mo?.disconnect(); ro.disconnect() } }
  }, [])
  const handlesRef = React.useRef<HandlesApi>(null)
  const engineRef = React.useRef<SceneViewerEngine | null>(null)
  const stRef = React.useRef(st)
  stRef.current = st
  /** What the engine's callbacks call (they are set once per load). */
  const pickRef = React.useRef<(path: string | null) => void>(() => {})
  const movedRef = React.useRef<(path: string, t: HeldTransform) => void>(() => {})

  const rt = loaded?.rt ?? null
  const caps = loaded?.analysis.caps ?? NO_CAPS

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
    previewLook(shell, asset, ac.signal).then(info => {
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
  }, [shell, asset.id, asset.path, asset.format, lookVersion])
  React.useEffect(() => { setLookInfo(null); setLookProblem(null); setSelected(null); setHovered(null) }, [asset.id])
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
    const engine: SceneViewerEngine = new SceneViewerEngine(hub, canvas, stRef.current, {
      compact,
      componentViews: viewsRef.current,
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
        // the handles of the cameras and lights, where they are in this picture (not the camera looking)
        const looking = engine.sceneMomentNow()?.camera ?? null
        const v = new THREE.Vector3()
        handlesRef.current?.place(p => (p === looking ? null : engine.screenOf(p, f.cam, f.W, f.H, v)))
      },
      onClock: (t, active, playing) => {
        clockBarRef.current?.setTime(t)
        setClock(c => (c.active === active && c.playing === playing ? c : { active, playing }))
      },
      onCameraCleared: () => setChoice(c => (c.camera ? { ...c, camera: null } : c)),
      onTurnChange: on => setSt(s => (s.turn === on ? s : { ...s, turn: on })),
      onDrawError: (e, s) => engine.looks?.failed(s.look, e),
      onPick: path => pickRef.current(path),
      onObjectMoved: (path, t, done) => { if (done) movedRef.current(path, t) },
      onMoment: m => moments.set(m),
      onSceneChange: m => {
        setMoment(m)
        // the tool bar's projection and field of view follow the scene's camera
        const ortho = m.projection === 'ortho'
        setSt(s => (s.ortho === ortho && (ortho || s.fov === m.fov) ? s : { ...s, ortho, ...(ortho ? {} : { fov: m.fov }) }))
      },
      onSceneError: e => setSceneProblem(problemText(e, trRef.current)),
      onViewMoved: () => {
        // the view moved by hand is a free camera, kept in the address where it came to rest
        const def = engine.captureCamera(engine.runtime?.doc.coordinates ?? 'gltf')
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
    setViewRead(false)
    setMoment(null)
    setSceneLookFailed(null)
    setLooksReady(false)
    setSceneProblem(null)
    setSelected(null)
    pendingRef.current = new Map()
    setPending(new Map())
    setClock({ active: false, playing: true })
    setLoad({ phase: 'loading', ring: false })
    const ringTimer = setTimeout(() => setLoad(l => (l.phase === 'loading' ? { ...l, ring: true } : l)), 150)
    ;(async () => {
      const src = await readSceneJson(asset, source, ac.signal)
      const runtime = await createSceneRuntime(src, { shell, signal: ac.signal })
      let analysis: ModelAnalysis, stage: SceneStage
      try {
        if (ac.signal.aborted) throw new DOMException('aborted', 'AbortError')
        analysis = analyze(runtime.model)
        stage = new SceneStage(runtime.model, analysis)
      } catch (e) { runtime.dispose(); throw e }
      engine.looks = new StageLooks(hub, stage, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, shell, {
        onReady: () => engine.invalidate(),
        onError: (id, e) => {
          const text = describeLookdevError(e, trRef.current)
          if (id === stRef.current.look) setLookError({ id, text })
          shell.toast({ title: trRef.current('lookFailed'), description: text, kind: 'error' })
        }
      })
      // the scene's look per moment is built below; till it is there nothing is drawn, never another look
      engine.attach(stage, runtime, momentIdOf(runtime, asset.path, lookInfoRef.current?.id ?? null))
      const file = new SceneFile({ shell, asset, onUpgraded: () => shell.toast({ title: trRef.current('sv.upgraded'), kind: 'info' }) },
        src.json, runtime.sourceVersion, runtime.origins ? new Map(runtime.origins) : undefined)
      // the view the address asks for; none: the scene's default
      const get = (k: string) => vpRef.current?.get(k) ?? null
      const doc = runtime.doc
      const temp = readTempView(get, { cameras: cameraDefsOf(runtime), shots: doc.timeline?.shots.map(x => x.name) ?? [], duration: doc.timeline?.duration ?? null, defaultLook: null })
      engine.startScene({ time: startTime(doc, temp), playing: temp.time === null, range: loopRange(doc, temp.shot), choice: temp.camera })
      setChoice({ camera: temp.camera, time: temp.time, shot: temp.shot })
      setViewRead(true)
      setRevision(r => r + 1)
      setLoaded({ rt: runtime, analysis, stage, file })
      const added = selectOnLoad.current
      selectOnLoad.current = null
      if (added?.id === asset.id && runtime.index.get(added.path)) setSelected(added.path)
      setLoad({ phase: 'ready' })
      failedOnce.current = null
    })().catch((e: unknown) => {
      if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return
      const kind = e instanceof ModelLoadError ? e.kind : 'decode'
      if (failedOnce.current === kind) shell.toast({ title: trRef.current(kind === 'load' ? 'retryStillLoad' : 'retryStillDecode'), kind: 'error' })
      failedOnce.current = kind
      setLoad({ phase: 'error', error: e })
    }).finally(() => clearTimeout(ringTimer))
    return () => {
      ac.abort()
      clearTimeout(ringTimer)
      if (saveTimer.current) clearTimeout(saveTimer.current)
      engine.dispose()
      engineRef.current = null
    }
    // the file to show is the source; asset fields only label it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url, reload, compact])

  /*
   * The scene's look per moment (RuntimeLook, the one `bb render` and thumbnails take too): its own, or the preview
   * look with the timeline's values on it. Built once the scene is loaded and that look is known; built again when the
   * look or its base changes (on disk too). Failing the first time, the failure is shown; later, the one drawn stays.
   * (Before the state below, so the engine holds the picture rather than draw the look still.)
   */
  const momentId = rt ? momentIdOf(rt, asset.path, lookInfo?.id ?? null) : null
  React.useEffect(() => {
    const l = loaded, engine = engineRef.current, hub = getHub()
    if (!l || !engine || !hub) return
    if (!momentId) {
      engine.setSceneLook(null, null)
      // the lights of a preview look that does not change are listed all the same
      const ac = new AbortController()
      l.rt.loadLooks(lookInfo?.id ?? null, ac.signal).then(() => { if (!ac.signal.aborted) setLooksReady(true) }, () => undefined)
      return () => ac.abort()
    }
    const ac = new AbortController()
    let gen = 0
    const build = () => {
      const mine = ++gen
      const had = engine.sceneLookId === momentId && engine.sceneLook !== null
      if (!had) engine.setSceneLook(null, momentId)
      RuntimeLook.create(l.rt, l.rt.ownLook ? null : lookInfo?.id ?? null, {
        hub, stage: l.stage, shell, asset: { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, signal: ac.signal
      }).then(look => {
        if (ac.signal.aborted || mine !== gen || engineRef.current !== engine) { look.dispose(); return }
        engine.setSceneLook(look, momentId)
        setLooksReady(true)
        setSceneLookFailed(null)
        setSceneProblem(null)
      }).catch((e: unknown) => {
        if (ac.signal.aborted || mine !== gen || (e as Error)?.name === 'AbortError') return
        if (had) setSceneProblem(problemText(e, trRef.current)); else setSceneLookFailed(e)
      })
    }
    build()
    // a base changed on disk (or the scene's look with it): read the bases again
    const off = lookdevStore.subscribe(changed => { if (changed.has(momentId)) { l.rt.forgetLooks(); build() } })
    return () => { ac.abort(); off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, momentId, shell])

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

  /** The runtime reads the file as written (`json`): in place when it keeps its objects, else the scene loads anew. */
  const reread = async (l: Loaded, json: unknown) => {
    const same = await l.rt.reread(json)
    if (!same) { setReload(n => n + 1); return }
    l.file.version = l.rt.sourceVersion
    l.file.origins = l.rt.origins ? new Map(l.rt.origins) : undefined
    const engine = engineRef.current
    engine?.refresh()
    for (const [p, t] of pendingRef.current) engine?.hold(p, t)
    setRevision(r => r + 1)
  }

  /*
   * The scene file changed on disk: shown again when it works whole (in place when it keeps its objects); when it does
   * not, the last picture stays. What this viewer wrote itself is not a change.
   */
  React.useEffect(() => {
    let busy = false
    const check = async () => {
      const l = loadedRef.current
      if (!l) return
      const { text } = await readLibraryText(shell, asset.path)
      if (l.file.isOwn(text)) return
      let json: unknown
      try { json = JSON.parse(text) } catch { setReload(n => n + 1); return }
      await reread(l, json)
      l.file.json = json
      setSceneProblem(null)
      setLookVersion(v => v + 1)
    }
    return shell.onAssetChange(ch => {
      if (ch.kind !== 'updated' || ch.id !== asset.id || !ch.fields.includes('content') || busy) return
      busy = true
      check().catch(e => setSceneProblem(`${trRef.current('sv.fileBroken')}: ${problemText(e, trRef.current)}`)).finally(() => { busy = false })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell, asset.id, asset.path])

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

  /* picture size */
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

  /* ───────── selection: the picture, the outliner and the timeline select one object ───────── */

  const select = React.useCallback((path: string | null) => setSelected(path), [])
  pickRef.current = select
  // the gizmo on the selected object: where nothing drives what it moves, and not on the camera looking
  const lookingThrough = moment?.camera ?? null
  React.useEffect(() => {
    const e = engineRef.current
    if (!e || !rt) return
    e.select(selected, !compact && !!selected && selected !== lookingThrough && gizmoFits(rt, selected, transformMode))
  }, [rt, revision, selected, transformMode, lookingThrough, compact])
  const setTransformMode = (m: TransformControlsMode) => {
    setTransformModeState(m)
    engineRef.current?.setTransformMode(m)
  }

  /* ───────── writing edits: transforms, cameras, defaults, clip files ───────── */

  /** Write what is pending now (the runtime reads the file again; what is typed meanwhile waits for the next write). */
  const flush = async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null }
    const l = loadedRef.current
    const batch = pendingRef.current
    if (!l || !batch.size) return
    pendingRef.current = new Map()
    try {
      const r = await l.file.edit([...batch].map(([p, t]) => edits.setTransform(p, t)), tr('scene.saveNote'))
      if (loadedRef.current !== l) return
      await reread(l, r.json)
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: problemText(e, tr), kind: 'error' })
      // back to what the file says
      engineRef.current?.refresh()
      for (const [p, t] of pendingRef.current) engineRef.current?.hold(p, t)
    } finally {
      setPending(new Map(pendingRef.current))
    }
  }
  const editTransform = (path: string, patch: TransformPatch, now = false) => {
    const next = new Map(pendingRef.current)
    next.set(path, { ...next.get(path), ...patch })
    pendingRef.current = next
    setPending(next)
    engineRef.current?.hold(path, next.get(path)!)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    if (now) void flush()
    else saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY)
  }
  movedRef.current = (path, t) => {
    // the gizmo writes what it moves
    const patch: TransformPatch = transformMode === 'translate' ? { position: t.position } : transformMode === 'rotate' ? { rotation: t.rotation } : { scale: t.scale }
    editTransform(path, patch, true)
  }

  const addModel = async () => {
    const l = loadedRef.current
    if (!l) return
    try {
      const model = await shell.pickAsset({ title: tr('ws.addModel'), formats: ['model'] })
      if (!model || loadedRef.current !== l) return
      await flush()
      if (loadedRef.current !== l) return
      const object = modelObject(l.rt.index, asset.path, model.path)
      const undo = await l.file.addModel(object, tr('scene.saveNote'))
      if (loadedRef.current !== l) return
      selectOnLoad.current = { id: asset.id, path: object.name }
      setReload(n => n + 1)
      shell.toast({
        title: tr('ws.addedModel'), kind: 'success',
        undo: async () => {
          const file = loadedRef.current?.file ?? l.file
          if (pendingRef.current.size || !await undo(file, async () => (await readLibraryText(shell, asset.path)).text)) {
            throw new Error(tr('ws.undoChanged'))
          }
          selectOnLoad.current = null
          setReload(n => n + 1)
        }
      })
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: problemText(e, tr), kind: 'error' })
    }
  }

  /* cameras: picked, updated from the view, added, taken out */
  const cameraNames = rt ? Object.keys(rt.cameras()) : []
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cameras = React.useMemo(() => (rt ? cameraDefsOf(rt) : {}), [rt, revision])
  const pickSceneCamera = (name: string) => {
    engineRef.current?.chooseCamera({ kind: 'named', name })
    setChoice(c => ({ ...c, camera: { kind: 'named', name } }))
    set({ turn: false })
  }
  const writeCamera = async (name: string, def: CameraDef | null) => {
    const l = loadedRef.current
    if (!l) return
    const { rt: r, file } = l
    const path = r.cameraNamed(name)
    setCamSaving(true)
    try {
      if (def === null) {
        if (path === null) return
        if (file.version === 3) {
          const next = withoutCameraV3(file.json as Obj, r.index, path)
          if (!next) { shell.toast({ title: tr('sv.camInUse', { name }), kind: 'warning' }); return }
          await file.replace(() => next, tr('cam.saveNote'))
        } else await file.replace(j => withSceneCamera(j as Obj, name, null), tr('cam.saveNote'))
        if (choice.camera?.kind === 'named' && choice.camera.name === name) setChoice(c => ({ ...c, camera: null }))
        setReload(n => n + 1)
        shell.toast({ title: tr('cam.deletedToast', { name }), kind: 'success' })
        return
      }
      // the view is in the scene; the camera object's position is in its parent's space (`target` is in the scene)
      const parent = path !== null ? r.index.get(path)?.parent ?? null : newCameraParent(r)
      const position = r.inParent(r.time, parent, def.position)
      if (position === null) {
        shell.toast({ title: tr('sv.camParentDriven', { name, parent: r.movedBy(parent) ?? '' }), kind: 'warning' })
        return
      }
      if (path !== null) {
        // the camera there now: where it is and how it looks (not where a track moves it)
        if (['position'].some(p => r.driven(path, 'transform', p)) || ['target', 'fov', 'height'].some(p => r.driven(path, 'camera', p))) {
          shell.toast({ title: tr('sv.camDriven', { name }), kind: 'warning' })
          return
        }
        const c = cameraComponent(def)
        const fields: CameraPatch = { position, projection: def.projection, target: def.target, ...(c.fov !== undefined ? { fov: c.fov } : { height: c.height! }) }
        const w = await file.edit([edits.setCamera(path, fields)], tr('cam.saveNote'))
        await reread(l, w.json)
        pickSceneCamera(name)
      } else {
        // a new one: version 1 and 2 hold it in `cameras`, version 3 as an object beside the other cameras
        if (file.version === 3) {
          const object: SceneObject = { name, position, components: { camera: cameraComponent(def) } }
          await file.edit([edits.addObject(parent, object)], tr('cam.saveNote'))
        } else await file.replace(j => withSceneCamera(j as Obj, name, { ...def, position }), tr('cam.saveNote'))
        // the camera on screen, named now, is that camera
        setChoice(c => ({ ...c, camera: { kind: 'named', name } }))
        vpRef.current?.set({ camera: name })
        setReload(n => n + 1)
      }
      shell.toast({ title: tr('cam.savedToast', { name }), kind: 'success' })
    } catch (e) {
      shell.toast({ title: tr('cam.saveFailed'), description: problemText(e, tr), kind: 'error' })
    } finally {
      setCamSaving(false)
    }
  }
  const saveCamera = (name: string) => {
    const trimmed = name.trim()
    if (!trimmed || !rt) return
    const def = engineRef.current?.captureCamera(rt.doc.coordinates)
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

  /* ───────── a scene's view: camera, time, shot; back to its default; saved as its default ───────── */

  const moves = !!rt && sceneMoves(rt.doc, rt.index)
  const timeline = rt?.doc.timeline ?? null
  const playScene = (on: boolean) => {
    const e = engineRef.current
    if (!e) return
    e.playScene(on)
    setChoice(c => ({ ...c, time: on ? null : Math.round(e.time * 1000) / 1000 }))
  }
  const seekScene = (t: number) => {
    const e = engineRef.current
    if (!e) return
    e.playScene(false)
    e.seekScene(t)
    setChoice(c => ({ ...c, time: Math.round(e.time * 1000) / 1000 }))
  }
  const stepScene = (n: number) => {
    const e = engineRef.current
    if (!e) return
    const fps = timeline?.fps ?? 30
    seekScene(Math.max(0, (Math.round(e.time * fps) + n) / fps))
  }
  const loopShot = (on: boolean) => {
    const e = engineRef.current
    if (!e || !rt) return
    const shot = on ? e.sceneMomentNow()?.shot ?? rt.shotAt(e.time)?.name ?? null : null
    e.loopScene(loopRange(rt.doc, shot))
    e.playScene(true)
    setChoice(c => ({ ...c, shot, time: null }))
  }
  const resetScene = () => {
    const e = engineRef.current
    if (!e || !rt) return
    e.chooseCamera(null)
    e.loopScene(loopRange(rt.doc, null))
    e.seekScene(rt.doc.defaults?.time ?? 0)
    e.playScene(moves)
    setChoice(NO_CHOICE)
    if (lookInfo && st.look !== lookInfo.id) { envTouched.current = false; set({ look: lookInfo.id }) }
  }

  /**
   * 「存为场景默认」: the look as the global look's base, the camera as `defaults.camera`, the stopped time as
   * `defaults.time` — only what changed. A free camera is named first; a base the scene's lights and values do not fit
   * is not written.
   */
  const saveSceneDefaults = async (only?: 'look') => {
    const l = loadedRef.current
    if (!l) return
    const r = l.rt
    const want: DefaultsWanted = {}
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
      if (choice.camera?.kind === 'named') { const p = r.cameraNamed(choice.camera.name); if (p) want.camera = p }
      if (choice.time !== null) want.time = choice.time
    }
    const { patch, changed } = defaultsChange(r.doc, r.index, asset.path, r.ownLook ? r.baseId() : null, want)
    if (!changed.length) { shell.toast({ title: tr('sv.nothing') }); return }
    setDefaultsBusy(true)
    try {
      if (patch.lookdev !== undefined) {
        // the scene's lights and values on the new base, as the global look composes them
        const base = await lookdevStore.get(shell, want.look!, tr)
        const next = editFile({ json: l.file.json, version: l.file.version, ...(l.file.origins ? { origins: l.file.origins } : {}) }, [edits.setDefaults(patch)])
        const read = readScene(next.json, asset.path)
        const doc = read.doc
        try {
          composeMomentLook(doc, indexObjects(doc), null, null, { raw: base.raw, name: patch.lookdev }, { scenePath: asset.path, legacy: legacyPlaces(read) })
        } catch (e) {
          if (!(e instanceof SceneLookError || e instanceof SceneError)) throw e
          shell.toast({ title: tr('sv.mismatch', { base: base.title }), description: new SceneLookDocError(asset.path, e, tr).message, kind: 'error' })
          return
        }
      }
      await l.file.edit([edits.setDefaults(patch)], tr('sv.saveNote'))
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

  /** A clip found in a paired file, written into the scene as `clipFile` (only that object's animator and segments). */
  const writeClipFile = async (src: { item: number; clip: string; file: string }) => {
    const l = loadedRef.current
    if (!l) return
    const path = l.rt.memberPaths[src.item]
    if (!path) return
    try {
      let changed: string[] = []
      await l.file.replace(json => {
        if (l.file.version === 3) {
          const out = withClipFileV3(json as Obj, l.rt.index, asset.path, path, src.clip, src.file)
          changed = out.changed
          return out.json
        }
        const origin = l.rt.origins?.get(path)
        const item = origin?.kind === 'item' ? origin.index ?? -1 : -1
        const out = withClipFile(json as Obj, parseScene(JSON.stringify(json)), asset.path, { item, clip: src.clip, file: src.file })
        changed = out.changed
        return out.raw
      }, tr('sv.implicitNote'))
      if (!changed.length) return
      shell.toast({ title: tr('sv.implicitDone', { clip: src.clip, file: src.file }), kind: 'success' })
      setReload(n => n + 1)
    } catch (e) {
      shell.toast({ title: tr('scene.saveFailed'), description: problemText(e, tr), kind: 'error' })
    }
  }

  /* a look's own clock (a still scene whose look moves) */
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

  /* pointer on the picture: orbit, pan (Shift or right button), zoom, a click selects, double-click frames */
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

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    // the timeline, a field or a menu took the key itself
    if (compact || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (target.closest('input, textarea, select, [role="slider"], [role="menu"], [role="radiogroup"], [contenteditable="true"]')) return
    if (e.key === ' ') {
      if (moves) { e.preventDefault(); e.stopPropagation(); playScene(!(engineRef.current?.sceneMomentNow()?.playing ?? false)); return }
      if (clock.active) { e.preventDefault(); e.stopPropagation(); toggleClock() }
      return
    }
    // one frame of `timeline.fps` back / forward (Shift: ten)
    if (moves && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); e.stopPropagation()
      stepScene((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1))
      return
    }
    // the gizmo: W move, E rotate, R scale (as in most 3D tools); Escape lets the object go
    const m = ({ w: 'translate', e: 'rotate', r: 'scale' } as const)[e.key.toLowerCase() as 'w' | 'e' | 'r']
    if (m && selected) { e.preventDefault(); setTransformMode(m); return }
    if (e.key === 'Escape' && selected) { e.preventDefault(); setSelected(null) }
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
  const missing = rt?.model.missing ?? []
  const split = !compact && st.mode !== 'single'

  /* the frame of a scene's `defaults.size`: the picture in its aspect, black bars outside (「查看选项」can turn it off) */
  const sceneSize = rt?.doc.defaults?.size ?? null
  const framed = !!sceneSize && frameOn
  const box = framed ? frameRect(Math.max(1, size.W - pw), size.H, sceneSize) : { x: 0, y: 0, w: size.W, h: size.H }
  const boxPw = framed ? 0 : pw
  React.useEffect(() => {
    const e = engineRef.current
    if (!e) return
    e.setFramed(framed)
    e.resize(box.w, box.h)
  }, [framed, box.w, box.h, loaded])

  /* the projection or field of view changed by hand: the view leaves the scene's camera for a free one there */
  const setLens = (p: Partial<ViewState>) => {
    const e = engineRef.current
    if (e && rt && choice.camera?.kind !== 'free' && (p.ortho !== undefined || p.fov !== undefined)) {
      const def = e.captureCamera(rt.doc.coordinates)
      if (def) { e.chooseCamera({ kind: 'free', def }); setChoice(c => ({ ...c, camera: { kind: 'free', def } })) }
    }
    set(p)
  }

  /* the camera on screen: the shot's or the one picked, as the file names it */
  const shownCamera = rt && moment?.camera ? rt.nameOf(moment.camera) : null
  const freeCamera = choice.camera?.kind === 'free'
  const cameraLabel = shownCamera ?? (freeCamera ? tr('sv.freeCam') : tr('cam.menu'))

  /*
   * which look, from where; it can become this scene's default here. The folder and library defaults are the model
   * plugin's settings (`lookdevByFolder`, `lookdev`): the scene viewer does not write them, it links to that page.
   */
  const shownSource: ShownSource | null = lookInfo ? (st.look === lookInfo.id ? lookInfo.source : 'temp') : null
  const lookSource = shownSource && (
    <>
      <LookSource id={st.look} title={titleOf(st.look)} source={shownSource} folder={shownSource === 'folder' ? lookInfo?.folder : undefined}
        bar={compact} menu={null} />
      {!compact && <LookDefaults shell={shell} canSave={baseRefFor(asset.path, st.look) !== null} busy={defaultsBusy} onSaveScene={() => void saveSceneDefaults('look')} />}
    </>
  )

  /* 「临时：…（场景默认：…）」 */
  let tempText: string | null = null
  if (rt && lookInfo && isTemp(temp)) {
    const doc = rt.doc
    const now: string[] = [], def: string[] = []
    const hasShots = (doc.timeline?.shots.length ?? 0) > 0
    if (temp.look) { now.push(tr('sv.look', { name: titleOf(temp.look) })); def.push(tr('sv.look', { name: titleOf(lookInfo.id) })) }
    if (temp.camera) {
      now.push(temp.camera.kind === 'named' ? tr('sv.cam', { name: temp.camera.name }) : tr('sv.freeCam'))
      const d = doc.defaults?.camera
      let dName: string | null = null
      if (d !== undefined) { try { dName = rt.nameOf(rt.index.resolve(d).path) } catch { dName = d } }
      def.push(hasShots ? tr('sv.followShots') : dName ? tr('sv.cam', { name: dName }) : tr('sv.freeCam'))
    }
    if (temp.time !== null) {
      now.push(tr('sv.at', { t: fmtTime(temp.time) }))
      def.push(moves ? tr('sv.playing') : tr('sv.at', { t: fmtTime(doc.defaults?.time ?? 0) }))
    }
    if (temp.shot) { now.push(tr('sv.onlyShot', { shot: temp.shot })); def.push(tr('sv.allShots')) }
    tempText = tr('sv.temp', { now: now.join(' · '), def: def.join(' · ') })
  }

  /* clips found in a paired file without `clipFile` (once per object and clip) */
  const implicitClips = (rt?.clipSources ?? []).filter((c, i, all) => c.implicit && all.findIndex(o => o.implicit && o.item === c.item && o.clip === c.clip) === i)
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

  /* the timeline under the picture: a scene that moves (only the play bar when it has no timeline) */
  const dock: TimelineDock | null = rt && moves && !compact ? {
    clockOnly: !timeline,
    onSeek: seekScene,
    onPlay: () => playScene(true),
    onPause: () => playScene(false),
    onStep: n => stepScene(n),
    loop: timeline && timeline.shots.length > 0 ? choice.shot !== null : null,
    onLoop: loopShot,
    height: tlHeight,
    onResize: h => { setTlHeight(h); shell.storage.set(STORE_TL_HEIGHT, h) },
    aspect: framed && sceneSize ? sceneSize[0] / sceneSize[1] : null,
    folded: tlFolded,
    onFold: f => { setTlFoldedPref(f); shell.storage.set(STORE_TL_FOLDED, f) }
  } : null

  /* the notes at the top of the picture: beside the gizmo when they fit there, else under it (overlay-layout.ts) */
  const missingNote = missing.length > 0
  const otherNotes = !!(sceneProblem || missingNote || vcolNote)
  const notes = topNotesBox(size.W, size.H, pw, split, notesNeed(tempText ? pillNeed(tempW.text, tempW.buttons) : null, otherNotes), otherNotes, framed ? box : undefined)
  const pillMode = notes.mode

  /* nothing is drawn rather than a picture the file does not describe (scenes.md「报错」) */
  const failure = load.phase === 'error' ? load.error : load.phase === 'ready' ? (sceneLookFailed && st.look === momentId ? sceneLookFailed : lookProblem && !envTouched.current ? lookProblem : null) : null
  const picture = (
    <div ref={viewRef} data-scene-picture className={cn('relative min-h-0 flex-1 overflow-hidden', resolved?.doc.background.type === 'transparent' && !framed && 'bbm-checker')}
      style={framed ? { background: '#000' } : viewBg}>
      {/* the picture: the whole area, or the frame of the scene's size */}
      <div ref={stageBoxRef} data-stage-box className={cn('absolute', framed && resolved?.doc.background.type === 'transparent' && 'bbm-checker')}
        style={{ left: box.x, top: box.y, width: box.w, height: box.h, ...(framed ? viewBg : {}) }}>
        <canvas ref={canvasRef} className={cn('absolute inset-0 block size-full cursor-grab touch-none active:cursor-grabbing', load.phase === 'ready' && !failure && 'bbm-arrive', failure !== null && 'invisible')}
          onPointerDown={onPointerDown}
          onPointerMove={e => engineRef.current?.pointerMove(e.clientX, e.clientY)}
          onPointerUp={e => engineRef.current?.pointerUp(e.clientX, e.clientY)} onPointerCancel={() => engineRef.current?.pointerUp()}
          onDoubleClick={() => engineRef.current?.frameAll()} onContextMenu={e => e.preventDefault()} />
        <div ref={dimsRef} className={cn('pointer-events-none absolute inset-0', (load.phase !== 'ready' || failure !== null) && 'hidden')} />
        {rt && !compact && load.phase === 'ready' && failure === null && st.mode === 'single' && (
          <SceneHandles ref={handlesRef} rt={rt} revision={revision} selected={selected} hovered={hovered} onSelect={select} />
        )}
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
      {!compact && (tempText || sceneProblem || missingNote || vcolNote) && (
        // stacked inside the picture (centred; the pill as an icon in a corner), left of the options panel, clear of the gizmo
        <div data-scene-notes className={cn('pointer-events-none absolute flex flex-col gap-1.5', notes.align === 'start' ? 'items-start' : 'items-center')}
          style={{ top: notes.top, left: notes.left, right: notes.right }}>
          {tempText && (
            // one line when text and buttons fit; else the text wraps (never cut) with the buttons under it; else an icon in a corner
            <div ref={tempPillRef} data-scene-temp data-mode={pillMode}
              className={cn('pointer-events-auto relative flex min-h-7 max-w-full items-center gap-1 text-xs', floatPill,
                pillMode === 'line' && 'py-0.5 pr-1 pl-3',
                pillMode === 'wrap' && 'flex-wrap justify-center rounded-2xl px-2 py-1',
                pillMode === 'icon' && 'px-2 py-0.5')}>
              {/* the text's width on one line, for the layout (not seen, not read out) */}
              <span data-measure aria-hidden className="pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap">{tempText}</span>
              {pillMode === 'icon' ? (
                <>
                  <span role="note" tabIndex={0} aria-label={tempText} title={tempText} className="grid size-6 shrink-0 place-items-center rounded-full text-ink-2 outline-none focus-visible:ring-2 focus-visible:ring-accent-ring">
                    <Icon name="eye" size={14} />
                  </span>
                  <IconButton icon="rotate-ccw" label={tr('sv.reset')} size={24} onClick={resetScene} />
                  <IconButton icon="save" label={tr('sv.saveDefault')} size={24} disabled={defaultsBusy} onClick={() => void saveSceneDefaults()} />
                </>
              ) : (
                <>
                  <span className={cn(pillMode === 'line' ? 'min-w-0 truncate' : 'basis-full text-center text-pretty')} title={tempText}>{tempText}</span>
                  <span className={cn('flex items-center justify-center gap-1', pillMode === 'line' ? 'shrink-0' : 'max-w-full flex-wrap')}>
                    <Button size="xs" variant="ghost" data-temp-action className="shrink-0 rounded-full" onClick={resetScene}>{tr('sv.reset')}</Button>
                    <Button size="xs" variant="secondary" data-temp-action className="shrink-0 rounded-full" disabled={defaultsBusy} onClick={() => void saveSceneDefaults()}>{tr('sv.saveDefault')}</Button>
                  </span>
                </>
              )}
            </div>
          )}
          {sceneProblem && (
            <div role="alert" data-scene-problem className={cn('pointer-events-auto flex max-w-full items-center gap-2 py-1 pr-1 pl-3 text-xs text-danger-ink', floatPill)}>
              <Icon name="triangle-alert" size={12} className="shrink-0" />
              <span className="min-w-0 text-pretty">{sceneProblem}</span>
              <button type="button" aria-label={tr('sv.dismiss')} onClick={() => setSceneProblem(null)} className="grid size-6 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-fill-hover"><Icon name="x" size={12} /></button>
            </div>
          )}
          {missingNote && (
            <div data-scene-missing className={cn('pointer-events-auto flex h-7 max-w-full items-center gap-2 pr-1 pl-3 text-xs whitespace-nowrap', floatPill)}>
              <Icon name="unlink" size={12} className="shrink-0 text-danger-ink" />
              <span className="min-w-0 truncate">{tr('missingBefore')} <b className="font-mono font-normal">{missing[0]}</b>{missing.length > 1 ? tr('missingMore', { n: missing.length }) : ''}</span>
              <Button size="xs" variant="secondary" className="shrink-0 rounded-full" onClick={() => shell.navigate({ to: 'asset', id: asset.id, tab: 'relations' })}>{tr('viewProblem')}</Button>
            </div>
          )}
          {!missingNote && vcolNote && (
            <div className={cn('pointer-events-auto flex h-7 max-w-full items-center px-3 text-xs whitespace-nowrap', floatPill)}><span className="min-w-0 truncate">{tr('noVcol')}</span></div>
          )}
        </div>
      )}
      {loaded && !compact && !moves && clock.active && (
        <ClockBar ref={clockBarRef} pw={pw} playing={clock.playing} onToggle={toggleClock} onReset={resetClock} />
      )}
      {load.phase === 'loading' && load.ring && <LoadingRing pw={pw} loaded={0} total={null} />}
      {failure !== null && <Failure error={failure} url={source.url} name={asset.name} onRetry={() => { setLookVersion(v => v + 1); setReload(n => n + 1) }} />}
      {!compact && (
        <svg ref={gizmoRef} viewBox="0 0 72 72" aria-label={tr('viewCube')} role="group"
          className={cn('bbm-gizmo absolute size-[72px] transition-[top,right] duration-snappy ease-settle', load.phase !== 'ready' && 'hidden')}
          style={{ top: gizmoTop(split), right: 8 + pw }}
          onClick={e => { const g = (e.target as Element).closest('[data-view]'); if (g) { engineRef.current?.setView(g.getAttribute('data-view')!); set({ turn: false }) } }} />
      )}
      {!compact && loaded && (
        <Panel open={st.panel} st={st} set={setLens} asset={asset} analysis={loaded.analysis} textures={loaded.rt.model.textures}
          clips={[]} sections={sections} toggleSection={toggleSection}
          cameras={cameras} activeCamera={shownCamera} camInputRef={camInputRef} camSaving={camSaving}
          onApplyCamera={pickSceneCamera} onSaveCamera={saveCamera} onDeleteCamera={deleteCamera}
          frame={sceneSize ? { on: frameOn, onChange: v => { setFrameOn(v); shell.storage.set(STORE_FRAME, v) } } : null}
          sceneSection={sceneNotes || null}
          animation={null}
          lookdev={<LookdevSection current={st.look} entries={entries} hdrs={hdrs} loadLists={loadLists} resolved={resolved}
            error={lookError?.id === st.look ? lookError.text : null} saving={saving}
            onPick={id => { envTouched.current = true; set({ look: id }) }} onEdit={editLook} onUseHdr={useHdr}
            onSave={() => void saveLook()} onRevert={revertLook} source={lookSource} />} />
      )}
    </div>
  )

  return (
    <div ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown} data-scene-viewer className="relative flex size-full flex-col overflow-hidden outline-none">
      {!compact && (
        <FoldRow levels={TOOLBAR_FOLDS.length} words={`${channelName(st.ch, caps.vcolSets, tr)}|${cameraLabel}|${tr('output')}`}
          className="flex h-10 shrink-0 items-center gap-1 border-b border-line-hairline px-2">
          {level => {
            // a narrow viewer folds these in this order: into the「⋯」menu, or down to an icon (fold.tsx)
            const f = folded(TOOLBAR_FOLDS, level)
            const splitChoice = { label: tr('splitMode'), value: st.mode, onChange: (v: string) => setMode(v as SplitMode),
              items: [{ value: 'single', icon: 'square', title: tr('single') }, { value: 'wipe', icon: 'square-split-horizontal', title: tr('wipe') }, { value: 'strips', icon: 'columns-3', title: tr('strips') }] } as const
            const projChoice = { label: tr('projection'), value: st.ortho ? 'ortho' : 'persp', onChange: (v: string) => setLens({ ortho: v === 'ortho' }),
              items: [{ value: 'persp', label: tr('persp') }, { value: 'ortho', label: tr('ortho') }] } as const
            const gizmoChoice = { label: tr('sv.gizmo'), value: transformMode, onChange: (v: string) => setTransformMode(v as TransformControlsMode),
              items: [{ value: 'translate', icon: 'move', title: tr('scene.translate') }, { value: 'rotate', icon: 'rotate-ccw', title: tr('scene.rotate') }, { value: 'scale', icon: 'maximize-2', title: tr('scene.scale') }] } as const
            const channelText = channelName(st.ch, caps.vcolSets, tr)
            return (
              <>
                {/* prototype order (model.js): channel menu, then 单视图 / 卷帘 / 多通道斜切 */}
                <ChannelMenu value={st.ch} caps={caps} onPick={k => set({ ch: channelOnly(k) })}>
                  <button type="button" title={f('channel') ? `${tr('channel')} · ${channelText}` : tr('channel')} aria-label={f('channel') ? channelText : undefined}
                    aria-hidden={split} tabIndex={split ? -1 : 0}
                    className={cn('inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap text-ink-1 hover:bg-fill-hover', split && 'invisible')}>
                    {f('channel') ? <Icon name="layers" size={14} className="text-ink-2" /> : channelText}<Icon name="chevron-down" size={12} className="text-ink-2" />
                  </button>
                </ChannelMenu>
                {!f('split') && (
                  <>
                    <Seg<SplitMode> label={splitChoice.label} value={st.mode} onChange={setMode} items={[...splitChoice.items]} />
                    <i className="mx-1 h-4 w-px shrink-0 bg-line-hairline" />
                  </>
                )}
                {!f('projection') && <Seg label={projChoice.label} value={projChoice.value} onChange={projChoice.onChange} items={[...projChoice.items]} />}
                <IconButton icon="focus" label={tr('frame')} onClick={() => engineRef.current?.frameAll()} />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <button type="button" disabled={!loaded} title={f('camera') ? `${tr('cam.saved')} · ${cameraLabel}` : tr('cam.saved')} aria-label={f('camera') ? cameraLabel : undefined}
                      data-active-camera={shownCamera ?? ''}
                      className={cn('inline-flex h-7 max-w-36 shrink-0 items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap hover:bg-fill-hover disabled:opacity-40',
                        shownCamera ? 'bg-accent-soft text-accent-ink' : 'text-ink-1')}>
                      <Icon name="video" size={12} className="shrink-0" />
                      {!f('camera') && <span className="truncate">{cameraLabel}</span>}
                      <Icon name="chevron-down" size={12} className="shrink-0 text-ink-2" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {cameraNames.length === 0 ? (
                      <DropdownMenuItem disabled>{tr('cam.none')}</DropdownMenuItem>
                    ) : cameraNames.map(name => (
                      <DropdownMenuItem key={name} onSelect={() => pickSceneCamera(name)}>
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
                {!f('extras') && (
                  <>
                    <IconButton icon="rotate-3d" label={tr('turntable')} pressed={st.turn} onClick={() => set({ turn: !st.turn })} />
                    <IconButton icon="box" label={tr('dimsTitle')} pressed={st.dims} onClick={() => set({ dims: !st.dims })} />
                  </>
                )}
                <MoreMenu label={tr('viewer.more')}
                  choices={[...(f('split') ? [splitChoice] : []), ...(f('projection') ? [projChoice] : []), ...(f('gizmo') ? [gizmoChoice] : [])]}
                  toggles={[
                    ...(f('extras') ? [
                      { label: tr('turntable'), icon: 'rotate-3d', on: st.turn, onToggle: () => set({ turn: !st.turn }) },
                      { label: tr('dimsTitle'), icon: 'box', on: st.dims, onToggle: () => set({ dims: !st.dims }) }
                    ] as const : []),
                    ...(f('end') ? [{ label: tr('viewOptions'), icon: 'sliders-horizontal', on: st.panel, onToggle: togglePanel }] as const : [])
                  ]}
                  actions={f('end') ? [{ label: tr('output'), items: [
                    { label: tr('setThumb'), icon: 'image', disabled: !loaded, onSelect: () => void setThumbnail() },
                    { label: tr('saveImage'), icon: 'image-plus', disabled: !loaded, onSelect: () => setShotOpen(true) }
                  ] }] : []} />
                {!f('gizmo') && (
                  <>
                    <i className="mx-1 h-4 w-px shrink-0 bg-line-hairline" />
                    <Seg<TransformControlsMode> label={gizmoChoice.label} value={transformMode} onChange={setTransformMode} items={[...gizmoChoice.items]} />
                  </>
                )}
                <FoldGrow />
                {!f('end') && (
                  <>
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <button type="button" disabled={!loaded} title={f('output') ? tr('output') : undefined} aria-label={f('output') ? tr('output') : undefined}
                          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap text-ink-1 hover:bg-fill-hover disabled:opacity-40">
                          <Icon name="camera" size={12} />{!f('output') && tr('output')}
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => void setThumbnail()}><Icon name="image" size={14} />{tr('setThumb')}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setShotOpen(true)}><Icon name="image-plus" size={14} />{tr('saveImage')}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <IconButton icon="sliders-horizontal" label={tr('viewOptions')} pressed={st.panel} onClick={togglePanel} />
                  </>
                )}
              </>
            )
          }}
        </FoldRow>
      )}
      <SceneWorkspace add={{ models: () => void addModel(), camera: openSaveCamera }} rt={compact ? null : rt} revision={revision} moments={moments} selected={selected} onSelect={select} onHover={setHovered}
        onEditTransform={rt && !compact ? (p, patch) => editTransform(p, patch) : null} pending={pending} looksReady={looksReady}
        timeline={dock} settings={settings} views={views}>
        {picture}
      </SceneWorkspace>
      {!compact && loaded && <ShotDialog open={shotOpen} onOpenChange={setShotOpen} asset={asset} shoot={shoot} params={shotParams} />}
    </div>
  )
}
