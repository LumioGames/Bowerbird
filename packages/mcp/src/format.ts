/**
 * Compact text renderings of the capabilities (capabilities.ts), the same for the MCP tools and the `bb` command
 * line (ADR-071; api-and-agent.md「工具设计约定」): fixed fields, nothing recomputable, every asset line carries stage,
 * review status and issue markers. The caller selects the language (ADR-136).
 */
import type {
  ApplyChange, ApplyResponse, AssetDetail, AssetSummary, CreatorInfo, ExportPlan, FolderDefaultsResponse, IssuesResponse, JobInfo, Lineage,
  Provenance, RegisterResponse, SearchResponse, StageDifferences, StageNote, SummaryResponse, Vocabulary, ActionInfo
} from '@bowerbird/schema'
import { LocalizedMessage, formatMessage, type Locale, joinMessages, messageOf, type MessageTemplate, toAssetSummary } from '@bowerbird/schema'
import { msg } from './messages.en.js'

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function quoteIfSpace(v: string): string { return /\s/.test(v) ? JSON.stringify(v) : v }

/** One search hit / relation end: `id 路径 格式 阶段= 校验= [问题=] [标记=] [标签=] [角标=]`. */
// Also used as Array.map(summaryLine), where the second argument is an index.
export function summaryLine(s: AssetSummary): string
export function summaryLine(s: AssetSummary, locale?: Locale): string
export function summaryLine(s: AssetSummary, language?: Locale | number): string {
  const locale = typeof language === 'string' ? language : undefined
  const parts = [s.id, quoteIfSpace(s.path), s.format, formatMessage(msg`阶段=${s.stage}`, locale), formatMessage(msg`校验=${s.review}`, locale)]
  if (s.discarded) parts.push(formatMessage(msg`已废弃`, locale))
  if (s.issueLevel) parts.push(formatMessage(msg`问题=${s.issueLevel}×${s.issueCount}`, locale))
  if (s.flags.length) parts.push(formatMessage(msg`标记=${s.flags.join(',')}`, locale))
  if (s.tags.length) parts.push(formatMessage(msg`标签=${s.tags.map(quoteIfSpace).join(',')}`, locale))
  if (s.autoTags.length) parts.push(formatMessage(msg`AI标签=${s.autoTags.map(quoteIfSpace).join(',')}`, locale))
  if (s.badge) parts.push(formatMessage(msg`角标=${quoteIfSpace(s.badge)}`, locale))
  if (s.auxiliary) parts.push(formatMessage(msg`附属文件`, locale))
  if (s.missingPlugin) parts.push(formatMessage(msg`需要插件=${s.missingPlugin.id}`, locale))
  if (s.score !== undefined) parts.push(formatMessage(msg`相关度=${s.score.toFixed(3)}`, locale))
  return parts.join(' ')
}

export function searchText(r: SearchResponse, locale?: Locale): string {
  const lines = [formatMessage(msg`${r.items.length} 个，共约 ${r.total} 个`, locale)]
  if (r.scopedToApproved) lines.push(formatMessage(msg`提示：资产库设定 Agent 只看到通过和免审的资产；要看其他的，加上校验状态条件`, locale))
  for (const s of r.items) lines.push(summaryLine(s, locale))
  if (r.cursor) lines.push(formatMessage(msg`下一页：--cursor ${r.cursor}`, locale))
  return lines.join('\n')
}

/** How an asset was made (ADR-070). */
export function provenanceLine(p: Provenance, locale?: Locale): string {
  const parts = [formatMessage(msg`方式=${p.method}`, locale)]
  if (p.tool) parts.push(formatMessage(msg`工具=${quoteIfSpace(p.tool)}`, locale))
  if (p.plugin) parts.push(formatMessage(msg`插件=${p.plugin}`, locale))
  if (p.prompt) parts.push(formatMessage(msg`提示词=${JSON.stringify(clip(p.prompt, 160))}`, locale))
  if (p.params && Object.keys(p.params).length) parts.push(formatMessage(msg`参数=${clip(JSON.stringify(p.params), 160)}`, locale))
  if (p.batch) parts.push(formatMessage(msg`批次=${p.batch}`, locale))
  parts.push(formatMessage(msg`执行者=${p.by}`, locale), formatMessage(msg`时间=${p.at}`, locale))
  const note = (p.noteI18n ? LocalizedMessage.safeParse(p.noteI18n).data : undefined) ?? p.note
  if (note) parts.push(formatMessage(msg`备注=${JSON.stringify(clip(formatMessage(note, locale), 160))}`, locale))
  return parts.join(' ')
}

