/**
 * Unified Lineage Creation Canvas (ADR-108):
 * A workspace for both creation from scratch and asset lineage iteration (ADR-133).
 * Zero mock data: runs real `api.creators.run` (delivery: 'pick'), fetches `api.jobs.candidates`, picks via
 * `api.jobs.pick`, opens Global `Space` Quick Look, and persists local workspace drafts via `api.canvases.put`.
 */
import { setDiscarded } from '../flows/discard'
import { Tag } from '../pages/shared/ui'
import * as React from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AssetDetail, CanvasListResponse, CreateRunRequest, CreatorInfo, DynamicParamSchema, JobInfo, Lineage } from '@bowerbird/schema'
import { BUILTIN_RELATION_TYPES, toAssetSummary } from '@bowerbird/schema'
import { Button } from '@bowerbird/plugin-sdk/web'
import { versionStoreApi } from '../lib/version-store'
import { confirm } from '../overlays/dialogs'
import { api, errorText } from '../lib/api'
import { qk } from '../lib/keys'
import { onLibraryEvent } from '../lib/events'
import { isTypingTarget, overlayOpen } from '../lib/shortcuts'
import { t, useLocale } from '../lib/i18n'
import { isRouted } from '../flows/creators'
import { slotLabel } from '../graph/actions'
import { badgeText, creatorInputName, pluginText } from '../plugins/text'
import { usePluginRegistry } from '../plugins/registry'
import { Banner } from '../components/Banner'
import { CanvasMinimap } from './CanvasMinimap'
import { Icon, kindIcon } from '../components/Icon'
import { openQuickLook, type CandidateQuickLookItem } from '../overlays/quicklook'
import { deleteDraft, enqueueDraftWrite, openDrafts, savingDrafts } from './drafts'
import { seedBoard } from './entry'
import { openCanvas, type CanvasSeed } from './navigation'
import { toast, toastError } from '../overlays/toast'
import { pickAsset } from '../shell/picker'
import { libPath } from '../shell/runtime'
import { DynamicInspector, fallbackSchemaFor } from './DynamicInspector'
import { LocalEditModal, type LocalEditResult } from './LocalEditModal'
import {
  arrangeNodes,
  assetMedia,
  connectedInputs,
  currentCandidate,
  currentRound,
  inputKey,
  blankNode,
  buildBlankBoard,
  buildBoardFromLineage,
  creatorSchemaQuery,
  defaultNodeSize,
  formParams,
  canReplace, copyNode, pickedHere, versionLabel,
  formQueryFor,
  kindFromFormat,
  nodeCreator, jobFields, nodeJobMessage,
  uid,
  type CanvasBoardState,
  type CanvasCandidate,
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeKind,
  type CanvasRound,
} from './types'
import './canvas.css'

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.45)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

function edgeColor(relType: CanvasEdge['relType'], highlighted: boolean): string {
  if (highlighted) return 'var(--accent-fill)'
  if (relType === 'uses') return '#34d399'
  if (relType === 'belongs') return '#a78bfa'
  if (relType === 'reference') return '#60a5fa'
  return 'color-mix(in srgb, var(--ink-2) 65%, transparent)'
}

interface SpawnMenuState {
  fromNodeId: string
  screenX: number
  screenY: number
  worldX: number
  worldY: number
}

function AssetTile({ lib, node }: { lib: string; node: CanvasNode }) {
  // A restored draft may have stored the original file URL. Only request thumbnails for library assets.
  const src = node.assetId && node.imageUrl ? api.assets.thumbnailUrl(lib, node.assetId) : node.imageUrl
  const [failed, setFailed] = React.useState<string>()
  const name = node.assetName ?? node.title
  if (!src || failed === src) return (
    <div className="flex max-w-full flex-col items-center gap-1.5 px-3 text-ink-2">
      <Icon name={kindIcon(node.format ?? node.kind)} size={24} />
      <span className="max-w-full truncate text-[11px]" title={name}>{name}</span>
    </div>
  )
  return <img src={src} alt={name} onError={() => setFailed(src)} className="size-full select-none object-cover" draggable={false} />
}

