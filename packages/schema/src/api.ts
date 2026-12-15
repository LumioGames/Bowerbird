/**
 * HTTP API requests and responses (api-and-agent.md). Base path `/api/v1`.
 * Library-scoped endpoints live under `/libraries/{library}`; plugin management, machine config
 * and the library list are global. Every client (web shell, CLI, MCP) uses these definitions.
 */
import { z } from 'zod'
import { CreateDelivery, Guid, Hash, IsoTime, MediaKind, ReviewStatus, Stage, ViewGrid, PipelineStage, ThumbVariant } from './primitives.js'
import { Discarded, FolderDefaults, LibrarySettings, TagDef } from './disk.js'
import { Query, IssueType } from './query.js'
import { LocalizedMessage } from './messages.js'
import {
  ActionInfo, AssetDetail, AssetSummary, CandidateFileView, CanvasWorkspace, CreatorInfo, DiagnosticReport, DynamicParamSchema,
  EffectiveFolderDefaults, FolderNode, Issue, IssueLevel, JobInfo, LibraryInfo, LibraryRef, Lineage,
  MachineConfig, PluginInfo, ScanProgress, SmartView, StageStats, TagInfo, TrashItem, VersionView, Vocabulary
} from './views.js'

/* ───────────── errors ───────────── */