const REL_NAMES: Record<string, MessageTemplate> = { source: msg`来源`, reference: msg`参考`, uses: msg`引用`, belongs: msg`归属` }
const relName = (t: string, locale?: Locale) => formatMessage(REL_NAMES[t] ?? t, locale)

function relationNote(r: { note?: string; noteI18n?: LocalizedMessage }, locale?: Locale) {
  const note = r.noteI18n ?? r.note
  return note ? ' · ' + clip(formatMessage(note, locale), 160) : ''
}

export function detailText(d: AssetDetail, summary?: SummaryResponse | null, locale?: Locale): string {
  const lines: string[] = []
  lines.push(`${d.name}  ${d.id}`)
  lines.push(formatMessage(msg`路径=${quoteIfSpace(d.path)} 格式=${d.format} 阶段=${d.stage} 校验=${d.review} 大小=${d.size} 指纹=${d.hash}`, locale))
  lines.push(d.metaPath ? formatMessage(msg`元数据文件=${quoteIfSpace(d.metaPath)}${d.modifiedBy ? msg` 最后修改者=${d.modifiedBy}` : ''}`, locale) : formatMessage(msg`元数据文件：没有（还没有人给它记下信息）`, locale))
  if (d.discarded) {
    const mark = d.discarded
    lines.push(formatMessage(msg`已废弃 · ${mark.by} · ${mark.at}${mark.note ? ' · ' + mark.note : ''}`, locale))
  }
  const v = d.reviewVerdict
  if (v) lines.push(formatMessage(msg`校验结论：${v.status}${v.by ? ` ${v.by}` : ''}${v.at ? ` ${v.at}` : ''}${v.note ? msg` 意见=${JSON.stringify(v.note)}` : ''}`, locale))
  if (d.tags.length || d.autoTags.length) lines.push(formatMessage(msg`标签=${d.tags.join(',') || '-'}${d.autoTags.length ? msg` AI标签=${d.autoTags.join(',')}` : ''}`, locale))
  if (d.descriptionFull) lines.push(formatMessage(msg`描述：${clip(d.descriptionFull, 400)}`, locale))
  else if (d.auto?.description) lines.push(formatMessage(msg`AI 描述：${clip(d.auto.description, 400)}`, locale))
  const tech = Object.entries(d.tech)
  if (tech.length) lines.push(formatMessage(msg`技术信息：${tech.map(([k, val]) => `${k}=${val}`).join(' ')}`, locale))
  if (d.views) lines.push(formatMessage(msg`四视图：${d.views.rows}×${d.views.cols} ${d.views.cells.map(c => c ?? '-').join(',')}`, locale))
  if (d.targetSize) lines.push(formatMessage(msg`目标尺寸：${d.targetSize.w}×${d.targetSize.h}×${d.targetSize.d} 米（来自 ${d.targetSize.from}）`, locale))
  if (d.flags.length) lines.push(formatMessage(msg`标记=${d.flags.join(',')}`, locale))
  for (const i of d.issues) {
    const extra = i.type === 'lfs-pointer' ? msg`（未拉取的 Git LFS 指针，请先安装 git-lfs 再 git lfs pull）`
      : i.type === 'missing-file' && i.details?.reason === 'sidecar-only' ? msg`（磁盘上只有 .bmeta，找不到原文件）`
        : ''
    lines.push(formatMessage(msg`问题：[${i.level}] ${i.type}${i.relation ? ` ${i.relation.type}→${i.relation.to}` : ''}${i.path ? ` ${i.path}` : ''}${extra}`, locale))
  }
  for (const c of d.checks) if (c.verdict !== 'pass') lines.push(formatMessage(msg`检查：[${c.verdict}] ${c.rule} ${c.message}`, locale))
  if (d.provenance) lines.push(formatMessage(msg`出处：${provenanceLine(d.provenance, locale)}`, locale))
  for (const r of d.relations.outgoing) {
    const end = r.target ? quoteIfSpace(r.target.path) : msg`${r.targetName ?? '?'} [断链${r.targetInTrash ? msg`，在回收站` : ''}]`
    lines.push(`→ ${relName(r.type, locale)}${r.slot ? `(${r.slot})` : ''}${r.role ? `[${r.role}]` : ''} ${r.to} ${formatMessage(end, locale)}${relationNote(r, locale)}${r.stale ? formatMessage(msg` [上游已更新]`, locale) : ''}`)
  }
  for (const r of d.relations.incoming) {
    lines.push(`← ${relName(r.type, locale)}${r.slot ? `(${r.slot})` : ''} ${r.from} ${r.target ? quoteIfSpace(r.target.path) : ''}${relationNote(r, locale)}`.trimEnd())
  }
  if (d.unresolvedRefs.length) lines.push(formatMessage(msg`文件里引用了但没找到：${d.unresolvedRefs.join(', ')}`, locale))
  if (d.bundleFiles) lines.push(formatMessage(msg`包式资产：${d.bundleFiles.length} 个文件${d.bundleFiles.find(f => f.entry) ? msg`，入口 ${d.bundleFiles.find(f => f.entry)!.path}` : ''}`, locale))
  if (summary?.text) lines.push(formatMessage(msg`摘要：${summary.text}`, locale))
  return lines.join('\n')
}

