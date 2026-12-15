/**
 * Every capability the command line and the MCP server offer, defined once (ADR-071): name, parameters, the text it
 * answers with. `bb <name>` and the MCP tool `bb_<name>` are both generated from this table, so the two never
 * differ in what they can do, what they take or what they say. Writes of information are wanted states (ADR-068).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { LocalApiError, msg } from './messages.en.js'
import { formatMessage, joinMessages, localizeText, messageOf, type ActionInfo, type CreatorInfo, type Locale } from '@bowerbird/schema'
import { en } from './capability-text.en.js'
import {
  ApplyItem as ApplyItemSchema, BowerbirdApiError, FOLDER_DEFAULT_ITEMS, Filter, ISSUE_LEVELS, ISSUE_TYPES, ON_CONFLICT, SORT_KEYS, STAGES, VIEW_NAMES, WHEN_VALUES, parseQueryText,
  type ApiClient, type ApplyItem, type ApplyResponse, type AssetDetail, type FolderDefaultsRequest, type LibraryInfo, type ProvenanceInput,
  type RegisterResponse, type RelationInput, type StageDifferences
} from '@bowerbird/schema'
import { writeProducts, type ProductResult } from '@bowerbird/schema/products'
import {
  actionsText, applyText, creatorsText, detailText, exportPlanText, folderText, issuesText, jobText, lineageText, newTagsText, overviewNote,
  registerText, searchText, stageDifferencesText, stageNotesText, summaryLine, vocabularyText
} from './format.js'
import { ALL_REVIEW, downloadExport, errorText, fileForUpload, isFilesystemRef, localPathOf, relativeToRoot, resolveAssetId } from './resolve.js'

/* ───────────── the table's own types ───────────── */

export type ArgKind = 'string' | 'strings' | 'number' | 'boolean' | 'json' | 'enum'

export interface ArgSpec {
  /** Key in the arguments object (camelCase); the command line spells it kebab-case (`onConflict` → `--on-conflict`). */
  name: string
  kind: ArgKind
  description: string
  /** Command line only: given without a flag, one value or the rest of them. */
  positional?: 'one' | 'many'
  required?: boolean
  choices?: readonly string[]
  /** Flag name on the command line when it reads better than the key (`tags` → `--tag`). */
  flag?: string
  /** Validation of a JSON value (MCP input schema; command line parses JSON first). */
  schema?: z.ZodTypeAny
  itemDescription?: string
  /** Offered on one side only (e.g. reading a manifest file is a command-line convenience). */
  only?: 'cli' | 'mcp'
  /** 每一项是 名=值；命令行上逗号后面跟着 名= 才算下一项，所以值里可以有逗号 */
  pairs?: boolean
}

export interface CapContext {
  locale?: Locale
  client: ApiClient
  /** Library id (the given one, the server's default, or the only one). */
  library(): Promise<string>
  baseUrl: string
  fetch: typeof fetch
  /** `X-Bowerbird-Actor` value (encoded) and the actor as written (decoded), if one was given. */
  actorHeader: string | undefined
  actor: string | undefined
  /** Where relative local paths start. */
  cwd: string
  surface: 'cli' | 'mcp'
  temporaryService?: boolean
  /** Renders one picture in a headless browser on this computer (`render`, ADR-077), and builds (`build`, ADR-123); supplied by the command line. */
  renderer?: Renderer
}

/** What `render` asks the renderer for: the shell's render page of one asset, on the connected server. */
export interface RenderRequest {
  baseUrl: string
  library: string
  id: string
  width: number
  height: number
  /** Passed through to the format plugin's `render` as they are. */
  params: Record<string, unknown>
  /** false: no explicit size was given; the plugin may use the asset's own. */
  sizeGiven?: boolean
}

export interface StreamFrameInfo { index: number; time: number; shot?: string; camera?: string }
export interface StreamSink {
  plan(p: { frames: number; width: number; height: number; fps: number | null }): Promise<void>
  frame(png: Uint8Array, info: StreamFrameInfo): Promise<void>
}
export interface StreamResult { summary: { lines: string[]; data: Record<string, unknown>; warnings: string[] } | null }
/** Streams frames to the sink as they are drawn, one at a time. */
export type StreamRenderer = (req: RenderRequest, sink: StreamSink) => Promise<StreamResult>

/** Runs the render page in a browser and answers a sequence of PNGs in one session. */
export type SequenceRenderer = (req: RenderRequest) => Promise<Uint8Array[]>

/** What `build` asks the renderer for: the shell's render page of one asset at `mode=build`, on the connected server. */
export interface BuildRequest {
  baseUrl: string
  library: string
  id: string
  /** Passed through to the format plugin's `build` as they are. */
  params: Record<string, unknown>
  /** `X-Bowerbird-Actor` of the command (encoded): the page reads the library as the one who asked. */
  actorHeader?: string
}
/** One file the format plugin's `build` made: a bare file name, the role of its source relation, the bytes. */
export interface BuildFile { name: string; role?: string; data: Uint8Array }
export interface BuiltFiles { files: BuildFile[]; summary: StreamResult['summary'] }
/** Runs the render page at `mode=build` and answers the files and the summary; throws `unavailable` / `unsupported` / `build_failed`. */
export type BuildRenderer = (req: BuildRequest) => Promise<BuiltFiles>

/** Runs the render page in a browser and answers the PNG; throws `unavailable` / `unsupported` / `render_failed`. */
export type Renderer = ((req: RenderRequest) => Promise<Uint8Array>) & { renderSequence?: SequenceRenderer; renderStream?: StreamRenderer; build?: BuildRenderer }

export interface CapResult {
  text: string
  /** What `--json` prints. */
  data: unknown
  images?: Array<{ data: string; mimeType: string }>
  /** Something did not work although the call itself went through (exit code 1, MCP isError). */
  failed?: boolean
}

export interface Capability {
  name: string
  title: string
  summary: string
  args: ArgSpec[]
  /** Offered as an MCP tool (default true). Agents get no tool that removes things (ADR-009). */
  mcp?: boolean
  /** Command line: unknown `-x` tokens are part of a positional value (search: `-tag:废弃`). */
  allowUnknownOptions?: boolean
  run(ctx: CapContext, args: Record<string, unknown>): Promise<CapResult>
}

/* ───────────── helpers ───────────── */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const bool = (v: unknown): boolean => v === true

async function access(ctx: CapContext, lib: string): Promise<{ info: LibraryInfo; local: boolean }> {
  const info = await ctx.client.libraries.get(lib)
  return { info, local: info.isLocal && fs.existsSync(info.root) }
}

const ref = (ctx: CapContext, lib: string, r: string) => resolveAssetId(ctx.client, lib, r, ctx.cwd, ctx.locale)

/** A folder as given: library-relative (`.` or nothing = the library root), or a folder of this computer inside the library. */
async function folderRef(ctx: CapContext, lib: string, given: string): Promise<string> {
  const t = given.trim()
  if (!isFilesystemRef(t)) return t.replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '').replace(/^\.$/, '')
  const info = await ctx.client.libraries.get(lib)
  const abs = path.resolve(ctx.cwd, t.replace(/^~(?=$|[\\/])/, process.env.HOME ?? '~'))
  if (path.resolve(info.root) === abs) return ''
  const rel = relativeToRoot(info.root, abs)
  if (rel === null) throw new LocalApiError(404, 'not_found', msg`${t} 不在资产库「${info.name}」里`, ctx.locale)
  return rel
}
const absLocal = (ctx: CapContext, p: string) => path.resolve(ctx.cwd, p.replace(/^~(?=$|[\\/])/, process.env.HOME ?? '~'))

/** `k=v` pairs → an object; values that read as JSON (numbers, true/false, quoted strings, arrays) are taken as such. */
export function keyValues(list: string[], locale?: Locale): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const kv of list) {
    const i = kv.indexOf('=')
    if (i <= 0) throw new LocalApiError(400, 'validation_failed', msg`参数要写成 名=值：${kv}`, locale)
    const v = kv.slice(i + 1)
    let val: unknown = v
    try { val = JSON.parse(v) } catch { /* plain text */ }
    out[kv.slice(0, i)] = val
  }
  return out
}

/**
 * What the stages and the review values mean (data-model.md「物料阶段」「校验状态」), written into the tools themselves
 * (ADR-090): an agent reads the parameter description, not another project's process document.
 */
export const STAGE_HELP = '物料阶段，说的是用途：reference 参考素材（收集来的灵感与参考，不属于项目产出）| production 生产物料（过程中的中间产物与源文件：原画、四视图、原型稿、高模、工程文件）| runtime 运行时物料（游戏里实际使用的成品：导出的模型、贴图、切图、Icon、音效）。阶段不是验收结果：通过与否看校验状态，不看阶段；运行时物料可以还没通过'
export const REVIEW_HELP = '校验：exempt 免审（不需要人校验的物料）| pending 待审（去掉免审，人给过的结论保留）。通过、打回只由人在校验里给出，这里写不了。通过与否看校验状态，不看阶段'

const RelationZ = z.object({
  type: z.string().describe('source（照着做） | reference（参考，对方变了不提醒） | uses | belongs，或插件的关系类型'),
  to: z.string().describe('对方：GUID 或资产库内的路径'),
  slot: z.string().optional().describe('文件里写的位置名，例如贴图文件名'),
  role: z.string().optional().describe('对方在制作中的角色，例如 参考图、蒙版、四视图（source / reference）'),
  note: z.string().optional()
})
const ProvenanceZ = z.object({
  method: z.string().describe('ai-generate | manual | slice | render | export | convert | copy | other | <插件标识>/<名字>'),
  tool: z.string().optional(),
  prompt: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional().describe('约定的键：model、seed、negativePrompt；切图写 rect: [x, y, w, h]'),
  batch: z.string().optional().describe('同一批产出共用的批次号'),
  note: z.string().optional()
})
const ApplyItemZ = z.object({
  id: z.string().optional().describe('GUID，或者用 path'),
  path: z.string().optional().describe('资产库内的路径（或这台电脑上资产库里的文件路径）'),
  stage: z.enum(STAGES).optional().describe(`${STAGE_HELP}。不写就保持原样；第一次给一个文件记信息又没写时，用的是所在文件夹的默认值，回复里会说明`),
  tags: z.object({ add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() }).optional().describe('有哪些标签、没有哪些标签'),
  description: z.string().nullable().optional(),
  review: z.enum(['pending', 'exempt']).optional().describe(REVIEW_HELP),
  discarded: ApplyItemSchema.shape.discarded.describe('true 标为废弃，false 取消废弃，{ note } 标为废弃并写备注'),
  provenance: ProvenanceZ.nullable().optional().describe('怎么做出来的；null 清除'),
  relations: z.object({ add: z.array(RelationZ).optional(), remove: z.array(z.object({ type: z.string(), to: z.string(), slot: z.string().optional() })).optional() }).optional(),
  views: z.object({ rows: z.number().int().min(1).max(8), cols: z.number().int().min(1).max(8), cells: z.array(z.enum(VIEW_NAMES).nullable()) }).nullable().optional(),
  fields: z.record(z.string(), z.record(z.string(), z.unknown()).nullable()).optional(),
  auxiliary: z.boolean().optional()
})