export const ERROR_CODES = {
  not_found: 404,
  not_local: 403,
  validation_failed: 400,
  conflict: 409,
  referenced: 409,
  cycle: 409,
  unsupported: 501,
  read_only: 403,
  /** Refused by the Host/Origin check or an access-control plugin. */
  forbidden: 403,
  /** Range request outside the file. */
  range_not_satisfiable: 416,
  /** Something this computer lacks (a browser, the built shell) for a request that needs it (ADR-077). */
  unavailable: 503,
  /** A format plugin's `render` threw or gave no picture (`bb render`, ADR-077); the message is the plugin's. */
  render_failed: 422,
  /** A format plugin's `build` threw, gave no file or a name that is not a bare file name (`bb build`, ADR-123); the message is the plugin's. */
  build_failed: 422,
  internal: 500
} as const
export type ErrorCode = keyof typeof ERROR_CODES
export const ApiError = z.object({
  error: z.object({
    code: z.enum(Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional()
  })
})
export type ApiError = z.infer<typeof ApiError>

/* ───────────── shared inputs ───────────── */

export const RelationInput = z.object({
  type: z.string().min(1),
  to: Guid,
  slot: z.string().optional(),
  note: z.string().optional(),
  /** What the counterpart was to the making of this asset (source / reference only), e.g. reference, mask. */
  role: z.string().optional()
})
export type RelationInput = z.infer<typeof RelationInput>

/** How an asset was made, as a client says it (ADR-070); the kernel adds `by`, `at` and, for plugin outputs, `plugin`. */
export const ProvenanceInput = z.object({
  method: z.string().min(1),
  tool: z.string().optional(),
  prompt: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** Outputs of one run share a batch id: the kernel gives every output of a plugin run the same one; `bb add` of several files makes one from what was said. */
  batch: z.string().optional(),
  note: z.string().optional()
})
export type ProvenanceInput = z.infer<typeof ProvenanceInput>

export const ON_CONFLICT = ['replace', 'keep-both', 'skip'] as const
export const OnConflict = z.enum(ON_CONFLICT)
export type OnConflict = z.infer<typeof OnConflict>

/**
 * Registration fields (`POST /assets`). The same structure is `RegisterRequest` for plugins (ADR-016):
 * with HTTP, the file travels as a multipart part named `file` and these fields as a JSON part named `meta`;
 * or `path` names a file already inside the library.
 */
export const RegisterFields = z.object({
  /** Library-relative path of a file already in the library (instead of uploading). */
  path: z.string().optional(),
  /** Target folder (library-relative, '' = root). */
  folder: z.string().optional(),
  /** File name to write (defaults to the uploaded name); may include sub folders to keep structure. */
  name: z.string().optional(),
  stage: Stage.optional(),
  tags: z.array(z.string()).optional(),
  description: z.string().optional(),
  relations: z.array(RelationInput).optional(),
  provenance: ProvenanceInput.optional(),
  views: ViewGrid.optional(),
  /** Review default override: `exempt` for review-free uploads. */
  review: z.enum(['pending', 'exempt']).optional(),
  onConflict: OnConflict.optional()
})
export type RegisterFields = z.infer<typeof RegisterFields>

/**
 * What a write assumed about the stage, said back to whoever wrote (ADR-090, ADR-091). Present only when there is
 * something to say: no stage was given and this is the first time information is recorded for the file (the stage
 * came from a default), or a stage was given and it differs from the default of the folder the asset is in.
 * Clients turn these facts into a sentence; the API carries no ready-made text.
 */
export const StageNote = z.object({
  /** The asset's stage after this write. */
  value: Stage,
  /** The request said a stage. */
  given: z.boolean(),
  /** First time information is recorded for this file: an upload, or a file the library had only seen. */
  fresh: z.boolean(),
  /** The default in effect where the asset is: a folder's (`folder`, '' = library root), else the library's `defaultStage`. */
  default: z.object({ stage: Stage, from: z.enum(['folder', 'library']), folder: z.string().optional() })
})
export type StageNote = z.infer<typeof StageNote>

export const TagFieldHint = z.enum(['review', 'stage'])
export type TagFieldHint = z.infer<typeof TagFieldHint>

export const NewTagNotice = z.object({
  tag: z.string(),
  similar: z.array(z.string()),
  /** Non-blocking hint when a new tag looks like a review status or stage (ADR-103). */
  hint: TagFieldHint.optional()
})
export type NewTagNotice = z.infer<typeof NewTagNotice>

export const RegisterResponse = z.object({
  /** Null when skipped. */
  asset: AssetDetail.nullable(),
  skipped: z.boolean(),
  /** Tags not seen in the library before, each with similar existing tags (tag governance). */
  newTags: z.array(NewTagNotice),
  stage: StageNote.optional()
})
export type RegisterResponse = z.infer<typeof RegisterResponse>

/* ───────────── search ───────────── */

export const SearchRequest = Query.extend({
  /** Return facet counts (format, stage, review, tags). */
  facets: z.boolean().optional()
})
export type SearchRequest = z.infer<typeof SearchRequest>

export const FacetCount = z.object({ value: z.string(), count: z.number().int() })
// The wire format is narrower than the shared cache, which also accepts details and legacy rows.
export const AssetSummaryResponse = AssetSummary.extend({ discarded: z.boolean() })
export const SearchResponse = z.object({
  items: z.array(AssetSummaryResponse),
  /** Estimated total matches. */
  total: z.number().int(),
  cursor: z.string().nullable(),
  facets: z.object({
    format: z.array(FacetCount),
    stage: z.array(FacetCount),
    review: z.array(FacetCount),
    tags: z.array(FacetCount)
  }).optional(),
  /** Agent scope narrowed to approved + exempt because the library says so and no review filter was given. */
  scopedToApproved: z.boolean().optional()
})
export type SearchResponse = Omit<z.infer<typeof SearchResponse>, 'items'> & { items: AssetSummary[] }

/* ───────────── assets ───────────── */

export const PrecheckRequest = z.object({ folder: z.string(), names: z.array(z.string()) })
export const PrecheckResponse = z.object({ conflicts: z.array(z.object({ name: z.string(), existing: AssetSummary })) })
export type PrecheckResponse = z.infer<typeof PrecheckResponse>

export const TagEdit = z.object({ add: z.array(z.string()).optional(), remove: z.array(z.string()).optional(), set: z.array(z.string()).optional() })
export type TagEdit = z.infer<typeof TagEdit>

export const AssetPatch = z.object({
  tags: TagEdit.optional(),
  description: z.string().optional(),
  stage: Stage.optional(),
  fields: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  auxiliary: z.boolean().optional(),
  views: ViewGrid.nullable().optional(),
  /** Set (or with null, clear) how the asset was made (ADR-070). */
  provenance: ProvenanceInput.nullable().optional()
})
export type AssetPatch = z.infer<typeof AssetPatch>

/**
 * One asset's wanted information (ADR-068): the kernel compares it with what the asset has now and writes only the
 * difference, so saying the same thing twice writes nothing. Absent keys stay as they are. `id` or `path` names the
 * asset; a `path` may name a file the library only sees (no .bmeta yet, ADR-067) or one not scanned yet.
 */
export const ApplyItem = z.object({
  id: Guid.optional(),
  path: z.string().optional(),
  stage: Stage.optional(),
  /** Tags the asset has / does not have. */
  tags: z.object({ add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() }).optional(),
  /** '' or null clears it. */
  description: z.string().nullable().optional(),
  /** `exempt` = review-free; `pending` = needs review (drops an exemption; a verdict of others is kept). */
  review: z.enum(['pending', 'exempt']).optional(),
  /** true keeps any existing note, false removes the entire mark. */
  discarded: z.union([z.boolean(), z.object({ note: z.string() })]).optional(),
  /** null clears it. */
  provenance: ProvenanceInput.nullable().optional(),
  /** Relations the asset has / does not have (a relation is its type, counterpart and slot). */
  relations: z.object({
    add: z.array(RelationInput).optional(),
    remove: z.array(z.object({ type: z.string(), to: Guid, slot: z.string().optional() })).optional()
  }).optional(),
  views: ViewGrid.nullable().optional(),
  /** Custom fields per namespace; null drops a namespace. */
  fields: z.record(z.string(), z.record(z.string(), z.unknown()).nullable()).optional(),
  auxiliary: z.boolean().optional()
})
export type ApplyItem = z.infer<typeof ApplyItem>

export const ApplyRequest = z.object({
  items: z.array(ApplyItem).min(1).max(10_000),
  /** Compare only: report every change, write nothing. */
  dryRun: z.boolean().optional()
})
export type ApplyRequest = z.infer<typeof ApplyRequest>

export const ApplyChange = z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })
export type ApplyChange = z.infer<typeof ApplyChange>

/** Every item is answered on its own: one failing item never stops the others. */
export const ApplyResponse = z.object({
  results: z.array(z.object({
    index: z.number().int(),
    id: Guid.nullable(),
    path: z.string().nullable(),
    /** Something changed (with dryRun: would change). */
    changed: z.boolean(),
    changes: z.array(ApplyChange),
    error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }).optional(),
    stage: StageNote.optional()
  })),
  dryRun: z.boolean(),
  newTags: z.array(NewTagNotice)
})
export type ApplyResponse = z.infer<typeof ApplyResponse>

/** 移出资产库：the asset's .bmeta goes to the trash, the file stays where it is (ADR-067). */
export const UntrackResponse = z.object({ trashId: z.string().nullable(), referrers: z.array(Guid) })
export type UntrackResponse = z.infer<typeof UntrackResponse>
export const AssetPatchResponse = z.object({ asset: AssetDetail, newTags: RegisterResponse.shape.newTags })