const OVERVIEW_NONE_MSG = msg`这种格式没有概览图`
export const OVERVIEW_NONE = formatMessage(OVERVIEW_NONE_MSG)
const OVERVIEW_NOT_RENDERED_MSG = msg`概览图还没有渲染，有人打开页面后才会生成`
export const OVERVIEW_NOT_RENDERED = formatMessage(OVERVIEW_NOT_RENDERED_MSG)
const OVERVIEW_FAILED_MSG = msg`概览图读取失败`
export const OVERVIEW_FAILED = formatMessage(OVERVIEW_FAILED_MSG)

/**
 * One sentence about the overview image: there is one; the format has none; it has not been rendered yet
 * (the server explains why); or (when fetching it went wrong) it could not be read. Never two of them.
 */
export function overviewNote(summary: SummaryResponse | null | undefined, fetchFailed = false, locale?: Locale): string {
  if (!summary) return formatMessage(msg`概览图：${OVERVIEW_FAILED_MSG}`, locale)
  if (summary.image) return fetchFailed ? formatMessage(msg`概览图：${OVERVIEW_FAILED_MSG}`, locale) : formatMessage(msg`概览图：有`, locale)
  return formatMessage(msg`概览图：${summary.imageMissingReason ?? OVERVIEW_NONE_MSG}`, locale)
}

export function lineageText(l: Lineage, locale?: Locale): string {
  const name = new Map<string, string>()
  for (const n of l.nodes) name.set(n.id, n.path)
  for (const m of l.missing) name.set(m.id, formatMessage(msg`${m.name ?? m.id} [不在资产库${m.inTrash ? msg`，在回收站` : ''}]`, locale))
  const lines = [formatMessage(msg`中心 ${l.center} ${name.get(l.center) ?? ''}`, locale).trimEnd(), formatMessage(msg`资产：`, locale)]
  for (const n of l.nodes) {
    lines.push('  ' + summaryLine(n, locale))
    const p = l.provenance[n.id]
    if (p) lines.push(formatMessage(msg`      出处：${provenanceLine(p, locale)}`, locale))
  }
  if (l.missing.length) for (const m of l.missing) lines.push(formatMessage(msg`  ${m.id} ${m.name ?? '?'} [不在资产库${m.inTrash ? msg`，在回收站` : ''}]`, locale))
  lines.push(formatMessage(msg`关系：`, locale))
  for (const e of l.edges) {
    const flags = [e.broken ? msg`断链` : '', e.stale ? msg`上游已更新` : ''].filter(Boolean)
    lines.push(`  ${name.get(e.from) ?? e.from} --${relName(e.type, locale)}${e.slot ? `(${e.slot})` : ''}${e.role ? `[${e.role}]` : ''}--> ${name.get(e.to) ?? e.to}${relationNote(e, locale)}${flags.length ? ` [${formatMessage(joinMessages(flags, ','), locale)}]` : ''}`)
  }
  if (!l.edges.length) lines.push(formatMessage(msg`  （没有）`, locale))
  return lines.join('\n')
}

export function newTagsText(newTags: RegisterResponse['newTags'], locale?: Locale): string[] {
  return newTags.map(t => {
    const sim = t.similar.length ? msg`，已有相近的：${joinMessages(t.similar, msg`、`)}` : ''
    const hint = t.hint === 'review' ? msg`；提示：审核/定稿状态建议改用校验状态（review）字段，而不是标签`
      : t.hint === 'stage' ? msg`；提示：物料用途建议改用阶段（stage）字段，而不是标签` : ''
    return formatMessage(msg`新标签 ${JSON.stringify(t.tag)}${sim}${hint}`, locale)
  })
}

