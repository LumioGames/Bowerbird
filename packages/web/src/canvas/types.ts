/**
 * Data structures, lineage-to-canvas mapping, Day-0 templates, and OpenAI gpt-image-2.6 custom size validator
 * for the Unified Lineage Creation Canvas (ADR-108).
 */
import { MEDIA_KINDS, toAssetSummary, type AssetDetail, type AssetSummary, type CreatorInfo, type CreatorInput, type DynamicParamSchema, type JobInfo, type Lineage, type LocalizedMessage, type MediaKind } from '@bowerbird/schema'
import { api } from '../lib/api'
import { t } from '../lib/i18n'
import { storedMessage } from '../lib/stored-message'
import { qk } from '../lib/keys'

export type CanvasNodeKind = 'prompt' | 'image' | 'model' | 'video' | 'audio' | 'doc' | 'unknown'

export interface CanvasCandidate {
  id: string
  jobId: string
  name: string
  fileName?: string
  kind?: MediaKind
  mime: string
  url: string
  meta?: Record<string, unknown>
  pickedAssetId?: string
  pickedVersion?: number
  size?: number
  picked?: boolean
  pins?: Array<{ x: number; y: number; text: string }>
}

export interface CanvasRound {
  id: string
  label: string
  jobId?: string
  /** The creator can change between rounds. Translate each set of candidates with its own plugin. */
  pluginId?: string
  model?: string
  prompt?: string
  createdAt: string
  candidates: CanvasCandidate[]
  activeCandidateId?: string
  pickedCandidateId?: string
  inputKey?: string
}

export function jobFields(job: JobInfo) {
  return job.error != null
    ? { jobMessage: job.error, jobMessageI18n: job.errorI18n }
    : { jobMessage: job.message ?? undefined, jobMessageI18n: job.messageI18n }
}

export function nodeJobMessage(node: CanvasNode, pluginId?: string) {
  return storedMessage({ message: node.jobMessage, messageI18n: node.jobMessageI18n }, 'message', node.jobPluginId ?? pluginId)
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
  finalizedHere?: boolean
  discarded?: boolean
  /** Keep the library's format and filename separate from the editable node title and coarse canvas kind. */
  format?: string
  assetName?: string
  hasViews?: boolean
  /** Static image/thumbnail URL for formal asset nodes or picked candidate previews. */
  imageUrl?: string
  /** Prompt text (used both on Prompt nodes and directly on blank/generated asset nodes). */
  prompt?: string
  /** An explicit creator selection takes precedence over the default route for this node. */
  creatorId?: string
  /** Active generation parameters for this node (model, quality, complexity, size, etc.). */
  params?: Record<string, unknown>
  /** Running / queued / waiting-pick / failed job state. */
  jobId?: string
  jobStatus?: 'queued' | 'running' | 'waiting-pick' | 'done' | 'failed'
  submittedInputKey?: string
  jobProgress?: number
  jobMessage?: string
  jobMessageI18n?: LocalizedMessage
  jobPluginId?: string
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
  /** Built-in or plugin-defined relation type. */
  relType: string
  /** Input role recorded on a library relation. */
  role?: string
  /** Only active for Diffusion models (`IP-Adapter` / `ControlNet` weight 0..1). */
  weight?: number
  /** Optional Diffusion adapter kind (`ip-adapter` | `controlnet`). */
  adapter?: 'ip-adapter' | 'controlnet'
}

export function currentRound(node: CanvasNode) {
  const last = (node.rounds?.length ?? 0) - 1
  return node.rounds?.[Math.min(node.activeRoundIndex ?? last, last)]
}

export function canReplace(node: CanvasNode, output?: string) {
  return Boolean(node.assetId && (node.finalizedHere || node.isCenter) &&
    (node.format ?? node.kind) === (output ?? node.kind) && node.kind !== 'unknown')
}

export function copyNode(src: CanvasNode, kind = src.kind): CanvasNode {
  return { ...blankNode(kind, src.x + src.w + 70, src.y), title: t('canvas.copyName', { name: src.title }),
    creatorId: src.creatorId, prompt: src.prompt, params: src.params }
}

export function pickedHere(node: CanvasNode, c?: CanvasCandidate) {
  return Boolean(node.assetId && c?.picked && c.pickedAssetId === node.assetId)
}

export function versionLabel(node: CanvasNode, c: CanvasCandidate) {
  return node.assetId && c.pickedAssetId === node.assetId && c.pickedVersion ? t(c.picked ? 'canvas.currentVersion' : 'canvas.oldVersion', { n: c.pickedVersion }) : undefined
}

export function currentCandidate(node: CanvasNode) {
  const round = currentRound(node)
  return round?.candidates.find(c => c.id === (round.activeCandidateId ?? round.pickedCandidateId))
}

interface ConnectedInput {
  edge: CanvasEdge
  source: CanvasNode
  kind?: MediaKind
  input?: CreatorInput
}