export const DeleteResponse = z.object({ trashId: z.string(), referrers: z.array(Guid) })
export const ContentReplaceFields = z.object({ note: z.string().optional() })
export const MoveRequest = z.object({ folder: z.string().optional(), name: z.string().optional(), onConflict: OnConflict.optional() })
export const CopyRequest = z.object({ folder: z.string().optional() })
export const CopyResponse = z.object({
  asset: AssetDetail,
  name: z.string(),
  /** The original is referenced by others; their references still point at the original. */
  originalReferenced: z.boolean(),
  /** Ready-to-show sentence:「已复制为 {副本名}」/「…，原来的引用仍指向原件」. */
  message: z.string()
})
export type CopyResponse = z.infer<typeof CopyResponse>

export const ReviewRequest = z.object({
  status: ReviewStatus,
  /** Required when rejecting. */
  note: z.string().optional(),
  /** Optimistic check for the review queue: fail with `conflict` if someone already reviewed this content. */
  expectHash: Hash.optional()
})
export type ReviewRequest = z.infer<typeof ReviewRequest>

export const TagNamesRequest = z.object({ tags: z.array(z.string()).min(1) })

export const SummaryResponse = z.object({
  text: z.string(),
  image: z.string().nullable(),
  /** Why there is no overview image yet, e.g.「概览图还没有渲染，有人打开页面后才会生成」. */
  imageMissingReason: z.string().optional()
})
export type SummaryResponse = z.infer<typeof SummaryResponse>

export const LineageQuery = z.object({
  direction: z.enum(['up', 'down', 'both']).default('up'),
  types: z.array(z.string()).default(['source', 'reference']),
  depth: z.number().int().min(1).max(50).default(5)
})
export type LineageQuery = z.infer<typeof LineageQuery>

export const VersionsResponse = z.object({
  /** Installed default offered when no version store is active. */
  defaultStore: z.object({ id: z.string(), displayName: z.string() }).optional(),
  versions: z.array(VersionView),
  /** Enabled version store plugin, null without one (records only). */
  store: z.object({ id: z.string(), displayName: z.string() }).nullable()
})
export type VersionsResponse = z.infer<typeof VersionsResponse>

/**
 * The library's version store as the kernel sees it (versioning.md「状态与同步」): which plugin, its own status, the
 * last commit that failed (kept until a later one succeeds), and whether it can sync. `status` is null when the
 * store could not answer; `statusError` says why.
 */
export const VersionStoreInfo = z.object({
  /** Installed default offered when no version store is active. */
  defaultStore: z.object({ id: z.string(), displayName: z.string(), displayNameI18n: LocalizedMessage.optional() }).optional(),
  store: z.object({ id: z.string(), displayName: z.string(), displayNameI18n: LocalizedMessage.optional() }).nullable(),
  /** Other version plugins enabled for the library and not used (only the first one is). */
  unused: z.array(z.string()),
  status: z.object({ ready: z.boolean(), dirty: z.boolean(), protectsOverwrite: z.boolean().optional(), remoteReachable: z.boolean().optional(), message: z.string().optional(), messageI18n: LocalizedMessage.optional() }).nullable(),
  statusError: z.string().optional(),
  statusErrorI18n: LocalizedMessage.optional(),
  /** The last commit that failed and has not been made since: when, why, how many paths wait for it. */
  failed: z.object({ at: IsoTime, error: z.string(), errorI18n: LocalizedMessage.optional(), paths: z.number().int() }).nullable(),
  canSync: z.boolean()
})
export type VersionStoreInfo = z.infer<typeof VersionStoreInfo>
export const SyncResponse = z.object({ pushed: z.number().int(), pulled: z.number().int(), conflicts: z.array(z.string()) })
export type SyncResponse = z.infer<typeof SyncResponse>

export const RestoreResponse = z.object({ asset: AssetDetail, version: z.number().int(), staleDownstream: z.number().int() })

export const BatchRequest = z.object({
  ids: z.array(Guid).optional(),
  query: Query.optional(),
  patch: z.object({
    tags: TagEdit.optional(),
    stage: Stage.optional(),
    review: z.object({ status: ReviewStatus, note: z.string().optional() }).optional(),
    move: z.object({ folder: z.string(), onConflict: OnConflict.optional() }).optional(),
    trash: z.boolean().optional(),
    force: z.boolean().optional()
  })
})
export type BatchRequest = z.infer<typeof BatchRequest>
export const BatchResponse = z.object({
  updated: z.array(Guid),
  failed: z.array(z.object({ id: Guid, code: z.string(), message: z.string() })),
  /** New tags introduced by a batch tag edit, with similar-tag / field-overlap hints (ADR-103). */
  newTags: z.array(NewTagNotice).optional()
})
export type BatchResponse = z.infer<typeof BatchResponse>

/* ───────────── relations & provenance ───────────── */

export const RelationRef = z.object({ type: z.string(), to: Guid, slot: z.string().optional() })
export const RelationReplaceRequest = RelationRef.extend({ newTo: Guid })
export const RelationAckRequest = z.object({ to: Guid })
export const RetargetRequest = z.object({ from: Guid, to: Guid, types: z.array(z.string()).optional(), dryRun: z.boolean().default(true) })
export const RetargetResponse = z.object({
  affected: z.array(z.object({ assetId: Guid, assetName: z.string(), type: z.string(), slot: z.string().optional() })),
  applied: z.boolean()
})
export type RetargetResponse = z.infer<typeof RetargetResponse>
export const CycleDetails = z.object({ path: z.array(z.object({ id: Guid, name: z.string() })) })

/* ───────────── folders, tags, views ───────────── */