const STAGE_NAMES: Record<string, MessageTemplate> = { reference: msg`参考素材`, production: msg`生产物料`, runtime: msg`运行时物料` }
const stageLabel = (s: string) => (STAGE_NAMES[s] ? msg`${s}（${STAGE_NAMES[s]}）` : s)
/** A folder as the texts name it: `文件夹 props/`, the root as `资产库根文件夹`. */
const folderLabel = (f: string | undefined) => (f ? msg`文件夹 ${quoteIfSpace(f + '/')}` : msg`资产库根文件夹`)
/** `文件夹 props/ 的` / `资产库根文件夹的`: a path is set off from the words after it. */
const folderOf = (f: string | undefined) => (f ? msg`${folderLabel(f)} 的` : msg`${folderLabel(f)}的`)
const DEFAULT_IS_NOT_A_RULE_MSG = msg`默认值不是强制的，有意的就不用管`
export const DEFAULT_IS_NOT_A_RULE = formatMessage(DEFAULT_IS_NOT_A_RULE_MSG)

/**
 * What writes assumed about the stage, said back (ADR-090): which default a missing stage was taken from, and a
 * given stage that differs from the folder's default. Notes that say the same thing are one line with a count and
 * the first few paths, so the reply does not grow with the manifest. `batch` is how many items the write had: with
 * more than one, every line says which items it is about, also when only one of them has a note.
 */
export function stageNotesText(entries: Array<{ path: string | null; note: StageNote }>, batch = entries.length, dryRun = false, locale?: Locale): string[] {
  const groups = new Map<string, { note: StageNote; paths: string[] }>()
  for (const e of entries) {
    const d = e.note.default
    const key = JSON.stringify([e.note.given, e.note.value, d.from, d.folder ?? '', d.stage])
    let g = groups.get(key)
    if (!g) { g = { note: e.note, paths: [] }; groups.set(key, g) }
    if (e.path) g.paths.push(e.path)
  }
  const many = Math.max(batch, entries.length) > 1
  return [...groups.values()].map(({ note: n, paths }) => {
    const d = n.default
    const whose = d.from === 'folder' ? folderOf(d.folder) : msg`资产库的`
    const size = Math.max(paths.length, 1)
    const count = many ? (n.given ? msg`${size} 项的` : msg`${size} 项`) : ''
    const list = many && paths.length ? msg`：${joinMessages(paths.slice(0, 5).map(quoteIfSpace), msg`、`)}${paths.length > 5 ? msg` 等` : ''}` : ''
    if (n.given) return formatMessage(msg`提示：${count}阶段 ${n.value} 和${whose}默认值 ${d.stage} 不同（${DEFAULT_IS_NOT_A_RULE_MSG}）${list}`, locale)
    const put = dryRun ? msg`会记为` : msg`记为`
    if (n.value !== d.stage) return formatMessage(msg`${count}没有指定阶段，沿用第一次看见文件时算的 ${stageLabel(n.value)}；现在${whose}默认值是 ${d.stage}${list}`, locale)
    if (d.from === 'folder') return formatMessage(msg`${count}没有指定阶段，按${whose}默认值${put} ${stageLabel(n.value)}${list}`, locale)
    return formatMessage(msg`${count}没有指定阶段，所在文件夹也没有设默认阶段，按资产库的默认值${put} ${stageLabel(n.value)}${list}`, locale)
  })
}

export function registerText(r: RegisterResponse, label?: string, locale?: Locale): string {
  const lines: string[] = []
  if (r.skipped || !r.asset) lines.push(formatMessage(msg`已跳过${label ? ` ${label}` : ''}（同名文件已存在）`, locale))
  else lines.push(formatMessage(msg`已登记 ${summaryLine(toAssetSummary(r.asset), locale)}`, locale))
  lines.push(...newTagsText(r.newTags, locale))
  return lines.join('\n')
}

const FIELD_NAMES: Record<string, MessageTemplate> = {
  stage: msg`阶段`, tags: msg`标签`, description: msg`描述`, review: msg`校验`, discarded: msg`废弃`, provenance: msg`出处`, relations: msg`关系`, views: msg`四视图`, auxiliary: msg`附属文件`
}
const fieldName = (f: string) => FIELD_NAMES[f] ?? (f.startsWith('fields.') ? msg`自定义字段 ${f.slice(7)}` : f)
const brief = (v: unknown) => (v === null || v === undefined ? msg`（空）` : clip(typeof v === 'string' ? v : JSON.stringify(v), 120))

