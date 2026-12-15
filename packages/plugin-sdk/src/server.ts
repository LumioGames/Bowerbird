/**
 * Server-side plugin interfaces (plugin-system.md「服务端接口」).
 * A plugin's server entry default-exports a `ServerPlugin`; in `activate` it registers implementations
 * through `ctx.register`. Built-in and third-party plugins use exactly these types — there is no private channel.
 */
import type {
  AssetDetail, AssetSummary, CreateDelivery, DiagnosticReport, DynamicParamSchema, Guid, Hash, IoRouteRule,
  JobAction, Locale, LocalizedMessage, MediaKind, PipelineStage, RegisterFields, Stage, ViewGrid, Query, SearchResponse, Issue, Relation, Bmeta
} from '@bowerbird/schema'

export type JsonSchema = Record<string, unknown>
export type Awaitable<T> = T | Promise<T>

/* ───────────── context ───────────── */

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void
  info(msg: string, data?: Record<string, unknown>): void
  warn(msg: string, data?: Record<string, unknown>): void
  error(msg: string, data?: Record<string, unknown>): void
}

/** Read-only view of the library (assets, relations, provenance). Plugins never write the library directly. */
export interface LibraryReader {
  readonly id: string
  readonly name: string
  /** Absolute root folder (read-only use: reading files). */
  readonly root: string
  get(id: Guid): Promise<AssetDetail | null>
  getByPath(path: string): Promise<AssetDetail | null>
  search(query: Query): Promise<SearchResponse>
  /** Absolute path of an asset's file (bundle: its folder). */
  filePath(id: Guid): Promise<string | null>
  issues(assetId?: Guid): Promise<Issue[]>
}

/** Writes cache files for this plugin (`.bowerbird/cache/<stage>/…`); content-addressed, never overwritten. */
export interface CacheWriter {
  /** Store bytes under the asset's current cache key for `stage` and `name`; returns the stored path. */
  put(assetId: Guid, stage: PipelineStage, name: string, data: Uint8Array): Promise<string>
  get(assetId: Guid, stage: PipelineStage, name: string): Promise<Uint8Array | null>
}

export interface SettingsReader {
  /** Effective value: library-scoped settings from library.json, machine-scoped from the machine config. */
  get<T = unknown>(key: string): T | undefined
  all(): Record<string, unknown>
}

/** One plugin's contributions to a plugin-defined extension point (ADR-116); the kernel does not look inside `items`. */
export interface Contribution {
  plugin: string
  items: unknown[]
  /**
   * The contributing plugin's package folder (absolute): a relative file path in `items` is read from here, and
   * only from inside it. Read only — a plugin never writes into another plugin's folder.
   */
  readonly root: string
}

export interface ExecOptions { cwd?: string; timeoutMs?: number; input?: Uint8Array | string; signal?: AbortSignal }
export interface ExecResult { code: number; stdout: Uint8Array; stderr: string }

/** What changed on an asset (change notification extension point, ADR-024; phase one only defines it). */
export interface AssetChange {
  id: Guid
  fields: string[]
  by: string
  at: string
  before?: Partial<Bmeta>
  after?: Partial<Bmeta>
}