export const FoldersResponse = z.object({ root: FolderNode })
export const FolderCreateRequest = z.object({ path: z.string().min(1) })
export const FolderPatchRequest = z.object({
  path: z.string(),
  /** New directory name on disk (assets inside change path, references unaffected). */
  rename: z.string().optional(),
  /** New parent folder. */
  moveTo: z.string().optional(),
  label: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  defaults: FolderDefaults.nullable().optional()
})
/**
 * `POST /folders/defaults` (ADR-091): say which defaults a folder should set itself, and — only when asked — bring
 * the assets already inside in line with the defaults in effect where each one is. With neither `set` nor
 * `applyToExisting` it only reads. `dryRun` compares and writes nothing, neither the folder settings nor an asset.
 */
export const FOLDER_DEFAULT_ITEMS = ['stage', 'review', 'tags'] as const
export const FolderDefaultsRequest = z.object({
  /** Library-relative folder, '' = the library root. */
  path: z.string(),
  /** Absent keys stay as they are; null = this folder sets none for that item (it inherits). */
  set: z.object({
    stage: Stage.nullable().optional(),
    review: z.enum(['pending', 'exempt']).nullable().optional(),
    tags: z.array(z.string()).nullable().optional()
  }).optional(),
  /**
   * Also change the assets already inside (sub folders included), each by the defaults in effect in its own folder:
   * stage becomes the default; default tags are added, none removed; `exempt` marks assets without a verdict,
   * `pending` drops an exemption (verdicts of people are kept). Items no folder sets are not applied.
   */
  applyToExisting: z.boolean().optional(),
  /** Apply only these items to existing assets (default: all three). */
  only: z.array(z.enum(FOLDER_DEFAULT_ITEMS)).optional(),
  dryRun: z.boolean().optional()
})
export type FolderDefaultsRequest = z.infer<typeof FolderDefaultsRequest>
export const FolderDefaultsResponse = z.object({
  path: z.string(),
  dryRun: z.boolean(),
  /** What the folder sets itself after this call (dry run: would set); null = nothing. */
  defaults: FolderDefaults.nullable(),
  effective: EffectiveFolderDefaults,
  /** Library setting `defaultStage`, the fallback where no folder sets a stage. */
  libraryStage: Stage,
  /** What changed in the folder's own defaults (field = stage | review | tags). */
  changes: z.array(ApplyChange),
  /** Assets inside, sub folders and auxiliary files included; assets whose file is missing are not counted. */
  assets: z.number().int(),
  /** Of them, how many have a stage other than the default in effect where they are, after this call. */
  differing: z.number().int(),
  /** Only with `applyToExisting`: what was (dry run: would be) changed; `results` lists changed and failed assets only. */
  existing: z.object({
    total: z.number().int(),
    changed: z.number().int(),
    failed: z.number().int(),
    results: z.array(z.object({
      id: Guid,
      path: z.string(),
      changes: z.array(ApplyChange),
      error: z.object({ code: z.string(), message: z.string() }).optional()
    }))
  }).optional()
})
export type FolderDefaultsResponse = z.infer<typeof FolderDefaultsResponse>

/**
 * `GET /folders/differing` (ADR-092): assets whose stage is not the default in effect in their folder, worked out of
 * the index when asked — a hint, not an integrity issue: nothing is stored, marked or refused because of it. Only
 * stage defaults a folder sets count; the library's `defaultStage` does not.
 */
export const FolderDifferingQuery = z.object({
  /** Only this folder and below. */
  path: z.string().optional(),
  /** Only this asset. */
  assetId: Guid.optional(),
  /** Assets listed per group (default 20, at most 10,000); counts are always complete. */
  limit: z.number().int().min(0).max(10_000).optional()
})
export type FolderDifferingQuery = z.infer<typeof FolderDifferingQuery>
export const StageDifferences = z.object({
  total: z.number().int(),
  /** One group per folder that sets the default the assets differ from. */
  groups: z.array(z.object({
    /** The folder that sets the default ('' = library root). */
    from: z.string(),
    stage: Stage,
    count: z.number().int(),
    /** How many of them are at which stage. */
    stages: z.record(z.string(), z.number().int()),
    assets: z.array(z.object({ id: Guid, path: z.string(), stage: Stage }))
  })),
  /** Some group lists fewer assets than it counts. */
  truncated: z.boolean()
})
export type StageDifferences = z.infer<typeof StageDifferences>

export const FolderDeleteRequest = z.object({ path: z.string(), force: z.boolean().optional() })
export const FolderDeleteResponse = z.object({ trashed: z.number().int(), batch: z.string().nullable() })
/** Make a folder one bundle asset (library-format.md「包式资产」; explicit only). */
export const BundleRequest = z.object({ path: z.string(), entry: z.string().optional() })

export const TagsResponse = z.object({ tags: z.array(TagInfo), groups: z.array(z.string()) })
export const TagsPatchRequest = z.object({
  rename: z.object({ from: z.string(), to: z.string() }).optional(),
  merge: z.object({ from: z.string(), into: z.string() }).optional(),
  define: z.object({ name: z.string() }).merge(TagDef).optional(),
  groups: z.array(z.string()).optional()
})
export const TagsPatchResponse = z.object({ affected: z.number().int() })
export const LibraryTagRequest = z.object({ tag: z.string().optional(), all: z.boolean().optional() })

export const ViewsResponse = z.object({ views: z.array(SmartView) })
export const ViewPutRequest = z.object({ query: Query, rename: z.string().optional() })

/* ───────────── issues & trash ───────────── */

export const CleanDiscardedRequest = z.strictObject({
  /** Omitted = every discarded asset. An empty selection matches nothing. */
  ids: z.array(Guid).optional(),
  dryRun: z.boolean().optional(),
  force: z.boolean().optional()
})
export type CleanDiscardedRequest = z.infer<typeof CleanDiscardedRequest>