/** What a wanted-state write did (or, on a dry run, would do), item by item (ADR-068). */
export function applyText(r: ApplyResponse, locale?: Locale): string {
  const changed = r.results.filter(x => x.changed).length
  const failed = r.results.filter(x => x.error).length
  const lines = [formatMessage(msg`${r.dryRun ? msg`试运行，没有写入：` : ''}${r.results.length} 项，${r.dryRun ? msg`会改` : msg`改了`} ${changed} 项，${r.results.length - changed - failed} 项没有差别${failed ? msg`，${failed} 项失败` : ''}`, locale)]
  for (const x of r.results) {
    const who = x.path ?? x.id ?? msg`第 ${x.index + 1} 项`
    if (x.error) { lines.push(formatMessage(msg`× ${who}：${messageOf(x.error)}`, locale)); continue }
    if (!x.changed) continue
    lines.push(`${r.dryRun ? formatMessage(msg`会改`, locale) : formatMessage(msg`已改`, locale)} ${formatMessage(who, locale)}${x.id ? ` ${x.id}` : ''}`)
    for (const c of x.changes) lines.push(formatMessage(msg`  ${fieldName(c.field)}：${brief(c.before)} → ${brief(c.after)}`, locale))
  }
  lines.push(...stageNotesText(r.results.flatMap(x => (x.stage ? [{ path: x.path ?? x.id, note: x.stage }] : [])), r.results.length, r.dryRun, locale))
  lines.push(...newTagsText(r.newTags, locale))
  return lines.join('\n')
}

export function issuesText(r: IssuesResponse, locale?: Locale): string {
  const lines = [formatMessage(msg`${r.assetCount} 个资产上共 ${r.total} 条问题`, locale)]
  if (r.hiddenDiscarded) lines.push(formatMessage(msg`已隐藏废弃资产上的 ${r.hiddenDiscarded} 条问题`, locale))
  let lfsCount = 0
  for (const i of r.issues) {
    const a = i.assetId ? r.assets[i.assetId] : undefined
    const where = a ? `${a.id} ${quoteIfSpace(a.path)}` : (i.path ?? '')
    lines.push(`[${i.level}] ${i.type} ${where}`.trimEnd())
    if (i.relation) lines.push(formatMessage(msg`  关系：${relName(i.relation.type, locale)}${i.relation.slot ? `(${i.relation.slot})` : ''} → ${i.relation.to}`, locale))
    if (i.type === 'lfs-pointer') {
      lfsCount++
      const sz = typeof i.details?.expectedSize === 'number' ? msg`，原文件约 ${i.details.expectedSize} 字节` : ''
      lines.push(formatMessage(msg`  说明：这是还没有拉取下来的 Git LFS 指针文件${sz}；请先安装 git-lfs 再运行 git lfs pull`, locale))
    } else if (i.type === 'missing-file' && i.details?.reason === 'sidecar-only') {
      lines.push(formatMessage(msg`  说明：磁盘上只有 .bmeta 元数据文件，找不到原文件（可能原文件未提交进仓库或已被删）`, locale))
    } else if (i.type === 'missing-file' && i.details?.reason === 'both-gone') {
      lines.push(formatMessage(msg`  说明：原文件和 .bmeta 都已不在磁盘，但索引里仍保留它的关系和记录`, locale))
    } else if (i.type === 'version-commit-failed') {
      const d = i.details as { store?: string; error?: string; paths?: number }
      lines.push(formatMessage(msg`  说明：版本插件「${d.store ?? ''}」没能把改动存成版本：${i.details?.errorI18n ?? d.error ?? ''}`, locale), formatMessage(msg`  ${d.paths ?? 0} 个文件等着，下一次改动时会再交；解决以后用 bb resolve version-commit-failed --action retry 马上再试`, locale))
    } else if (i.type === 'metadata-conflict' && i.details?.kind === 'merge') {
      const d = i.details as { localTags?: string[]; conflictTags?: string[]; fields?: string[] }
      lines.push(formatMessage(msg`  说明：版本工具合并时把两边都写进了这份 .bmeta（不同的字段：${d.fields?.length ? joinMessages(d.fields, msg`、`) : msg`无`}）；这台电脑的标签 ${(d.localTags ?? []).join(',') || msg`无`}，另一边 ${(d.conflictTags ?? []).join(',') || msg`无`}`, locale),
        formatMessage(msg`  处理：bb resolve ${i.id} --action keep-local（留这台电脑的）、keep-conflict（留另一边的）或 merge（合并两份）`, locale))
    }
    if (i.details && Object.keys(i.details).length) {
      const { errorI18n, ...fields } = i.details
      const details = errorI18n ? { ...fields, error: formatMessage(errorI18n, locale) } : fields
      lines.push(formatMessage(msg`  详情：${clip(JSON.stringify(details), 160)}`, locale))
    }
    lines.push(formatMessage(msg`  标识：${i.id}`, locale))
  }
  if (lfsCount > 0) {
    lines.push(formatMessage(msg`提示：以上 ${lfsCount} 个文件是未拉取的 Git LFS 指针，请先安装 git-lfs，再在仓库目录运行 git lfs pull，随后重新扫描`, locale))
  }
  return lines.join('\n')
}