export function nodeCreator(node: Pick<CanvasNode, 'kind' | 'creatorId'>, creators: CreatorInfo[]) {
  if (node.kind === 'unknown') return undefined
  if (node.creatorId) return creators.find(c => c.id === node.creatorId)
  return creators.find(c => c.ioRoutes?.some(route => route.produces === node.kind))
}

/** Lineage includes files the generator cannot consume. Match the actual asset format, never a tile's fallback icon. */
export function connectedInputs(node: CanvasNode | null, nodes: CanvasNode[], edges: CanvasEdge[], creators: CreatorInfo[]) {
  const creator = node && nodeCreator(node, creators)
  const creatorId = creator?.id ?? node?.creatorId ?? ''
  const inputs: ConnectedInput[] = []
  if (!node || !creator) return { creatorId, creator, inputs }
  const derive = node.assetId && !canReplace(node, creator.ioRoutes?.[0]?.produces)
  const links: CanvasEdge[] = derive ? [{ id: 'self', from: node.id, to: node.id, relType: 'source' }, ...edges] : edges
  for (const edge of links) {
    if (edge.to !== node.id) continue
    const source = nodes.find(n => n.id === edge.from)
    if (!source) continue
    // A prompt is merged into the prompt parameter, never submitted as a file.
    if (source.kind === 'prompt') {
      inputs.push({ edge, source, kind: 'text' })
      continue
    }
    const candidate = currentCandidate(source)
    const isAsset = source.assetId
    const format = isAsset ? source.format : candidate?.kind ?? source.kind
    if (!format) continue
    const views = isAsset ? source.hasViews : Boolean(source.params?.grid)
    const matches = creator.inputs.filter(i => (!i.formats?.length || i.formats.includes(format)) && (!i.views || views))
    const route = creator.ioRoutes?.some(r => r.accepts.some(i => i.kind === format && (!i.views || views)))
    if (!matches.length && !route) continue
    const input = matches.find(i => i.role === edge.role) ?? matches.find(i => i.role === 'reference') ?? matches[0]
    const kind = format === 'doc' ? 'text' : MEDIA_KINDS.find(k => k === format)
    inputs.push({ edge, source, input, kind })
  }
  return { creatorId, creator, inputs }
}

/** What a form is asked with (`GET /creators/{id}/schema`): the model, and what goes into the run. */
export interface FormQuery { model: string; inputKinds: MediaKind[]; inputCount: number }

/**
 * The question behind a node's form: its model and what is wired into it. The inspector shows the answer and a
 * request is cut down to it (ADR-112), so both ask through here and through `creatorSchemaQuery`.
 */
export function formQueryFor(node: CanvasNode, inputs: ConnectedInput[]): FormQuery {
  return {
    model: String(node.params?.model ?? ''),
    inputKinds: inputs.flatMap(i => i.kind ? [i.kind] : []),
    inputCount: inputs.filter(i => i.kind === 'image').length + (node.assetId && node.kind === 'image' && node.localEdit ? 1 : 0)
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
  const fields = form?.schema.properties as Record<string, { 'x-showWhen'?: Record<string, unknown> }> | undefined
  return Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => {
    if (CANVAS_PARAM_KEYS.has(key)) return true
    if (!formDeclares(form, key)) return false
    const when = fields?.[key]?.['x-showWhen']
    return !when || Object.entries(when).every(([field, value]) =>
      Array.isArray(value) ? value.includes(params?.[field]) : value === params?.[field])
  }))
}

/** Whether `key` is one of the form's fields. Without a server form, or one that declares no fields, everything counts. */
export function formDeclares(form: DynamicParamSchema | null | undefined, key: string): boolean {
  const declared = (form?.schema as { properties?: unknown } | undefined)?.properties
  return !declared || typeof declared !== 'object' || Object.hasOwn(declared, key)
}