export const CleanDiscardedResponse = z.object({
  dryRun: z.boolean(),
  trashed: z.number().int(),
  /** New source edges, after deduplication. */
  rewired: z.number().int(),
  skipped: z.number().int(),
  reasons: z.array(z.object({
    id: Guid, path: z.string(), reason: z.enum(['in_use', 'cycle', 'parked']),
    usedBy: z.array(z.object({ id: Guid, path: z.string(), type: z.string(), slot: z.string().optional() }))
  })),
  /** Absent from the trash on preview or when no asset moved. */
  batch: z.string().nullable()
})
export type CleanDiscardedResponse = z.infer<typeof CleanDiscardedResponse>

export const IssuesQuery = z.object({ includeDiscarded: z.boolean().optional(), type: z.array(IssueType).optional(), level: z.array(IssueLevel).optional(), assetId: Guid.optional() })
export const IssuesResponse = z.object({
  hiddenDiscarded: z.number().int(),
  issues: z.array(Issue),
  /** Assets referenced by the issues (for rows), keyed by id. */
  assets: z.record(z.string(), AssetSummary),
  assetCount: z.number().int(),
  total: z.number().int()
})
export type IssuesResponse = z.infer<typeof IssuesResponse>
export const IssueResolveRequest = z.object({
  action: z.string(),
  /** relocate: { path, moveBack }; swap: {}; restore-target: {}; … */
  params: z.record(z.string(), z.unknown()).optional()
})
export const IssueBatchResolveRequest = IssueResolveRequest.extend({ includeDiscarded: z.boolean().optional(), ids: z.array(z.string()).optional(), type: IssueType.optional() })
export const IssueResolveResponse = z.object({ resolved: z.array(z.string()), failed: z.array(z.object({ id: z.string(), message: z.string() })) })
export const RelocateCandidates = z.object({
  candidates: z.array(z.object({ path: z.string(), size: z.number(), sameContent: z.boolean(), similarity: z.number(), reason: z.string() }))
})

export const TrashResponse = z.object({ items: z.array(TrashItem), trashDays: z.number().int() })
/** `rename` omitted = rename automatically when the original path is taken (sync-and-integrity.md); `false` = answer `conflict` instead. */
export const TrashRestoreRequest = z.object({ rename: z.boolean().optional() })
export const TrashRestoreResponse = z.object({ asset: AssetSummary, renamedTo: z.string().nullable() })

/* ───────────── creators & jobs ───────────── */

export const CreatorsResponse = z.object({ creators: z.array(CreatorInfo) })
/** `GET /actions?ids=a,b`: actions whose appliesTo() accepts this selection. */
export const ActionsResponse = z.object({ actions: z.array(ActionInfo) })
/** `POST /actions/{id}/runs`: run an action on a selection; returns the job (new assets register through the kernel). */
export const ActionRunRequest = z.object({ target: Guid.optional(), ids: z.array(Guid).min(1), params: z.unknown().optional() })
export const CreateRunRequest = z.object({
  params: z.unknown(),
  inputs: z.array(z.union([
    z.object({ role: z.string(), id: Guid }),
    z.object({ role: z.string(), candidateRef: z.object({
      jobId: z.string().min(1), cid: z.string().min(1),
      /** Use the displayed candidate as an edit base without registering it. */
      fileOnly: z.boolean().optional()
    }) })
  ])).default([]),
  folder: z.string().optional(),
  /** Delivery gate: `pick` stages candidates for review/canvas, `auto` registers immediately (ADR-106). */
  delivery: CreateDelivery.optional(),
  /** Replace content of an existing asset instead of creating a new file (ADR-106). */
  replaceAssetId: Guid.optional(),
  /** Validate and return redacted preview payload without calling external APIs. */
  dryRun: z.boolean().optional(),
  canvasId: z.string().optional(),
  nodeId: z.string().optional()
})
export const CreatorSchemaQuery = z.object({
  model: z.string().optional(),
  inputKinds: z.array(MediaKind).default([]),
  inputCount: z.number().int().min(0).default(0),
  route: z.string().optional()
})
export type CreatorSchemaQuery = z.infer<typeof CreatorSchemaQuery>
export const CreatorSchemaResponse = DynamicParamSchema
export type CreatorSchemaResponse = z.infer<typeof CreatorSchemaResponse>
export const JobCandidatesResponse = z.object({
  jobId: z.string(),
  status: JobInfo.shape.status,
  candidates: z.array(CandidateFileView)
})
export type JobCandidatesResponse = z.infer<typeof JobCandidatesResponse>
export const PickCandidatesRequest = z.object({
  cids: z.array(z.string().min(1)).min(1),
  folder: z.string().optional(),
  name: z.string().optional(),
  replaceAssetId: Guid.optional(),
  note: z.string().optional(),
  discardOthers: z.boolean().default(false)
})
export type PickCandidatesRequest = z.infer<typeof PickCandidatesRequest>
export const PickCandidatesResponse = z.object({
  job: JobInfo,
  assets: z.array(AssetSummary)
})
export type PickCandidatesResponse = z.infer<typeof PickCandidatesResponse>
export const CanvasSummary = z.object({ id: z.string(), title: z.string(), updatedAt: IsoTime })
export type CanvasSummary = z.infer<typeof CanvasSummary>
export const CanvasListResponse = z.object({ canvases: z.array(CanvasSummary) })
export type CanvasListResponse = z.infer<typeof CanvasListResponse>
export const CanvasResponse = z.object({ workspace: CanvasWorkspace.nullable() })
export type CanvasResponse = z.infer<typeof CanvasResponse>
export const CanvasPutRequest = CanvasWorkspace
export type CanvasPutRequest = z.infer<typeof CanvasPutRequest>
export const PluginDiagnoseResponse = DiagnosticReport
export type PluginDiagnoseResponse = z.infer<typeof PluginDiagnoseResponse>
export const JobsResponse = z.object({
  stages: z.array(StageStats),
  /** Assets waiting for a browser to render their thumbnail (no switch, ADR-025). */
  waitingRender: z.number().int(),
  /** One number for the toolbar: assets being processed + running create jobs. */
  busy: z.number().int(),
  scan: ScanProgress,
  failed: z.array(JobInfo),
  creates: z.array(JobInfo),
  processing: z.array(JobInfo)
})
export type JobsResponse = z.infer<typeof JobsResponse>
export const JobsRetryRequest = z.object({ assetIds: z.array(Guid).optional(), stage: PipelineStage.optional(), failed: z.boolean().optional(), jobIds: z.array(z.string()).optional() })