/** Assets a text lists before it says how many more there are. */
const LIST_MAX = 10

const REVIEW_WORDS: Record<string, MessageTemplate> = { exempt: msg`免审`, pending: msg`待审` }
/** `阶段=runtime 校验=免审 标签=a,b`; an item taken from another folder says so. */
function defaultsLine(d: { stage?: string; review?: string; tags?: string[] }, from?: Record<string, string>, self?: string, locale?: Locale): string {
  const src = (k: string) => (from && from[k] !== undefined && from[k] !== self ? msg`（继承自${from[k] ? ` ${quoteIfSpace(from[k] + '/')}` : msg`根文件夹`}）` : '')
  const parts: string[] = []
  if (d.stage) parts.push(formatMessage(msg`阶段=${d.stage}${src('stage')}`, locale))
  if (d.review) parts.push(formatMessage(msg`校验=${REVIEW_WORDS[d.review] ?? d.review}${src('review')}`, locale))
  if (d.tags?.length) parts.push(formatMessage(msg`标签=${d.tags.map(quoteIfSpace).join(',')}${src('tags')}`, locale))
  return parts.join(' ')
}

/** The library's own conventions (ADR-090): fallback stage, folder defaults with inheritance, ignore rules. */
function conventionsText(c: NonNullable<Vocabulary['conventions']>, locale?: Locale): string[] {
  const lines = [formatMessage(msg`这个资产库的规范：`, locale)]
  lines.push(formatMessage(msg`  资产库默认阶段：${stageLabel(c.defaultStage)}。没有文件夹设默认阶段的地方，新文件记为它`, locale))
  const setting = c.folders.filter(f => f.defaults && defaultsLine(f.defaults, undefined, undefined, locale))
  if (!c.folders.length) lines.push(formatMessage(msg`  文件夹默认值：没有文件夹设过`, locale))
  else {
    lines.push(formatMessage(msg`  文件夹（新文件按所在文件夹的默认值记；没列出的文件夹沿用最近一个列出的上级）${setting.length ? '' : msg`：没有文件夹设过默认值`}`, locale))
    for (const f of c.folders) {
      const eff = defaultsLine(f.effective, f.effective.from, f.path, locale)
      lines.push(formatMessage(msg`    ${f.path ? quoteIfSpace(f.path + '/') : msg`（根）`} ${eff || msg`没有默认值`} 资产=${f.count}${f.description ? msg` 备注=${JSON.stringify(clip(f.description, 120))}` : ''}`, locale))
    }
  }
  lines.push(formatMessage(msg`  忽略规则（.bbignore）：${c.ignore.rules.map(quoteIfSpace).join(' ') || msg`没有`}；内置：${c.ignore.builtin.join(' ')}`, locale))
  return lines
}

export function vocabularyText(v: Vocabulary, locale?: Locale): string {
  const lines: string[] = []
  if (v.stages.some(s => s.description)) {
    lines.push(formatMessage(msg`物料阶段（说的是用途，不是验收结果；通过与否看校验状态，运行时物料可以还没通过）：`, locale))
    for (const s of v.stages) lines.push(`  ${s.id} ${s.name}${s.description ? formatMessage(msg`：${s.description}`, locale) : ''}`)
  } else lines.push(formatMessage(msg`物料阶段：${v.stages.map(s => `${s.id}(${s.name})`).join(' ')}`, locale))
  if (v.reviews.some(s => s.description)) {
    lines.push(formatMessage(msg`校验状态（通过、打回只由人给出）：`, locale))
    for (const s of v.reviews) lines.push(`  ${s.id} ${s.name}${s.description ? formatMessage(msg`：${s.description}`, locale) : ''}`)
  } else lines.push(formatMessage(msg`校验状态：${v.reviews.map(s => `${s.id}(${s.name})`).join(' ')}`, locale))
  lines.push(formatMessage(msg`格式：${v.formats.map(f => `${f.id}×${f.count}`).join(' ') || '-'}`, locale))
  lines.push(formatMessage(msg`关系类型：${v.relationTypes.map(r => `${r.id}(${r.name}/${r.inverseName}${r.tracksVersion ? formatMessage(msg`，跟踪上游`, locale) : ''})`).join(' ')}`, locale))
  lines.push(formatMessage(msg`标签（${v.tags.length} 个）：${v.tags.map(t => `${quoteIfSpace(t.name)}×${t.count}`).join(' ') || '-'}`, locale))
  if (v.methods.length) lines.push(formatMessage(msg`生产方式：${v.methods.map(m => `${m.id}×${m.count}`).join(' ')}`, locale))
  if (v.actors.length) lines.push(formatMessage(msg`执行者：${v.actors.map(m => `${m.id}×${m.count}`).join(' ')}`, locale))
  if (v.templates.length) lines.push(formatMessage(msg`模板：${v.templates.map(t => `${t.id}(${t.displayName})`).join(' ')}`, locale))
  if (v.designObjects.length) lines.push(formatMessage(msg`设计对象：${v.designObjects.map(d => `${d.id} ${quoteIfSpace(d.title ?? d.name)}`).join(formatMessage(msg`；`, locale))}`, locale))
  if (v.conventions) lines.push(...conventionsText(v.conventions, locale))
  return lines.join('\n')
}