export interface PluginContext {
  readonly pluginId: string
  readonly pluginVersion: string
  readonly library: LibraryReader
  readonly cache: CacheWriter
  readonly settings: SettingsReader
  /**
   * What the enabled plugins contribute to an extension point this plugin defines (`<own id>:<point id>`, declared in
   * `extensionPoints`), own contributions included, sorted by plugin id. Throws for a point this plugin did not declare.
   */
  contributions(point: string): Contribution[]
  /**
   * Read-only library-scope settings of another plugin with its manifest defaults filled in: a copy frozen all the way
   * down (nested arrays and objects too). Throws unless
   * the plugin id is listed in this plugin's manifest `reads.settings`. Machine-scope settings are not readable.
   */
  settingsOf(pluginId: string): Readonly<Record<string, unknown>>
  readonly log: Logger
  /**
   * A local, rebuildable data directory for this plugin and library, inside the machine data dir
   * (`~/.bowerbird/libraries/<lib>/plugins/<pluginId>/`). Never synced, never inside the library.
   * Used e.g. by the keyword search plugin for its full-text index (ADR-028).
   */
  readonly dataDir: string
  /** Local temp dir for this plugin (`~/.bowerbird/tmp/<pluginId>/`): candidates that were not picked, etc. */
  readonly tmpDir: string
  readonly events: {
    /** Subscribe to change notifications. Phase one only defines the slot (ADR-024). */
    on(event: 'asset.changed', handler: (change: AssetChange) => void): () => void
  }
  /** Run an external command-line tool; a missing tool rejects with code ENOENT and is reported in plugin settings. */
  exec(tool: string, args: string[], opts?: ExecOptions): Promise<ExecResult>
  register: {
    format(impl: FormatHandler): void
    searchProvider(impl: SearchProvider): void
    enricher(impl: Enricher): void
    source(impl: Source): void
    creator(impl: Creator): void
    validator(impl: Validator): void
    template(impl: Template): void
    action(impl: Action): void
    versionStore(impl: VersionStore): void
    auth(impl: AuthProvider): void
    route(impl: Route): void
  }
}

export interface ServerPlugin {
  activate(ctx: PluginContext): Awaitable<void>
  deactivate?(ctx?: PluginContext): Awaitable<void>
  /** Stepwise environment and connectivity diagnostics (ADR-105). Never installs tools silently. */
  diagnose?(ctx?: PluginContext): Awaitable<DiagnosticReport>
}

/** Identity helper with types. */
export function defineServerPlugin(plugin: ServerPlugin): ServerPlugin { return plugin }

/* ───────────── registration (the only way into the library) ───────────── */

export type FileInput =
  | { kind: 'bytes'; data: Uint8Array; name: string }
  | { kind: 'path'; /** absolute path of a local file to copy in (e.g. a temp candidate) */ path: string; name?: string }
  | { kind: 'library'; /** library-relative path of a file already in the library */ path: string }
  | { kind: 'bundleDir'; /** absolute local temp directory copied atomically as a bundle asset (ADR-106) */ dir: string; name: string }

/** Same fields as `POST /assets` (ADR-016). */
export interface RegisterRequest extends Omit<RegisterFields, 'path' | 'name'> {
  file: FileInput
  /** Target file name (defaults to the input's name). */
  name?: string
}

/* ───────────── formats ───────────── */

export interface FileRef {
  /** Absolute path on disk (bundle: the folder). */
  absPath: string
  /** Library-relative path. */
  path: string
  name: string
  ext: string
  size: number
  bundle: boolean
  /** First bytes of the file (≤ 64 KiB) for magic-number checks; empty for bundles. */
  head: Uint8Array
}

export interface MatchResult {
  /** Format id from the manifest. */
  format: string
  /** Confidence 0..1 (ties broken by manifest priority). */
  confidence?: number
}

export interface AssetFile extends FileRef {
  id: Guid
  hash: Hash
  stage: Stage
  /** Tech info from probe (available to later stages). */
  tech: Record<string, number | string | boolean>
  views: ViewGrid | null
  /** Read the whole file. */
  read(): Promise<Uint8Array>
  /**
   * Read a dependency by its slot name (texture / .bin name written in the file):
   * resolved through the `slot` relations in the .bmeta (ADR-018). Null if unresolved.
   */
  readSlot(slot: string): Promise<Uint8Array | null>
  /** Assets this asset depends on, with their slots. */
  relations: Relation[]
  /** The design object this asset belongs to, with its target size if any. */
  designObject?: { id: Guid; targetSize?: { w: number; h: number; d: number } } | null
}