export function CreationCanvas({
  lib,
  workspaceId,
  asset,
  lineage,
  folder: initialFolder = '',
  seed,
  onBack,
  onOpenAsset
}: {
  lib: string
  workspaceId: string
  asset?: AssetDetail
  lineage?: Lineage | null
  folder?: string
  seed?: CanvasSeed
  onBack?: () => void
  onOpenAsset?: (assetId: string) => void
}) {
  const locale = useLocale()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const registry = usePluginRegistry()

  const creatorsQ = useQuery({
    queryKey: qk.creators(lib),
    queryFn: () => api.creators.list(lib),
    enabled: !!lib
  })
  const creators: CreatorInfo[] = React.useMemo(() => creatorsQ.data?.creators.filter(isRouted) ?? [], [creatorsQ.data])

  const [initialBoard] = React.useState<CanvasBoardState>(() => {
    if (asset) return buildBoardFromLineage(lib, asset, lineage)
    return buildBlankBoard('single')
  })

  const [board, setBoard] = React.useState<CanvasBoardState>(initialBoard)
  const [folder, setFolder] = React.useState(initialFolder)
  const draft = React.useRef<{ saved: CanvasBoardState } | null>(null)
  const pendingSave = React.useRef<(() => void) | null>(null)
  const [hydrated, setHydrated] = React.useState(false)
  const [savedDraft, setSavedDraft] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)
  const [loadError, setLoadError] = React.useState('')
  const [loadAttempt, setLoadAttempt] = React.useState(0)
  const [undoStack, setUndoStack] = React.useState<CanvasBoardState[]>([])
  const [selectedId, setSelectedId] = React.useState<string | null>(() => initialBoard.nodes.find(n => n.isCenter)?.id ?? initialBoard.nodes[0]?.id ?? null)
  const [inspectorOpen, setInspectorOpen] = React.useState(true)
  const [railTab, setRailTab] = React.useState<'nodes' | 'templates' | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = React.useState<string | null>(null)
  const selectNode = React.useCallback((id: string | null) => { setSelectedEdgeId(null); setSelectedId(id) }, [])
  const generateButton = React.useRef<HTMLButtonElement>(null)
  const submitting = React.useRef(new Set<string>())
  const [dropActive, setDropActive] = React.useState(false)
  const [hoveredEdgeId, setHoveredEdgeId] = React.useState<string | null>(null)
  const [spawnMenu, setSpawnMenu] = React.useState<SpawnMenuState | null>(null)
  const [localEditState, setLocalEditState] = React.useState<{ nodeId: string; candidate?: CanvasCandidate; imageUrl: string; title: string; mode: DynamicParamSchema['editMaskMode']; prompt?: string } | null>(null)

  // Viewport transform (pan + zoom)
  const stageRef = React.useRef<HTMLDivElement | null>(null)
  const [vp, setVp] = React.useState({ x: 32, y: 28, scale: 1 })
  const [panning, setPanning] = React.useState(false)
  const panStart = React.useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null)
  const dragNode = React.useRef<{ id: string; sx: number; sy: number; nx: number; ny: number; moved: boolean } | null>(null)
  const [wireDrag, setWireDrag] = React.useState<{ fromId: string; x1: number; y1: number; x2: number; y2: number } | null>(null)

  const revealNode = React.useCallback((node: CanvasNode) => {
    // The flex stage occupies exactly the space between the rail and the (optional) inspector.
    const bounds = stageRef.current?.getBoundingClientRect()
    if (!bounds?.width || !bounds.height) return
    setVp(v => {
      const shift = (start: number, size: number, available: number) => {
        // If zoom made the card larger than the stage, keep as much in view as possible.
        const min = Math.min(0, available - size)
        const max = Math.max(0, available - size)
        return Math.min(max, Math.max(min, start)) - start
      }
      const dx = shift(v.x + node.x * v.scale, node.w * v.scale, bounds.width)
      const dy = shift(v.y + node.y * v.scale, node.h * v.scale, bounds.height)
      return dx || dy ? { ...v, x: v.x + dx, y: v.y + dy } : v
    })
  }, [])
  const selectNewNode = React.useCallback((node: CanvasNode) => {
    selectNode(node.id)
    revealNode(node)
  }, [selectNode, revealNode])

  const loadTiming = React.useRef<{ start: number; request: number; response: number; found: boolean } | null>(null)

  const reconcile = React.useCallback(async (node: CanvasNode, jobs: JobInfo[], automatic = false) => {
    const bindings = new Set<string>()
    for (const job of jobs) {
      if (job.canvasId === workspaceId && job.nodeId === node.id) {
        for (const id of Object.values(job.pickedAssets ?? {})) bindings.add(id)
      }
    }
    const rounds = await Promise.all((node.rounds ?? []).map(async round => {
      if (!round.jobId) return round
      let list
      try { list = (await api.jobs.candidates(lib, round.jobId))?.candidates }
      catch (error) {
        if ((error as { status?: number }).status === 404) return round
        throw error
      }
      if (!list) return round
      return { ...round, candidates: round.candidates.map(c => {
        const match = list.find(x => x.cid === c.id)
        if (!match?.pickedAssetId) return c
        bindings.add(match.pickedAssetId)
        return { ...c, pickedAssetId: match.pickedAssetId, pickedVersion: match.pickedVersion ?? c.pickedVersion,
          picked: match.current ?? c.picked, url: match.current === false ? api.jobs.candidateUrl(lib, c.jobId, c.id) : c.url }
      }) }
    }))
    const synced = node.rounds ? { ...node, rounds } : node
    if (node.assetId) return bindings.has(node.assetId) ? { ...synced, finalizedHere: true } : synced
    if (automatic && bindings.size > 1) {
      throw new Error(t('canvas.multipleFinals', { name: node.title, count: bindings.size }))
    }
    if (bindings.size !== 1) return synced
    const [id] = bindings
    return { ...synced, assetId: id, finalizedHere: true, format: node.format ?? node.kind }
  }, [lib, workspaceId])

  // Load saved workspace draft on mount / workspace change
  React.useEffect(() => {
    let cancelled = false
    draft.current = null
    setHydrated(false)
    setLoadError('')
    setUndoStack([])
    ;(async () => {
      try {
        const trace = import.meta.env.DEV && !import.meta.env.TEST && workspaceId.startsWith('ws-')
        const start = trace ? performance.now() : 0
        await savingDrafts.get(JSON.stringify([lib, workspaceId]))
        if (cancelled) return
        const request = trace ? performance.now() : 0
        const saved = await api.canvases.get(lib, workspaceId)
        if (cancelled) return
        const ws = saved?.workspace
        if (trace) loadTiming.current = { start, request, response: performance.now(), found: !!ws }
        let loaded = initialBoard
        let originalDraft: CanvasBoardState | undefined
        if (ws && (ws.nodes !== undefined || ws.edges !== undefined || ws.versions?.length)) {
          const graph = ws.nodes !== undefined || ws.edges !== undefined ? ws
            : ws.versions?.find(v => v.id === ws.activeVersionId) ?? ws.versions?.[0]
          if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges)) throw new Error(t('canvas.invalidDraft'))
          loaded = {
            title: typeof ws.title === 'string' && ws.title ? ws.title : initialBoard.title,
            nodes: graph.nodes, edges: graph.edges
          }
          // Older drafts stored the display kind only, which was "image" even for unknown formats.
          const jobs = (await api.jobs.overview(lib))?.creates ?? []
          originalDraft = loaded
          const relations = new Map(initialBoard.edges.map(e => [e.id, e]))
          loaded = {
            ...loaded,
            // Older drafts collapsed plugin types to "source" but kept the original relation in the edge id.
            edges: loaded.edges.map(e => {
              const relation = relations.get(e.id)
              return relation ? { ...e, relType: relation.relType, role: relation.role } : e
            }),
            nodes: await Promise.all(loaded.nodes.map(async n => {
              n = await reconcile(n, jobs).catch(() => n)
              const id = n.assetId
              if (!id) return n
              const detail = await api.assets.get(lib, id).catch(() => null)
              if (!detail) return { ...n, kind: kindFromFormat(n.format), format: n.format ?? 'unknown' }
              const media = assetMedia(lib, toAssetSummary(detail))
              return { ...n, ...media, kind: kindFromFormat(detail.format), imageUrl: n.imageUrl ?? media.imageUrl }
            }))
          }
        }
        if (cancelled) return
        if (workspaceId.startsWith('asset-') && !asset && !ws) throw new Error(t('detail.loadFailed'))
        if (seed && (asset || !ws)) loaded = seedBoard(lib, loaded, seed, asset)
        // A sidebar link has no browse query. Asset workspaces always follow the asset's current folder.
        setFolder(!asset && typeof ws?.folder === 'string' ? ws.folder : initialFolder)
        setSavedDraft(!!ws)
        draft.current = { saved: originalDraft ?? loaded }
        setBoard(loaded)
        setSelectedId(loaded.nodes.find(n => n.id === seed?.nodeId)?.id ?? loaded.nodes.find(n => n.isCenter)?.id ?? loaded.nodes[0]?.id ?? null)
        setHydrated(true)
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { cancelled = true }
  }, [lib, workspaceId, initialBoard, loadAttempt, qc, seed, reconcile])

  // Debounced auto-save draft to ~/.bowerbird/libraries/<lib>/canvases/<workspaceId>.json
  React.useEffect(() => {
    const session = draft.current
    if (!hydrated || !session || !lib || !workspaceId || deleting) return
    const key = JSON.stringify([lib, workspaceId])
    if (board === session.saved && !savingDrafts.has(key)) {
      pendingSave.current = null
      return
    }
    const save = () => {
      if (pendingSave.current !== save || draft.current !== session) return
      pendingSave.current = null
      void enqueueDraftWrite(key, async () => {
        // Compare after earlier writes finish, and only at flush time (never on every keystroke or drag).
        if (JSON.stringify(board) === JSON.stringify(session.saved)) return
        const { workspace } = await api.canvases.put(lib, workspaceId, {
          id: workspaceId, title: board.title, focalAssetId: asset?.id ?? null, folder,
          nodes: board.nodes, edges: board.edges
        })
        session.saved = board
        if (draft.current === session) setSavedDraft(true)
        // The server already returned the save time. Avoid reading every draft again on each edit.
        const queryKey = qk.canvases(lib)
        const list = qc.getQueryData<CanvasListResponse>(queryKey)
        if (list && workspace?.updatedAt && !qc.isFetching({ queryKey })) {
          const row = { id: workspaceId, title: board.title.trim() ? board.title : workspaceId, updatedAt: workspace.updatedAt }
          qc.setQueryData<CanvasListResponse>(queryKey, { canvases: [row, ...list.canvases.filter(c => c.id !== workspaceId)] })
        } else void qc.invalidateQueries({ queryKey })
      })
    }
    pendingSave.current = save
    const timer = setTimeout(save, 600)
    return () => clearTimeout(timer)
  }, [board, hydrated, lib, workspaceId, asset?.id, folder, deleting, qc])

  const back = onBack ?? (() => navigate(libPath(lib)))
  React.useLayoutEffect(() => {
    if (!hydrated) return
    const key = JSON.stringify([lib, workspaceId])
    openDrafts.set(key, {
      title: board.title,
      rename: title => setBoard(prev => ({ ...prev, title })),
      deleting: value => {
        if (value) pendingSave.current = null
        setDeleting(value)
      },
      removed: () => { draft.current = null; back() }
    })
    return () => { openDrafts.delete(key) }
  }, [hydrated, lib, workspaceId, board.title, back])

  React.useEffect(() => {
    const flush = () => pendingSave.current?.()
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush(); draft.current = null }
  }, [lib, workspaceId])

  const { nodes, edges } = board
  const vocab = useQuery({
    queryKey: qk.vocabulary(lib), queryFn: () => api.libraries.vocabulary(lib), staleTime: 60_000,
    enabled: !!lib && edges.some(e => !BUILTIN_RELATION_TYPES.some(type => type === e.relType))
  })
  const outdatedNodes = React.useMemo(() => new Set(nodes.filter(n => {
    const used = currentRound(n)?.inputKey
    return used !== undefined && used !== inputKey(connectedInputs(n, nodes, edges, creators).inputs)
  }).map(n => n.id)), [nodes, edges, creators])
  const selectedNode = React.useMemo(() => nodes.find(n => n.id === selectedId) ?? null, [nodes, selectedId])

  const commitBoard = React.useCallback((updater: (prev: CanvasBoardState) => CanvasBoardState, recordUndo = true) => {
    setBoard(prev => {
      const next = updater(prev)
      if (recordUndo && next !== prev) {
        setUndoStack(s => [...s.slice(-29), prev])
      }
      return next
    })
  }, [])

  const updateNode = React.useCallback((id: string, patch: Partial<CanvasNode>, recordUndo = false) => {
    commitBoard(b => ({
      ...b,
      nodes: b.nodes.map(n => (n.id === id ? { ...n, ...patch } : n))
    }), recordUndo)
  }, [commitBoard])

  const deleteNode = React.useCallback((id: string) => {
    commitBoard(b => ({
      ...b,
      nodes: b.nodes.filter(n => n.id !== id),
      edges: b.edges.filter(e => e.from !== id && e.to !== id)
    }), true)
    setSelectedId(cur => (cur === id ? null : cur))
    toast({ title: t('canvas.nodeDeleted') })
  }, [commitBoard])

  const duplicateNode = React.useCallback((id: string) => {
    const src = nodes.find(n => n.id === id)
    if (!src) return
    const copy = copyNode(src)
    commitBoard(b => ({ ...b, nodes: [...b.nodes, copy],
      edges: src.assetId ? [...b.edges, { id: uid('edge'), from: src.id, to: copy.id, relType: 'source' }] : b.edges }), true)
    selectNewNode(copy)
  }, [nodes, commitBoard, selectNewNode])

  const removeEdge = React.useCallback((edgeId: string) => {
    setSelectedEdgeId(null)
    commitBoard(b => ({ ...b, edges: b.edges.filter(e => e.id !== edgeId) }), true)
  }, [commitBoard])

  const updateEdge = React.useCallback((edgeId: string, patch: Partial<CanvasEdge>) => {
    commitBoard(b => ({
      ...b,
      edges: b.edges.map(e => (e.id === edgeId ? { ...e, ...patch } : e))
    }), false)
  }, [commitBoard])

  const connectNodes = React.useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return
    const visited = new Set<string>()
    const reachesSource = (id: string): boolean => {
      if (id === fromId) return true
      if (visited.has(id)) return false
      visited.add(id)
      return edges.some(e => e.from === id && reachesSource(e.to))
    }
    if (reachesSource(toId)) { toast({ kind: 'error', title: t('canvas.cycle') }); return }
    commitBoard(b => {
      if (b.edges.some(e => e.from === fromId && e.to === toId)) return b
      return {
        ...b,
        edges: [...b.edges, { id: uid('e'), from: fromId, to: toId, relType: 'source', weight: 0.75, adapter: 'ip-adapter' }]
      }
    }, true)
  }, [commitBoard, edges])

  const addBlankNode = React.useCallback((kind: CanvasNodeKind, opts?: { title?: string; x?: number; y?: number; fromId?: string; prompt?: string; params?: Record<string, unknown> }) => {
    const size = defaultNodeSize(kind)
    let cx = opts?.x ?? Math.round((120 - vp.x) / vp.scale)
    let cy = opts?.y ?? Math.round((140 - vp.y) / vp.scale)
    if (opts?.x == null && opts?.y == null && nodes.length > 0) {
      const overlaps = (x: number, y: number) => nodes.some(n => (
        x < n.x + n.w + 28 && x + size.w + 28 > n.x && y < n.y + n.h + 28 && y + size.h + 28 > n.y
      ))
      if (overlaps(cx, cy)) {
        const rightMost = Math.max(...nodes.map(n => n.x + n.w))
        cx = Math.round(rightMost + 64)
        cy = Math.round(nodes[0]!.y)
        let guard = 0
        while (overlaps(cx, cy) && guard < 12) {
          cy += size.h + 40
          guard += 1
        }
      }
    }
    const base = blankNode(kind, cx, cy)
    const newNode: CanvasNode = {
      ...base,
      title: opts?.title ?? base.title,
      prompt: opts?.prompt ?? '',
      creatorId: nodeCreator({ kind }, creators)?.id,
      params: { ...base.params, ...opts?.params }
    }
    commitBoard(b => ({
      ...b,
      nodes: [...b.nodes, newNode],
      edges: opts?.fromId ? [...b.edges, { id: uid('e'), from: opts.fromId, to: newNode.id, relType: 'source', weight: 0.75, adapter: 'ip-adapter' }] : b.edges
    }), true)
    selectNewNode(newNode)
    setRailTab(null)
    setSpawnMenu(null)
    return newNode
  }, [vp, nodes, creators, commitBoard, selectNewNode])

  const addExistingAsset = React.useCallback(async () => {
    setRailTab(null)
    const picked = await pickAsset({ title: t('canvas.chooseAsset') })
    if (!picked) return
    const kind = kindFromFormat(picked.format)
    const size = defaultNodeSize(kind)
    const newNode: CanvasNode = {
      id: uid('asset'),
      kind,
      title: picked.name,
      x: Math.round((200 - vp.x) / vp.scale),
      y: Math.round((130 - vp.y) / vp.scale),
      w: size.w,
      h: size.h,
      ...assetMedia(lib, picked)
    }
    commitBoard(b => ({ ...b, nodes: [...b.nodes, newNode] }), true)
    selectNewNode(newNode)
  }, [lib, vp, commitBoard, selectNewNode])

  const fitNodes = React.useCallback((nodes: CanvasNode[], maxScale = 1.15) => {
    const el = stageRef.current
    if (!el || !nodes.length) { setVp({ x: 32, y: 28, scale: 1 }); return }
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return
    const pad = Math.min(64, r.width / 8, r.height / 8)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of nodes) {
      minX = Math.min(minX, n.x)
      minY = Math.min(minY, n.y)
      maxX = Math.max(maxX, n.x + n.w)
      maxY = Math.max(maxY, n.y + n.h)
    }
    const bw = Math.max(200, maxX - minX)
    const bh = Math.max(160, maxY - minY)
    const scale = Math.min(maxScale, (r.width - pad * 2) / bw, (r.height - pad * 2) / bh)
    const x = (r.width - bw * scale) / 2 - minX * scale
    const y = (r.height - bh * scale) / 2 - minY * scale
    setVp({ x, y, scale })
  }, [])
  React.useLayoutEffect(() => {
    const stage = stageRef.current
    if (!hydrated || !stage) return
    // The shell's browse inspector can still be collapsing when the draft loads.
    // Follow the stage width until the user takes control of the viewport.
    const fit = () => fitNodes(nodes, 1)
    fit()
    if (import.meta.env.DEV && loadTiming.current) {
      const { start, request, response, found } = loadTiming.current
      const end = performance.now()
      console.info('[canvas] first fit', {
        workspaceId, found, saveWaitMs: request - start, draftGetMs: response - request,
        responseToFitMs: end - response, totalMs: end - start
      })
      loadTiming.current = null
    }
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(stage)
    const stop = () => {
      observer.disconnect()
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('wheel', stop, true)
      window.removeEventListener('keydown', stop, true)
    }
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('wheel', stop, true)
    window.addEventListener('keydown', stop, true)
    return stop
  }, [hydrated, fitNodes])

  const fitView = React.useCallback(() => fitNodes(nodes), [nodes, fitNodes])
  const autoLayout = () => {
    const arranged = arrangeNodes(nodes, edges)
    commitBoard(b => ({ ...b, nodes: arranged }))
    fitNodes(arranged)
  }

  const dropFiles = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDropActive(false)
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.round((e.clientX - rect.left - vp.x) / vp.scale)
    const y = Math.round((e.clientY - rect.top - vp.y) / vp.scale)
    const added: CanvasNode[] = []
    for (const file of Array.from(e.dataTransfer.files)) {
      const model = /\.(glb|gltf|fbx|obj|stl|usd[zc]?)$/i.test(file.name)
      if (!model && !file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|avif|bmp|tiff?|tga|exr|hdr|psd|svg)$/i.test(file.name)) {
        toast({ kind: 'error', title: t('canvas.unsupportedFile', { name: file.name }) })
        continue
      }
      try {
        const { asset: uploaded } = await api.assets.register(lib, { folder, name: file.name, onConflict: 'keep-both' }, file)
        if (!uploaded) continue
        // Ordinary uploads are identified asynchronously, sometimes after the first read.
        let asset = uploaded
        for (const delay of [0, 50, 150, 300]) {
          if (asset.format !== 'unknown') break
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          asset = await api.assets.get(lib, uploaded.id).catch(() => uploaded)
        }
        const kind = kindFromFormat(asset.format)
        added.push({ id: uid(kind), kind, title: asset.name, ...assetMedia(lib, toAssetSummary(asset)),
          x: x + added.length * 36, y: y + added.length * 36, ...defaultNodeSize(kind) })
      } catch (err) { toastError(err) }
    }
    if (added.length) {
      commitBoard(b => ({ ...b, nodes: [...b.nodes, ...added] }))
      selectNewNode(added[added.length - 1]!)
      void qc.invalidateQueries({ queryKey: ['lib', lib, 'browse'] })
    }
  }

  const undo = React.useCallback(() => {
    setUndoStack(prev => {
      if (!prev.length) return prev
      const last = prev[prev.length - 1]!
      setBoard(last)
      return prev.slice(0, -1)
    })
  }, [])

  // Hydrate waiting-pick candidates whenever a node's active job transitions
  const hydrateJobCandidates = React.useCallback(async (nodeId: string, jobId: string, model?: string, prompt?: string) => {
    try {
      const res = await api.jobs.candidates(lib, jobId)
      const list: CanvasCandidate[] = (res.candidates ?? []).map(c => ({
        id: c.cid,
        jobId,
        name: c.label, fileName: c.fileName, kind: c.kind,
        mime: c.mime,
        url: api.jobs.candidateUrl(lib, jobId, c.cid),
        meta: c.meta,
        pickedAssetId: c.pickedAssetId, size: c.size,
        pickedVersion: c.pickedVersion, picked: c.current ?? Boolean(c.pickedAssetId)
      }))
      commitBoard(b => ({
        ...b,
        nodes: b.nodes.map(n => {
          if (n.id !== nodeId || n.jobId !== jobId || n.rounds?.some(r => r.jobId === jobId)) return n
          const prevRounds = (n.rounds ?? []).filter(r => r.jobId !== jobId)
          const round: CanvasRound = {
            id: uid('r'),
            label: `R${prevRounds.length + 1}`,
            jobId,
            pluginId: n.jobPluginId,
            model: model ?? String(n.params?.model ?? ''),
            prompt: prompt ?? n.prompt,
            inputKey: n.submittedInputKey,
            createdAt: new Date().toISOString(),
            candidates: list
          }
          const nextRounds = [...prevRounds, round]
          return {
            ...n,
            jobStatus: list.length ? 'waiting-pick' : 'done',
            jobProgress: 1,
            jobMessageI18n: undefined, jobMessage: list.length ? t('canvas.readyToPick', { count: list.length }) : t('canvas.done'),
            imageUrl: list[0]?.url ?? n.imageUrl,
            rounds: nextRounds,
            activeRoundIndex: nextRounds.length - 1
          }
        })
      }), false)
    } catch (e) {
      updateNode(nodeId, { jobStatus: 'failed', jobMessageI18n: undefined, jobMessage: e instanceof Error ? e.message : String(e) })
    }
  }, [lib, commitBoard, updateNode])

  // Watch active running/queued jobs via SSE events + safe polling fallback
  const runningJobs = JSON.stringify(nodes.filter(n => n.jobId && (n.jobStatus === 'running' || n.jobStatus === 'queued' || (n.jobStatus === 'waiting-pick' && !n.rounds?.some(r => r.jobId === n.jobId)))).map(n => [n.id, n.jobId]))
  React.useEffect(() => {
    const jobs: [string, string][] = JSON.parse(runningJobs)
    if (!jobs.length) return
    let stopped = false
    let polling = false
    const sync = async (nodeId: string, j: JobInfo) => {
      if (stopped) return
      if (j.status === 'waiting-pick') await hydrateJobCandidates(nodeId, j.id)
      else {
        commitBoard(b => ({ ...b, nodes: b.nodes.map(n => {
          if (n.id !== nodeId || n.jobId !== j.id || (n.jobStatus !== 'queued' && n.jobStatus !== 'running')) return n
          const status = j.status === 'cancelled' ? 'failed' : j.status
          if (!['queued', 'running', 'failed', 'done'].includes(status)) return n
          return {
            ...n, jobStatus: status as CanvasNode['jobStatus'], jobProgress: j.progress,
            jobPluginId: j.pluginId ?? n.jobPluginId, ...jobFields(j)
          }
        }) }), false)
      }
    }
    const check = async () => {
      if (polling) return
      polling = true
      try { await Promise.all(jobs.map(async ([nodeId, jobId]) => sync(nodeId, await api.jobs.get(lib, jobId)))) }
      catch { /* a transient disconnect is retried on the next tick */ }
      finally { polling = false }
    }
    const unsub = onLibraryEvent((type, data) => {
      const j = data as JobInfo
      const match = type === 'job.updated' && jobs.find(([, id]) => id === j.id)
      if (match) void sync(match[0], j)
    })
    void check()
    const interval = setInterval(() => void check(), 1500)
    return () => { stopped = true; unsub(); clearInterval(interval) }
  }, [runningJobs, lib, hydrateJobCandidates, commitBoard])

  const [recovery, setRecovery] = React.useState<{ node: CanvasNode; cid: string; reason: string; trashId?: string }>()
  const picking = React.useRef(new Set<string>())
  const pickCandidate = React.useCallback(async (node: CanvasNode, candidateId: string, asNew = false, automatic = false) => {
    const activeRound = currentRound(node)
    const cand = activeRound?.candidates.find(c => c.id === candidateId)
    if (!cand || picking.current.has(node.id)) return
    let replaceAssetId: string | undefined
    const pickingId = node.id
    picking.current.add(pickingId)
    try {
      node = await reconcile(node, (await api.jobs.overview(lib)).creates, automatic)
      updateNode(node.id, node)
      if (automatic && node.assetId) return node.assetId
      const selected = currentRound(node)?.candidates.find(c => c.id === candidateId)
      if (!asNew && pickedHere(node, selected)) return node.assetId
      replaceAssetId = !asNew && canReplace(node, cand.kind) ? node.assetId : undefined
      if (replaceAssetId) {
        const store = await versionStoreApi.get(lib)
        if (!store.status?.protectsOverwrite) {
          if (!await confirm({ title: t('canvas.overwriteWarning'), confirmLabel: t('ql.pick'), danger: true })) return
        }
      }
      const res = await api.jobs.pick(lib, cand.jobId, {
        cids: [cand.id],
        ...(replaceAssetId ? { replaceAssetId } : {}),
        discardOthers: false
      })
      const registered = res.assets[0]
      const result = registered?.format === 'unknown'
        ? await api.assets.get(lib, registered.id).then(toAssetSummary).catch(() => registered) : registered
      const createdId = result?.id ?? replaceAssetId
      const discarded = result ? Boolean(result.discarded) : Boolean(replaceAssetId && node.discarded)
      const original = node
      const fork = !replaceAssetId && node.assetId && createdId !== node.assetId
      if (fork) {
        node = { ...copyNode(original, kindFromFormat(result?.format)), rounds: activeRound ? [activeRound] : [] }
        commitBoard(b => ({ ...b, nodes: [...b.nodes.map(n => n.id === original.id
          ? { ...n, rounds: n.rounds?.filter(r => r.jobId !== cand.jobId), activeRoundIndex: undefined,
              jobId: undefined, jobStatus: undefined, imageUrl: api.assets.thumbnailUrl(lib, original.assetId!) }
          : n), node],
          edges: [...b.edges, ...b.edges.filter(e => e.to === original.id).map(e => ({ ...e, id: uid('edge'), to: node.id }))] }), false)
        selectNewNode(node)
      }
      setRecovery(undefined)
      const history = createdId && replaceAssetId
        ? await api.assets.versions(lib, createdId).catch(() => null)
        : null
      const version = replaceAssetId ? history?.versions.length : 1
      setUndoStack([])
      commitBoard(b => ({
        ...b,
        nodes: b.nodes.map(n => {
          if (n.id !== node.id) return n
          return {
            ...n,
            assetId: createdId ?? n.assetId, finalizedHere: true, discarded,
            kind: kindFromFormat(result?.format ?? n.kind), format: result?.format ?? n.format,
            assetName: result?.name ?? n.assetName,
            hasViews: result?.hasViews ?? n.hasViews,
            imageUrl: createdId ? `${api.assets.thumbnailUrl(lib, createdId)}?t=${Date.now()}` : cand.url,
            jobStatus: 'done',
            jobMessageI18n: undefined, jobMessage: replaceAssetId ? t('canvas.replaced') : t('canvas.added'),
            badge: cand.meta?.width && cand.meta?.height ? `${cand.meta.width}×${cand.meta.height}` : n.badge,
            rounds: n.rounds?.map(r => ({
              ...r,
              ...(r.jobId === cand.jobId ? { activeCandidateId: cand.id, pickedCandidateId: cand.id } : {}),
              candidates: r.candidates.map(x => {
                if (r.jobId === cand.jobId && x.id === cand.id) {
                  return { ...x, picked: true, pickedAssetId: createdId, pickedVersion: version,
                    url: createdId ? `${api.assets.fileUrl(lib, createdId)}?t=${Date.now()}` : x.url }
                }
                if (!createdId || x.pickedAssetId !== createdId || !x.pickedVersion) return x
                const previous = history?.versions[x.pickedVersion - 1]
                return { ...x, picked: previous?.current ?? false, url: previous?.hasContent
                  ? api.assets.versionFileUrl(lib, createdId, previous.hash)
                  : api.jobs.candidateUrl(lib, x.jobId, x.id) }
              })
            }))
          }
        })
      }), false)
      void qc.invalidateQueries({ queryKey: ['lib', lib] })
      toast({
        kind: 'success',
        title: automatic ? t('canvas.autoPick', { name: node.title, n: activeRound!.candidates.indexOf(cand) + 1 })
          : replaceAssetId ? t('canvas.replacedHistory') : t('canvas.addedLineage'),
        ...(createdId && discarded ? {
          description: t('canvas.discardedVersion'),
          action: { label: t('act.undiscard'), onClick: async () => {
            await setDiscarded([createdId], false)
            const asset = await api.assets.get(lib, createdId).catch(() => null)
            if (asset && !asset.discarded) commitBoard(b => ({ ...b, nodes: b.nodes.map(n =>
              n.assetId === createdId ? { ...n, discarded: false } : n) }), false)
          } }
        } : createdId && !replaceAssetId ? { action: { label: t('canvas.open'), onClick: () => openCanvas(navigate, lib, { workspaceId: `asset-${createdId}` }) } } : {})
      })
      return createdId
    } catch (e) {
      const error = e as { status?: number; details?: { reason?: string } }
      const trash = replaceAssetId && error.status === 404
        ? (await api.trash.list(lib).catch(() => null))?.items.find(item => item.assetId === replaceAssetId) : undefined
      if (trash || error.details?.reason === 'candidate-format') {
        setRecovery({ node, cid: candidateId, reason: trash ? t('canvas.trashed') : errorText(e), trashId: trash?.id })
      } else toast({ kind: 'error', title: errorText(e) })
    } finally { picking.current.delete(pickingId) }
  }, [lib, commitBoard, qc, navigate, reconcile, selectNewNode, updateNode])

  // Run generation for a canvas node
  const runGenerate = React.useCallback(async (node: CanvasNode, dynSchema: DynamicParamSchema, overrideEdit?: LocalEditResult, editCandidate?: CanvasCandidate) => {
    if (submitting.current.has(node.id) || node.jobStatus === 'running' || node.jobStatus === 'queued') return
    const { creator, creatorId, inputs: upNodes } = connectedInputs(node, nodes, edges, creators)
    if (!creator) return
    const promptParts: string[] = []
    for (const u of upNodes) {
      if (u.source.kind === 'prompt' && u.source.prompt?.trim()) promptParts.push(u.source.prompt.trim())
    }
    if (overrideEdit?.prompt) {
      promptParts.length = 0
      promptParts.push(overrideEdit.prompt)
    } else if (node.prompt?.trim() && !promptParts.includes(node.prompt.trim())) promptParts.push(node.prompt.trim())

    const finalPrompt = promptParts.join('\n').trim()
    const inputs: CreateRunRequest['inputs'] = []
    const files = overrideEdit
      ? [{ source: node, role: 'base', candidate: editCandidate }]
      : upNodes.filter(u => u.source.kind !== 'prompt').map(({ source, input }) =>
          ({ source, role: input?.role ?? 'reference', candidate: currentCandidate(source) }))
    const missing = files.find(f => !f.source.assetId && !f.candidate)
    if (missing) {
      toast({ kind: 'error', title: t(missing.source.rounds?.length ? 'canvas.chooseFirst' : 'canvas.generateFirst', { name: missing.source.title }) })
      return
    }
    const output = creator.ioRoutes?.[0]?.produces
    const derive = node.assetId && !canReplace(node, output)
    if (derive && !files.some(f => f.source.id === node.id)) {
      toast({ kind: 'error', title: t('canvas.unsupportedKind') })
      return
    }
    submitting.current.add(node.id)
    const finalizedInputs = new Map<string, string>()
    for (const { source, role, candidate } of files) {
      let id = source.assetId
      if (overrideEdit && candidate) {
        inputs.push({ role, candidateRef: { jobId: candidate.jobId, cid: candidate.id, fileOnly: true } })
        continue
      }
      if (id && !overrideEdit && source.id !== node.id) {
        const history = await api.assets.versions(lib, id).catch(() => null)
        toast({ title: t('canvas.usingCurrent', { name: source.title, n: history?.versions.length ?? '?' }) })
      }
      if (!id && candidate) {
        id = finalizedInputs.get(source.id) ?? await pickCandidate(source, candidate.id, false, true)
        if (!id) { submitting.current.delete(node.id); return }
        finalizedInputs.set(source.id, id)
      }
      if (id) inputs.push({ role, id })
    }
    if (derive) {
      const src = node
      submitting.current.delete(src.id)
      node = copyNode(src, kindFromFormat(output ?? src.kind))
      submitting.current.add(node.id)
      commitBoard(b => ({ ...b, nodes: [...b.nodes, node], edges: [...b.edges,
        ...upNodes.map(u => ({ ...u.edge, id: uid('edge'), to: node.id })),
        ...(overrideEdit && !upNodes.some(u => u.source.id === src.id)
          ? [{ id: uid('edge'), from: src.id, to: node.id, relType: 'source' }] : [])] }), true)
      selectNewNode(node)
    }

    if (!finalPrompt && !inputs.length) {
      submitting.current.delete(node.id)
      toast({ kind: 'error', title: t('canvas.needInput') })
      return
    }

    const editData = overrideEdit
      ? { mode: overrideEdit.mode, dataUrl: overrideEdit.dataUrl, compositeOutsideMask: overrideEdit.compositeOutsideMask, denoise: overrideEdit.denoise }
      : undefined

    revealNode(node)
    updateNode(node.id, {
      creatorId,
      jobPluginId: creator.pluginId,
      submittedInputKey: overrideEdit ? undefined : inputKey(upNodes),
      jobId: undefined,
      jobStatus: 'running',
      jobProgress: 0.1,
      jobMessageI18n: undefined, jobMessage: t('canvas.submitting'),
      ...(overrideEdit ? { localEdit: undefined, prompt: overrideEdit.prompt || node.prompt } : {})
    })

    try {
      // The node also holds what other models' forms set on it. Only what this model's form declares goes out
      // (ADR-112); a local edit is asked as the edit it sends: one picture in, whatever is wired to the node.
      const formQuery = formQueryFor(node, upNodes)
      const formRequest = creatorSchemaQuery(lib, creatorId, overrideEdit ? { model: formQuery.model, inputKinds: ['image'], inputCount: 1 } : formQuery)
      // Asking again failed: the form already in the cache still says what the model takes. With none at all, the
      // node goes out as it is, as it did before.
      const form = await qc.query(formRequest)
        .catch(() => qc.getQueryData<DynamicParamSchema>(formRequest.queryKey) ?? null)
      const params: Record<string, unknown> = {
        ...formParams(node.params, form),
        prompt: finalPrompt
      }
      if (editData?.dataUrl) {
        if (editData.mode === 'markup') params.markupPngBase64 = editData.dataUrl
        else params.maskPngBase64 = editData.dataUrl
        params.compositeOutsideMask = editData.compositeOutsideMask ?? true
        if (editData.denoise != null) params.denoise = editData.denoise
      }
      if (dynSchema.refControlMode === 'adapter-weight') {
        params.refWeights = upNodes
          .filter(u => u.kind === 'image')
          .map(u => ({ adapter: u.edge.adapter ?? 'ip-adapter', weight: u.edge.weight ?? 0.75 }))
      }

      const job = await api.creators.run(lib, creatorId, {
        params,
        inputs,
        folder,
        delivery: 'pick', canvasId: workspaceId, nodeId: node.id
      })
      updateNode(node.id, {
        jobId: job.id,
        jobPluginId: job.pluginId ?? creator.pluginId,
        jobStatus: job.status === 'waiting-pick' ? 'waiting-pick' : job.status === 'done' ? 'done' : job.status === 'failed' ? 'failed' : 'running',
        jobProgress: job.progress ?? 0.15,
        ...jobFields(job)
      })
      void qc.invalidateQueries({ queryKey: qk.jobs(lib) })
      if (job.status === 'waiting-pick') {
        await hydrateJobCandidates(node.id, job.id, String(params.model ?? ''), finalPrompt)
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      updateNode(node.id, { jobStatus: 'failed', jobMessageI18n: undefined, jobMessage: message })
      const translated = pluginText(creator.pluginId, message)
      toastError(translated === message ? e : new Error(translated))
    } finally { submitting.current.delete(node.id) }
  }, [edges, nodes, creators, lib, folder, qc, updateNode, hydrateJobCandidates, workspaceId, revealNode, pickCandidate, commitBoard, selectNewNode])

  const openLocalEditor = React.useCallback((node: CanvasNode, mode: DynamicParamSchema['editMaskMode'], candidate = currentCandidate(node) ?? (!node.assetId ? currentRound(node)?.candidates[0] : undefined)) => {
    const imageUrl = candidate?.url ?? (node.assetId ? api.assets.fileUrl(lib, node.assetId) : node.imageUrl)
    if (!imageUrl || !mode || mode === 'none') return
    const sourcePrompt = edges.filter(e => e.to === node.id)
      .map(e => nodes.find(n => n.id === e.from && n.kind === 'prompt')?.prompt)
      .filter(Boolean).join('\n')
    const prompt = node.prompt || currentRound(node)?.prompt || sourcePrompt
    setLocalEditState({ nodeId: node.id, candidate, imageUrl, title: node.title, mode, prompt })
  }, [edges, nodes, lib])

  // Open upgraded Global Quick Look for a canvas node (formal asset or waiting-pick candidates)
  const openNodeQuickLook = React.useCallback((node: CanvasNode, startIdx?: number) => {
    const activeRound = currentRound(node)

    if (activeRound && activeRound.candidates.length > 0) {
      const creator = nodeCreator(node, creators)
      const pluginId = activeRound.pluginId ?? creator?.pluginId
      const editMode = creator ? fallbackSchemaFor(node, creator.params).editMaskMode : 'none'
      const items: CandidateQuickLookItem[] = activeRound.candidates.map((c, idx) => ({
        id: c.id,
        title: t('canvas.candidateTitle', { name: node.title, round: activeRound.label, n: idx + 1 }),
        url: c.url,
        kind: node.kind === 'prompt' || node.kind === 'unknown' ? 'doc' : node.kind,
        mime: c.mime, fileName: c.fileName,
        meta: {
          ...c.meta,
          ...(Array.isArray(c.meta?.warnings) ? { warnings: c.meta.warnings.map(w => typeof w === 'string' ? pluginText(pluginId, w, locale) : w) } : {}),
          ...(c.size !== undefined ? { size: c.size } : {})
        },
        badge: versionLabel(node, c) ?? activeRound.model,
        picked: pickedHere(node, c),
        pins: c.pins ?? [],
        onPick: pickedHere(node, c) ? undefined : () => void pickCandidate(node, c.id),
        onLocalEdit: node.kind === 'image' && editMode !== 'none' ? () => openLocalEditor(node, editMode, c) : undefined,
        onAddPin: pin => {
          commitBoard(b => ({
            ...b,
            nodes: b.nodes.map(n => {
              if (n.id !== node.id) return n
              return {
                ...n,
                rounds: (n.rounds ?? []).map(r => r.id === activeRound.id
                  ? { ...r, candidates: r.candidates.map(x => x.id === c.id ? { ...x, pins: [...(x.pins ?? []), pin] } : x) }
                  : r)
              }
            })
          }), false)
        }
      }))
      const selectCard = (index: number) => {
        const cid = activeRound.candidates[index]!.id
        commitBoard(b => ({ ...b, nodes: b.nodes.map(n => n.id !== node.id ? n : {
          ...n, rounds: n.rounds?.map(r => r.id === activeRound.id ? { ...r, activeCandidateId: cid } : r)
        }) }), false)
      }
      const index = startIdx ?? Math.max(0, activeRound.candidates.indexOf(currentCandidate(node)!))
      // Only clicks on a candidate card authorize a downstream pick.
      if (startIdx !== undefined) selectCard(index)
      openQuickLook({ ids: [], index, candidates: items })
      return
    }

    if (node.assetId) {
      const assetNodes = nodes.filter(n => n.assetId)
      const ids = assetNodes.map(n => n.assetId!)
      const idx = Math.max(0, ids.indexOf(node.assetId))
      openQuickLook({ ids, index: idx })
    }
  }, [nodes, creators, locale, pickCandidate, commitBoard, openLocalEditor])

  // Global keyboard shortcuts inside the canvas
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The sidebar tree handles its own keys after this window capture listener.
      if (e.target instanceof Element && e.target.closest('[role="treeitem"]')) return
      if (!hydrated || e.defaultPrevented || e.isComposing || localEditState || overlayOpen()) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key === 'Enter' && selectedNode) {
        e.preventDefault()
        if (!e.repeat) generateButton.current?.click()
        return
      }
      if (isTypingTarget(e.target)) return
      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedEdgeId) {
        e.preventDefault()
        removeEdge(selectedEdgeId)
        return
      }
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
        return
      }
      if (mod && e.key.toLowerCase() === 'd' && selectedId) {
        e.preventDefault()
        duplicateNode(selectedId)
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedId) {
        e.preventDefault()
        deleteNode(selectedId)
        return
      }
      if (e.key === ' ' && selectedNode && (selectedNode.assetId || selectedNode.rounds?.length)) {
        e.preventDefault()
        openNodeQuickLook(selectedNode)
        return
      }
      if (!mod && !e.altKey && e.key.toLowerCase() === 'i') {
        e.preventDefault()
        setInspectorOpen(v => !v)
        return
      }
      if (!mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        fitView()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hydrated, localEditState, selectedId, selectedEdgeId, removeEdge, selectedNode, undo, duplicateNode, deleteNode, openNodeQuickLook, fitView])

  // Stage pointer handlers (pan, node drag, wire drag)
  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setSpawnMenu(null)
    setRailTab(null)
    if ((e.target as HTMLElement).closest('.bb-cv-node, .bb-cv-hud, .bb-cv-minimap, [data-edge-id], .bb-cv-flyout')) return
    selectNode(null)
    e.currentTarget.setPointerCapture(e.pointerId)
    setPanning(true)
    panStart.current = { sx: e.clientX, sy: e.clientY, vx: vp.x, vy: vp.y }
  }

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStart.current) {
      const { vx, vy, sx, sy } = panStart.current
      setVp(v => ({ ...v, x: vx + e.clientX - sx, y: vy + e.clientY - sy }))
      return
    }
    if (dragNode.current) {
      const dx = (e.clientX - dragNode.current.sx) / vp.scale
      const dy = (e.clientY - dragNode.current.sy) / vp.scale
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragNode.current.moved = true
      const id = dragNode.current.id
      const nx = Math.round(dragNode.current.nx + dx)
      const ny = Math.round(dragNode.current.ny + dy)
      updateNode(id, { x: nx, y: ny }, false)
      return
    }
    if (wireDrag && stageRef.current) {
      const r = stageRef.current.getBoundingClientRect()
      setWireDrag(w => w ? { ...w, x2: (e.clientX - r.left - vp.x) / vp.scale, y2: (e.clientY - r.top - vp.y) / vp.scale } : null)
    }
  }

  const onStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStart.current) {
      panStart.current = null
      setPanning(false)
    }
    if (dragNode.current) {
      dragNode.current = null
    }
    if (wireDrag) {
      const hitEl = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node-id]')
      const targetId = hitEl?.dataset.nodeId
      if (targetId && targetId !== wireDrag.fromId) {
        connectNodes(wireDrag.fromId, targetId)
      } else if (Math.hypot(wireDrag.x2 - wireDrag.x1, wireDrag.y2 - wireDrag.y1) > 24 && stageRef.current) {
        const r = stageRef.current.getBoundingClientRect()
        setSpawnMenu({
          fromNodeId: wireDrag.fromId,
          screenX: e.clientX - r.left,
          screenY: e.clientY - r.top,
          worldX: wireDrag.x2,
          worldY: wireDrag.y2 - 80
        })
      }
      setWireDrag(null)
    }
  }

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.bb-cv-flyout')) return
    const delta = e.deltaY < 0 ? 1.08 : 0.92
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left, py = e.clientY - rect.top
    setVp(v => {
      const nextScale = Math.min(2, Math.max(Math.min(0.3, v.scale), v.scale * delta))
      const ratio = nextScale / v.scale
      return { x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio, scale: nextScale }
    })
  }

  // Library relations use the graph's names. Wires into a new generation node carry prompt or adapter controls.
  const edgeLabelFor = (edge: CanvasEdge): string => {
    const target = nodes.find(n => n.id === edge.to)
    const src = nodes.find(n => n.id === edge.from)
    if (!target || !src) return ''
    const relation = vocab.data?.relationTypes.find(r => r.id === edge.relType && r.plugin)
    if (relation) return pluginText(relation.plugin, relation.name)
    if (edge.relType !== 'source' || (src.assetId && target.assetId)) return slotLabel({ type: edge.relType })
    if (src.kind === 'prompt') return t('rel.prompt')
    const imageInputs = connectedInputs(target, nodes, edges, creators).inputs.filter(i => i.kind === 'image')
    const idx = imageInputs.findIndex(i => i.edge.id === edge.id)
    if (idx >= 0) {
      const m = String(target.params?.model ?? '')
      if (/flux|sdxl|sd3|diffusion/i.test(m)) {
        return `${edge.adapter === 'controlnet' ? 'CN' : 'IP'} ${(edge.weight ?? 0.75).toFixed(2)}`
      }
      return t('canvas.imageToken', { n: idx + 1 })
    }
    return slotLabel({ type: edge.relType })
  }

  if (!hydrated) return (
    <div className="grid h-full place-content-center gap-3 p-6 text-sm text-ink-2" role={loadError ? 'alert' : 'status'}>
      <Button variant="ghost" onClick={back}>{t('common.back')}</Button>
      {loadError || t('common.loading')}
      {loadError && <Button onClick={() => setLoadAttempt(n => n + 1)}>{t('common.retry')}</Button>}
    </div>
  )
  return (
    <div className="bb-cv-root" data-testid="creation-canvas">
      {/* Top Studio Bar */}
      <div className="bb-cv-topbar">
        <Button variant="ghost" size="icon-sm" aria-label={t('common.back')} onClick={back}>
          <Icon name="chevron-left" />
        </Button>
        <Icon name="waypoints" size={16} className="text-accent-ink" />
        <input
          aria-label={t('canvas.name')}
          className="min-w-[120px] max-w-[260px] truncate bg-transparent text-[13px] font-semibold text-ink-1 outline-none"
          value={board.title}
          onChange={e => setBoard(prev => ({ ...prev, title: e.target.value }))}
        />
        <Tag small>{t('common.experimental')}</Tag>

        <span className="flex-1" />

        {savedDraft && (
          <Button size="icon-sm" variant="ghost" disabled={deleting} title={t('canvas.deleteBoard')} aria-label={t('canvas.deleteBoard')} onClick={() => void deleteDraft(qc, lib, { id: workspaceId, title: board.title })}>
            <Icon name="trash-2" size={12} />
          </Button>
        )}
        <Button size="sm" variant="ghost" title={t('canvas.undo')} disabled={!undoStack.length} onClick={undo}>
          <Icon name="undo-2" size={12} />
        </Button>
        <Button size="sm" variant={inspectorOpen ? 'default' : 'ghost'} title={t('canvas.toggleInspector')} onClick={() => setInspectorOpen(v => !v)}>
          <Icon name="panel-right" size={12} />{t('canvas.parameters')}
        </Button>
      </div>

      {/* 3-Zone Studio Body */}
      <div className="bb-cv-main">
        {/* Left 46px Studio Rail */}
        <div className="bb-cv-rail" aria-label={t('canvas.toolbar')}>
          <button
            type="button"
            className={`bb-cv-rail-btn ${railTab === 'nodes' ? 'bb-cv-rail-btn--active' : ''}`}
            data-onboard="canvas.newNode"
            title={t('canvas.newNodeHint')}
            aria-label={t('canvas.newNode')}
            onClick={() => setRailTab(t => t === 'nodes' ? null : 'nodes')}
          >
            <Icon name="plus" />
          </button>
          <button
            type="button"
            className="bb-cv-rail-btn"
            title={t('canvas.addAssetHint')}
            aria-label={t('canvas.addAsset')}
            onClick={() => void addExistingAsset()}
          >
            <Icon name="images" />
          </button>
          <button
            type="button"
            className={`bb-cv-rail-btn ${railTab === 'templates' ? 'bb-cv-rail-btn--active' : ''}`}
            title={t('canvas.templatesHint')}
            aria-label={t('canvas.templates')}
            onClick={() => setRailTab(t => t === 'templates' ? null : 'templates')}
          >
            <Icon name="layout-grid" />
          </button>
          <span className="flex-1" />
          <button type="button" className="bb-cv-rail-btn" title={t('canvas.fitHint')} aria-label={t('canvas.fit')} onClick={fitView}>
            <Icon name="focus" />
          </button>
          <button type="button" className="bb-cv-rail-btn" title={t('canvas.gatewaySettings')} aria-label={t('canvas.gatewaySettings')} onClick={() => navigate(libPath(lib, '/settings/plugins'))}>
            <Icon name="settings" />
          </button>

          {/* Nodes Flyout */}
          {railTab === 'nodes' && (
            <div className="bb-cv-flyout" data-testid="rail-nodes-flyout">
              <div className="mb-1.5 px-1 text-[11px] font-semibold text-ink-3">{t('canvas.newBlank')}</div>
              <div className="flex flex-col gap-1">
                {([
                  { kind: 'image', icon: 'image-plus', label: t('canvas.blankImage'), sub: t('canvas.imageHint') },
                  { kind: 'prompt', icon: 'type', label: t('canvas.promptNode'), sub: t('canvas.promptHint') },
                  { kind: 'model', icon: 'box', label: t('canvas.blankModel'), sub: t('canvas.modelHint') },
                  { kind: 'video', icon: 'film', label: t('canvas.videoNode'), sub: t('canvas.videoHint') },
                  { kind: 'audio', icon: 'audio-lines', label: t('canvas.audioNode'), sub: t('canvas.audioHint') }
                ] as Array<{ kind: CanvasNodeKind; icon: string; label: string; sub: string }>).map(it => (
                  <button
                    key={it.kind}
                    type="button"
                    className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-fill-hover"
                    onClick={() => addBlankNode(it.kind)}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-well text-ink-1">
                      <Icon name={it.icon} size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-medium text-ink-1">{it.label}</span>
                      <span className="block truncate text-[10px] text-ink-3">{it.sub}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Templates Flyout */}
          {railTab === 'templates' && (
            <div className="bb-cv-flyout" data-testid="rail-templates-flyout">
              <div className="mb-1.5 px-1 text-[11px] font-semibold text-ink-3">{t('canvas.loadTemplate')}</div>
              <div className="flex flex-col gap-1">
                {([
                  { id: 'single', label: t('canvas.single'), sub: t('canvas.singleHint') },
                  { id: 'concept-to-3d', label: t('canvas.conceptTo3d'), sub: t('canvas.conceptHint') },
                  { id: 'seamless-pbr', label: t('canvas.seamless'), sub: t('canvas.seamlessHint') }
                ] as Array<{ id: 'single' | 'concept-to-3d' | 'seamless-pbr'; label: string; sub: string }>).map(tpl => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="rounded-lg px-2.5 py-2 text-left transition hover:bg-fill-hover"
                    onClick={() => {
                      const next = buildBlankBoard(tpl.id)
                      commitBoard(() => next, true)
                      selectNewNode(next.nodes[0]!)
                      setRailTab(null)
                    }}
                  >
                    <div className="text-[12px] font-medium text-ink-1">{tpl.label}</div>
                    <div className="text-[10px] text-ink-3">{tpl.sub}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Infinite Dot-Grid Stage */}
        <div
          ref={stageRef}
          className={`bb-cv-stage ${panning ? 'bb-cv-stage--panning' : ''}`}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={() => { panStart.current = null; dragNode.current = null; setWireDrag(null); setPanning(false) }}
          onWheel={onWheel}
          data-drag-files={dropActive || undefined}
          onDragOver={e => {
            if (Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropActive(true) }
          }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false) }}
          onDrop={e => void dropFiles(e)}
        >
          <div className="bb-cv-world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.scale})` }}>
            {/* SVG Bezier Wires */}
            <svg className="bb-cv-edges">
              {edges.map(edge => {
                const from = nodes.find(n => n.id === edge.from)
                const to = nodes.find(n => n.id === edge.to)
                if (!from || !to) return null
                const x1 = from.x + from.w
                const y1 = from.y + from.h / 2
                const x2 = to.x
                const y2 = to.y + to.h / 2
                const d = bezierPath(x1, y1, x2, y2)
                const chosen = selectedEdgeId === edge.id
                const hl = chosen || hoveredEdgeId === edge.id || selectedId === edge.to
                const label = edgeLabelFor(edge)
                const mx = (x1 + x2) / 2
                const my = (y1 + y2) / 2
                return (
                  <g key={edge.id} data-edge-id={edge.id} data-selected={chosen || undefined} role="button" tabIndex={0}
                    aria-label={t('canvas.connection', { from: from.title, to: to.title })} aria-pressed={chosen}
                    onClick={e => { e.stopPropagation(); setSelectedId(null); setSelectedEdgeId(edge.id) }}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setSelectedId(null); setSelectedEdgeId(edge.id) } }}
                    onMouseEnter={() => setHoveredEdgeId(edge.id)} onMouseLeave={() => setHoveredEdgeId(null)}>
                    <path d={d} fill="none" stroke="transparent" strokeWidth={16} pointerEvents="stroke" />
                    <path
                      d={d}
                      className={`bb-cv-edge-path ${hl ? 'bb-cv-edge-path--hl' : ''}`}
                      stroke={!chosen && outdatedNodes.has(edge.to) ? 'var(--warning-ink)' : edgeColor(edge.relType, hl)}
                      strokeDasharray={edge.relType === 'uses' ? '6 4' : edge.relType === 'belongs' ? '2 4' : undefined}
                    />
                    {label && (
                      <foreignObject x={mx - 36} y={my - 11} width={72} height={22} className="overflow-visible">
                        <div className="flex justify-center">
                          <span className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-line-control bg-surface-panel/95 px-1.5 py-0.5 font-mono text-[10px] text-ink-1 shadow">
                            {label}
                          </span>
                        </div>
                      </foreignObject>
                    )}
                  </g>
                )
              })}
              {wireDrag && (
                <path
                  d={bezierPath(wireDrag.x1, wireDrag.y1, wireDrag.x2, wireDrag.y2)}
                  fill="none"
                  stroke="var(--accent-fill)"
                  strokeWidth={2.5}
                  strokeDasharray="5 4"
                />
              )}
            </svg>

            {/* Nodes */}
            {nodes.map(node => {
              const selected = selectedId === node.id
              const activeRound = currentRound(node)
              const candidate = currentCandidate(node) ?? activeRound?.candidates[0]
              const creator = nodeCreator(node, creators)
              const pluginId = creator?.pluginId ?? node.creatorId?.split(':')[0]
              const inputNames = creator?.inputs.filter(i => i.displayName).map(i => creatorInputName(creator.pluginId, i, locale)).join(' · ')
              const candidates = activeRound?.candidates ?? []
              const badge = badgeText(registry, { format: node.format ?? node.kind, badge: node.badge ?? null })
              const hasMedia = Boolean(node.assetId || node.imageUrl || candidates.length)
              const editMode = creator && (node.format ?? node.kind) === 'image' && hasMedia
                ? fallbackSchemaFor(node, creator.params).editMaskMode
                : 'none'
              const isEmpty = node.kind !== 'prompt' && !hasMedia
              const isRunning = node.jobStatus === 'running' || node.jobStatus === 'queued'

              return (
                <div
                  key={node.id}
                  data-node-id={node.id}
                  title={node.jobStatus === 'failed' ? nodeJobMessage(node, pluginId) : undefined}
                  data-outdated={outdatedNodes.has(node.id) || undefined}
                  className={`bb-cv-node ${selected ? 'bb-cv-node--selected' : ''} ${isEmpty ? 'bb-cv-node--empty' : ''}`}
                  style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
                  onPointerDown={e => {
                    e.stopPropagation()
                    selectNode(node.id)
                  }}
                >
                  {/* Floating Hover Action Pills */}
                  <div className="bb-cv-node-actions">
                    {hasMedia && (
                      <button type="button" className="bb-cv-pill" title={t('canvas.previewHint')} onClick={() => openNodeQuickLook(node)}>
                        <Icon name="eye" size={12} />{t('canvas.preview')}
                      </button>
                    )}
                    {editMode && editMode !== 'none' && (
                      <button
                        type="button"
                        className="bb-cv-pill"
                        title={t('canvas.localEdit')}
                        onClick={() => openLocalEditor(node, editMode)}
                      >
                        <Icon name="edit" size={12} />{t('canvas.edit')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="bb-cv-pill"
                      title={t('canvas.deriveHint')}
                      onClick={e => {
                        e.stopPropagation()
                        const r = stageRef.current?.getBoundingClientRect()
                        setSpawnMenu({
                          fromNodeId: node.id,
                          screenX: r ? e.clientX - r.left : 320,
                          screenY: r ? e.clientY - r.top : 200,
                          worldX: node.x + node.w + 90,
                          worldY: node.y
                        })
                      }}
                    >
                      <Icon name="sparkles" size={12} />{t('canvas.derive')}
                    </button>
                    {node.assetId && onOpenAsset && !node.isCenter && (
                      <button type="button" className="bb-cv-pill" title={t('canvas.openAsset')} onClick={() => onOpenAsset(node.assetId!)}>
                        <Icon name="arrow-right" size={12} />
                      </button>
                    )}
                    <button type="button" className="bb-cv-pill text-danger-ink" title={t('canvas.deleteHint')} aria-label={t('canvas.deleteNamed', { name: node.title })} onClick={() => deleteNode(node.id)}>
                      <Icon name="trash-2" size={12} />
                    </button>
                  </div>

                  {/* Header / Drag Handle */}
                  <div
                    className="bb-cv-node-head"
                    onPointerDown={e => {
                      e.stopPropagation()
                      selectNode(node.id)
                      e.currentTarget.setPointerCapture(e.pointerId)
                      dragNode.current = { id: node.id, sx: e.clientX, sy: e.clientY, nx: node.x, ny: node.y, moved: false }
                    }}
                  >
                    <Icon name={node.kind === 'prompt' ? 'type' : kindIcon(node.format ?? node.kind)} size={12} />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink-1">{node.title}</span>
                    {node.isCenter && <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[9px] text-accent-ink">{t('canvas.current')}</span>}
                    {node.discarded && <span>{t('canvas.discardBadge')}</span>}
                    {candidate && !pickedHere(node, candidate) && !isRunning && (
                      <button type="button"
                        className="inline-flex shrink-0 items-center gap-1 rounded bg-accent-fill px-1.5 py-0.5 text-[11px] font-medium text-accent-on"
                        onPointerDown={e => e.stopPropagation()}
                        onClick={() => { selectNode(node.id); void pickCandidate(node, candidate.id) }}>
                        <Icon name="check" size={12} />{t('ql.pick')}
                      </button>
                    )}
                    {outdatedNodes.has(node.id) ? (
                      selected ? <button type="button" className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] text-warning-ink"
                        title={t('canvas.changedInput')} disabled={isRunning}
                        onPointerDown={e => e.stopPropagation()} onClick={() => generateButton.current?.click()}>{t('canvas.regenerate')}</button>
                      : <span title={t('canvas.changedInput')} className="size-2 rounded-full bg-warning-ink" />
                    ) : node.jobStatus === 'waiting-pick' && <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[9px] text-warning-ink">{t('canvas.waitingPick')}</span>}
                    {badge && !node.isCenter && node.jobStatus !== 'waiting-pick' && (
                      <span className="font-mono text-[10px] text-ink-3">{badge}</span>
                    )}
                  </div>

                  {/* Visual Tile Body */}
                  <div
                    className="bb-cv-node-body"
                    onDoubleClick={() => { if (hasMedia && candidates.length < 2) openNodeQuickLook(node) }}
                  >
                    {node.kind === 'prompt' ? (
                      <textarea
                        className="size-full resize-none bg-transparent p-2.5 text-[12px] leading-relaxed text-ink-1 outline-none"
                        placeholder={t('canvas.promptNodePlaceholder')}
                        value={node.prompt ?? ''}
                        onPointerDown={e => e.stopPropagation()}
                        onChange={e => updateNode(node.id, { prompt: e.target.value })}
                      />
                    ) : isRunning ? (
                      <div className="flex size-full flex-col items-center justify-center gap-2 bg-surface-well/80 p-4 text-center">
                        <Icon name="loader" size={20} className="bb-spin text-accent-ink" />
                        <span className="text-[11px] text-ink-2">{nodeJobMessage(node, pluginId) ?? t('canvas.generating')}</span>
                        <div className="h-1.5 w-32 overflow-hidden rounded-full bg-fill-rest">
                          <div className="h-full bg-accent-fill transition-all" style={{ width: `${Math.max(12, Math.round((node.jobProgress ?? 0.25) * 100))}%` }} />
                        </div>
                      </div>
                    ) : candidates.length > 1 ? (
                      <div className={`grid size-full grid-cols-2 gap-1 bg-surface-well p-1 ${candidates.length > 2 ? 'grid-rows-2' : 'grid-rows-1'}`}>
                        {candidates.slice(0, 4).map((cand, idx) => {
                          const picked = pickedHere(node, cand)
                          return (
                            <div key={cand.id} className="bb-cv-candidate" data-active={cand.id === candidate?.id || undefined}>
                            <button
                              type="button"
                              aria-label={t('canvas.previewCandidate', { n: idx + 1 })}
                              className={`relative size-full overflow-hidden rounded border transition ${picked ? 'border-accent-fill ring-1 ring-accent-fill' : 'border-transparent hover:border-line-control'}`}
                              onClick={e => { e.stopPropagation(); setSelectedId(node.id); openNodeQuickLook(node, idx) }}
                            >
                              {node.kind === 'image'
                                ? <img src={cand.url} alt={pluginText(activeRound?.pluginId ?? pluginId, cand.name)} className="size-full object-cover" draggable={false} />
                                : <span className="grid size-full place-items-center bg-surface-panel font-mono text-[11px] text-ink-2">#{idx + 1}</span>}
                              <span className="bb-cv-candidate-index">{versionLabel(node, cand) ?? `#${idx + 1}`}</span>
                            </button>
                            <button type="button" className="bb-cv-candidate-pick" data-picked={picked || undefined}
                              aria-label={t('canvas.pickCandidate', { n: idx + 1 })} disabled={picked}
                              onClick={() => void pickCandidate(node, cand.id)}>
                              <Icon name="check" size={12} />
                            </button>
                            </div>
                          )
                        })}
                      </div>
                    ) : hasMedia ? (
                      <div className="relative flex size-full items-center justify-center bg-surface-well">
                        {!candidates.length ? (
                          <AssetTile lib={lib} node={node} />
                        ) : node.kind === 'image' ? (
                          <img src={candidates[0]!.url} alt={node.title} className="size-full object-cover select-none" draggable={false} />
                        ) : (
                          <div className="flex flex-col items-center gap-1.5 text-ink-2">
                            <Icon name={node.kind === 'model' ? 'box' : node.kind === 'video' ? 'film' : 'audio-lines'} size={24} />
                            <span className="text-[11px]">{badge ?? t('canvas.media')}</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-1.5 p-4 text-center text-ink-3">
                        <Icon name={node.kind === 'model' ? 'box' : 'image-plus'} size={24} />
                        <span className="text-[12px] font-medium text-ink-2">{node.kind === 'model' ? t('canvas.empty3dNode') : t('canvas.emptyImageNode')}</span>

                      </div>
                    )}
                  </div>

                  {/* Input Port */}
                  {node.kind !== 'prompt' && (
                    <button
                      type="button"
                      className="bb-cv-port bb-cv-port--in"
                      title={inputNames || t('canvas.inputHint')}
                      aria-label={t('canvas.inputPort', { name: node.title })}
                      onPointerUp={e => {
                        if (wireDrag && wireDrag.fromId !== node.id) {
                          e.stopPropagation()
                          connectNodes(wireDrag.fromId, node.id)
                          setWireDrag(null)
                        }
                      }}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  )}

                  {/* Output Port: drag to connect, click to spawn downstream */}
                  <button
                    type="button"
                    className="bb-cv-port bb-cv-port--out"
                    title={t('canvas.outputHint')}
                    aria-label={t('canvas.outputPort', { name: node.title })}
                    onPointerDown={e => {
                      e.stopPropagation()
                      const x1 = node.x + node.w
                      const y1 = node.y + node.h / 2
                      setWireDrag({ fromId: node.id, x1, y1, x2: x1 + 4, y2: y1 })
                    }}
                    onClick={e => {
                      e.stopPropagation()
                      const r = stageRef.current?.getBoundingClientRect()
                      setSpawnMenu({
                        fromNodeId: node.id,
                        screenX: r ? e.clientX - r.left + 8 : 340,
                        screenY: r ? e.clientY - r.top - 20 : 200,
                        worldX: node.x + node.w + 90,
                        worldY: node.y
                      })
                    }}
                  >
                    <Icon name="plus" size={12} />
                  </button>
                </div>
              )
            })}
          </div>

          {/* Floating Downstream Spawn Popover */}
          {spawnMenu && (
            <div
              className="absolute z-20 w-52 rounded-xl border border-line-control bg-material-popover p-1.5 shadow-popover backdrop-chrome"
              style={{ left: Math.max(12, spawnMenu.screenX), top: Math.max(12, spawnMenu.screenY) }}
              onPointerDown={e => e.stopPropagation()}
            >
              <div className="px-2 py-1 text-[10px] font-semibold text-ink-3">{t('canvas.deriveHint')}</div>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-1 hover:bg-fill-hover"
                onClick={() => addBlankNode('image', { title: t('canvas.derivedConcept'), x: spawnMenu.worldX, y: spawnMenu.worldY, fromId: spawnMenu.fromNodeId, prompt: t('canvas.variationPrompt') })}
              >
                <Icon name="image-plus" size={12} />{t('canvas.deriveImage')}
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-1 hover:bg-fill-hover"
                onClick={() => addBlankNode('image', { title: t('canvas.emptyViews'), x: spawnMenu.worldX, y: spawnMenu.worldY, fromId: spawnMenu.fromNodeId, prompt: t('canvas.viewsPrompt'), params: { kind: 'turnaround', grid: '2x2' } })}
              >
                <Icon name="grid" size={12} />{t('canvas.generateViews')}
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-1 hover:bg-fill-hover"
                onClick={() => addBlankNode('image', { title: t('canvas.cutout'), x: spawnMenu.worldX, y: spawnMenu.worldY, fromId: spawnMenu.fromNodeId, prompt: t('canvas.cutoutPrompt'), params: { kind: 'sprite', background: 'transparent', outputFormat: 'png' } })}
              >
                <Icon name="layers" size={12} />{t('canvas.generateCutout')}
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-1 hover:bg-fill-hover"
                onClick={() => addBlankNode('model', { title: t('canvas.pbrModel'), x: spawnMenu.worldX, y: spawnMenu.worldY, fromId: spawnMenu.fromNodeId })}
              >
                <Icon name="box" size={12} />{t('canvas.deriveModel')}
              </button>
            </div>
          )}

          {recovery && (
            <div className="absolute inset-x-3 top-3 z-50 mx-auto max-h-[calc(100%-7rem)] max-w-xl cursor-auto overflow-auto rounded-md bg-surface-panel shadow [overflow-wrap:anywhere]"
              onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
              <Banner tone="danger" variant="block" actions={<>
                {recovery.trashId && <Button size="sm" onClick={() => void api.trash.restore(lib, recovery.trashId!, false)
                  .then(() => { setRecovery(undefined); void qc.invalidateQueries({ queryKey: ['lib', lib] }) }).catch(toastError)}>{t('trash.restore')}</Button>}
                <Button size="sm" variant="primary" onClick={() => void pickCandidate(recovery.node, recovery.cid, true)}>{t('canvas.newInstead')}</Button>
                <Button variant="ghost" size="icon-sm" aria-label={t('common.close')} onClick={() => setRecovery(undefined)}><Icon name="x" size={12} /></Button>
              </>}>{recovery.reason}</Banner>
            </div>
          )}
          {nodes.length >= 2 && <CanvasMinimap nodes={nodes} edges={edges} selectedId={selectedId} vp={vp} stage={stageRef}
            onPan={(x, y) => setVp(v => ({ ...v, x, y }))} />}
          {/* Bottom-left Viewport HUD */}
          <div className="bb-cv-hud">
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-fill-hover" aria-label={t('canvas.zoomOut')} onClick={() => setVp(v => ({ ...v, scale: Math.max(Math.min(0.3, v.scale), v.scale * 0.85) }))}>−</button>
            <span className="w-10 text-center font-mono tabular-nums">{Math.round(vp.scale * 100)}%</span>
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-fill-hover" aria-label={t('canvas.zoomIn')} onClick={() => setVp(v => ({ ...v, scale: Math.min(2, v.scale * 1.15) }))}>+</button>
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-fill-hover" onClick={fitView}>{t('canvas.fitShort')}</button>
            <span className="mx-1 h-3 w-px bg-line-hairline" />
            <button type="button" disabled={nodes.length < 2} onClick={autoLayout}>{t('canvas.arrange')}</button>
            {selectedEdgeId && <button type="button" onClick={() => removeEdge(selectedEdgeId)}>{t('canvas.disconnect')}</button>}
          </div>
        </div>

        {/* Collapsible Right Dynamic Inspector */}
        <div hidden={!inspectorOpen} className={inspectorOpen ? 'contents' : undefined}>
          <DynamicInspector generateButton={generateButton}
            lib={lib}
            node={selectedNode}
            nodes={nodes}
            edges={edges}
            creators={creators}
            noCreators={creatorsQ.isSuccess && !creators.length}
            running={Boolean(selectedNode && (selectedNode.jobStatus === 'running' || selectedNode.jobStatus === 'queued'))}
            onUpdateNode={(id, patch) => updateNode(id, patch, false)}
            onDeleteNode={deleteNode}
            onDuplicateNode={duplicateNode}
            onRemoveEdge={removeEdge}
            onUpdateEdge={updateEdge}
            onHoverEdge={setHoveredEdgeId}
            onGenerate={(n, sc) => void runGenerate(n, sc)}
            onOpenLocalEdit={openLocalEditor}
            onPickCandidate={(n, candId) => void pickCandidate(n, candId)}
            onOpenSettings={pluginId => navigate(libPath(lib, pluginId ? `/settings/${encodeURIComponent(pluginId)}` : '/settings/plugins'))}
          />
        </div>
      </div>

      {/* Interactive Local Edit Modal */}
      {localEditState && (
        <LocalEditModal
          open
          imageUrl={localEditState.imageUrl}
          title={localEditState.title}
          editMaskMode={localEditState.mode ?? 'markup-png'}
          initialPrompt={localEditState.prompt}
          onClose={() => setLocalEditState(null)}
          onApply={result => {
            const target = nodes.find(n => n.id === localEditState.nodeId)
            setLocalEditState(null)
            if (!target) return
            const sc = fallbackSchemaFor(target)
            void runGenerate(target, sc, result, localEditState.candidate)
          }}
        />
      )}
    </div>
  )
}
