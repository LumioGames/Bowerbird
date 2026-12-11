/**
 * Compact text renderings of the capabilities (capabilities.ts), the same for the MCP tools and the `bb` command
 * line (ADR-071; api-and-agent.md「工具设计约定」): fixed fields, nothing recomputable, every asset line carries stage,
 * review status and issue markers. Chinese only (ADR-061: command line and MCP output are not translated).
 */
import type {
  ApplyChange, ApplyResponse, AssetDetail, AssetSummary, CreatorInfo, ExportPlan, FolderDefaultsResponse, IssuesResponse, JobInfo, Lineage,
  Provenance, RegisterResponse, SearchResponse, StageDifferences, StageNote, SummaryResponse, Vocabulary, ActionInfo
} from '@bowerbird/schema'

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function quoteIfSpace(v: string): string { return /\s/.test(v) ? JSON.stringify(v) : v }

/** One search hit / relation end: `id 路径 格式 阶段= 校验= [问题=] [标记=] [标签=] [角标=]`. */
export function summaryLine(s: AssetSummary): string {
  const parts = [s.id, quoteIfSpace(s.path), s.format, `阶段=${s.stage}`, `校验=${s.review}`]
  if (s.issueLevel) parts.push(`问题=${s.issueLevel}×${s.issueCount}`)
  if (s.flags.length) parts.push(`标记=${s.flags.join(',')}`)
  if (s.tags.length) parts.push(`标签=${s.tags.map(quoteIfSpace).join(',')}`)
  if (s.autoTags.length) parts.push(`AI标签=${s.autoTags.map(quoteIfSpace).join(',')}`)
  if (s.badge) parts.push(`角标=${quoteIfSpace(s.badge)}`)
  if (s.auxiliary) parts.push('附属文件')
  if (s.missingPlugin) parts.push(`需要插件=${s.missingPlugin.id}`)
  if (s.score !== undefined) parts.push(`相关度=${s.score.toFixed(3)}`)
  return parts.join(' ')
}

export function searchText(r: SearchResponse): string {
  const lines = [`${r.items.length} 个，共约 ${r.total} 个`]
  if (r.scopedToApproved) lines.push('提示：资产库设定 Agent 只看到通过和免审的资产；要看其他的，加上校验状态条件')
  for (const s of r.items) lines.push(summaryLine(s))
  if (r.cursor) lines.push(`下一页：--cursor ${r.cursor}`)
  return lines.join('\n')
}

/** How an asset was made (ADR-070). */
export function provenanceLine(p: Provenance): string {
  const parts = [`方式=${p.method}`]
  if (p.tool) parts.push(`工具=${quoteIfSpace(p.tool)}`)
  if (p.plugin) parts.push(`插件=${p.plugin}`)
  if (p.prompt) parts.push(`提示词=${JSON.stringify(clip(p.prompt, 160))}`)
  if (p.params && Object.keys(p.params).length) parts.push(`参数=${clip(JSON.stringify(p.params), 160)}`)
  if (p.batch) parts.push(`批次=${p.batch}`)
  parts.push(`执行者=${p.by}`, `时间=${p.at}`)
  if (p.note) parts.push(`备注=${JSON.stringify(clip(p.note, 160))}`)
  return parts.join(' ')
}

const REL_NAMES: Record<string, string> = { source: '来源', reference: '参考', uses: '引用', belongs: '归属' }
const relName = (t: string) => REL_NAMES[t] ?? t