export interface ProbeRelation {
  /** Relation type (e.g. `'source'` to track upstream changes via `stale-upstream`, or `'reference'`). */
  type: string
  /** Resolved library-relative POSIX path (e.g. `models/boy.glb`). */
  path: string
  /** Optional role label (e.g. member name in a scene). */
  role?: string
}

export interface ProbeResult {
  tech: Record<string, number | string | boolean>
  /** Grid badge, e.g.「2,480 面」「0:03」「1024×1024」. */
  badge?: string
  /** Structured data, index only (e.g. image dominant colours). */
  analysis?: Record<string, unknown>
  /** Slot names written in the file (texture names, .bin names, embedded image names). */
  references?: string[]
  /**
   * The subset of `references` that name data packed inside the file (e.g. images in a GLB). They are paired by
   * name like the others, but an unpaired one is not「引用的文件未找到」: the file carries its own copy.
   */
  embedded?: string[]
  /**
   * Library-path relations extracted from the file (e.g. a composite scene pointing to its member models).
   * Matched by exact library path anywhere in the library; tracks upstream versions when `type` does (e.g. `'source'`).
   */
  relations?: ProbeRelation[]
  /** Searchable text (document body…). */
  text?: string
  auxiliary?: boolean
  /** Thumbnail aspect (w/h) known at probe time. */
  aspect?: number
}

export interface Derivative { name: string; data: Uint8Array; mime: string }

/** Server-generated thumbnail set; keys are thumbnail variants. Images are WebP; `peaks` is JSON. */
export interface ThumbnailSet {
  thumb?: Uint8Array
  preview?: Uint8Array
  poster?: Uint8Array
  scrub?: Uint8Array
  peaks?: Uint8Array
  turnaround?: Uint8Array
  /** Aspect (w/h) of `thumb`. */
  aspect?: number
}

export interface SummaryText {
  /** Original summary, also used by clients without a language preference. */
  text: string
  /** Completed translations. The source must be identical to text. */
  textI18n?: LocalizedMessage
}

export interface FormatHandler {
  /** Format id from the manifest `contributes.formats`. */
  id: string
  /** Read the file head and decide whether to claim it; null = not mine. */
  match(file: FileRef): Promise<MatchResult | null>
  probe?(asset: AssetFile): Promise<ProbeResult>
  derive?(asset: AssetFile): Promise<Derivative[]>
  /** Server thumbnails; browser-rendered formats do not implement this. */
  thumbnail?(asset: AssetFile): Promise<ThumbnailSet>
  summarize?(asset: AssetFile): Promise<SummaryText>
  /**
   * What else a browser-rendered thumbnail or summary picture of this asset depends on, besides the file and its
   * slots (ADR-075 §11): library files (by path; the kernel takes their fingerprints) and plain values (e.g. a
   * setting). They become one more line of the cache key; the kernel remembers the paths and, when one of those
   * files changes or this plugin's library settings change, works out the key again and re-queues the render.
   */
  renderInputs?(asset: AssetFile): Promise<RenderInput[]>
}

export type RenderInput = { path: string } | { value: string }

/* ───────────── search ───────────── */

export interface SearchDoc {
  id: Guid
  name: string
  /** Name without extension. */
  stem: string
  path: string
  folder: string
  tags: string[]
  autoTags: string[]
  description: string
  autoDescription: string
  prompts: string[]
  text: string
  format: string
}

export interface IdSet { has(id: Guid): boolean; readonly size: number; [Symbol.iterator](): Iterator<Guid> }

export interface ScoredHit {
  id: Guid
  score: number
  /** Where the hit was found outside the name, with highlight ranges (for「命中片段」). */
  snippet?: { field: 'prompt' | 'description' | 'text' | 'tags' | 'path' | 'name'; text: string; ranges: Array<[number, number]> }
}

