/**
 * Data structures, lineage-to-canvas mapping, Day-0 templates, and OpenAI gpt-image-2.6 custom size validator
 * for the Unified Lineage Creation Canvas (ADR-108).
 */
import type { AssetDetail, DynamicParamSchema, Lineage, MediaKind } from '@bowerbird/schema'
import { api } from '../lib/api'
import { qk } from '../lib/keys'

export type CanvasNodeKind = 'prompt' | 'image' | 'model' | 'video' | 'audio' | 'doc'

export interface CanvasCandidate {
  id: string
  jobId: string
  name: string
  fileName?: string
  mime: string
  url: string
  meta?: Record<string, unknown>
  pickedAssetId?: string
  size?: number
  picked?: boolean
  pins?: Array<{ x: number; y: number; text: string }>
}

export interface CanvasRound {
  id: string
  label: string
  jobId?: string
  model?: string
  prompt?: string
  createdAt: string
  candidates: CanvasCandidate[]
  activeCandidateId?: string
  pickedCandidateId?: string
  inputKey?: string
}

export interface CanvasNode {
  id: string
  kind: CanvasNodeKind
  title: string
  x: number
  y: number
  w: number
  h: number
  /** Formal library asset ID once persisted / picked. Absent on Day-0 blank nodes or prompts. */
  assetId?: string
  /** Static image/thumbnail URL for formal asset nodes or picked candidate previews. */
  imageUrl?: string
  /** Prompt text (used both on Prompt nodes and directly on blank/generated asset nodes). */
  prompt?: string
  /** Creator ID bound to this node (e.g. `bowerbird.gen-image:generate` or `bowerbird.gen-model:generate`). */
  creatorId?: string
  /** Active generation parameters for this node (model, quality, complexity, size, etc.). */
  params?: Record<string, unknown>
  /** Running / queued / waiting-pick / failed job state. */
  jobId?: string
  jobStatus?: 'queued' | 'running' | 'waiting-pick' | 'done' | 'failed'
  submittedInputKey?: string
  jobProgress?: number
  jobMessage?: string
  /** Generation rounds (`R1`, `R2`, ...) with multi-candidate sets. */
  rounds?: CanvasRound[]
  activeRoundIndex?: number
  /** Compact corner badges (e.g. `1024×1024`, `v1`, `4.6k 面`). */
  badge?: string
  /** True when this node is the current detail page's center asset. */
  isCenter?: boolean
  /** Local edit markup / mask PNG data URLs attached by LocalEditModal. */
  localEdit?: {
    mode: 'markup' | 'mask'
    dataUrl: string
    compositeOutsideMask?: boolean
    denoise?: number
  }
}

export interface CanvasEdge {
  id: string
  from: string
  to: string
  /** Relation type (`source`, `reference`, `uses`, `belongs`). */
  relType: 'source' | 'reference' | 'uses' | 'belongs'
  /** Only active for Diffusion models (`IP-Adapter` / `ControlNet` weight 0..1). */
  weight?: number
  /** Optional Diffusion adapter kind (`ip-adapter` | `controlnet`). */
  adapter?: 'ip-adapter' | 'controlnet'
}

export function currentRound(node: CanvasNode) {
  return node.rounds?.[node.activeRoundIndex ?? node.rounds.length - 1]
}

export function currentCandidate(node: CanvasNode) {
  const round = currentRound(node)
  return round?.candidates.find(c => c.id === (round.activeCandidateId ?? round.pickedCandidateId)) ?? round?.candidates[0]
}

/** What a form is asked with (`GET /creators/{id}/schema`): the model, and what goes into the run. */
export interface FormQuery { model: string; inputKinds: MediaKind[]; inputCount: number }

/**
 * The question behind a node's form: its model and what is wired into it. The inspector shows the answer and a
 * request is cut down to it (ADR-112), so both ask through here and through `creatorSchemaQuery`.
 */