export function detailText(d: AssetDetail, summary?: SummaryResponse | null): string {
  const lines: string[] = []
  lines.push(`${d.name}  ${d.id}`)
  lines.push(`路径=${quoteIfSpace(d.path)} 格式=${d.format} 阶段=${d.stage} 校验=${d.review} 大小=${d.size} 指纹=${d.hash}`)
  lines.push(d.metaPath ? `元数据文件=${quoteIfSpace(d.metaPath)}${d.modifiedBy ? ` 最后修改者=${d.modifiedBy}` : ''}` : '元数据文件：没有（还没有人给它记下信息）')
  const v = d.reviewVerdict
  if (v) lines.push(`校验结论：${v.status}${v.by ? ` ${v.by}` : ''}${v.at ? ` ${v.at}` : ''}${v.note ? ` 意见=${JSON.stringify(v.note)}` : ''}`)
  if (d.tags.length || d.autoTags.length) lines.push(`标签=${d.tags.join(',') || '-'}${d.autoTags.length ? ` AI标签=${d.autoTags.join(',')}` : ''}`)
  if (d.descriptionFull) lines.push(`描述：${clip(d.descriptionFull, 400)}`)
  else if (d.auto?.description) lines.push(`AI 描述：${clip(d.auto.description, 400)}`)
  const tech = Object.entries(d.tech)
  if (tech.length) lines.push(`技术信息：${tech.map(([k, val]) => `${k}=${val}`).join(' ')}`)
  if (d.views) lines.push(`四视图：${d.views.rows}×${d.views.cols} ${d.views.cells.map(c => c ?? '-').join(',')}`)
  if (d.targetSize) lines.push(`目标尺寸：${d.targetSize.w}×${d.targetSize.h}×${d.targetSize.d} 米（来自 ${d.targetSize.from}）`)
  if (d.flags.length) lines.push(`标记=${d.flags.join(',')}`)
  for (const i of d.issues) {
    const extra = i.type === 'lfs-pointer' ? '（未拉取的 Git LFS 指针，请先安装 git-lfs 再 git lfs pull）'
      : i.type === 'missing-file' && i.details?.reason === 'sidecar-only' ? '（磁盘上只有 .bmeta，找不到原文件）'
        : ''
    lines.push(`问题：[${i.level}] ${i.type}${i.relation ? ` ${i.relation.type}→${i.relation.to}` : ''}${i.path ? ` ${i.path}` : ''}${extra}`)
  }
  for (const c of d.checks) if (c.verdict !== 'pass') lines.push(`检查：[${c.verdict}] ${c.rule} ${c.message}`)
  if (d.provenance) lines.push(`出处：${provenanceLine(d.provenance)}`)
  for (const r of d.relations.outgoing) {
    const end = r.target ? quoteIfSpace(r.target.path) : `${r.targetName ?? '?'} [断链${r.targetInTrash ? '，在回收站' : ''}]`
    lines.push(`→ ${relName(r.type)}${r.slot ? `(${r.slot})` : ''}${r.role ? `[${r.role}]` : ''} ${r.to} ${end}${r.stale ? ' [上游已更新]' : ''}`)
  }
  for (const r of d.relations.incoming) {
    lines.push(`← ${relName(r.type)}${r.slot ? `(${r.slot})` : ''} ${r.from} ${r.target ? quoteIfSpace(r.target.path) : ''}`.trimEnd())
  }
  if (d.unresolvedRefs.length) lines.push(`文件里引用了但没找到：${d.unresolvedRefs.join(', ')}`)
  if (d.bundleFiles) lines.push(`包式资产：${d.bundleFiles.length} 个文件${d.bundleFiles.find(f => f.entry) ? `，入口 ${d.bundleFiles.find(f => f.entry)!.path}` : ''}`)
  if (summary?.text) lines.push(`摘要：${summary.text}`)
  return lines.join('\n')
}

export const OVERVIEW_NONE = '这种格式没有概览图'
export const OVERVIEW_NOT_RENDERED = '概览图还没有渲染，有人打开页面后才会生成'
export const OVERVIEW_FAILED = '概览图读取失败'

/**
 * One sentence about the overview image: there is one; the format has none; it has not been rendered yet
 * (the server explains why); or (when fetching it went wrong) it could not be read. Never two of them.
 */
export function overviewNote(summary: SummaryResponse | null | undefined, fetchFailed = false): string {
  if (!summary) return `概览图：${OVERVIEW_FAILED}`
  if (summary.image) return fetchFailed ? `概览图：${OVERVIEW_FAILED}` : '概览图：有'
  return `概览图：${summary.imageMissingReason ?? OVERVIEW_NONE}`
}