export interface SearchProvider {
  id: string
  index(docs: SearchDoc[]): Promise<void>
  remove(ids: Guid[]): Promise<void>
  /** `candidates`: ids that passed the structured filter; absent = whole library. */
  query(q: string, opts: { candidates?: IdSet; limit: number }): Promise<ScoredHit[]>
  /** Drop everything (index rebuild). */
  clear?(): Promise<void>
}

/* ───────────── enrichers, validators, templates ───────────── */

export interface AssetInfo extends AssetSummary {}
export interface NamedVector { name: string; model: string; values: Float32Array | number[] }

export interface Enricher {
  id: string
  appliesTo(asset: AssetInfo): boolean
  enrich(asset: AssetFile): Promise<{ tags?: string[]; description?: string; vectors?: NamedVector[] }>
}

export interface CheckResult {
  rule: string
  verdict: 'pass' | 'warn' | 'fail'
  message: string
  values?: Record<string, unknown>
}

/** Results are display-only; they never change the review status (ADR-020). */
export interface Validator {
  id: string
  appliesTo(asset: AssetInfo): boolean
  check(asset: AssetFile): Promise<CheckResult[]>
}

export interface Template {
  id: string
  displayName: string
  appliesTo(asset: AssetInfo): boolean
  fields: JsonSchema
  slots: Array<{ name: string; relationType: string; formats?: string[]; stage?: Stage; required: boolean }>
}

/* ───────────── actions, sources, creators ───────────── */

export type { LocalizedMessage }

/** Completed sentences for job progress, action results and failures. Pass machine JSON as a plain string. */
export function jobMessage(source: string, translations: LocalizedMessage['translations']): LocalizedMessage {
  return { source, translations }
}

/** The host reads errorI18n structurally, including errors thrown by a separately bundled plugin. */
export class LocalizedError extends Error {
  readonly retryable?: boolean
  constructor(readonly errorI18n: LocalizedMessage, options?: ErrorOptions & { retryable?: boolean }) {
    super(errorI18n.source, options)
    this.name = 'LocalizedError'
    this.retryable = options?.retryable
  }
}

export interface ActionContext { locale?: Locale; target?: AssetInfo; actor: string; log: Logger; signal: AbortSignal }
export interface ActionResult {
  /** New assets, registered by the kernel one by one. */
  assets?: RegisterRequest[]
  /**
   * New content for selected assets or the declared target, committed by the kernel one by one as「替换内容」: under the library's
   * write lock, by the action's actor, with a version record (`note`, default the action's title), the
   * `asset.updated` event (`fields` holds `content`) and the pipeline run again — the GUID and the `.bmeta` stay. A
   * string is written as UTF-8. An id outside that scope is refused for that entry, and so is an entry whose
   * `ifHash` no longer matches the file; the others still commit. What happened to each entry is in the job's
   * message. Actions never write into the library folder themselves.
   */
  replace?: ActionReplacement[]
  message?: string | LocalizedMessage
}
export interface ActionReplacement {
  id: Guid
  data: Uint8Array | string
  note?: string | LocalizedMessage
  /**
   * The content hash (`sha256:<hex>`, as the index writes it) of the file as the action read it. Inside the write
   * lock, before writing, the kernel hashes the file on disk again; when it differs (the file changed after the action
   * read it), that entry is not written and the job says so. Absent: no check (the last writer wins).
   */
  ifHash?: string
}
export interface Action {
  id: string
  title: string
  /** Pick one target before the parameter form. The picker title uses manifest translations. */
  target?: { formats: string[]; title?: string }
  appliesTo(selection: AssetInfo[]): boolean
  params?: JsonSchema
  run(selection: AssetInfo[], params: unknown, ctx: ActionContext): Promise<ActionResult>
}

export type IngestFn = (request: RegisterRequest) => Promise<AssetInfo>
export interface Source {
  id: string
  start(ingest: IngestFn): Promise<void>
  stop(): Promise<void>
}