/* ───────────── export ───────────── */

export const ExportRequest = z.object({
  ids: z.array(Guid).min(1),
  withDeps: z.boolean().default(false),
  layout: z.enum(['keep', 'flat']).default('keep'),
  /** Absolute directory on the server machine (local only); omit to download a zip. */
  dir: z.string().optional()
})
export type ExportRequest = z.infer<typeof ExportRequest>
export const ExportPlan = z.object({
  files: z.array(z.object({
    /** Path as written in the export. */
    path: z.string(),
    size: z.number(),
    assetId: Guid,
    /** Written under its slot name though the actual file differs (relation replaced). */
    fromFile: z.string().optional(),
    /** For files of a bundle asset: the path inside the bundle (download with the bundle file endpoint). */
    inner: z.string().optional(),
    dependency: z.boolean()
  })),
  bytes: z.number(),
  dependencies: z.number().int(),
  duplicateNames: z.boolean()
})
export type ExportPlan = z.infer<typeof ExportPlan>
export const ExportResponse = z.object({
  written: z.number().int(), dir: z.string(), bytes: z.number(),
  /** Files not written: an unsafe slot name or a path outside the export folder (ADR-048). */
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })).optional()
})

/* ───────────── render worker ───────────── */

export const RenderTask = z.object({
  job: z.string(),
  assetId: Guid,
  kind: z.enum(['thumbnail', 'summary']),
  format: z.string(),
  plugin: z.string(),
  asset: AssetDetail
})
export type RenderTask = z.infer<typeof RenderTask>
export const RenderNextResponse = z.object({ task: RenderTask.nullable() })
/** `PUT /render/{job}` multipart: parts named after ThumbVariant (images / peaks json) plus optional `tech` JSON. */
export const RenderResultFields = z.object({
  tech: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
  aspect: z.number().optional(),
  /** The browser could not render it (e.g.「这台电脑的浏览器放不了这种视频（ProRes 4444）」); no parts are sent. */
  error: z.string().optional(),
  errorI18n: LocalizedMessage.optional().catch(undefined),
  failureReason: z.string().optional(),
  /** Whether retrying can help (an undecodable codec cannot). */
  retryable: z.boolean().optional()
})
export const RENDER_PARTS = ['thumb', 'poster', 'scrub', 'turnaround', 'preview'] as const satisfies readonly z.infer<typeof ThumbVariant>[]

/* ───────────── libraries, config, plugins, cache, health ───────────── */

export const LibrariesResponse = z.object({ libraries: z.array(LibraryRef), defaultId: z.string().nullable() })
/**
 * `create`: a new library folder (「新建资产库」). The folder must not exist yet or be empty; otherwise 409 `conflict`
 * with `details.reason: 'not_empty'` and nothing is registered.
 */
export const LibraryAddRequest = z.object({ root: z.string().min(1), name: z.string().optional(), create: z.boolean().optional() })
export const LibraryPatchRequest = z.object({ name: z.string().optional(), settings: LibrarySettings.partial().optional() })
export const RescanRequest = z.object({ path: z.string().optional() })

/**
 * Folders of the computer running Bowerbird, for the folder chooser (`GET /fs/folders?path=`; local requests only,
 * `not_local` otherwise). Only folders, hidden (dot) folders left out, sorted by name, at most FS_FOLDERS_LIMIT.
 */
export const FS_FOLDERS_LIMIT = 2000
export const FsFolder = z.object({
  name: z.string(),
  path: z.string(),
  /** Already a Bowerbird library (`.bowerbird/library.json`). */
  library: z.boolean()
})
export const FsFoldersResponse = z.object({
  /** The listed folder (absolute; the home folder when no path was given). */
  path: z.string(),
  /** Its parent; null at the top of the disk. */
  parent: z.string().nullable(),
  /** The home folder of the account running Bowerbird. */
  home: z.string(),
  /** `path` itself is already a library. */
  library: z.boolean(),
  folders: z.array(FsFolder),
  /** More than FS_FOLDERS_LIMIT folders: only the first ones by name are listed. */
  truncated: z.boolean()
})
export const ConfigPatchRequest = MachineConfig.partial()
export const ConfigResponse = z.object({ config: MachineConfig, dataDir: z.string(), restartRequired: z.boolean() })

export const PluginsResponse = z.object({ plugins: z.array(PluginInfo) })
export const PluginInstallRequest = z.object({ spec: z.string().min(1) })
export const PluginToggleRequest = z.object({ library: z.string().optional() })
export const PluginSettingsResponse = z.object({ values: z.record(z.string(), z.unknown()), schema: z.record(z.string(), z.unknown()).nullable() })
export const PluginSettingsPut = z.object({ values: z.record(z.string(), z.unknown()) })