export function lineageText(l: Lineage): string {
  const name = new Map<string, string>()
  for (const n of l.nodes) name.set(n.id, n.path)
  for (const m of l.missing) name.set(m.id, `${m.name ?? m.id} [不在资产库${m.inTrash ? '，在回收站' : ''}]`)
  const lines = [`中心 ${l.center} ${name.get(l.center) ?? ''}`.trimEnd(), '资产：']
  for (const n of l.nodes) {
    lines.push('  ' + summaryLine(n))
    const p = l.provenance[n.id]
    if (p) lines.push(`      出处：${provenanceLine(p)}`)
  }
  if (l.missing.length) for (const m of l.missing) lines.push(`  ${m.id} ${m.name ?? '?'} [不在资产库${m.inTrash ? '，在回收站' : ''}]`)
  lines.push('关系：')
  for (const e of l.edges) {
    const flags = [e.broken ? '断链' : '', e.stale ? '上游已更新' : ''].filter(Boolean)
    lines.push(`  ${name.get(e.from) ?? e.from} --${relName(e.type)}${e.slot ? `(${e.slot})` : ''}${e.role ? `[${e.role}]` : ''}--> ${name.get(e.to) ?? e.to}${flags.length ? ` [${flags.join(',')}]` : ''}`)
  }
  if (!l.edges.length) lines.push('  （没有）')
  return lines.join('\n')
}

export function newTagsText(newTags: RegisterResponse['newTags']): string[] {
  return newTags.map(t => {
    const sim = t.similar.length ? `，已有相近的：${t.similar.join('、')}` : ''
    const hint = t.hint === 'review' ? '；提示：审核/定稿状态建议改用校验状态（review）字段，而不是标签'
      : t.hint === 'stage' ? '；提示：物料用途建议改用阶段（stage）字段，而不是标签' : ''
    return `新标签 ${JSON.stringify(t.tag)}${sim}${hint}`
  })
}

const STAGE_NAMES: Record<string, string> = { reference: '参考素材', production: '生产物料', runtime: '运行时物料' }
const stageLabel = (s: string) => (STAGE_NAMES[s] ? `${s}（${STAGE_NAMES[s]}）` : s)
/** A folder as the texts name it: `文件夹 props/`, the root as `资产库根文件夹`. */
const folderLabel = (f: string | undefined) => (f ? `文件夹 ${quoteIfSpace(f + '/')}` : '资产库根文件夹')
/** `文件夹 props/ 的` / `资产库根文件夹的`: a path is set off from the words after it. */
const folderOf = (f: string | undefined) => (f ? `${folderLabel(f)} 的` : `${folderLabel(f)}的`)
export const DEFAULT_IS_NOT_A_RULE = '默认值不是强制的，有意的就不用管'

/**
 * What writes assumed about the stage, said back (ADR-090): which default a missing stage was taken from, and a
 * given stage that differs from the folder's default. Notes that say the same thing are one line with a count and
 * the first few paths, so the reply does not grow with the manifest. `batch` is how many items the write had: with
 * more than one, every line says which items it is about, also when only one of them has a note.
 */
export function stageNotesText(entries: Array<{ path: string | null; note: StageNote }>, batch = entries.length, dryRun = false): string[] {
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
    const whose = d.from === 'folder' ? folderOf(d.folder) : '资产库的'
    const count = many ? `${Math.max(paths.length, 1)} 项` : ''
    const list = many && paths.length ? `：${paths.slice(0, 5).map(quoteIfSpace).join('、')}${paths.length > 5 ? ' 等' : ''}` : ''
    if (n.given) return `提示：${count}${many ? '的' : ''}阶段 ${n.value} 和${whose}默认值 ${d.stage} 不同（${DEFAULT_IS_NOT_A_RULE}）${list}`
    const put = dryRun ? '会记为' : '记为'
    if (n.value !== d.stage) return `${count}没有指定阶段，沿用第一次看见文件时算的 ${stageLabel(n.value)}；现在${whose}默认值是 ${d.stage}${list}`
    if (d.from === 'folder') return `${count}没有指定阶段，按${whose}默认值${put} ${stageLabel(n.value)}${list}`
    return `${count}没有指定阶段，所在文件夹也没有设默认阶段，按资产库的默认值${put} ${stageLabel(n.value)}${list}`
  })
}