/** Command-line spellings in a manifest: `to` may be a path, `path` may be a local file inside the library. */
async function normalizeItems(ctx: CapContext, lib: string, raw: unknown[]): Promise<{ items: ApplyItem[]; errors: Map<number, string> }> {
  let acc: { info: LibraryInfo; local: boolean } | null = null
  const items: ApplyItem[] = []
  const errors = new Map<number, string>()
  const resolveTo = async (to: string) => ref(ctx, lib, to)
  for (const [i, r] of raw.entries()) {
    try {
      const parsed = ApplyItemZ.safeParse(r)
      if (!parsed.success) throw new LocalApiError(400, 'validation_failed', msg`第 ${i + 1} 项不合法：${joinMessages(parsed.error.issues.map(x => `${x.path.join('.')} ${x.message}`), msg`；`)}`, ctx.locale)
      const it = parsed.data as ApplyItem & { id?: string }
      const out: ApplyItem = { ...it }
      if (it.id && !/^[0-9a-f]{8}-/.test(it.id)) { out.id = await resolveTo(it.id) }
      if (it.path && isFilesystemRef(it.path)) {
        acc ??= await access(ctx, lib)
        const rel = relativeToRoot(acc.info.root, absLocal(ctx, it.path))
        if (rel === null) throw new LocalApiError(404, 'not_found', msg`${it.path} 不在资产库「${acc.info.name}」里`, ctx.locale)
        out.path = rel
      }
      if (it.relations) {
        out.relations = {
          ...(it.relations.add ? { add: await Promise.all(it.relations.add.map(async x => ({ ...x, to: await resolveTo(x.to) }))) } : {}),
          ...(it.relations.remove ? { remove: await Promise.all(it.relations.remove.map(async x => ({ ...x, to: await resolveTo(x.to) }))) } : {})
        }
      }
      items.push(out)
    } catch (e) {
      errors.set(i, errorText(e, ctx.locale))
      items.push({ id: '00000000-0000-7000-8000-000000000000', fields: {} }) // placeholder, answered with the error
    }
  }
  return { items, errors }
}

/** Send items in slices the server takes in one request; answers come back in the items' order. */
async function applyAll(ctx: CapContext, lib: string, items: ApplyItem[], errors: Map<number, string>, dryRun: boolean): Promise<ApplyResponse> {
  const results: ApplyResponse['results'] = []
  const newTags: ApplyResponse['newTags'] = []
  const todo = items.map((it, index) => ({ it, index })).filter(x => !errors.has(x.index))
  for (let i = 0; i < todo.length; i += 1000) {
    const slice = todo.slice(i, i + 1000)
    const r = await ctx.client.assets.apply(lib, { items: slice.map(x => x.it), ...(dryRun ? { dryRun: true } : {}) })
    for (const x of r.results) results.push({ ...x, index: slice[x.index]!.index })
    for (const t of r.newTags) if (!newTags.some(n => n.tag === t.tag)) newTags.push(t)
  }
  for (const [index, message] of errors) results.push({ index, id: null, path: null, changed: false, changes: [], error: { code: 'validation_failed', message } })
  results.sort((a, b) => a.index - b.index)
  return { results, dryRun, newTags }
}

function readManifest(ctx: CapContext, file: string): unknown[] {
  const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(absLocal(ctx, file), 'utf8')
  const t = text.trim()
  if (!t) return []
  if (t.startsWith('[')) return JSON.parse(t) as unknown[]
  return t.split(/\r?\n/).map((l, i) => {
    const s = l.trim()
    if (!s) return null
    try { return JSON.parse(s) } catch { throw new LocalApiError(400, 'validation_failed', msg`清单第 ${i + 1} 行不是 JSON：${clip(s)}`, ctx.locale) }
  }).filter(x => x !== null)
}
const clip = (s: string) => (s.length > 60 ? s.slice(0, 59) + '…' : s)

async function fetchImage(ctx: CapContext, url: string): Promise<{ data: string; mimeType: string } | null> {
  try {
    const res = await ctx.fetch(new URL(url, ctx.baseUrl).href, { headers: { ...(ctx.actorHeader ? { 'x-bowerbird-actor': ctx.actorHeader } : {}), ...(ctx.locale ? { 'Accept-Language': ctx.locale } : {}) } })
    if (!res.ok) return null
    const mimeType = (res.headers.get('content-type') ?? 'image/png').split(';')[0]!.trim()
    if (!mimeType.startsWith('image/')) return null
    return { data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType }
  } catch { return null }
}

/**
 * Batch id of one multi-file `add` (ADR-074): worked out of what was said — the files and the provenance — so the same
 * command run again names the same batch and writes nothing new (ADR-068).
 */