export function formQueryFor(node: CanvasNode, nodes: CanvasNode[], edges: CanvasEdge[]): FormQuery {
  const sources = edges.filter(e => e.to === node.id)
    .map(e => nodes.find(n => n.id === e.from))
    .filter((n): n is CanvasNode => Boolean(n))
  return {
    model: String(node.params?.model ?? (node.kind === 'model' ? 'v3.1-20260211' : 'gpt-image-2.6-sunburst')),
    inputKinds: sources.map(s => s.kind === 'prompt' || s.kind === 'doc' ? 'text' : s.kind),
    inputCount: sources.filter(s => s.kind === 'image').length + (node.assetId && node.kind === 'image' && node.localEdit ? 1 : 0)
  }
}

/** One cache entry per creator, model and inputs, shared by the inspector and by a run that is about to be sent. */
export function creatorSchemaQuery(lib: string, creatorId: string, query: FormQuery) {
  return { queryKey: qk.creatorSchema(lib, creatorId, query), queryFn: () => api.creators.schema(lib, creatorId, query) }
}

/** Keys the canvas puts on a node itself, outside any model's form: which form it is, and a four-view preset's grid. */
const CANVAS_PARAM_KEYS = new Set(['model', 'grid'])

/**
 * A node's parameters as one model's form stands for them (ADR-112): what the form declares, plus the canvas's own
 * keys. A node keeps what was set in another model's form, so switching back brings it back; none of that belongs in
 * a request or in what the inspector works out for the current model. `form` is the server's answer: without one,
 * or when it declares no fields, nothing can be told apart and everything stays.
 */
export function formParams(params: Record<string, unknown> | undefined, form: DynamicParamSchema | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => CANVAS_PARAM_KEYS.has(key) || formDeclares(form, key)))
}

/** Whether `key` is one of the form's fields. Without a server form, or one that declares no fields, everything counts. */
export function formDeclares(form: DynamicParamSchema | null | undefined, key: string): boolean {
  const declared = (form?.schema as { properties?: unknown } | undefined)?.properties
  return !declared || typeof declared !== 'object' || Object.hasOwn(declared, key)
}

/** Capture the exact upstream selections used for a round, including the order of references. */
export function inputKey(nodeId: string, nodes: CanvasNode[], edges: CanvasEdge[]): string {
  return JSON.stringify(edges.filter(e => e.to === nodeId).map(e => {
    const source = nodes.find(n => n.id === e.from)
    const candidate = source && currentCandidate(source)
    return [e.from, candidate?.jobId, candidate?.id ?? source?.assetId, source?.kind === 'prompt' ? source.prompt : undefined, e.weight, e.adapter]
  }))
}

/** Assign each node to the first column after all its parents. Older drafts may contain a cycle. */
export function arrangeNodes(nodes: CanvasNode[], edges: CanvasEdge[]): CanvasNode[] {
  const remaining = new Set(nodes.map(n => n.id))
  const layers: CanvasNode[][] = []
  while (remaining.size) {
    const layer = nodes.filter(n => remaining.has(n.id) && !edges.some(e => e.to === n.id && remaining.has(e.from)))
    if (!layer.length) layer.push(nodes.find(n => remaining.has(n.id))!)
    layers.push(layer)
    for (const n of layer) remaining.delete(n.id)
  }
  const positions = new Map<string, { x: number; y: number }>()
  let x = 48
  for (const layer of layers) {
    let y = 56
    for (const n of layer) {
      positions.set(n.id, { x, y })
      y += n.h + 64
    }
    x += Math.max(...layer.map(n => n.w)) + 96
  }
  return nodes.map(n => ({ ...n, ...positions.get(n.id)! }))
}