export interface CreatorInputSpec {
  /** Written as the `role` of the output's source relation to this input (ADR-070). */
  role: string
  /** Localizable form label. Defaults to the role. */
  displayName?: string
  formats?: string[]
  /** The input must be a turnaround sheet: an asset whose .bmeta has a view grid (`views`, ADR-019). */
  views?: boolean
  required: boolean
}

export interface DynamicParamQuery {
  modelId?: string
  inputKinds: MediaKind[]
  inputCount: number
  routeId?: string
}

export interface CandidateFile {
  cid: string
  label: string
  /** Absolute path inside this plugin's `tmpDir` (validated by the kernel). */
  tempPath: string
  mime: string
  kind: MediaKind
  /** Ask the enabled format handler to measure this temporary file during staging. */
  inspect?: boolean
  /** Measured stats (actual width/height, alpha distribution, seam ratio, tris, seed, etc.). */
  meta?: Record<string, unknown>
  /** Optional default registration fields merged when the candidate is picked. */
  registerDefaults?: Omit<RegisterRequest, 'file'>
}

export interface Creator {
  id: string
  displayName: string
  params: JsonSchema
  inputs: CreatorInputSpec[]
  /** Opt in to ordered sourceInputs that can include temporary candidates. */
  acceptsCandidates?: boolean
  /** Open this plugin page (ui.pages id) instead of the generated form. */
  page?: string
  /** Declared I/O routing rules for canvas derivation and context menus (ADR-105). */
  ioRoutes?: IoRouteRule[]
  /** Dynamic parameter schema tailored to model & input composition (ADR-105). */
  getParams?(query: DynamicParamQuery): Awaitable<DynamicParamSchema>
  /** Expected file extension including the dot, when known before generation. */
  outputExtension?(params: unknown): string | undefined
  run(request: CreateRequest, job: JobContext): Promise<void>
}

export interface CreateRequest {
  /** Language of the caller, when supplied by the host. */
  locale?: Locale
  params: unknown
  inputs: Array<{ role: string; asset: AssetInfo }>
  /** Supplied for mixed runs in request order. Candidate paths are resolved by the kernel, never by clients. */
  sourceInputs?: Array<{ role: string; asset: AssetInfo } | {
    role: string
    candidate: { path: string; name: string; mime: string; kind: MediaKind; views?: ViewGrid; meta?: Record<string, unknown> }
  }>
  /** Folder chosen in the form (default: current folder). */
  folder?: string
  /** Delivery mode: stage candidates (`pick`) or register immediately (`auto`) (ADR-106). */
  delivery?: CreateDelivery
  /** Existing asset id to update in place (keeping GUID) instead of creating a new file (ADR-106). */
  replaceAssetId?: Guid
  /** Dry-run: validate and report redacted preview in job.progress without calling external APIs. */
  dryRun?: boolean
  actor: string
}

export interface JobContext {
  readonly id: string
  /** 0..1 plus a sentence; `action` asks the user for a follow-up in a plugin page (e.g. pick candidates). */
  progress(value: number, message?: string | LocalizedMessage, action?: JobAction): void
  readonly signal: AbortSignal
  /** Delivery mode requested for this run (`pick` | `auto`). */
  readonly delivery?: CreateDelivery
  /** Target asset to replace on finalization, if any. */
  readonly replaceAssetId?: Guid
  /** Persisted checkpoint from an earlier interrupted run (ADR-107). */
  readonly checkpoint?: Record<string, unknown> | null
  /** Persist remote task state for crash/restart resumption without double-charging (ADR-107). */
  saveCheckpoint?(state: Record<string, unknown>): Promise<void>
  /** Stage candidates inside `ctx.tmpDir` and move the job into persistent `waiting-pick` (ADR-106). */
  stageCandidates?(items: CandidateFile[]): Promise<void>
  /**
   * Register one output through the kernel. Every output of one run gets the run's provenance in its own .bmeta,
   * with the same `batch` id (ADR-070): give `provenance` on an output to say more (tool, prompt, params), otherwise
   * the kernel writes `method = <pluginId>/<creatorId>` with the run's params. The run's inputs become source
   * relations of each output, with their roles, unless the output names its own relations.
   */
  register(output: RegisterRequest): Promise<AssetInfo>
  /** Replace an existing asset's content (keeping GUID, adding version & updating provenance/relations, ADR-106). */
  replaceAsset?(assetId: Guid, output: RegisterRequest): Promise<AssetInfo>
}