/**
 * How to bring existing assets in line, in words both the command line and MCP read (parameter names). It says that
 * the folder-wide way also changes the ones that differ on purpose, and what to use for only some of them.
 */
const applyHint = (folder: string | MessageTemplate) => msg`要把它们全部改成默认值（有意不同的也会被改）：folder ${typeof folder !== 'string' ? folder : folder ? quoteIfSpace(folder) : '.'}，加上 applyToExisting、only=stage；先加 dryRun 看会改什么。只改其中几个：用 apply 逐个写阶段`

/**
 * Assets whose stage is not the default of their folder (ADR-092): a hint after the issues, grouped by the folder
 * that sets the default. Nothing when there is none.
 */
export function stageDifferencesText(d: StageDifferences, locale?: Locale): string[] {
  if (!d.total) return []
  const lines = [formatMessage(msg`提示：${d.total} 个资产的阶段和所在文件夹的默认值不同（${DEFAULT_IS_NOT_A_RULE_MSG}）`, locale)]
  for (const g of d.groups) {
    lines.push(formatMessage(msg`  ${folderLabel(g.from)} 默认 ${g.stage}：${g.count} 个不同（${Object.entries(g.stages).map(([k, n]) => `${k}×${n}`).join(' ')}）`, locale))
    for (const a of g.assets.slice(0, LIST_MAX)) lines.push(formatMessage(msg`    ${a.id} ${quoteIfSpace(a.path)} 阶段=${a.stage}`, locale))
    if (g.count > Math.min(g.assets.length, LIST_MAX)) lines.push(formatMessage(msg`    … 还有 ${g.count - Math.min(g.assets.length, LIST_MAX)} 个`, locale))
  }
  lines.push('  ' + formatMessage(applyHint(d.groups.length === 1 ? d.groups[0]!.from : msg`<文件夹>`), locale))
  return lines
}

const changeLine = (c: ApplyChange) => msg`${fieldName(c.field)}：${brief(c.before)} → ${brief(c.after)}`

/** A folder's defaults, what a call changed in them and — when asked — in the assets already inside (ADR-091). */
export function folderText(r: FolderDefaultsResponse, locale?: Locale): string {
  const lines: string[] = []
  const name = folderLabel(r.path)
  const dry = r.dryRun
  if (dry && (r.changes.length || r.existing)) lines.push(formatMessage(msg`试运行，没有写入：`, locale))
  if (r.changes.length) {
    lines.push(formatMessage(msg`${dry ? msg`会改` : msg`已改`}${folderOf(r.path)}默认值`, locale))
    for (const c of r.changes) lines.push('  ' + formatMessage(changeLine(c), locale))
  }
  lines.push(formatMessage(msg`${name}（里面 ${r.assets} 个资产）`, locale))
  const own = r.defaults ? defaultsLine(r.defaults, undefined, undefined, locale) : ''
  lines.push(formatMessage(msg`  自己设的默认值：${own || msg`没有`}`, locale))
  const eff = defaultsLine(r.effective, r.effective.from, r.path, locale)
  lines.push(formatMessage(msg`  生效的默认值：${eff || msg`没有`}${r.effective.stage ? '' : msg`；没有文件夹设默认阶段，新文件按资产库的默认值记为 ${stageLabel(r.libraryStage)}`}`, locale))
  const e = r.existing
  if (e) {
    lines.push(formatMessage(msg`已有的 ${e.total} 个资产：${dry ? msg`会改` : msg`改了`} ${e.changed} 个，${e.total - e.changed - e.failed} 个没有差别${e.failed ? msg`，${e.failed} 个失败` : ''}`, locale))
    // what changes, counted: a few hundred assets going the same way are one line
    const kinds = new Map<string, number>()
    for (const x of e.results) for (const c of x.changes) {
      const k = formatMessage(c.field === 'tags'
        ? msg`标签：加上 ${(c.after as string[] ?? []).filter(t => !((c.before as string[] | null) ?? []).includes(t)).map(quoteIfSpace).join(',')}`
        : changeLine(c), locale)
      kinds.set(k, (kinds.get(k) ?? 0) + 1)
    }
    for (const [k, n] of kinds) lines.push(`  ${k} ×${n}`)
    const changed = e.results.filter(x => !x.error)
    for (const x of changed.slice(0, LIST_MAX)) lines.push(`  ${dry ? formatMessage(msg`会改`, locale) : formatMessage(msg`已改`, locale)} ${quoteIfSpace(x.path)} ${x.id}`)
    if (changed.length > LIST_MAX) lines.push(formatMessage(msg`  … 还有 ${changed.length - LIST_MAX} 个（--json 给出全部，带每处改之前的值）`, locale))
    for (const x of e.results.filter(x => x.error)) lines.push(formatMessage(msg`  × ${quoteIfSpace(x.path)}：${messageOf(x.error)}`, locale))
  }
  if (r.differing) {
    lines.push(formatMessage(msg`${r.differing} 个资产的阶段和所在文件夹的默认值不同（${DEFAULT_IS_NOT_A_RULE_MSG}）`, locale))
    if (!e) lines.push('  ' + formatMessage(applyHint(r.path), locale))
  }
  return lines.join('\n')
}