export interface CanvasVersionBranch {
  id: string
  label: string
  finalized?: boolean
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export interface CanvasBoardState {
  title: string
  activeVersionId: string
  versions: CanvasVersionBranch[]
}

export function uid(prefix = 'n'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/**
 * Validate OpenAI `gpt-image-2.6` custom `WxH` size string on the client so invalid custom sizes block submission
 * immediately with exact official API rules (multiples of 16, ratio 1:3..3:1, max edge 3840, 655,360..8,294,400 px).
 */
export function validateCustomSize(raw: string, outputFormat?: string): string | null {
  const s = raw.trim()
  if (!s) return '请输入 宽x高（例如 1536x1024）'
  const m = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(s)
  if (!m) return '格式需为 宽x高，例如 1536x1024'
  const w = Number(m[1])
  const h = Number(m[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '宽高必须为正整数'
  if (w % 16 !== 0 || h % 16 !== 0) return '宽和高必须都是 16 的倍数'
  if (w > 3840 || h > 3840) return '单边最大不能超过 3840 像素'
  if (outputFormat === 'gif') return null
  const ratio = Math.max(w / h, h / w)
  if (ratio > 3) return '长宽比必须在 1:3 到 3:1 之间'
  const px = w * h
  if (px < 655_360 || px > 8_294_400) return '总像素数需在 655,360 至 8,294,400（4K）之间'
  return null
}

/** Pick default node dimensions by media kind. */
export function defaultNodeSize(kind: CanvasNodeKind): { w: number; h: number } {
  if (kind === 'prompt') return { w: 230, h: 146 }
  if (kind === 'audio') return { w: 230, h: 120 }
  if (kind === 'doc') return { w: 220, h: 150 }
  return { w: 236, h: 244 }
}

/** Infer media kind from Bowerbird format id. */
export function kindFromFormat(format: string | null | undefined): CanvasNodeKind {
  if (format === 'model') return 'model'
  if (format === 'video') return 'video'
  if (format === 'audio') return 'audio'
  if (format === 'doc') return 'doc'
  return 'image'
}

/** Build a clean Day-0 blank canvas with an empty image (or 3D) node ready for first-step creation. */
export function buildBlankBoard(preset: 'single' | 'concept-to-3d' | 'seamless-pbr' = 'single'): CanvasBoardState {
  if (preset === 'concept-to-3d') {
    const nPrompt: CanvasNode = {
      id: 'n-prompt',
      kind: 'prompt',
      title: '初始设定提示词',
      x: 70,
      y: 190,
      ...defaultNodeSize('prompt'),
      prompt: '风格化奇幻橡木包金宝箱，黄铜边框与蓝宝石锁扣，中性灰背景，游戏概念设定图'
    }
    const nConcept: CanvasNode = {
      id: 'n-concept',
      kind: 'image',
      title: '概念原画（空）',
      x: 370,
      y: 150,
      ...defaultNodeSize('image'),
      creatorId: 'bowerbird.gen-image:generate',
      params: { model: 'gpt-image-2.6-sunburst', quality: 'high', complexity: 'high', size: '1024x1024', n: 2, kind: 'concept' }
    }
    const nTurn: CanvasNode = {
      id: 'n-turnaround',
      kind: 'image',
      title: '2×2 四视图（空）',
      x: 680,
      y: 150,
      ...defaultNodeSize('image'),
      creatorId: 'bowerbird.gen-image:generate',
      prompt: '基于 @图1 生成正/侧/背/顶 2×2 正交四视图设定，纯白底，比例严格一致',
      params: { model: 'gpt-image-2.6-sunburst', quality: 'high', complexity: 'high', size: '1536x1024', n: 1, kind: 'turnaround', grid: '2x2' }
    }
    const nModel: CanvasNode = {
      id: 'n-model',
      kind: 'model',
      title: 'PBR 低模（空）',
      x: 990,
      y: 150,
      ...defaultNodeSize('model'),
      creatorId: 'bowerbird.gen-model:generate',
      params: { model: 'v3.1-20260211', topology: 'quad', maxTriangles: 5000, retopo: true, pbrBake: true }
    }
    return {
      title: '新资产创作画布 · 原画到 3D',
      activeVersionId: 'v1',
      versions: [{
        id: 'v1',
        label: 'v1',
        nodes: [nPrompt, nConcept, nTurn, nModel],
        edges: [
          { id: 'e-1', from: nPrompt.id, to: nConcept.id, relType: 'source' },
          { id: 'e-2', from: nConcept.id, to: nTurn.id, relType: 'source' },
          { id: 'e-3', from: nTurn.id, to: nModel.id, relType: 'source' }
        ]
      }]
    }
  }

  if (preset === 'seamless-pbr') {
    const nTex: CanvasNode = {
      id: 'n-tex',
      kind: 'image',
      title: '无缝贴图（空）',
      x: 300,
      y: 160,
      ...defaultNodeSize('image'),
      creatorId: 'bowerbird.gen-image:generate',
      prompt: '俯视无缝可平铺的手绘橡木木板 Albedo 贴图，均匀散射光照，无方向阴影',
      params: { model: 'gpt-image-2.6-sunburst', quality: 'high', complexity: 'high', size: '1024x1024', n: 2, kind: 'texture' }
    }
    return {
      title: '新资产创作画布 · 无缝贴图',
      activeVersionId: 'v1',
      versions: [{ id: 'v1', label: 'v1', nodes: [nTex], edges: [] }]
    }
  }

  const nImg: CanvasNode = {
    id: 'n-start',
    kind: 'image',
    title: '空图片（从零生成）',
    x: 280,
    y: 160,
    ...defaultNodeSize('image'),
    creatorId: 'bowerbird.gen-image:generate',
    prompt: '',
    params: { model: 'gpt-image-2.6-sunburst', quality: 'high', complexity: 'high', size: '1024x1024', n: 2, background: 'auto', outputFormat: 'png' }
  }
  return {
    title: '新建创作画布',
    activeVersionId: 'v1',
    versions: [{ id: 'v1', label: 'v1', nodes: [nImg], edges: [] }]
  }
}

/**
 * Reconstruct an editable lineage canvas directly from an asset's `.bmeta` provenance + relation lineage graph
 * (ADR-108): upstream assets on the left, center asset in the middle, downstream assets on the right, plus an
 * editable provenance Prompt node whenever `.bmeta.provenance.prompt` exists!
 */
export function buildBoardFromLineage(lib: string, asset: AssetDetail, lin?: Lineage | null): CanvasBoardState {
  const edges: CanvasEdge[] = []
  const summaries = new Map((lin?.nodes ?? []).map(n => [n.id, n]))
  summaries.set(asset.id, asset)
  for (const r of [...asset.relations.outgoing, ...asset.relations.incoming]) {
    if (r.target) summaries.set(r.target.id, r.target)
  }
  const nodes: CanvasNode[] = [...summaries.values()].map(s => {
    const kind = kindFromFormat(s.format)
    return {
      id: `asset:${s.id}`, kind, title: s.name, x: 0, y: 0, ...defaultNodeSize(kind), assetId: s.id,
      imageUrl: api.assets.thumbnailUrl(lib, s.id), badge: s.badge ?? undefined,
      ...(s.id === asset.id ? { isCenter: true, params: { ...asset.provenance?.params } } : {})
    }
  })

  // A stored source relation points from the derived asset to the original. Generation flows the other way.
  const relations = lin?.edges.length ? lin.edges : [...asset.relations.outgoing, ...asset.relations.incoming]
  const seen = new Set<string>()
  for (const r of relations) {
    const key = `${r.to}/${r.from}/${r.type}`
    if (seen.has(key) || r.to === r.from || !summaries.has(r.from) || !summaries.has(r.to)) continue
    seen.add(key)
    const relType = r.type === 'uses' || r.type === 'reference' || r.type === 'belongs' ? r.type : 'source'
    edges.push({ id: `edge:${key}`, from: `asset:${r.to}`, to: `asset:${r.from}`, relType })
  }
  if (asset.provenance?.prompt) {
    const id = `prompt:${asset.id}`
    nodes.push({ id, kind: 'prompt', title: '出处提示词（可重跑）', x: 0, y: 0, ...defaultNodeSize('prompt'), prompt: asset.provenance.prompt })
    edges.push({ id: `e-prompt-${asset.id}`, from: id, to: `asset:${asset.id}`, relType: 'source' })
  }
  const verLabel = `v${Math.max(1, asset.versions.length)}`
  return {
    title: asset.name, activeVersionId: verLabel,
    versions: [{ id: verLabel, label: verLabel, nodes: arrangeNodes(nodes, edges), edges }]
  }
}