export const CacheResponse = z.object({ bytes: z.number(), files: z.number().int(), dir: z.string(), inLibrary: z.boolean() })
export const CacheCleanRequest = z.object({ all: z.boolean().optional() })
export const CacheCleanResponse = z.object({ removedBytes: z.number(), removedFiles: z.number().int() })

export const HealthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  /** True when the installed package or built server/web files changed on disk since this process started (ADR-102). */
  updateAvailable: z.boolean().optional(),
  /** New version string read from package.json when it differs from the running `version`. */
  latestVersion: z.string().optional(),
  libraries: z.array(z.object({ id: z.string(), state: z.string(), index: z.enum(['ready', 'building']), scan: ScanProgress }))
})

export const VocabularyResponse = Vocabulary
export const AssetResponse = AssetDetail.extend({ discarded: Discarded.nullable() })
export const LineageResponse = Lineage.extend({ nodes: z.array(AssetSummaryResponse) })
export const LibraryResponse = LibraryInfo.extend({
  counts: LibraryInfo.shape.counts.extend({ discarded: z.number().int() })
})
export const JobResponse = JobInfo
export type { FolderNode }

/* ───────────── endpoint table ───────────── */

/**
 * Paths relative to `/api/v1`. `L` = `/libraries/{library}` prefix.
 * The table is documentation for clients and tests; servers register the same paths.
 */
export const ENDPOINTS = {
  health: 'GET /health',
  libraries: 'GET /libraries',
  libraryAdd: 'POST /libraries',
  library: 'GET /libraries/:library',
  libraryPatch: 'PATCH /libraries/:library',
  libraryInit: 'POST /libraries/:library/init',
  rescanStop: 'POST /libraries/:library/rescan/stop',
  libraryReveal: 'POST /libraries/:library/reveal',
  fsFolders: 'GET /fs/folders',
  config: 'GET /config',
  configPatch: 'PATCH /config',
  plugins: 'GET /plugins',
  pluginInstall: 'POST /plugins',
  pluginUpdate: 'POST /plugins/:id/update',
  pluginRemove: 'DELETE /plugins/:id',
  pluginEnable: 'POST /plugins/:id/enable',
  pluginDisable: 'POST /plugins/:id/disable',
  pluginSettings: 'GET /plugins/:id/settings',
  pluginSettingsPut: 'PUT /plugins/:id/settings',
  pluginDiagnose: 'POST /plugins/:id/diagnose',
  pluginWeb: 'GET /plugins/:id/web',
  rescan: 'POST L/rescan',
  vocabulary: 'GET L/vocabulary',
  cache: 'GET L/cache',
  cacheClean: 'POST L/cache/clean',
  search: 'POST L/search',
  asset: 'GET L/assets/:id',
  precheck: 'POST L/assets/precheck',
  register: 'POST L/assets',
  apply: 'POST L/assets/apply',
  patch: 'PATCH L/assets/:id',
  untrack: 'POST L/assets/:id/untrack',
  remove: 'DELETE L/assets/:id',
  content: 'POST L/assets/:id/content',
  move: 'POST L/assets/:id/move',
  copy: 'POST L/assets/:id/copy',
  review: 'POST L/assets/:id/review',
  tagsAccept: 'POST L/assets/:id/tags/accept',
  tagsDismiss: 'POST L/assets/:id/tags/dismiss',
  file: 'GET L/assets/:id/file',
  open: 'POST L/assets/:id/open',
  reveal: 'POST L/assets/:id/reveal',
  thumbnail: 'GET L/assets/:id/thumbnail',
  thumbnailPut: 'PUT L/assets/:id/thumbnail',
  thumbnailDelete: 'DELETE L/assets/:id/thumbnail',
  summary: 'GET L/assets/:id/summary',
  lineage: 'GET L/assets/:id/lineage',
  versions: 'GET L/assets/:id/versions',
  versionFile: 'GET L/assets/:id/versions/:hash/file',
  versionRestore: 'POST L/assets/:id/versions/:hash/restore',
  versionStore: 'GET L/version-store',
  versionStoreSync: 'POST L/version-store/sync',
  slotFile: 'GET L/assets/:id/slots/:slot',
  bundleFile: 'GET L/assets/:id/bundle/*',
  batch: 'POST L/assets/batch',
  relationAdd: 'POST L/assets/:id/relations',
  relationDelete: 'DELETE L/assets/:id/relations',
  relationReplace: 'POST L/assets/:id/relations/replace',
  relationAck: 'POST L/assets/:id/relations/acknowledge',
  retarget: 'POST L/relations/retarget',
  folders: 'GET L/folders',
  folderCreate: 'POST L/folders',
  folderPatch: 'PATCH L/folders',
  folderDelete: 'DELETE L/folders',
  folderBundle: 'POST L/folders/bundle',
  folderDefaults: 'POST L/folders/defaults',
  folderDiffering: 'GET L/folders/differing',
  tags: 'GET L/tags',
  tagsPatch: 'PATCH L/tags',
  libraryTagAccept: 'POST L/tags/accept',
  libraryTagDismiss: 'POST L/tags/dismiss',
  views: 'GET L/views',
  viewPut: 'PUT L/views/:name',
  viewDelete: 'DELETE L/views/:name',
  cleanDiscarded: 'POST L/discarded/clean',
  issues: 'GET L/issues',
  issueResolve: 'POST L/issues/:id/resolve',
  issuesResolve: 'POST L/issues/resolve',
  issueCandidates: 'GET L/issues/:id/candidates',
  trash: 'GET L/trash',
  trashRestore: 'POST L/trash/:id/restore',
  trashDelete: 'DELETE L/trash/:id',
  trashEmpty: 'DELETE L/trash',
  actions: 'GET L/actions',
  actionRun: 'POST L/actions/:id/runs',
  creators: 'GET L/creators',
  creatorSchema: 'GET L/creators/:id/schema',
  createRun: 'POST L/creators/:id/runs',
  jobs: 'GET L/jobs',
  job: 'GET L/jobs/:id',
  jobCandidates: 'GET L/jobs/:id/candidates',
  jobCandidateFile: 'GET L/jobs/:id/candidates/:cid',
  jobPick: 'POST L/jobs/:id/pick',
  jobDiscardCandidates: 'DELETE L/jobs/:id/candidates',
  jobCancel: 'DELETE L/jobs/:id',
  jobsRetry: 'POST L/jobs/retry',
  canvasList: 'GET L/canvases',
  canvasDelete: 'DELETE L/canvases/:workspaceId',
  canvasGet: 'GET L/canvases/:workspaceId',
  canvasPut: 'PUT L/canvases/:workspaceId',
  exportPlan: 'POST L/export/plan',
  export: 'POST L/export',
  renderNext: 'GET L/render/next',
  renderPut: 'PUT L/render/:job',
  libraryPluginSettings: 'GET L/plugins/:id/settings',
  libraryPluginSettingsPut: 'PUT L/plugins/:id/settings',
  events: 'GET L/events'
} as const
export type EndpointName = keyof typeof ENDPOINTS