function batchOf(files: string[], provenance: ProvenanceInput): string {
  const h = createHash('sha256').update(JSON.stringify([[...files].map(f => path.basename(f)).sort(), provenance.method, provenance.tool ?? '', provenance.prompt ?? '', provenance.params ?? {}])).digest('hex')
  return `bat_${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

/** `WxH` (also `W×H`, `W*H`) or one number for a square; at least 1, at most 8192 a side. */
export function parseSize(v: string | undefined, locale?: Locale): { width: number; height: number } {
  if (v === undefined || v === '') return { width: 1024, height: 1024 }
  const m = /^\s*(\d+)\s*(?:[x×X*]\s*(\d+))?\s*$/.exec(v)
  const w = m ? Number(m[1]) : NaN
  const h = m ? Number(m[2] ?? m[1]) : NaN
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 8192 || h > 8192) {
    throw new LocalApiError(400, 'validation_failed', msg`尺寸要写成 宽x高 或一个数（1 到 8192）：${v}`, locale)
  }
  return { width: w, height: h }
}

/** Width and height of a PNG (its IHDR), or null when the bytes are not a PNG. */
export function pngSize(data: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (data.length < 24 || sig.some((b, i) => data[i] !== b)) return null
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return { width: dv.getUint32(16), height: dv.getUint32(20) }
}

/** Default file of `bb render`: `<asset stem>-<camera or view param or render>.png` (the name made safe for a file name). */
export function renderFileName(assetName: string, params: Record<string, unknown>): string {
  const lower = assetName.toLowerCase()
  const ext = lower.endsWith('.scene.json') ? '.scene.json' : path.extname(assetName)
  const stem = (ext && ext !== assetName ? assetName.slice(0, -ext.length) : assetName) || 'render'
  const cam = typeof params.camera === 'string' && params.camera.trim() ? params.camera.trim() : ''
  const view = typeof params.view === 'string' && params.view.trim() ? params.view.trim() : ''
  const tag = cam || view || 'render'
  return `${stem}-${tag}.png`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
}

const pngStem = (basePath: string): string => {
  const ext = path.extname(basePath)
  return ext.toLowerCase() === '.png' ? basePath.slice(0, -ext.length) : basePath
}

/** Frame file paths of a sequence: `<base>-000.png` …, three digits or as many as the frame count has. */
export function sequenceFilePaths(basePath: string, count: number): string[] {
  const stem = pngStem(basePath)
  const digits = Math.max(3, String(count).length)
  return Array.from({ length: count }, (_, i) => `${stem}-${String(i).padStart(digits, '0')}.png`)
}

/** The frame list written next to a sequence's frames: `<base>.frames.json`. */
export function framesJsonPath(basePath: string): string {
  return `${pngStem(basePath)}.frames.json`
}

/** A request asks for a sequence when any of `frames`, `range`, `shot` has a value; what the value means is the plugin's. */
export function isSequenceRequest(params: Record<string, unknown>): boolean {
  return ['frames', 'range', 'shot'].some(k => params[k] !== undefined && params[k] !== null && String(params[k]).trim() !== '')
}

/** Most frames one render may have. */
const MAX_RENDER_FRAMES = 10000
/** Most frames MCP hands back as pictures; more need `out`. */
const MCP_INLINE_FRAMES = 24

// Translate only presentation fields. Parameter keys, defaults and enum values are plugin data.
function translatedForm(value: unknown, translate: (s: string) => string): unknown {
  if (Array.isArray(value)) return value.map(v => translatedForm(v, translate))
  if (!value || typeof value !== 'object') return value
  const form: Record<string, unknown> = { ...value }
  for (const key of ['title', 'description', 'x-placeholder']) {
    if (typeof form[key] === 'string') form[key] = translate(form[key])
  }
  for (const key of ['enumNames', 'x-enumNames']) {
    if (Array.isArray(form[key])) form[key] = form[key].map(v => typeof v === 'string' ? translate(v) : v)
  }
  if (form.properties && typeof form.properties === 'object') {
    form.properties = Object.fromEntries(Object.entries(form.properties).map(([k, v]) => [k, translatedForm(v, translate)]))
  }
  for (const key of ['items', 'oneOf', 'anyOf', 'allOf']) {
    if (key in form) form[key] = translatedForm(form[key], translate)
  }
  return form
}

async function translatedList<T extends CreatorInfo | ActionInfo>(ctx: CapContext, list: T[]): Promise<T[]> {
  const { locale } = ctx
  if (!locale || locale === 'zh-CN' || !list.length) return list
  const { plugins } = await ctx.client.plugins.list()
  const byId = new Map(plugins.map(p => [p.id, p]))
  return list.map(item => {
    const plugin = byId.get(item.pluginId)
    if (!plugin?.l10n) return item
    const translate = (s: string) => localizeText(s, locale, plugin.l10n, plugin.sourceLocale)
    return {
      ...item, pluginName: translate(item.pluginName),
      ...('description' in item && typeof item.description === 'string' ? { description: translate(item.description) } : {}),
      ...('title' in item ? {
        title: translate(item.title),
        ...(item.target?.title ? { target: { ...item.target, title: translate(item.target.title) } } : {})
      } : {
        displayName: translate(item.displayName),
        inputs: item.inputs.map(i => i.displayName ? { ...i, displayName: translate(i.displayName) } : i)
      }),
      ...(item.params ? { params: translatedForm(item.params, translate) } : {})
    }
  })
}

/** One line of `build` for one product. */
function productLine(p: ProductResult, locale?: Locale): string {
  if (p.outcome === 'registered') return formatMessage(msg`已登记 ${p.path}`, locale)
  if (p.outcome === 'replaced') return formatMessage(msg`已替换 ${p.path}`, locale)
  if (p.outcome === 'unchanged') return formatMessage(msg`没变 ${p.path}`, locale)
  return formatMessage(msg`没写 ${p.path}：同名的文件不是这份源生成的`, locale)
}

/** A renderer from before the stream, as a stream: everything is drawn first, then handed to the sink. */
function legacyStream(r: Renderer, sequence: boolean): StreamRenderer {
  return async (req, sink) => {
    const given = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''
    const fpsGiven = given(req.params.fps) ? Number(req.params.fps) : NaN
    const fps = Number.isFinite(fpsGiven) && fpsGiven > 0 ? fpsGiven : 12
    const startGiven = given(req.params.time) ? Number(req.params.time) : 0
    const start = Number.isFinite(startGiven) ? startGiven : 0
    let pngs: Uint8Array[]
    if (!sequence) pngs = [await r(req)]
    else if (r.renderSequence) pngs = await r.renderSequence(req)
    else {
      // one picture at a time, each at its own time
      const base = { ...req.params }
      delete base.frames
      delete base.fps
      pngs = []
      const count = given(req.params.frames) ? Number(req.params.frames) : 1
      for (let i = 0; i < count; i++) pngs.push(await r({ ...req, params: { ...base, time: start + i / fps } }))
    }
    if (!pngs.length) return { summary: null }
    await sink.plan({ frames: pngs.length, ...(pngSize(pngs[0]!) ?? { width: req.width, height: req.height }), fps: sequence ? fps : null })
    for (const [i, png] of pngs.entries()) await sink.frame(png, { index: i, time: start + (sequence ? i / fps : 0) })
    return { summary: null }
  }
}

/* ───────────── the capabilities ───────────── */

export const CAPABILITIES: Capability[] = [
  {
    name: 'search', title: '搜索',
    summary: '搜索资产。默认隐藏废弃资产，is:discarded 只查废弃的。查询支持文本语法，例如 stage:runtime format:model tag:宝箱 tris:<5000 folder:props/ name:chest_*.png review:approved is:issue editor:agent:me batch:<批次号> 红色宝箱。'
      + '键前面加减号是排除，可以写多个，例如 -tag:废弃 -folder:explore/ -format:doc；减号对 tag stage format folder name review is by editor method 这些键有效。'
      + 'name: 查文件名：普通文字是文件名里含有它，带 * 或 ? 时是对整个文件名的通配',
    allowUnknownOptions: true,
    args: [
      { name: 'query', kind: 'strings', positional: 'many', description: '查询（文本语法）' },
      {
        name: 'filter', kind: 'json', schema: Filter.extend({
          discarded: Filter.shape.discarded.describe('exclude 默认排除废弃资产，only 只查废弃的，include 包含两者。按 ids 点名时不默认排除')
        }),
        description: '结构化筛选（JSON），盖过文本里的同名条件。discarded 可选 exclude（默认排除废弃资产）、only（只查废弃资产）或 include（全部）。name 是文件名条件的数组，每一条都要符合，写法同 name:；'
          + 'not 是排除，里面 stage format folder name review issue by modifiedBy method 各是一个数组，符合其中任何一个值就排除；排除标签用 tags.none'
      },
      { name: 'sort', kind: 'enum', choices: SORT_KEYS, description: '排序' },
      { name: 'limit', kind: 'number', description: '返回条数（默认 50）' },
      { name: 'cursor', kind: 'string', description: '下一页游标' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const parsed = parseQueryText(strs(a.query).join(' '))
      const filter = { ...parsed.filter, ...((a.filter as object | undefined) ?? {}) }
      const res = await ctx.client.search(lib, {
        ...(parsed.q ? { q: parsed.q } : {}), ...(Object.keys(filter).length ? { filter } : {}),
        ...(str(a.sort) ? { sort: a.sort as never } : {}), limit: num(a.limit) ?? 50, ...(str(a.cursor) ? { cursor: str(a.cursor) } : {})
      })
      return { text: searchText(res, ctx.locale), data: res }
    }
  },
  {
    name: 'get', title: '详情',
    summary: '一个资产的详情：废弃标记、技术信息、出处、两个方向的关系、问题、Agent 摘要。image 为真时附上概览图（MCP）',
    args: [
      { name: 'ref', kind: 'string', positional: 'one', required: true, description: 'GUID 或路径' },
      { name: 'image', kind: 'boolean', description: '附上概览图（只有 MCP 能显示）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const id = await ref(ctx, lib, String(a.ref))
      const [asset, summary] = await Promise.all([ctx.client.assets.get(lib, id), ctx.client.assets.summary(lib, id).catch(() => null)])
      const img = bool(a.image) && summary?.image ? await fetchImage(ctx, summary.image) : null
      const note = overviewNote(summary, !!(bool(a.image) && summary?.image && !img), ctx.locale)
      return { text: `${detailText(asset, summary, ctx.locale)}\n${note}`, data: { asset, summary }, ...(img ? { images: [img] } : {}) }
    }
  },
  {
    name: 'trace', title: '追溯',
    summary: '沿关系追溯：up 看它从哪来，down 看用它做了什么。默认走来源与参考两种关系，每个资产带它的出处和废弃标记',
    args: [
      { name: 'ref', kind: 'string', positional: 'one', required: true, description: 'GUID 或路径' },
      { name: 'direction', kind: 'enum', choices: ['up', 'down', 'both'], description: '方向（默认 up）' },
      { name: 'types', kind: 'strings', description: '关系类型，可重复或用逗号分隔（默认 source,reference）' },
      { name: 'depth', kind: 'number', description: '最大层数（默认 5）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const id = await ref(ctx, lib, String(a.ref))
      const types = strs(a.types)
      const res = await ctx.client.assets.lineage(lib, id, { ...(str(a.direction) ? { direction: a.direction as never } : {}), ...(types.length ? { types } : {}), ...(num(a.depth) ? { depth: num(a.depth) } : {}) })
      return { text: lineageText(res, ctx.locale), data: res }
    }
  },
  {
    name: 'add', title: '登记',
    summary: '登记文件：资产库外的文件上传进来，资产库里已有的文件就地登记；可同时说出阶段、标签、描述、来源与参考、出处。同一次登记的多个文件共用一个批次号。已登记过的文件再登记一次，只写有差别的部分。没给阶段时，回复会说按哪个默认值记成了什么；这个库的默认值看 vocabulary',
    args: [
      { name: 'files', kind: 'strings', positional: 'many', required: true, description: '这台电脑上的文件路径' },
      { name: 'folder', kind: 'string', description: '上传到的文件夹（资产库内的相对路径）' },
      { name: 'name', kind: 'string', description: '写入的文件名（只登记一个文件时）' },
      { name: 'stage', kind: 'enum', choices: STAGES, description: `${STAGE_HELP}。不给时取所在文件夹的默认值，没有文件夹设过就取资产库的默认值，回复里会说记成了什么` },
      { name: 'tags', kind: 'strings', flag: 'tag', description: '标签，可重复或用逗号分隔' },
      { name: 'description', kind: 'string', description: '描述' },
      { name: 'review', kind: 'enum', choices: ['pending', 'exempt'], description: REVIEW_HELP },
      { name: 'source', kind: 'strings', description: '照着它做出来的资产（GUID 或路径），可重复；它变了会提醒' },
      { name: 'reference', kind: 'strings', description: '只是参考过的资产（GUID 或路径），可重复；它变了不提醒' },
      { name: 'role', kind: 'string', description: '来源 / 参考在制作中的角色，例如 参考图、原型稿' },
      { name: 'relations', kind: 'json', schema: z.array(RelationZ), description: '更多关系（JSON 数组）' },
      { name: 'method', kind: 'string', description: '生产方式，例如 ai-generate、manual、slice（有提示词时默认 ai-generate）' },
      { name: 'tool', kind: 'string', description: '工具' },
      { name: 'prompt', kind: 'string', description: '提示词' },
      { name: 'param', kind: 'strings', pairs: true, description: '生产参数 名=值，可重复，例如 model=gpt-image-1 size=1024x1536' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '生产参数（JSON 对象）' },
      { name: 'note', kind: 'string', description: '出处的备注' },
      { name: 'batch', kind: 'string', description: '批次号（默认：多个文件时自动生成一个）' },
      { name: 'views', kind: 'json', schema: ApplyItemZ.shape.views, description: '四视图的格子（JSON）' },
      { name: 'onConflict', kind: 'enum', choices: ON_CONFLICT, description: '上传时目标文件夹里已有同名文件：replace | keep-both | skip' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const files = strs(a.files)
      const role = str(a.role)
      const relations: RelationInput[] = []
      for (const s of strs(a.source)) relations.push({ type: 'source', to: await ref(ctx, lib, s), ...(role ? { role } : {}) })
      for (const s of strs(a.reference)) relations.push({ type: 'reference', to: await ref(ctx, lib, s), ...(role ? { role } : {}) })
      for (const r of (a.relations as Array<z.infer<typeof RelationZ>> | undefined) ?? []) relations.push({ ...r, to: await ref(ctx, lib, r.to) })
      const params = { ...((a.params as Record<string, unknown> | undefined) ?? {}), ...keyValues(strs(a.param), ctx.locale) }
      let provenance: ProvenanceInput | undefined
      if (str(a.method) || str(a.tool) || str(a.prompt) || Object.keys(params).length || str(a.note)) {
        provenance = {
          method: str(a.method) ?? (str(a.prompt) ? 'ai-generate' : 'manual'),
          ...(str(a.tool) ? { tool: str(a.tool) } : {}), ...(str(a.prompt) ? { prompt: str(a.prompt) } : {}),
          ...(Object.keys(params).length ? { params } : {}), ...(str(a.note) ? { note: str(a.note) } : {})
        }
        const batch = str(a.batch) ?? (files.length > 1 ? batchOf(files, provenance) : undefined)
        if (batch) provenance.batch = batch
      }
      const fields = {
        ...(str(a.stage) ? { stage: a.stage as never } : {}), ...(strs(a.tags).length ? { tags: strs(a.tags) } : {}),
        ...(str(a.description) ? { description: str(a.description) } : {}), ...(str(a.review) ? { review: a.review as never } : {}),
        ...(relations.length ? { relations } : {}), ...(provenance ? { provenance } : {}),
        ...(a.views ? { views: a.views as never } : {}), ...(str(a.onConflict) ? { onConflict: a.onConflict as never } : {})
      }
      const acc = await access(ctx, lib)
      const registered: Array<{ file: string; result: RegisterResponse }> = []
      let failed: { file: string; error: { code: string; message: string; details?: Record<string, unknown> }; notRun: string[] } | null = null
      for (const [i, file] of files.entries()) {
        try {
          const abs = absLocal(ctx, file)
          const inLib = acc.local ? relativeToRoot(acc.info.root, abs) : null
          const result = inLib
            ? await ctx.client.assets.register(lib, { ...fields, path: inLib })
            : await ctx.client.assets.register(lib, { ...fields, ...(typeof a.folder === 'string' ? { folder: a.folder } : {}), ...(str(a.name) && files.length === 1 ? { name: str(a.name) } : {}) }, await fileForUpload(abs, ctx.locale))
          registered.push({ file, result })
        } catch (e) {
          // stop at the first failure and say what is already in the library
          const error = e instanceof BowerbirdApiError ? { code: e.code, message: formatMessage(messageOf(e), ctx.locale), ...(e.details ? { details: e.details } : {}) } : { code: 'internal', message: (e as Error)?.message ?? String(e) }
          failed = { file, error, notRun: files.slice(i + 1) }
          break
        }
      }
      const f = failed
      const text = [
        ...registered.map(r => registerText(r.result, r.file, ctx.locale)),
        ...stageNotesText(registered.flatMap(r => (r.result.stage ? [{ path: r.result.asset?.path ?? r.file, note: r.result.stage }] : [])), files.length, false, ctx.locale),
        ...(provenance?.batch ? [formatMessage(msg`批次 ${provenance.batch}`, ctx.locale)] : []),
        ...(f ? [formatMessage(msg`没有登记 ${f.file}：${f.error.message}`, ctx.locale), ...(f.notRun.length ? [formatMessage(msg`没有处理：${joinMessages(f.notRun, msg`、`)}`, ctx.locale)] : []), ...(registered.length ? [formatMessage(msg`已登记的 ${registered.length} 个留在资产库里`, ctx.locale)] : [])] : [])
      ].join('\n')
      return { text, data: { registered, failed: f, ...(provenance?.batch ? { batch: provenance.batch } : {}) }, failed: !!f }
    }
  },
  {
    name: 'apply', title: '按结果写入',
    summary: '说出资产应该有的信息（阶段、标签、描述、废弃标记、出处、来源与参考、四视图、自定义字段），只写有差别的部分；同样的清单重跑不会多写。discarded 设为 true 标为废弃，false 取消废弃，{ "note": "…" } 标为废弃并写备注。dryRun 只比较不写入。第一次给一个文件记信息又没写阶段时，回复会说按哪个默认值记成了什么；写的阶段和所在文件夹的默认值不同时也会提一句。命令行读一份 JSONL 清单（每行一项），也可以读 JSON 数组；- 表示标准输入',
    args: [
      { name: 'file', kind: 'string', positional: 'one', only: 'cli', description: 'JSONL / JSON 清单文件，- 表示标准输入' },
      { name: 'items', kind: 'json', schema: z.array(ApplyItemZ), description: '清单（JSON 数组），每项用 id 或 path 指明资产' },
      { name: 'dryRun', kind: 'boolean', description: '试运行：列出会改什么，不写入' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const raw = [...(str(a.file) ? readManifest(ctx, str(a.file)!) : []), ...((a.items as unknown[] | undefined) ?? [])]
      if (!raw.length) throw new LocalApiError(400, 'validation_failed', msg`清单是空的：给出清单文件或 items`, ctx.locale)
      const { items, errors } = await normalizeItems(ctx, lib, raw)
      const res = await applyAll(ctx, lib, items, errors, bool(a.dryRun))
      return { text: applyText(res, ctx.locale), data: res, failed: res.results.some(r => r.error) }
    }
  },
  {
    name: 'tag', title: '标签',
    summary: '给资产加上或去掉标签（只写有差别的部分）',
    args: [
      { name: 'refs', kind: 'strings', positional: 'many', required: true, description: 'GUID 或路径' },
      { name: 'add', kind: 'strings', description: '加上的标签，可重复或用逗号分隔' },
      { name: 'remove', kind: 'strings', description: '去掉的标签，可重复或用逗号分隔' }
    ],
    async run(ctx, a) {
      if (!strs(a.add).length && !strs(a.remove).length) throw new LocalApiError(400, 'validation_failed', msg`用 --add 或 --remove 给出标签`, ctx.locale)
      const lib = await ctx.library()
      const items: ApplyItem[] = []
      for (const r of strs(a.refs)) items.push({ id: await ref(ctx, lib, r), tags: { ...(strs(a.add).length ? { add: strs(a.add) } : {}), ...(strs(a.remove).length ? { remove: strs(a.remove) } : {}) } })
      const res = await applyAll(ctx, lib, items, new Map(), false)
      return { text: applyText(res, ctx.locale), data: res, failed: res.results.some(r => r.error) }
    }
  },
  {
    name: 'retarget', title: '更换关系的对方',
    summary: '把指向一个资产的关系全部换成指向另一个资产。默认只预览，apply 为真才执行',
    args: [
      { name: 'from', kind: 'string', required: true, description: '原来的对方（GUID 或路径）' },
      { name: 'to', kind: 'string', required: true, description: '新的对方（GUID 或路径）' },
      { name: 'types', kind: 'strings', description: '只换这些关系类型' },
      { name: 'apply', kind: 'boolean', description: '执行（默认只预览）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const [from, to] = await Promise.all([ref(ctx, lib, String(a.from)), ref(ctx, lib, String(a.to))])
      const types = strs(a.types)
      const r = await ctx.client.relations.retarget(lib, { from, to, ...(types.length ? { types } : {}), dryRun: !bool(a.apply) })
      const lines = [formatMessage(msg`${r.applied ? msg`已更换` : msg`预览（没有执行；加上 apply 执行）`}：${r.affected.length} 条关系`, ctx.locale)]
      for (const x of r.affected) lines.push(`  ${x.assetId} ${x.assetName} ${x.type}${x.slot ? `(${x.slot})` : ''}`)
      return { text: lines.join('\n'), data: r }
    }
  },
  {
    name: 'export', title: '取出文件',
    summary: '资产的文件在哪：在服务所在的电脑上给本地路径，否则给下载地址。给出 to 时把资产（withDeps 时连同依赖，按文件里写的名字）复制到那个目录',
    args: [
      { name: 'refs', kind: 'strings', positional: 'many', required: true, description: 'GUID 或路径' },
      { name: 'to', kind: 'string', description: '复制到的目录' },
      { name: 'withDeps', kind: 'boolean', description: '连同依赖（例如模型的贴图）' },
      { name: 'flat', kind: 'boolean', description: '不保留文件夹结构' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const ids = await Promise.all(strs(a.refs).map(r => ref(ctx, lib, r)))
      const req = { ids, withDeps: bool(a.withDeps), layout: bool(a.flat) ? 'flat' as const : 'keep' as const }
      const acc = await access(ctx, lib)
      if (str(a.to)) {
        const dir = absLocal(ctx, str(a.to)!)
        if (acc.local) {
          const res = await (await ctx.client.exports.run(lib, { ...req, dir })).json() as { written: number; dir: string; bytes: number }
          return { text: formatMessage(msg`已导出 ${res.written} 个文件（${res.bytes} 字节）到 ${res.dir}`, ctx.locale), data: res }
        }
        const r = await downloadExport(ctx.client, lib, req, dir, ctx.locale)
        return { text: formatMessage(msg`已下载 ${r.written} 个文件（${r.bytes} 字节）到 ${dir}\n${exportPlanText(r.plan, ctx.locale)}`, ctx.locale), data: { written: r.written, dir, bytes: r.bytes, files: r.plan.files } }
      }
      const where = (x: Pick<AssetDetail, 'id' | 'path'>) => {
        const p = localPathOf(acc.info, x)
        return acc.local && fs.existsSync(p) ? p : new URL(ctx.client.assets.fileUrl(lib, x.id, true), ctx.baseUrl).href
      }
      const lines: string[] = []
      const out: Array<{ id: string; at: string; deps?: Array<{ path: string; assetId: string; at: string }> }> = []
      for (const id of ids) {
        const asset = await ctx.client.assets.get(lib, id)
        const entry: (typeof out)[number] = { id, at: where(asset) }
        lines.push(formatMessage(msg`${acc.local ? msg`路径` : msg`地址`}：${entry.at}`, ctx.locale))
        if (req.withDeps) {
          const plan = await ctx.client.exports.plan(lib, { ...req, ids: [id] })
          const deps = plan.files.filter(f => f.dependency)
          const depIds = [...new Set(deps.map(d => d.assetId))]
          const found = depIds.length ? (await ctx.client.search(lib, { filter: { ids: depIds, includeAuxiliary: true, review: [...ALL_REVIEW] }, limit: Math.min(1000, depIds.length) })).items : []
          const byId = new Map(found.map(s => [s.id, s]))
          entry.deps = deps.map(f => ({ path: f.path, assetId: f.assetId, at: byId.get(f.assetId) ? where(byId.get(f.assetId)!) : new URL(ctx.client.assets.fileUrl(lib, f.assetId, true), ctx.baseUrl).href }))
          for (const d of entry.deps) lines.push(formatMessage(msg`  依赖 ${d.path} ← ${d.assetId}：${d.at}`, ctx.locale))
          if (deps.some(f => f.fromFile)) lines.push(formatMessage(msg`  提示：有的依赖存放的名字和文件里写的不同；用 to 导出时按文件里写的名字写出`, ctx.locale))
        }
        out.push(entry)
      }
      return { text: lines.join('\n'), data: out }
    }
  },
  {
    name: 'render', title: '出图',
    summary: '用这台电脑上的无界面浏览器，按查看器的同一套代码给一个资产出一张 PNG 或连续多帧 PNG（只读，不登记、不改缩略图）。整段在一个页面里画，每画好一帧就写盘；多帧时另写一份 <名字>.frames.json，记着每帧的文件、时刻、分镜和镜头。'
      + 'params 交给格式插件，模型/场景插件认 lookdev、camera（已保存镜头：场景写镜头物体的路径，如 镜头/wide，只有一个物体叫这个名字时可只写名字；单模型写镜头名；不可与 view/projection 同用）、view（front | three-quarter | side | back | top）、projection、clip、time（秒，驱动动画和着色器时间）、channel、background、'
      + 'frames（1..10000 连续出帧）、fps、range（场景时间轴的一段）、shot（分镜名）。MCP 不给 out 时直接交回图片，最多 24 帧；更多帧要给 out',
    args: [
      { name: 'ref', kind: 'string', positional: 'one', required: true, description: 'GUID 或路径' },
      { name: 'size', kind: 'string', description: '尺寸：宽x高，或一个数（正方形）；不给时 1024x1024，场景可用它自己的默认尺寸' },
      { name: 'out', kind: 'string', description: '写到这台电脑上的哪里：文件路径，或已有的文件夹（也可以用 / 结尾表示文件夹，里面用默认名字）。默认当前目录的 <资产名>-<camera|view|render>.png；多帧时加 -000 序号，并写 <名字>.frames.json' },
      { name: 'param', kind: 'strings', pairs: true, only: 'cli', description: '交给格式插件的参数 名=值，可重复，例如 camera=lakeside 或 frames=24' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '交给格式插件的参数（JSON 对象），例如 {"camera":"lakeside","lookdev":"builtin:studio"}' }
    ],
    async run(ctx, a) {
      const sizeGiven = str(a.size) !== undefined
      const { width, height } = parseSize(str(a.size), ctx.locale)
      const params = { ...((a.params as Record<string, unknown> | undefined) ?? {}), ...keyValues(strs(a.param), ctx.locale) }
      const lib = await ctx.library()
      const id = await ref(ctx, lib, String(a.ref))
      const asset = await ctx.client.assets.get(lib, id)
      if (!ctx.renderer) throw new LocalApiError(503, 'unavailable', msg`这里不能出图：没有接上这台电脑的浏览器`, ctx.locale)
      const who = msg`插件 ${asset.plugin ?? asset.format}`
      const sequence = isSequenceRequest(params)
      if (params.frames !== undefined && params.frames !== null && String(params.frames).trim() !== '') {
        const n = Number(params.frames)
        if (!Number.isInteger(n) || n < 1 || n > MAX_RENDER_FRAMES) throw new LocalApiError(422, 'render_failed', msg`参数 frames 只能是 1..${MAX_RENDER_FRAMES} 的整数`, ctx.locale)
      }
      // MCP without out answers pictures, so it can take only a few: refused as soon as the count is known
      const out = str(a.out)
      const toFiles = ctx.surface === 'cli' || out !== undefined
      const tooManyInline = () => new LocalApiError(400, 'validation_failed', msg`超过 ${MCP_INLINE_FRAMES} 帧要给 out（输出目录）`, ctx.locale)
      if (!toFiles && Number(params.frames) > MCP_INLINE_FRAMES) throw tooManyInline()
      let base = path.join(ctx.cwd, renderFileName(asset.name, params))
      if (out !== undefined) {
        const abs = absLocal(ctx, out)
        const folder = /[\\/]$/.test(out) || fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory()
        base = folder ? path.join(abs, renderFileName(asset.name, params)) : abs
      }

      let plan: Parameters<StreamSink['plan']>[0] | null = null
      let single = false
      let files: string[] = []
      const frames: Array<{ file: string; index: number; time: number; shot?: string; camera?: string }> = []
      const pngs: Uint8Array[] = []
      let bytes = 0
      const sink: StreamSink = {
        async plan(p) {
          if (p.frames > MAX_RENDER_FRAMES) throw new LocalApiError(422, 'render_failed', msg`一次最多 ${MAX_RENDER_FRAMES} 帧，这次要 ${p.frames} 帧`, ctx.locale)
          if (!toFiles && p.frames > MCP_INLINE_FRAMES) throw tooManyInline()
          plan = p
          single = p.frames === 1 && !sequence
          files = single ? [base] : sequenceFilePaths(base, p.frames)
          if (toFiles) await fs.promises.mkdir(path.dirname(base), { recursive: true })
        },
        async frame(png, info) {
          const p = plan
          if (!p) throw new LocalApiError(422, 'render_failed', msg`${who} 没有先给出图计划就交了帧`, ctx.locale)
          const i = frames.length
          if (i >= p.frames) throw new LocalApiError(422, 'render_failed', msg`${who} 交回的帧比出图计划的 ${p.frames} 帧多`, ctx.locale)
          const size = pngSize(png)
          if (!size) throw new LocalApiError(422, 'render_failed', msg`${who} 给出的不是 PNG`, ctx.locale)
          if (size.width !== p.width || size.height !== p.height) {
            throw new LocalApiError(422, 'render_failed', msg`${who} 交回的第 ${i + 1} 帧是 ${size.width}×${size.height}，出图计划是 ${p.width}×${p.height}`, ctx.locale)
          }
          if (toFiles) await fs.promises.writeFile(files[i]!, png)
          else pngs.push(png)
          bytes += png.byteLength
          frames.push({ file: path.basename(files[i]!), index: i, time: info.time, ...(info.shot ? { shot: info.shot } : {}), ...(info.camera ? { camera: info.camera } : {}) })
        }
      }
      const stream = ctx.renderer.renderStream ?? legacyStream(ctx.renderer, sequence)
      const { summary } = await stream({ baseUrl: ctx.baseUrl, library: lib, id, width, height, params, sizeGiven }, sink)
      const done = plan as Parameters<StreamSink['plan']>[0] | null
      if (!done || !frames.length) throw new LocalApiError(422, 'render_failed', msg`${who} 没有给出图片`, ctx.locale)
      if (frames.length < done.frames) throw new LocalApiError(422, 'render_failed', msg`${who} 只交回了 ${frames.length} 帧，出图计划是 ${done.frames} 帧`, ctx.locale)

      const said = [...(summary?.lines ?? []), ...(summary?.warnings ?? []).map(w => formatMessage(msg`提醒：${w}`, ctx.locale))]
      const data: Record<string, unknown> = { id, name: asset.name, width: done.width, height: done.height, frames: frames.length, fps: done.fps, bytes, params }
      if (!toFiles) {
        const head = single
          ? formatMessage(msg`已出图 ${done.width}×${done.height}：${asset.name}`, ctx.locale)
          : formatMessage(msg`已出图 ${frames.length} 帧（${done.width}×${done.height}${done.fps ? msg`，${done.fps} fps` : ''}）：${asset.name}`, ctx.locale)
        return {
          text: [head, ...said].join('\n'),
          data: { ...data, summary: summary ?? null },
          images: pngs.map(p => ({ data: Buffer.from(p).toString('base64'), mimeType: 'image/png' }))
        }
      }
      if (single) return { text: [...said, files[0]!].join('\n'), data: { ...data, path: files[0]!, summary: summary ?? null } }
      const framesJson = framesJsonPath(base)
      const list = { asset: asset.name, width: done.width, height: done.height, fps: done.fps, frames, summary: summary ?? null }
      await fs.promises.writeFile(framesJson, JSON.stringify(list, null, 2) + '\n')
      const where = formatMessage(msg`${frames.length} 帧写到 ${path.dirname(files[0]!)}（${frames[0]!.file} … ${frames.at(-1)!.file}），帧清单：${framesJson}`, ctx.locale)
      return { text: [...said, where].join('\n'), data: { ...data, paths: files, framesJson, summary: summary ?? null } }
    }
  },
  {
    name: 'build', title: '生成成品',
    summary: '会写资产库：在这个资产旁边登记或替换由它生成的文件，不删任何东西。用这台电脑上的无界面浏览器，按格式插件的网页代码把一个资产生成为一个或多个文件（成品，例如模型源生成的 GLB）。'
      + '先扫描这个资产所在的文件夹；同名的文件不存在就登记，带指向这个资产的来源关系、和它相同的归属关系、出处 <插件标识>/build；已有而且是它生成的，内容不同才替换，并更新来源关系记的指纹；已有但不是它生成的就不写，并报错。'
      + 'params 原样交给格式插件。只看不写用 bb render',
    args: [
      { name: 'ref', kind: 'string', positional: 'one', required: true, description: 'GUID 或路径' },
      { name: 'param', kind: 'strings', pairs: true, only: 'cli', description: '交给格式插件的参数 名=值，可重复' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '交给格式插件的参数（JSON 对象）' }
    ],
    async run(ctx, a) {
      const params = { ...((a.params as Record<string, unknown> | undefined) ?? {}), ...keyValues(strs(a.param), ctx.locale) }
      const lib = await ctx.library()
      const id = await ref(ctx, lib, String(a.ref))
      const asset = await ctx.client.assets.get(lib, id)
      if (!ctx.renderer?.build) throw new LocalApiError(503, 'unavailable', msg`这里不能生成成品：没有接上这台电脑的浏览器`, ctx.locale)
      // what is on disk now: an edited source, a product changed or removed by hand (as `rescan` does)
      await ctx.client.libraries.rescan(lib, { path: asset.path })
      const built = await ctx.renderer.build({ baseUrl: ctx.baseUrl, library: lib, id, params, ...(ctx.actorHeader ? { actorHeader: ctx.actorHeader } : {}) })
      const products = await writeProducts(ctx.client, lib, id, built.files, { method: `${asset.plugin ?? asset.format}/build` })
      const summary = built.summary ?? null
      const said = [...(summary?.lines ?? []), ...(summary?.warnings ?? []).map(w => formatMessage(msg`提醒：${w}`, ctx.locale))]
      return {
        text: [...said, ...products.map(p => productLine(p, ctx.locale))].join('\n'),
        data: { id, name: asset.name, params, summary, products },
        failed: products.some(p => p.outcome === 'refused')
      }
    }
  },
  {
    name: 'health', title: '完整性问题',
    summary: '收工前自查。列出完整性问题：断链、文件缺失、重复身份、上游已更新、处理失败、缺少插件等；后面附一段提示：哪些资产的阶段和所在文件夹的默认值不同（只是提示，不是问题；给了 type、或 level 里不含 info 时不附）',
    args: [
      { name: 'type', kind: 'strings', choices: ISSUE_TYPES, description: `问题类型，可重复：${ISSUE_TYPES.join(' ')}` },
      { name: 'level', kind: 'strings', choices: ISSUE_LEVELS, description: `级别，可重复：${ISSUE_LEVELS.join(' ')}` },
      { name: 'ref', kind: 'string', description: '只看这个资产的问题（GUID 或路径）' },
      { name: 'includeDiscarded', kind: 'boolean', description: '包括废弃资产身上的问题' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      for (const t of strs(a.type)) if (!(ISSUE_TYPES as readonly string[]).includes(t)) throw new LocalApiError(400, 'validation_failed', msg`没有这种问题类型：${t}`, ctx.locale)
      for (const t of strs(a.level)) if (!(ISSUE_LEVELS as readonly string[]).includes(t)) throw new LocalApiError(400, 'validation_failed', msg`没有这个级别：${t}`, ctx.locale)
      const assetId = str(a.ref) ? await ref(ctx, lib, str(a.ref)!) : undefined
      const res = await ctx.client.issues.list(lib, { ...(strs(a.type).length ? { type: strs(a.type) as never } : {}), ...(strs(a.level).length ? { level: strs(a.level) as never } : {}), ...(assetId ? { assetId } : {}), ...(bool(a.includeDiscarded) ? { includeDiscarded: true } : {}) })
      // the stage hint is not an issue (ADR-092): it follows the list unless the filters leave the hint level out;
      // a server from before it has no such endpoint, and then there is simply no hint
      let differing: StageDifferences | null = null
      if (!strs(a.type).length && (!strs(a.level).length || strs(a.level).includes('info'))) {
        differing = await ctx.client.folders.differing(lib, assetId ? { assetId } : {}).catch(() => null)
      }
      return { text: [issuesText(res, ctx.locale), ...(differing ? stageDifferencesText(differing, ctx.locale) : [])].join('\n'), data: differing ? { ...res, stageDifferences: differing } : res }
    }
  },
  {
    name: 'resolve', title: '处理问题', mcp: false,
    summary: '对问题执行一种处理：按标识逐条，或按类型处理可见问题，例如 --type stale-upstream --action acknowledge',
    args: [
      { name: 'ids', kind: 'strings', positional: 'many', description: '问题标识（bb health 列出的）' },
      { name: 'type', kind: 'enum', choices: ISSUE_TYPES, description: '这一类的可见问题' },
      { name: 'includeDiscarded', kind: 'boolean', description: '按类型处理时也包括废弃资产上的问题' },
      { name: 'action', kind: 'string', required: true, description: '处理方式，例如 acknowledge、ignore、remove-relation、confirm' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '处理的参数（JSON）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const ids = strs(a.ids)
      if (!ids.length && !str(a.type)) throw new LocalApiError(400, 'validation_failed', msg`给出问题标识，或用 --type 指定一类问题`, ctx.locale)
      const r = await ctx.client.issues.resolveMany(lib, { action: String(a.action), ...(a.params ? { params: a.params as Record<string, unknown> } : {}), ...(ids.length ? { ids } : { type: a.type as never, includeDiscarded: bool(a.includeDiscarded) }) })
      const lines = [formatMessage(msg`已处理 ${r.resolved.length} 条${r.failed.length ? msg`，${r.failed.length} 条没有处理` : ''}`, ctx.locale), ...r.failed.map(f => formatMessage(msg`  × ${f.id}：${f.message}`, ctx.locale))]
      return { text: lines.join('\n'), data: r, failed: r.failed.length > 0 }
    }
  },
  {
    name: 'changes', title: '我这次改了什么',
    summary: '列出某个执行者最后修改过信息的资产，以及要提交的文件（资产文件与它的 .bmeta）。按最后修改者与时间查，没有元数据文件的资产不在其中',
    args: [
      { name: 'by', kind: 'string', description: '执行者，例如 agent:me；只写 agent 匹配所有 Agent（默认：当前的执行者）' },
      { name: 'since', kind: 'string', description: `从什么时候起：ISO 时间，或 ${WHEN_VALUES.join(' / ')}` },
      { name: 'folder', kind: 'string', description: '只看这个文件夹' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const by = str(a.by) ?? ctx.actor
      if (!by) throw new LocalApiError(400, 'validation_failed', msg`用 --by 指定执行者（或设置 BOWERBIRD_ACTOR / --name）`, ctx.locale)
      const since = str(a.since)
      const modified = !since ? undefined : (WHEN_VALUES as readonly string[]).includes(since) ? parseQueryText(`when:${since}`).filter.modified : { after: since }
      const items: import('@bowerbird/schema').AssetSummary[] = []
      let cursor: string | null | undefined = null
      do {
        const res = await ctx.client.search(lib, { filter: { modifiedBy: by, includeAuxiliary: true, discarded: 'include', review: [...ALL_REVIEW], ...(modified ? { modified } : {}), ...(str(a.folder) ? { folder: str(a.folder) } : {}) }, sort: 'modified', limit: 1000, ...(cursor ? { cursor } : {}) })
        items.push(...res.items)
        cursor = res.items.length ? res.cursor : null
      } while (cursor && items.length < 10_000)
      const files = items.flatMap(s => [s.path, ...(s.metaPath ? [s.metaPath] : [])])
      const text = [formatMessage(msg`${by} 改过 ${items.length} 个资产${since ? msg`（${since} 起）` : ''}`, ctx.locale), ...items.map(item => summaryLine(item, ctx.locale)), ...(files.length ? [formatMessage(msg`要提交的文件：`, ctx.locale), ...files.map(f => '  ' + f)] : [])].join('\n')
      return { text, data: { by, items, files } }
    }
  },
  {
    name: 'rescan', title: '扫描',
    summary: '扫描资产库（或其中一个文件夹），让外部的改动进来',
    args: [{ name: 'path', kind: 'string', positional: 'one', description: '只扫描这个文件夹（资产库内的相对路径）' }],
    async run(ctx, a) {
      const lib = await ctx.library()
      await ctx.client.libraries.rescan(lib, str(a.path) ? { path: str(a.path) } : {})
      return { text: formatMessage(msg`已开始扫描${str(a.path) ? ` ${str(a.path)}` : ''}`, ctx.locale), data: { started: true, path: str(a.path) ?? null } }
    }
  },
  {
    name: 'version-store', title: '版本库状态',
    summary: '看资产库在用哪个版本插件、它的状态（有没有还没提交的改动、合并冲突、服务器连不连得上）、最近一次没能存成版本的原因，以及能不能同步',
    args: [],
    async run(ctx) {
      const lib = await ctx.library()
      const v = await ctx.client.libraries.versionStore(lib)
      if (!v.store) return { text: formatMessage(msg`没有启用版本插件：只有资产里的版本记录，旧版本的内容看不了`, ctx.locale), data: v }
      const lines = [formatMessage(msg`版本插件：${v.store.displayName}（${v.store.id}）${v.unused.length ? msg`；同时启用了 ${joinMessages(v.unused, msg`、`)}，没有生效` : ''}`, ctx.locale)]
      if (v.status) lines.push(formatMessage(msg`状态：${v.status.message ?? (v.status.ready ? msg`可用` : msg`还不能用`)}${v.status.dirty ? msg`（有还没提交的改动）` : ''}`, ctx.locale))
      if (v.statusError) lines.push(formatMessage(msg`状态读不出来：${v.statusError}`, ctx.locale))
      if (v.failed) lines.push(formatMessage(msg`最近一次没能存成版本（${v.failed.at}）：${v.failed.error}`, ctx.locale), formatMessage(msg`  ${v.failed.paths} 个文件等着；解决以后用 bb resolve version-commit-failed --action retry 再试，下一次改动也会再试`, ctx.locale))
      if (v.canSync) lines.push(formatMessage(msg`可以同步：bb sync`, ctx.locale))
      return { text: lines.join('\n'), data: v, failed: !!v.failed }
    }
  },
  {
    name: 'sync', title: '同步版本',
    summary: '把版本库和它的服务器同步：只有服务器有新版本时拉下来，只有这台电脑有时推上去；两边都有时什么都不做并说明怎么合并。先把还没提交的改动提交。只有托管在服务器上的版本库能同步',
    args: [],
    async run(ctx) {
      const lib = await ctx.library()
      const r = await ctx.client.libraries.syncVersionStore(lib)
      if (r.conflicts.length) return { text: [formatMessage(msg`没有同步：`, ctx.locale), ...r.conflicts.map(c => `  ${c}`)].join('\n'), data: r, failed: true }
      const text = r.pulled || r.pushed ? formatMessage(msg`已同步：${joinMessages([r.pulled ? msg`拉下 ${r.pulled} 个版本` : '', r.pushed ? msg`推上 ${r.pushed} 个版本` : ''].filter(Boolean), msg`，`)}`, ctx.locale) : formatMessage(msg`已经是最新的，没有要同步的`, ctx.locale)
      return { text, data: r }
    }
  },
  {
    name: 'rm', title: '移入回收站', mcp: false,
    summary: '把资产（文件和 .bmeta）移入回收站。清理废弃资产时改接来源、去掉参考，仍在使用的会跳过，除非加 --force',
    args: [
      { name: 'refs', kind: 'strings', positional: 'many', description: 'GUID 或路径。清理全部废弃资产用 --discarded --all' },
      { name: 'discarded', kind: 'boolean', description: '只清理废弃资产，可以用 GUID 或路径限定范围' },
      { name: 'all', kind: 'boolean', description: '和 --discarded 一起用，清理全部废弃资产，不能同时指定资产' },
      { name: 'dryRun', kind: 'boolean', description: '和 --discarded 一起用，预演清理，不写入' },
      { name: 'force', kind: 'boolean', description: '被引用时也移入回收站' }
    ],
    async run(ctx, a) {
      const refs = strs(a.refs)
      if (bool(a.all) && (!bool(a.discarded) || refs.length)) throw new LocalApiError(400, 'validation_failed', msg`--all 只能和 --discarded 一起用，不能同时指定资产`, ctx.locale)
      if (bool(a.discarded) && !refs.length && !bool(a.all)) throw new LocalApiError(400, 'validation_failed', msg`请指定要清理的资产，清理全部请用 --discarded --all`, ctx.locale)
      if (!bool(a.discarded)) {
        if (bool(a.dryRun)) throw new LocalApiError(400, 'validation_failed', msg`--dry-run 需要和 --discarded 一起用`, ctx.locale)
        if (!refs.length) throw new LocalApiError(400, 'validation_failed', msg`给出要移入回收站的资产，或用 --discarded 清理废弃资产`, ctx.locale)
      }
      const lib = await ctx.library()
      if (bool(a.discarded)) {
        const ids = await Promise.all(refs.map(r => ref(ctx, lib, r)))
        const res = await ctx.client.discarded.clean(lib, {
          ...(refs.length ? { ids } : {}), dryRun: bool(a.dryRun), force: bool(a.force)
        })
        const lines = [formatMessage(res.dryRun
          ? msg`预演：会移入回收站 ${res.trashed} 个，改接 ${res.rewired} 条来源，跳过 ${res.skipped} 个`
          : msg`已移入回收站 ${res.trashed} 个，改接 ${res.rewired} 条来源，跳过 ${res.skipped} 个`, ctx.locale)]
        for (const reason of res.reasons) {
          const users = reason.usedBy.map(u => `${u.path} (${u.type}, ${u.id})`)
          const paths = joinMessages(users, msg`、`)
          lines.push(formatMessage(reason.reason === 'cycle'
            ? msg`跳过 ${reason.path}，改接来源会成环：${paths}`
            : reason.reason === 'parked' ? msg`跳过 ${reason.path}，下游文件缺失且原路径已被占用：${paths}`
              : msg`跳过 ${reason.path}，仍在使用它的资产：${paths}`, ctx.locale))
        }
        return { text: lines.join('\n'), data: res }
      }
      const done: Array<{ id: string; trashId: string; referrers: string[] }> = []
      const failed: Array<{ ref: string; code: string; message: string; details?: Record<string, unknown> }> = []
      for (const r of strs(a.refs)) {
        try {
          const id = await ref(ctx, lib, r)
          done.push({ id, ...(await ctx.client.assets.remove(lib, id, bool(a.force))) })
        } catch (e) {
          if (!(e instanceof BowerbirdApiError)) throw e
          failed.push({ ref: r, code: e.code, message: formatMessage(messageOf(e), ctx.locale), ...(e.details ? { details: e.details } : {}) })
        }
      }
      const text = [
        ...done.map(d => formatMessage(msg`已移入回收站 ${d.id}${d.referrers.length ? msg`（仍被 ${d.referrers.length} 个资产引用）` : ''}`, ctx.locale)),
        ...failed.map(f => formatMessage(msg`没有删除 ${f.ref}：${f.message}${f.code === 'referenced' ? msg`（确认要删除请加 --force）` : ''}`, ctx.locale))
      ].join('\n')
      return { text, data: { trashed: done, failed }, failed: failed.length > 0 }
    }
  },
  {
    name: 'untrack', title: '移出资产库', mcp: false,
    summary: '移出资产库、不动文件：资产的 .bmeta 移入回收站（可以恢复），文件留在原处，之后只是一个被看见的文件。不想再看见它，把它写进 .bbignore',
    args: [{ name: 'refs', kind: 'strings', positional: 'many', required: true, description: 'GUID 或路径' }],
    async run(ctx, a) {
      const lib = await ctx.library()
      const done: Array<{ id: string; trashId: string | null; referrers: string[] }> = []
      const failed: Array<{ ref: string; message: string }> = []
      for (const r of strs(a.refs)) {
        try {
          const id = await ref(ctx, lib, r)
          done.push({ id, ...(await ctx.client.assets.untrack(lib, id)) })
        } catch (e) { failed.push({ ref: r, message: errorText(e, ctx.locale) }) }
      }
      const text = [
        ...done.map(d => formatMessage(msg`已移出 ${d.id}${d.trashId ? msg`，.bmeta 在回收站` : ''}${d.referrers.length ? msg`（${d.referrers.length} 个资产的关系现在指向不在的资产）` : ''}`, ctx.locale)),
        ...failed.map(f => formatMessage(msg`没有移出 ${f.ref}：${f.message}`, ctx.locale))
      ].join('\n')
      return { text, data: { untracked: done, failed }, failed: failed.length > 0 }
    }
  },
  {
    name: 'create', title: '创建',
    summary: '用创建插件生成资产：不给创建方式时列出可用的；给出时发起一次运行（支持 --delivery auto|pick、--wait、--dry-run、--replace）；给出 job 时查看进度或配合 --pick 挑选候选',
    args: [
      { name: 'creator', kind: 'string', positional: 'one', description: '创建方式标识（插件标识:方式）' },
      { name: 'param', kind: 'strings', pairs: true, description: '参数 名=值，可重复' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '参数（JSON 对象）' },
      { name: 'input', kind: 'strings', description: '输入 角色=资产（GUID 或路径）或 角色=candidate://任务ID/候选ID，可重复。候选会在运行前定稿' },
      { name: 'folder', kind: 'string', description: '产出放到的文件夹' },
      { name: 'delivery', kind: 'enum', choices: ['auto', 'pick'] as const, description: '交付模式：auto 直接入库待审，pick 暂存候选待挑选' },
      { name: 'replace', kind: 'string', description: '替换已有资产的内容（GUID 或路径，保留原 GUID）' },
      { name: 'dryRun', kind: 'boolean', flag: 'dry-run', description: '仅校验参数并返回脱敏请求预览，不调用外部服务' },
      { name: 'wait', kind: 'boolean', description: '等待任务完成、进入等待挑选或失败后返回' },
      { name: 'job', kind: 'string', description: '查看或操作指定任务（任务标识）' },
      { name: 'pick', kind: 'strings', description: '配合 job：挑选要入库的候选标识（cid），可重复' },
      { name: 'discardOthers', kind: 'boolean', flag: 'discard-others', description: '配合 pick：入库后清理未选中的临时候选文件' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const jobId = str(a.job)
      const picks = strs(a.pick)
      if (jobId) {
        if (picks.length) {
          const replaceAssetId = str(a.replace) ? await ref(ctx, lib, str(a.replace)!) : undefined
          const r = await ctx.client.jobs.pick(lib, jobId, {
            cids: picks,
            ...(typeof a.folder === 'string' ? { folder: a.folder } : {}),
            ...(replaceAssetId ? { replaceAssetId } : {}),
            discardOthers: a.discardOthers === true
          })
          const names = joinMessages(r.assets.map(x => `${x.name} (${x.id})`), msg`、`)
          return { text: formatMessage(msg`已挑选入库 ${r.assets.length} 个资产：${names}\n${jobText(r.job, ctx.locale)}`, ctx.locale), data: r }
        }
        const j = await ctx.client.jobs.get(lib, jobId)
        if (j.status === 'waiting-pick') {
          const c = await ctx.client.jobs.candidates(lib, jobId)
          const list = c.candidates.map(x => `  - ${x.cid}: ${x.label} (${x.kind}, ${x.mime})`).join('\n')
          return { text: formatMessage(msg`${jobText(j, ctx.locale)}\n候选（${c.candidates.length}）：\n${list}`, ctx.locale), data: { job: j, candidates: c.candidates } }
        }
        return { text: jobText(j, ctx.locale), data: j }
      }
      if (!str(a.creator)) {
        const creators = await translatedList(ctx, (await ctx.client.creators.list(lib)).creators)
        return { text: creatorsText(creators, ctx.locale), data: creators }
      }
      const inputs = await Promise.all(strs(a.input).map(async kv => {
        const i = kv.indexOf('=')
        if (i <= 0) throw new LocalApiError(400, 'validation_failed', msg`输入要写成 角色=资产：${kv}`, ctx.locale)
        const role = kv.slice(0, i)
        const value = kv.slice(i + 1)
        if (value.startsWith('candidate://')) {
          const parts = value.slice('candidate://'.length).split('/')
          if (parts.length !== 2 || !parts[0] || !parts[1]) throw new LocalApiError(400, 'validation_failed', msg`候选引用需要任务 ID 和候选 ID`, ctx.locale)
          return { role, candidateRef: { jobId: decodeURIComponent(parts[0]), cid: decodeURIComponent(parts[1]) } }
        }
        return { role, id: await ref(ctx, lib, value) }
      }))
      const params = { ...((a.params as Record<string, unknown> | undefined) ?? {}), ...keyValues(strs(a.param), ctx.locale) }
      const delivery = str(a.delivery) as 'auto' | 'pick' | undefined
      const replaceAssetId = str(a.replace) ? await ref(ctx, lib, str(a.replace)!) : undefined
      const dryRun = a.dryRun === true
      let job = await ctx.client.creators.run(lib, str(a.creator)!, {
        params,
        inputs,
        ...(typeof a.folder === 'string' ? { folder: a.folder } : {}),
        ...(delivery ? { delivery } : {}),
        ...(replaceAssetId ? { replaceAssetId } : {}),
        ...(dryRun ? { dryRun: true } : {})
      })
      if (dryRun) return { text: formatMessage(job.messageI18n ?? job.message ?? '', ctx.locale), data: job }
      const shouldWait = a.wait === true || ctx.temporaryService
      if (shouldWait) {
        const deadline = Date.now() + 6 * 60_000
        while ((job.status === 'queued' || job.status === 'running') && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 150))
          job = await ctx.client.jobs.get(lib, job.id)
        }
        if (job.status === 'waiting-pick') {
          const c = await ctx.client.jobs.candidates(lib, job.id)
          const list = c.candidates.map(x => `  - ${x.cid}: ${x.label} (${x.kind}, ${x.mime})`).join('\n')
          return { text: formatMessage(msg`${jobText(job, ctx.locale)}\n候选（${c.candidates.length}）：\n${list}\n挑选入库：create --job ${job.id} --pick <cid>`, ctx.locale), data: { job, candidates: c.candidates } }
        }
        if (job.status === 'queued' || job.status === 'running') {
          return { text: formatMessage(msg`等待超时，任务 ${job.id} 当前为 ${job.status}`, ctx.locale), data: job, failed: true }
        }
        return { text: jobText(job, ctx.locale), data: job, failed: job.status === 'failed' || job.status === 'cancelled' }
      }
      return { text: formatMessage(msg`${jobText(job, ctx.locale)}\n查看进度：create --job ${job.id}`, ctx.locale), data: job }
    }
  },
  {
    name: 'action', title: '动作',
    summary: '插件对选中资产的动作：不给动作时列出这些资产能用的；给出时发起一次运行（产出由内核登记）',
    args: [
      { name: 'action', kind: 'string', positional: 'one', description: '动作标识（插件标识:动作）' },
      { name: 'refs', kind: 'strings', flag: 'on', required: true, description: '选中的资产（GUID 或路径），可重复' },
      { name: 'target', kind: 'string', description: '动作要求的目标资产（GUID 或路径）' },
      { name: 'param', kind: 'strings', pairs: true, description: '参数 名=值，可重复' },
      { name: 'params', kind: 'json', schema: z.record(z.string(), z.unknown()), description: '参数（JSON 对象）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const ids = await Promise.all(strs(a.refs).map(r => ref(ctx, lib, r)))
      if (!str(a.action)) {
        const actions = await translatedList(ctx, (await ctx.client.actions.forSelection(lib, ids)).actions)
        return { text: actionsText(actions, ctx.locale), data: actions }
      }
      const params = { ...((a.params as Record<string, unknown> | undefined) ?? {}), ...keyValues(strs(a.param), ctx.locale) }
      const requested = str(a.target)
      const declaration = requested && (await ctx.client.actions.forSelection(lib, ids)).actions.find(item => item.id === a.action)?.target
      const target = requested && declaration ? await ref(ctx, lib, requested) : undefined
      const job = await ctx.client.actions.run(lib, str(a.action)!, { ids, ...(target ? { target } : {}), ...(Object.keys(params).length ? { params } : {}) })
      const status = target ? msg`${jobText(job, ctx.locale)} 目标=${target}` : jobText(job, ctx.locale)
      return { text: formatMessage(msg`${status}\n查看进度：create --job ${job.id}`, ctx.locale), data: job }
    }
  },
  {
    name: 'vocabulary', title: '词汇表与规范',
    summary: '这个资产库的词汇与规范：物料阶段与校验状态各指什么、格式、关系类型、带使用次数的标签、生产方式、设计对象；资产库的默认阶段、各文件夹的默认值（阶段、免审、标签，含继承来的）、忽略规则。登记之前、起新标签之前先看这里',
    args: [],
    async run(ctx) {
      const v = await ctx.client.libraries.vocabulary(await ctx.library(), { conventions: true })
      return { text: vocabularyText(v, ctx.locale), data: v }
    }
  },
  {
    name: 'folder', title: '文件夹默认值',
    summary: '一个文件夹给新文件的默认值（阶段、免审、标签）。只给文件夹时读出：它自己设的、继承之后生效的、里面多少资产的阶段和默认值不同。给出 stage / review / tags 时设这个文件夹自己的默认值，只写有差别的部分。默认值只在文件第一次被看见时用一次，改了不会回头改已有的资产；要改已有的，加上 applyToExisting。dryRun 只比较不写入',
    args: [
      { name: 'path', kind: 'string', positional: 'one', required: true, description: '文件夹：资产库内的相对路径，. 表示资产库根' },
      { name: 'stage', kind: 'enum', choices: STAGES, description: `这个文件夹里新文件的默认阶段。${STAGE_HELP}` },
      { name: 'review', kind: 'enum', choices: ['pending', 'exempt'], description: '默认是否免审：exempt = 这个文件夹里的新文件免审；pending = 要校验（盖过上级文件夹的免审）' },
      { name: 'tags', kind: 'strings', flag: 'tag', description: '默认标签，整组替换原来的默认标签' },
      { name: 'clear', kind: 'strings', choices: FOLDER_DEFAULT_ITEMS, description: `这个文件夹不再设的项，改为沿用上级文件夹的：${FOLDER_DEFAULT_ITEMS.join(' ')}` },
      { name: 'applyToExisting', kind: 'boolean', description: '把里面已有的资产（含子文件夹）也改成各自所在文件夹生效的默认值：阶段改成默认值；默认标签只加不减；免审只给从来没有人给过结论的资产，通过、打回的不动（对旧内容给的结论也不动）。回复说清改了多少个' },
      { name: 'only', kind: 'strings', choices: FOLDER_DEFAULT_ITEMS, description: `套用到已有资产时只套用这几项（默认三项都套用）：${FOLDER_DEFAULT_ITEMS.join(' ')}` },
      { name: 'dryRun', kind: 'boolean', description: '试运行：列出会改什么，不写入（文件夹设置和资产都不动）' }
    ],
    async run(ctx, a) {
      const lib = await ctx.library()
      const items = FOLDER_DEFAULT_ITEMS as readonly string[]
      for (const k of [...strs(a.clear), ...strs(a.only)]) if (!items.includes(k)) throw new LocalApiError(400, 'validation_failed', msg`没有这一项：${k}（可以写 ${items.join(' ')}）`, ctx.locale)
      const clear = new Set(strs(a.clear))
      const given = { stage: str(a.stage), review: str(a.review), tags: strs(a.tags) }
      for (const k of items) {
        const has = k === 'tags' ? given.tags.length > 0 : !!given[k as 'stage' | 'review']
        if (has && clear.has(k)) throw new LocalApiError(400, 'validation_failed', msg`${k} 不能又设又清除`, ctx.locale)
      }
      if (strs(a.only).length && !bool(a.applyToExisting)) throw new LocalApiError(400, 'validation_failed', msg`only 只和 applyToExisting 一起用`, ctx.locale)
      const set: NonNullable<FolderDefaultsRequest['set']> = {
        ...(given.stage ? { stage: given.stage as never } : clear.has('stage') ? { stage: null } : {}),
        ...(given.review ? { review: given.review as never } : clear.has('review') ? { review: null } : {}),
        ...(given.tags.length ? { tags: given.tags } : clear.has('tags') ? { tags: null } : {})
      }
      const r = await ctx.client.folders.defaults(lib, {
        path: await folderRef(ctx, lib, String(a.path ?? '')),
        ...(Object.keys(set).length ? { set } : {}),
        ...(bool(a.applyToExisting) ? { applyToExisting: true } : {}),
        ...(strs(a.only).length ? { only: strs(a.only) as never } : {}),
        ...(bool(a.dryRun) ? { dryRun: true } : {})
      })
      return { text: folderText(r, ctx.locale), data: r, failed: (r.existing?.failed ?? 0) > 0 }
    }
  }
]

export function capability(name: string): Capability | undefined { return CAPABILITIES.find(c => c.name === name) }

// Rebuild only the schema containers. Keep checks, enum values and optionality intact.
function describeFields(schema: z.ZodTypeAny, path: string, args: Record<string, string>): z.ZodTypeAny {
  const child = (s: z.ZodTypeAny, key: string) => describeFields(s, key, args).describe(args[key]!)
  if (schema instanceof z.ZodOptional) return describeFields(schema.unwrap() as z.ZodTypeAny, path, args).optional()
  if (schema instanceof z.ZodNullable) return describeFields(schema.unwrap() as z.ZodTypeAny, path, args).nullable()
  if (schema instanceof z.ZodArray) return schema.clone({ ...schema.def, element: child(schema.element as z.ZodTypeAny, path + '[]') })
  if (schema instanceof z.ZodUnion) {
    return schema.clone({ ...schema.def, options: schema.options.map(s => describeFields(s as z.ZodTypeAny, path, args)) })
  }
  if (schema instanceof z.ZodObject) {
    const shape = Object.fromEntries(Object.keys(schema.shape).map(k => [k, child(schema.shape[k], path + '.' + k)]))
    return schema.clone({ ...schema.def, shape })
  }
  if (schema instanceof z.ZodRecord && schema.valueType instanceof z.ZodObject) {
    return schema.clone({ ...schema.def, valueType: child(schema.valueType, path + '.*') })
  }
  return schema
}

/** Localize a table entry for CLI help or MCP registration without changing the shared table. */
export function localizeCapability(cap: Capability, locale: Locale): Capability {
  if (locale === 'zh-CN') return cap
  const { title, summary, args } = en[cap.name]!
  return {
    ...cap, title, summary,
    args: cap.args.map(a => ({
      ...a, description: args[a.name]!,
      ...(a.kind === 'strings' ? { itemDescription: args[a.name + '[]'] } : {}),
      ...(a.schema ? { schema: describeFields(a.schema, a.name, args) } : {})
    }))
  }
}

/** MCP input schema of a capability (its arguments, minus the command-line-only ones). */
export function inputSchema(cap: Capability): Record<string, z.ZodTypeAny> {
  const out: Record<string, z.ZodTypeAny> = {}
  for (const a of cap.args) {
    if (a.only === 'cli') continue
    let t: z.ZodTypeAny
    switch (a.kind) {
      case 'string': t = z.string(); break
      case 'strings': {
        const item = a.choices ? z.enum(a.choices as [string, ...string[]]) : z.string()
        t = z.array(a.itemDescription ? item.describe(a.itemDescription) : item)
        break
      }
      case 'number': t = z.number().int(); break
      case 'boolean': t = z.boolean(); break
      case 'enum': t = z.enum(a.choices as [string, ...string[]]); break
      case 'json': t = a.schema ?? z.unknown(); break
    }
    out[a.name] = (a.required ? t : t.optional()).describe(a.description)
  }
  return out
}