/* ───────────── access control (slot only, ADR-023) ───────────── */

export interface IncomingRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  remoteAddress: string
  isLocal: boolean
}
export interface AuthDecision { allow: boolean; actor?: string; status?: number; message?: string }
export interface AuthProvider {
  id: string
  check(request: IncomingRequest): Promise<AuthDecision>
}

/* ───────────── plugin routes ───────────── */

export interface RouteRequest {
  method: string
  /** Path after `/plugins/{id}/`. */
  path: string
  params: Record<string, string>
  query: Record<string, string | string[]>
  headers: Record<string, string | string[] | undefined>
  body: unknown
  actor: string
  isLocal: boolean
  library: LibraryReader | null
}
export interface RouteResponse {
  status?: number
  headers?: Record<string, string>
  /** Object → JSON; Uint8Array/string → raw. */
  body?: unknown
}
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Relative to `/plugins/{id}/`; `:name` params allowed. */
  path: string
  handler(request: RouteRequest): Promise<RouteResponse>
}

/* ───────────── version store (versioning.md) ───────────── */

export interface LibraryInfoLite { id: string; name: string; root: string }
export interface VersionStoreStatus {
  /** True only if an overwrite is blocked until the previous bytes have been saved. */
  protectsOverwrite?: boolean
  ready: boolean; dirty: boolean; remoteReachable?: boolean; message?: string
}
export interface ChangeSet { paths: string[] }
export interface CommitMeta { actor: string; message: string; at: string }
export type VersionPointId = string
export interface VersionPoint { id: VersionPointId; at: string; actor: string; message: string; hash?: Hash }
export interface SyncResult { pushed: number; pulled: number; conflicts: string[] }
export interface VersionStore {
  /**
   * Called under the library write lock immediately before replacing a file. Persist its actual disk bytes
   * and history before resolving. The indexed hash may be stale. Reject to prevent the overwrite.
   */
  beforeOverwrite?(file: { path: string; assetId: Guid; hash: Hash }): Promise<void>
  /** Called after permanent deletion from trash. A failure is logged and cannot undo the deletion. */
  forget?(assetIds: Guid[]): Promise<void>
  id: string
  /**
   * Called every time the store becomes the library's version store or its plugin's settings change: when the
   * library is opened, when the plugin is enabled, after a settings save (ADR-095). It may be called many times and
   * must only set up what is missing; a store that keeps nothing of its own does nothing here.
   * Background work can wait for indexReady (the first successful full scan). Never block init on it.
   */
  init(library: LibraryInfoLite, indexReady?: Promise<void>): Promise<void>
  status(): Promise<VersionStoreStatus>
  /**
   * On partial failure throw an Error with failedPaths: string[] to retry just those paths.
   * Save a batch of changes as one version point. `null`: no version point was recorded: a store that only reads
   * a history kept by someone else (ADR-095), or nothing in the batch differed from what is already saved.
   */
  commit(changes: ChangeSet, meta: CommitMeta): Promise<VersionPoint | null>
  /** Version points of one path, newest first; `hash` is the content fingerprint the point holds for that path. */
  history(path: string, opts?: { limit?: number }): Promise<VersionPoint[]>
  read(path: string, point: VersionPointId): Promise<ReadableStream>
  /** Whether the content with this fingerprint can be read for this path right now. */
  has(path: string, hash: string): Promise<boolean>
  sync?(): Promise<SyncResult>
}