export function registerText(r: RegisterResponse, label?: string): string {
  const lines: string[] = []
  if (r.skipped || !r.asset) lines.push(`已跳过${label ? ` ${label}` : ''}（同名文件已存在）`)
  else lines.push(`已登记 ${summaryLine(r.asset)}`)
  lines.push(...newTagsText(r.newTags))
  return lines.join('\n')
}

const FIELD_NAMES: Record<string, string> = {
  stage: '阶段', tags: '标签', description: '描述', review: '校验', provenance: '出处', relations: '关系', views: '四视图', auxiliary: '附属文件'
}
const fieldName = (f: string) => FIELD_NAMES[f] ?? (f.startsWith('fields.') ? `自定义字段 ${f.slice(7)}` : f)
const brief = (v: unknown) => (v === null || v === undefined ? '（空）' : clip(typeof v === 'string' ? v : JSON.stringify(v), 120))

/** What a wanted-state write did (or, on a dry run, would do), item by item (ADR-068). */
export function applyText(r: ApplyResponse): string {
  const changed = r.results.filter(x => x.changed).length
  const failed = r.results.filter(x => x.error).length
  const lines = [`${r.dryRun ? '试运行，没有写入：' : ''}${r.results.length} 项，${r.dryRun ? '会改' : '改了'} ${changed} 项，${r.results.length - changed - failed} 项没有差别${failed ? `，${failed} 项失败` : ''}`]
  for (const x of r.results) {
    const who = x.path ?? x.id ?? `第 ${x.index + 1} 项`
    if (x.error) { lines.push(`× ${who}：${x.error.message}`); continue }
    if (!x.changed) continue
    lines.push(`${r.dryRun ? '会改' : '已改'} ${who}${x.id ? ` ${x.id}` : ''}`)
    for (const c of x.changes) lines.push(`  ${fieldName(c.field)}：${brief(c.before)} → ${brief(c.after)}`)
  }
  lines.push(...stageNotesText(r.results.flatMap(x => (x.stage ? [{ path: x.path ?? x.id, note: x.stage }] : [])), r.results.length, r.dryRun))
  lines.push(...newTagsText(r.newTags))
  return lines.join('\n')
}

export function issuesText(r: IssuesResponse): string {
  const lines = [`${r.assetCount} 个资产上共 ${r.total} 条问题`]
  let lfsCount = 0
  for (const i of r.issues) {
    const a = i.assetId ? r.assets[i.assetId] : undefined
    const where = a ? `${a.id} ${quoteIfSpace(a.path)}` : (i.path ?? '')
    lines.push(`[${i.level}] ${i.type} ${where}`.trimEnd())
    if (i.relation) lines.push(`  关系：${relName(i.relation.type)}${i.relation.slot ? `(${i.relation.slot})` : ''} → ${i.relation.to}`)
    if (i.type === 'lfs-pointer') {
      lfsCount++
      const sz = typeof i.details?.expectedSize === 'number' ? `，原文件约 ${i.details.expectedSize} 字节` : ''
      lines.push(`  说明：这是还没有拉取下来的 Git LFS 指针文件${sz}；请先安装 git-lfs 再运行 git lfs pull`)
    } else if (i.type === 'missing-file' && i.details?.reason === 'sidecar-only') {
      lines.push('  说明：磁盘上只有 .bmeta 元数据文件，找不到原文件（可能原文件未提交进仓库或已被删）')
    } else if (i.type === 'missing-file' && i.details?.reason === 'both-gone') {
      lines.push('  说明：原文件和 .bmeta 都已不在磁盘，但索引里仍保留它的关系和记录')
    } else if (i.type === 'version-commit-failed') {
      const d = i.details as { store?: string; error?: string; paths?: number }
      lines.push(`  说明：版本插件「${d.store ?? ''}」没能把改动存成版本：${d.error ?? ''}`, `  ${d.paths ?? 0} 个文件等着，下一次改动时会再交；解决以后用 bb resolve version-commit-failed --action retry 马上再试`)
    } else if (i.type === 'metadata-conflict' && i.details?.kind === 'merge') {
      const d = i.details as { localTags?: string[]; conflictTags?: string[]; fields?: string[] }
      lines.push(`  说明：版本工具合并时把两边都写进了这份 .bmeta（不同的字段：${(d.fields ?? []).join('、') || '无'}）；这台电脑的标签 ${(d.localTags ?? []).join(',') || '无'}，另一边 ${(d.conflictTags ?? []).join(',') || '无'}`,
        `  处理：bb resolve ${i.id} --action keep-local（留这台电脑的）、keep-conflict（留另一边的）或 merge（合并两份）`)
    }
    if (Object.keys(i.details ?? {}).length) lines.push(`  详情：${clip(JSON.stringify(i.details), 160)}`)
    lines.push(`  标识：${i.id}`)
  }
  if (lfsCount > 0) {
    lines.push(`提示：以上 ${lfsCount} 个文件是未拉取的 Git LFS 指针，请先安装 git-lfs，再在仓库目录运行 git lfs pull，随后重新扫描`)
  }
  return lines.join('\n')
}

