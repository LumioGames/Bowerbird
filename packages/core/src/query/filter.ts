/**
 * Structured filter → SQL over the index (search.md「筛选字段」). The result is a boolean expression over the
 * `assets` table aliased `a`, plus its positional parameters. Fields AND together; values inside one array OR.
 */
import { Guid, normalizeTag, TECH_ALIASES, type Filter } from '@bowerbird/schema'

export interface Where {
  sql: string
  params: unknown[]
  /** Something beyond the default scope (auxiliary and discarded exclusions) narrows the result. */
  restrictive: boolean
}

const ph = (n: number): string => Array.from({ length: n }, () => '?').join(', ')
const nonEmpty = <T>(arr: T[] | undefined): arr is T[] => Array.isArray(arr) && arr.length > 0

/** `props/` → `props`; `./a/b/` → `a/b`; `/` → `` (library root). */
export function normalizeFolder(folder: string): string {
  return folder.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
}

/**
 * A `name` entry as a LIKE pattern (escape character `\`): a plain word matches anywhere in the name; with `*` or `?`
 * the entry is a pattern for the whole name. LIKE folds the case of Latin letters only, like the rest of the index.
 */
export function nameLike(entry: string): string {
  const esc = entry.replace(/[\\%_]/g, c => '\\' + c)
  return /[*?]/.test(entry) ? esc.replace(/\*/g, '%').replace(/\?/g, '_') : `%${esc}%`
}