/** Capture the exact upstream selections used for a round, including the order of references. */
export function inputKey(inputs: ConnectedInput[]): string {
  return JSON.stringify(inputs.map(({ edge, source }) => {
    const candidate = source.assetId
      ? source.rounds?.flatMap(round => round.candidates).find(c => c.picked && c.pickedAssetId === source.assetId)
      : currentCandidate(source)
    return [edge.from, candidate?.jobId, candidate?.id ?? source.assetId, source.kind === 'prompt' ? source.prompt : undefined, edge.weight, edge.adapter]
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

export interface CanvasBoardState {
  title: string
  nodes: CanvasNode[]
  edges: CanvasEdge[]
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
  if (!s) return t('canvas.sizeRequired')
  const m = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(s)
  if (!m) return t('canvas.sizeFormat')
  const w = Number(m[1])
  const h = Number(m[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return t('canvas.sizePositive')
  if (w % 16 !== 0 || h % 16 !== 0) return t('canvas.sizeMultiple')
  if (w > 3840 || h > 3840) return t('canvas.sizeLimit')
  if (outputFormat === 'gif') return null
  const ratio = Math.max(w / h, h / w)
  if (ratio > 3) return t('canvas.sizeRatio')
  const px = w * h
  if (px < 655_360 || px > 8_294_400) return t('canvas.sizePixels')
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
  return format === 'image' ? 'image' : 'unknown'
}

export function assetMedia(lib: string, asset: AssetSummary) {
  const missing = !asset.thumbnail && (asset.thumbState === 'none' || asset.thumbState === 'failed')
  return {
    assetId: asset.id, discarded: Boolean(asset.discarded), assetName: asset.name, format: asset.format, hasViews: asset.hasViews, badge: asset.badge ?? undefined,
    imageUrl: missing ? undefined : api.assets.thumbnailUrl(lib, asset.id)
  }
}

export function blankNode(kind: CanvasNodeKind, x: number, y: number): CanvasNode {
  const titleMap: Record<CanvasNodeKind, string> = {
    unknown: t('canvas.unsupportedKind'),
    prompt: t('rel.prompt'),
    image: t('canvas.blankImage'),
    model: t('canvas.blankModel'),
    video: t('canvas.blankVideo'),
    audio: t('canvas.blankAudio'),
    doc: t('canvas.designDoc')
  }
  return { id: uid(kind), kind, x, y, ...defaultNodeSize(kind), title: titleMap[kind], prompt: '', params: {} }
}

/** Build a clean Day-0 blank canvas with an empty image (or 3D) node ready for first-step creation. */
export function buildBlankBoard(preset: 'single' | 'concept-to-3d' | 'seamless-pbr' = 'single'): CanvasBoardState {
  if (preset === 'concept-to-3d') {
    const nPrompt: CanvasNode = {
      id: 'n-prompt',
      kind: 'prompt',
      title: t('canvas.conceptPromptTitle'),
      x: 70,
      y: 190,
      ...defaultNodeSize('prompt'),
      prompt: t('canvas.conceptPrompt')
    }
    const nConcept: CanvasNode = {
      id: 'n-concept',
      kind: 'image',
      title: t('canvas.emptyConcept'),
      x: 370,
      y: 150,
      ...defaultNodeSize('image'),
      params: { kind: 'concept' }
    }
    const nTurn: CanvasNode = {
      id: 'n-turnaround',
      kind: 'image',
      title: t('canvas.emptyViews'),
      x: 680,
      y: 150,
      ...defaultNodeSize('image'),
      prompt: t('canvas.viewsPrompt'),
      params: { kind: 'turnaround', grid: '2x2' }
    }
    const nModel: CanvasNode = {
      id: 'n-model',
      kind: 'model',
      title: t('canvas.emptyPbr'),
      x: 990,
      y: 150,
      ...defaultNodeSize('model'),
      params: {}
    }
    return {
      title: t('canvas.conceptBoard'),
      nodes: [nPrompt, nConcept, nTurn, nModel],
      edges: [
        { id: 'e-1', from: nPrompt.id, to: nConcept.id, relType: 'source' },
        { id: 'e-2', from: nConcept.id, to: nTurn.id, relType: 'source' },
        { id: 'e-3', from: nTurn.id, to: nModel.id, relType: 'source' }
      ]
    }
  }

  if (preset === 'seamless-pbr') {
    const nTex: CanvasNode = {
      id: 'n-tex',
      kind: 'image',
      title: t('canvas.emptyTexture'),
      x: 300,
      y: 160,
      ...defaultNodeSize('image'),
      prompt: t('canvas.texturePrompt'),
      params: { kind: 'texture' }
    }
    return {
      title: t('canvas.textureBoard'),
      nodes: [nTex], edges: []
    }
  }

  const nImg = { ...blankNode('image', 280, 160), id: 'n-start' }
  return {
    title: t('canvas.newBoard'),
    nodes: [nImg], edges: []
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
  summaries.set(asset.id, toAssetSummary(asset))
  for (const r of [...asset.relations.outgoing, ...asset.relations.incoming]) {
    if (r.target) summaries.set(r.target.id, r.target)
  }
  for (const [id, summary] of summaries) if (id !== asset.id && summary.discarded) summaries.delete(id)
  const nodes: CanvasNode[] = [...summaries.values()].map(s => {
    const kind = kindFromFormat(s.format)
    return {
      id: `asset:${s.id}`, kind, title: s.name, x: 0, y: 0, ...defaultNodeSize(kind), ...assetMedia(lib, s),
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
    edges.push({ id: `edge:${key}`, from: `asset:${r.to}`, to: `asset:${r.from}`, relType: r.type, role: r.role })
  }
  if (summaries.has(asset.id) && asset.provenance?.prompt) {
    const id = `prompt:${asset.id}`
    nodes.push({ id, kind: 'prompt', title: t('canvas.provenancePrompt'), x: 0, y: 0, ...defaultNodeSize('prompt'), prompt: asset.provenance.prompt })
    edges.push({ id: `e-prompt-${asset.id}`, from: id, to: `asset:${asset.id}`, relType: 'source' })
  }
  return { title: asset.name, nodes: arrangeNodes(nodes, edges), edges }
}