/** Assets a text lists before it says how many more there are. */
const LIST_MAX = 10

const REVIEW_WORDS: Record<string, string> = { exempt: '免审', pending: '待审' }
/** `阶段=runtime 校验=免审 标签=a,b`; an item taken from another folder says so. */
function defaultsLine(d: { stage?: string; review?: string; tags?: string[] }, from?: Record<string, string>, self?: string): string {
  const src = (k: string) => (from && from[k] !== undefined && from[k] !== self ? `（继承自${from[k] ? ` ${quoteIfSpace(from[k] + '/')}` : '根文件夹'}）` : '')
  const parts: string[] = []
  if (d.stage) parts.push(`阶段=${d.stage}${src('stage')}`)
  if (d.review) parts.push(`校验=${REVIEW_WORDS[d.review] ?? d.review}${src('review')}`)
  if (d.tags?.length) parts.push(`标签=${d.tags.map(quoteIfSpace).join(',')}${src('tags')}`)
  return parts.join(' ')
}

/** The library's own conventions (ADR-090): fallback stage, folder defaults with inheritance, ignore rules. */
function conventionsText(c: NonNullable<Vocabulary['conventions']>): string[] {
  const lines = ['这个资产库的规范：']
  lines.push(`  资产库默认阶段：${stageLabel(c.defaultStage)}。没有文件夹设默认阶段的地方，新文件记为它`)
  const setting = c.folders.filter(f => f.defaults && defaultsLine(f.defaults))
  if (!c.folders.length) lines.push('  文件夹默认值：没有文件夹设过')
  else {
    lines.push(`  文件夹（新文件按所在文件夹的默认值记；没列出的文件夹沿用最近一个列出的上级）${setting.length ? '' : '：没有文件夹设过默认值'}`)
    for (const f of c.folders) {
      const eff = defaultsLine(f.effective, f.effective.from, f.path)
      lines.push(`    ${f.path ? quoteIfSpace(f.path + '/') : '（根）'} ${eff || '没有默认值'} 资产=${f.count}${f.description ? ` 备注=${JSON.stringify(clip(f.description, 120))}` : ''}`)
    }
  }
  lines.push(`  忽略规则（.bbignore）：${c.ignore.rules.map(quoteIfSpace).join(' ') || '没有'}；内置：${c.ignore.builtin.join(' ')}`)
  return lines
}