/** The same match in memory (the trash is filtered there). */
export function nameMatcher(entry: string): (name: string) => boolean {
  const esc = entry.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const re = /[*?]/.test(entry) ? new RegExp('^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'is') : null
  const word = entry.toLowerCase()
  return name => (re ? re.test(name) : name.toLowerCase().includes(word))
}

/** A folder and everything below it, as a condition on `a.folder`; null for the library root (everything). */
function underFolder(folderIn: string): { sql: string; params: unknown[] } | null {
  const folder = normalizeFolder(folderIn)
  if (folder === '') return null
  // '0' is the character after '/': the range covers every sub folder and stays index-friendly.
  return { sql: '(a.folder = ? OR (a.folder >= ? AND a.folder < ?))', params: [folder, folder + '/', folder + '0'] }
}

/** `agent` matches every agent; `agent:modeler` only that one (schema actorMatches). */
function actorCond(col: string, who: string): { sql: string; params: unknown[] } {
  return who.includes(':') ? { sql: `${col} = ?`, params: [who] } : { sql: `(${col} >= ? AND ${col} < ?)`, params: [who + ':', who + ';'] }
}

/** ISO time for comparison with stored UTC ISO strings; unparseable values are passed through. */
export function normalizeTime(value: string): string {
  const t = Date.parse(value)
  return Number.isNaN(t) ? value : new Date(t).toISOString()
}

/** Whether the filter asks for an explicit review condition (agent scope only applies without one). */
export function hasReviewCondition(filter: Filter | undefined): boolean {
  return nonEmpty(filter?.review)
}

export function buildWhere(f: Filter): Where {
  const conds: string[] = []
  const params: unknown[] = []
  let defaults = 0
  const add = (sql: string, ...p: unknown[]): void => { conds.push(sql); params.push(...p) }

  const not = f.not ?? {}
  if (nonEmpty(f.stage)) add(`a.stage IN (${ph(f.stage.length)})`, ...f.stage)
  if (nonEmpty(not.stage)) add(`a.stage NOT IN (${ph(not.stage.length)})`, ...not.stage)
  if (nonEmpty(f.format)) add(`a.format IN (${ph(f.format.length)})`, ...f.format)
  if (nonEmpty(not.format)) add(`a.format NOT IN (${ph(not.format.length)})`, ...not.format)

  if (f.tags) {
    const ai = f.humanTagsOnly ? ' AND ai = 0' : ''
    const all = (f.tags.all ?? []).map(normalizeTag).filter(Boolean)
    const any = (f.tags.any ?? []).map(normalizeTag).filter(Boolean)
    const none = (f.tags.none ?? []).map(normalizeTag).filter(Boolean)
    for (const t of new Set(all)) add(`a.id IN (SELECT asset_id FROM tags WHERE tag = ?${ai})`, t)
    if (any.length) add(`a.id IN (SELECT asset_id FROM tags WHERE tag IN (${ph(any.length)})${ai})`, ...any)
    if (none.length) add(`a.id NOT IN (SELECT asset_id FROM tags WHERE tag IN (${ph(none.length)})${ai})`, ...none)
  }

  if (f.folder !== undefined) {
    if (f.folderExact) add('a.folder = ?', normalizeFolder(f.folder))
    else { const u = underFolder(f.folder); if (u) add(u.sql, ...u.params) }
  }
  // leaving out the library root leaves out everything
  for (const folder of not.folder ?? []) { const u = underFolder(folder); if (u) add(`NOT ${u.sql}`, ...u.params); else add('0') }

  for (const n of f.name ?? []) if (n) add("a.name LIKE ? ESCAPE '\\'", nameLike(n))
  for (const n of not.name ?? []) if (n) add("a.name NOT LIKE ? ESCAPE '\\'", nameLike(n))

  if (nonEmpty(f.review)) add(`a.review IN (${ph(f.review.length)})`, ...f.review)
  if (nonEmpty(not.review)) add(`a.review NOT IN (${ph(not.review.length)})`, ...not.review)
  if (f.hasIssues === true) add('a.issue_level >= 2')
  else if (f.hasIssues === false) add('a.issue_level < 2')
  if (nonEmpty(f.issue)) add(`a.id IN (SELECT asset_id FROM issues WHERE asset_id IS NOT NULL AND type IN (${ph(f.issue.length)}))`, ...f.issue)
  if (nonEmpty(not.issue)) add(`a.id NOT IN (SELECT asset_id FROM issues WHERE asset_id IS NOT NULL AND type IN (${ph(not.issue.length)}))`, ...not.issue)

  for (const [rawKey, c] of Object.entries(f.tech ?? {})) {
    const key = TECH_ALIASES[rawKey] ?? rawKey
    const parts: string[] = []
    const p: unknown[] = [key]
    if (c.eq !== undefined) {
      if (typeof c.eq === 'number') { parts.push('num = ?'); p.push(c.eq) }
      else if (typeof c.eq === 'boolean') { parts.push('(num = ? OR txt = ?)'); p.push(c.eq ? 1 : 0, String(c.eq)) }
      else { parts.push('txt = ?'); p.push(c.eq) }
    }
    if (c.gte != null) { parts.push('num >= ?'); p.push(c.gte) }
    if (c.gt != null) { parts.push('num > ?'); p.push(c.gt) }
    if (c.lte != null) { parts.push('num <= ?'); p.push(c.lte) }
    if (c.lt != null) { parts.push('num < ?'); p.push(c.lt) }
    if (parts.length) add(`a.id IN (SELECT asset_id FROM tech WHERE key = ? AND ${parts.join(' AND ')})`, ...p)
  }

  if (f.relation) {
    const { type, to } = f.relation
    // `belongs:<name>` from the search box: the design object by name without extension, file name or title.
    const byGuid = Guid.safeParse(to).success
    const target = byGuid ? '= ?' : 'IN (SELECT id FROM assets WHERE stem = ? OR name = ? OR cell_title = ?)'
    const tp = byGuid ? [to] : [to, to, to]
    if ((f.relation.direction ?? 'out') === 'out') add(`a.id IN (SELECT from_id FROM relations WHERE type = ? AND to_id ${target})`, type, ...tp)
    else add(`a.id IN (SELECT to_id FROM relations WHERE type = ? AND from_id ${target})`, type, ...tp)
  }

  for (const [col, range] of [['a.created_at', f.created], ['a.modified_at', f.modified]] as const) {
    if (range?.after) add(`${col} >= ?`, normalizeTime(range.after))
    if (range?.before) add(`${col} < ?`, normalizeTime(range.before))
  }

  for (const [col, who] of [['a.created_by', f.by], ['a.modified_by', f.modifiedBy]] as const) {
    if (!who) continue
    const c = actorCond(col, who)
    add(c.sql, ...c.params)
  }
  for (const who of not.by ?? []) { const c = actorCond('a.created_by', who); add(`NOT ${c.sql}`, ...c.params) }
  // nobody has changed a file without a .bmeta: it is not this actor's either
  for (const who of not.modifiedBy ?? []) { const c = actorCond('a.modified_by', who); add(`(a.modified_by IS NULL OR NOT ${c.sql})`, ...c.params) }

  if (nonEmpty(f.method)) add(`a.method IN (${ph(f.method.length)})`, ...f.method)
  if (nonEmpty(not.method)) add(`(a.method IS NULL OR a.method NOT IN (${ph(not.method.length)}))`, ...not.method)
  if (f.batch) add('a.batch = ?', f.batch)

  if (f.ids) {
    if (f.ids.length === 0) add('0')
    else add('a.id IN (SELECT value FROM json_each(?))', JSON.stringify(f.ids))
  }

  if (f.untagged === true) add('a.id NOT IN (SELECT asset_id FROM tags)')
  else if (f.untagged === false) add('a.id IN (SELECT asset_id FROM tags)')

  // Auxiliary files are hidden by default; an explicit id list (batch, review queue) is taken as given.
  if (f.discarded === 'only') add('a.discarded = 1')
  else if (f.discarded === 'exclude' || (!f.ids && !f.inTrash && f.discarded === undefined)) { add('a.discarded = 0'); defaults++ }
  if (!f.includeAuxiliary && !f.ids) { add('a.auxiliary = 0'); defaults++ }

  return { sql: conds.length ? conds.join(' AND ') : '1', params, restrictive: conds.length > defaults }
}

/** AND two where clauses. */
export function andWhere(w: Where, sql: string, ...params: unknown[]): Where {
  return { sql: `(${w.sql}) AND ${sql}`, params: [...w.params, ...params], restrictive: true }
}

/**
 * Merge the filter parsed from the search box text with the request's explicit filter. Rule: per field the
 * explicit filter wins (the filter panel is authoritative when both say something about the same field); fields only
 * in the text are added. `tags` merges per sub-key (all / any / none), `not` per list and `tech` per key, the explicit
 * side winning on the same sub-key — so `tag:宝箱` in the text and `tags.none` in the filter both apply.
 */
export function mergeFilters(fromText: Filter, explicit: Filter): Filter {
  const out: Filter = { ...fromText }
  for (const [key, value] of Object.entries(explicit) as Array<[keyof Filter, unknown]>) {
    if (value === undefined) continue
    if (key === 'tags') out.tags = { ...(fromText.tags ?? {}), ...(value as NonNullable<Filter['tags']>) }
    else if (key === 'not') out.not = { ...(fromText.not ?? {}), ...(value as NonNullable<Filter['not']>) }
    else if (key === 'tech') out.tech = { ...(fromText.tech ?? {}), ...(value as NonNullable<Filter['tech']>) }
    else (out as Record<string, unknown>)[key] = value
  }
  return out
}