export function jobText(j: JobInfo, locale?: Locale): string {
  const parts = [formatMessage(msg`任务 ${j.id}`, locale), formatMessage(msg`类别=${j.kind}`, locale), formatMessage(msg`状态=${j.status}`, locale)]
  if (j.creator) parts.push(formatMessage(msg`方式=${j.creator}`, locale))
  if (j.stage) parts.push(formatMessage(msg`阶段=${j.stage}`, locale))
  if (j.assetId) parts.push(formatMessage(msg`资产=${j.assetId}`, locale))
  if (j.progress !== undefined) parts.push(formatMessage(msg`进度=${Math.round(j.progress * 100)}%`, locale))
  if (j.message || j.messageI18n) parts.push(formatMessage(msg`说明=${JSON.stringify(formatMessage(j.messageI18n ?? j.message, locale))}`, locale))
  if (j.error || j.errorI18n) parts.push(formatMessage(msg`错误=${JSON.stringify(formatMessage(j.errorI18n ?? j.error, locale))}${j.retryable === false ? msg`（重试也没用）` : ''}`, locale))
  if (j.outputs.length) parts.push(formatMessage(msg`产出=${j.outputs.join(',')}`, locale))
  if (j.action) parts.push(formatMessage(msg`需要：${j.action.label}（插件页面 ${j.action.page}）`, locale))
  return parts.join(' ')
}

export function creatorsText(list: CreatorInfo[], locale?: Locale): string {
  if (!list.length) return formatMessage(msg`没有可用的创建方式（没有启用创建插件）`, locale)
  return list.map(c => {
    const inputs = c.inputs.map(i => `${i.role}${i.formats?.length ? `[${i.formats.join('|')}]` : ''}${i.required ? '' : '?'}`).join(', ')
    const props = Object.keys(((c.params as { properties?: Record<string, unknown> }).properties) ?? {})
    return formatMessage(msg`${c.id} ${JSON.stringify(c.displayName)} 插件=${c.pluginId}${inputs ? msg` 输入：${inputs}` : ''}${props.length ? msg` 参数：${props.join(', ')}` : ''}${c.page ? msg`（在网页里打开它自己的页面）` : ''}`, locale)
  }).join('\n')
}

export function actionsText(list: ActionInfo[], locale?: Locale): string {
  if (!list.length) return formatMessage(msg`这些资产没有可用的动作`, locale)
  return list.map(a => formatMessage(msg`${a.id} ${JSON.stringify(a.title)} 插件=${a.pluginId}${a.target ? msg` 需要目标：${a.target.formats.join('|')}` : ''}`, locale)).join('\n')
}

export function exportPlanText(p: ExportPlan, locale?: Locale): string {
  const lines = [formatMessage(msg`${p.files.length} 个文件，${p.bytes} 字节，依赖 ${p.dependencies} 个${p.duplicateNames ? msg`（有重名！）` : ''}`, locale)]
  for (const f of p.files) lines.push(`${f.path} ← ${f.assetId}${f.fromFile ? formatMessage(msg`（文件 ${f.fromFile}）`, locale) : ''}${f.dependency ? formatMessage(msg` [依赖]`, locale) : ''}`)
  return lines.join('\n')
}