export function vocabularyText(v: Vocabulary): string {
  const lines: string[] = []
  if (v.stages.some(s => s.description)) {
    lines.push('物料阶段（说的是用途，不是验收结果；通过与否看校验状态，运行时物料可以还没通过）：')
    for (const s of v.stages) lines.push(`  ${s.id} ${s.name}${s.description ? `：${s.description}` : ''}`)
  } else lines.push(`物料阶段：${v.stages.map(s => `${s.id}(${s.name})`).join(' ')}`)
  if (v.reviews.some(s => s.description)) {
    lines.push('校验状态（通过、打回只由人给出）：')
    for (const s of v.reviews) lines.push(`  ${s.id} ${s.name}${s.description ? `：${s.description}` : ''}`)
  } else lines.push(`校验状态：${v.reviews.map(s => `${s.id}(${s.name})`).join(' ')}`)
  lines.push(`格式：${v.formats.map(f => `${f.id}×${f.count}`).join(' ') || '-'}`)
  lines.push(`关系类型：${v.relationTypes.map(r => `${r.id}(${r.name}/${r.inverseName}${r.tracksVersion ? '，跟踪上游' : ''})`).join(' ')}`)
  lines.push(`标签（${v.tags.length} 个）：${v.tags.map(t => `${quoteIfSpace(t.name)}×${t.count}`).join(' ') || '-'}`)
  if (v.methods.length) lines.push(`生产方式：${v.methods.map(m => `${m.id}×${m.count}`).join(' ')}`)
  if (v.actors.length) lines.push(`执行者：${v.actors.map(m => `${m.id}×${m.count}`).join(' ')}`)
  if (v.templates.length) lines.push(`模板：${v.templates.map(t => `${t.id}(${t.displayName})`).join(' ')}`)
  if (v.designObjects.length) lines.push(`设计对象：${v.designObjects.map(d => `${d.id} ${quoteIfSpace(d.title ?? d.name)}`).join('；')}`)
  if (v.conventions) lines.push(...conventionsText(v.conventions))
  return lines.join('\n')
}

/**
 * How to bring existing assets in line, in words both the command line and MCP read (parameter names). It says that
 * the folder-wide way also changes the ones that differ on purpose, and what to use for only some of them.
 */
const applyHint = (folder: string) => `要把它们全部改成默认值（有意不同的也会被改）：folder ${folder ? quoteIfSpace(folder) : '.'}，加上 applyToExisting、only=stage；先加 dryRun 看会改什么。只改其中几个：用 apply 逐个写阶段`

/**
 * Assets whose stage is not the default of their folder (ADR-092): a hint after the issues, grouped by the folder
 * that sets the default. Nothing when there is none.
 */
export function stageDifferencesText(d: StageDifferences): string[] {
  if (!d.total) return []
  const lines = [`提示：${d.total} 个资产的阶段和所在文件夹的默认值不同（${DEFAULT_IS_NOT_A_RULE}）`]
  for (const g of d.groups) {
    lines.push(`  ${folderLabel(g.from)} 默认 ${g.stage}：${g.count} 个不同（${Object.entries(g.stages).map(([k, n]) => `${k}×${n}`).join(' ')}）`)
    for (const a of g.assets.slice(0, LIST_MAX)) lines.push(`    ${a.id} ${quoteIfSpace(a.path)} 阶段=${a.stage}`)
    if (g.count > Math.min(g.assets.length, LIST_MAX)) lines.push(`    … 还有 ${g.count - Math.min(g.assets.length, LIST_MAX)} 个`)
  }
  lines.push(`  ${applyHint(d.groups.length === 1 ? d.groups[0]!.from : '<文件夹>')}`)
  return lines
}

const changeLine = (c: ApplyChange) => `${fieldName(c.field)}：${brief(c.before)} → ${brief(c.after)}`