/* inferred types */
export type FacetCount = z.infer<typeof FacetCount>
export type PrecheckRequest = z.infer<typeof PrecheckRequest>
export type AssetPatchResponse = z.infer<typeof AssetPatchResponse>
export type DeleteResponse = z.infer<typeof DeleteResponse>
export type ContentReplaceFields = z.infer<typeof ContentReplaceFields>
export type MoveRequest = z.infer<typeof MoveRequest>
export type CopyRequest = z.infer<typeof CopyRequest>
export type TagNamesRequest = z.infer<typeof TagNamesRequest>
export type RestoreResponse = z.infer<typeof RestoreResponse>
export type RelationRef = z.infer<typeof RelationRef>
export type RelationReplaceRequest = z.infer<typeof RelationReplaceRequest>
export type RelationAckRequest = z.infer<typeof RelationAckRequest>
export type RetargetRequest = z.infer<typeof RetargetRequest>
export type CycleDetails = z.infer<typeof CycleDetails>
export type FoldersResponse = z.infer<typeof FoldersResponse>
export type FolderCreateRequest = z.infer<typeof FolderCreateRequest>
export type FolderPatchRequest = z.infer<typeof FolderPatchRequest>
export type FolderDeleteRequest = z.infer<typeof FolderDeleteRequest>
export type FolderDeleteResponse = z.infer<typeof FolderDeleteResponse>
export type BundleRequest = z.infer<typeof BundleRequest>
export type TagsResponse = z.infer<typeof TagsResponse>
export type TagsPatchRequest = z.infer<typeof TagsPatchRequest>
export type TagsPatchResponse = z.infer<typeof TagsPatchResponse>
export type LibraryTagRequest = z.infer<typeof LibraryTagRequest>
export type ViewsResponse = z.infer<typeof ViewsResponse>
export type ViewPutRequest = z.infer<typeof ViewPutRequest>
export type IssuesQuery = z.infer<typeof IssuesQuery>
export type IssueResolveRequest = z.infer<typeof IssueResolveRequest>
export type IssueBatchResolveRequest = z.infer<typeof IssueBatchResolveRequest>
export type IssueResolveResponse = z.infer<typeof IssueResolveResponse>
export type RelocateCandidates = z.infer<typeof RelocateCandidates>
export type TrashResponse = z.infer<typeof TrashResponse>
export type TrashRestoreRequest = z.infer<typeof TrashRestoreRequest>
export type TrashRestoreResponse = z.infer<typeof TrashRestoreResponse>
export type CreatorsResponse = z.infer<typeof CreatorsResponse>
export type CreateRunRequest = z.infer<typeof CreateRunRequest>
export type JobsRetryRequest = z.infer<typeof JobsRetryRequest>
export type ExportResponse = z.infer<typeof ExportResponse>
export type RenderNextResponse = z.infer<typeof RenderNextResponse>
export type RenderResultFields = z.infer<typeof RenderResultFields>
export type LibrariesResponse = z.infer<typeof LibrariesResponse>
export type LibraryAddRequest = z.infer<typeof LibraryAddRequest>
export type LibraryPatchRequest = z.infer<typeof LibraryPatchRequest>
export type RescanRequest = z.infer<typeof RescanRequest>
export type FsFolder = z.infer<typeof FsFolder>
export type FsFoldersResponse = z.infer<typeof FsFoldersResponse>
export type ConfigResponse = z.infer<typeof ConfigResponse>
export type PluginsResponse = z.infer<typeof PluginsResponse>
export type PluginInstallRequest = z.infer<typeof PluginInstallRequest>
export type PluginToggleRequest = z.infer<typeof PluginToggleRequest>
export type PluginSettingsResponse = z.infer<typeof PluginSettingsResponse>
export type PluginSettingsPut = z.infer<typeof PluginSettingsPut>
export type CacheResponse = z.infer<typeof CacheResponse>
export type CacheCleanRequest = z.infer<typeof CacheCleanRequest>
export type CacheCleanResponse = z.infer<typeof CacheCleanResponse>
export type HealthResponse = z.infer<typeof HealthResponse>
export type ActionsResponse = z.infer<typeof ActionsResponse>
export type ActionRunRequest = z.infer<typeof ActionRunRequest>