/** A folder's defaults, what a call changed in them and — when asked — in the assets already inside (ADR-091). */
export function folderText(r: FolderDefaultsResponse): string {
  const lines: string[] = []
  const name = folderLabel(r.path)
  const dry = r.dryRun
  if (dry && (r.changes.length || r.existing)) lines.push('试运行，没有写入：')
  if (r.changes.length) {
    lines.push(`${dry ? '会改' : '已改'}${folderOf(r.path)}默认值`)
    for (const c of r.changes) lines.push(`  ${changeLine(c)}`)
  }
  lines.push(`${name}（里面 ${r.assets} 个资产）`)
  const own = r.defaults ? defaultsLine(r.defaults) : ''
  lines.push(`  自己设的默认值：${own || '没有'}`)
  const eff = defaultsLine(r.effective, r.effective.from, r.path)
  lines.push(`  生效的默认值：${eff || '没有'}${r.effective.stage ? '' : `；没有文件夹设默认阶段，新文件按资产库的默认值记为 ${stageLabel(r.libraryStage)}`}`)
  const e = r.existing
  if (e) {
    lines.push(`已有的 ${e.total} 个资产：${dry ? '会改' : '改了'} ${e.changed} 个，${e.total - e.changed - e.failed} 个没有差别${e.failed ? `，${e.failed} 个失败` : ''}`)
    // what changes, counted: a few hundred assets going the same way are one line
    const kinds = new Map<string, number>()
    for (const x of e.results) for (const c of x.changes) {
      const k = c.field === 'tags'
        ? `标签：加上 ${(c.after as string[] ?? []).filter(t => !((c.before as string[] | null) ?? []).includes(t)).map(quoteIfSpace).join(',')}`
        : changeLine(c)
      kinds.set(k, (kinds.get(k) ?? 0) + 1)
    }
    for (const [k, n] of kinds) lines.push(`  ${k} ×${n}`)
    const changed = e.results.filter(x => !x.error)
    for (const x of changed.slice(0, LIST_MAX)) lines.push(`  ${dry ? '会改' : '已改'} ${quoteIfSpace(x.path)} ${x.id}`)
    if (changed.length > LIST_MAX) lines.push(`  … 还有 ${changed.length - LIST_MAX} 个（--json 给出全部，带每处改之前的值）`)
    for (const x of e.results.filter(x => x.error)) lines.push(`  × ${quoteIfSpace(x.path)}：${x.error!.message}`)
  }
  if (r.differing) {
    lines.push(`${r.differing} 个资产的阶段和所在文件夹的默认值不同（${DEFAULT_IS_NOT_A_RULE}）`)
    if (!e) lines.push(`  ${applyHint(r.path)}`)
  }
  return lines.join('\n')
}

export function jobText(j: JobInfo): string {
  const parts = [`任务 ${j.id}`, `类别=${j.kind}`, `状态=${j.status}`]
  if (j.creator) parts.push(`方式=${j.creator}`)
  if (j.stage) parts.push(`阶段=${j.stage}`)
  if (j.assetId) parts.push(`资产=${j.assetId}`)
  if (j.progress !== undefined) parts.push(`进度=${Math.round(j.progress * 100)}%`)
  if (j.message) parts.push(`说明=${JSON.stringify(j.message)}`)
  if (j.error) parts.push(`错误=${JSON.stringify(j.error)}${j.retryable === false ? '（重试也没用）' : ''}`)
  if (j.outputs.length) parts.push(`产出=${j.outputs.join(',')}`)
  if (j.action) parts.push(`需要：${j.action.label}（插件页面 ${j.action.page}）`)
  return parts.join(' ')
}

export function creatorsText(list: CreatorInfo[]): string {
  if (!list.length) return '没有可用的创建方式（没有启用创建插件）'
  return list.map(c => {
    const inputs = c.inputs.map(i => `${i.role}${i.formats?.length ? `[${i.formats.join('|')}]` : ''}${i.required ? '' : '?'}`).join(', ')
    const props = Object.keys(((c.params as { properties?: Record<string, unknown> }).properties) ?? {})
    return `${c.id} ${JSON.stringify(c.displayName)} 插件=${c.pluginId}${inputs ? ` 输入：${inputs}` : ''}${props.length ? ` 参数：${props.join(', ')}` : ''}${c.page ? '（在网页里打开它自己的页面）' : ''}`
  }).join('\n')
}

export function actionsText(list: ActionInfo[]): string {
  if (!list.length) return '这些资产没有可用的动作'
  return list.map(a => `${a.id} ${JSON.stringify(a.title)} 插件=${a.pluginId}`).join('\n')
}

export function exportPlanText(p: ExportPlan): string {
  const lines = [`${p.files.length} 个文件，${p.bytes} 字节，依赖 ${p.dependencies} 个${p.duplicateNames ? '（有重名！）' : ''}`]
  for (const f of p.files) lines.push(`${f.path} ← ${f.assetId}${f.fromFile ? `（文件 ${f.fromFile}）` : ''}${f.dependency ? ' [依赖]' : ''}`)
  return lines.join('\n')
}
