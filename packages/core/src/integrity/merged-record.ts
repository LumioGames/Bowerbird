/**
 * A record (.bmeta) a version control merge left both sides in (sync-and-integrity.md「合并留下的冲突」): git and Lore
 * write the same markers around each part the two sides changed differently — `<<<<<<<` this computer's side,
 * `|||||||` the common ancestor (only when asked for, diff3), `=======`, `>>>>>>>` the other side.
 *
 * The kernel does not know which version control wrote them; it only reads the two (or three) records back out of the
 * text, so「完整性」can offer: keep this computer's, keep the other side's, or merge both.
 */
import { Bmeta } from '@bowerbird/schema'

type Record_ = Bmeta

export interface RecordSides { ours: Record_; theirs: Record_; base: Record_ | null }

const MARK = /^(<{7}|\|{7}|={7}|>{7})(?:[ \t].*)?\r?\n?$/

/** The two sides (and the ancestor, when every part carries it) of a text with merge markers; null without any. */
export function splitMerged(text: string): { ours: string; theirs: string; base: string | null } | null {
  let state: 'common' | 'ours' | 'base' | 'theirs' = 'common'
  let ours = '', theirs = '', base = ''
  let parts = 0
  let allBase = true
  let partBase = false
  for (const line of text.split(/(?<=\n)/)) {
    const m = MARK.exec(line)
    const mark = m?.[1]?.[0]
    if (mark === '<' && state === 'common') { state = 'ours'; parts++; partBase = false; continue }
    if (mark === '|' && state === 'ours') { state = 'base'; partBase = true; continue }
    if (mark === '=' && (state === 'ours' || state === 'base')) { if (!partBase) allBase = false; state = 'theirs'; continue }
    if (mark === '>' && state === 'theirs') { state = 'common'; continue }
    if (state === 'common') { ours += line; theirs += line; base += line }
    else if (state === 'ours') ours += line
    else if (state === 'base') base += line
    else theirs += line
  }
  if (!parts || state !== 'common') return null
  return { ours, theirs, base: allBase ? base : null }
}

function readRecord(text: string): Record_ | null {
  try {
    const p = Bmeta.safeParse(JSON.parse(text))
    return p.success ? p.data : null
  } catch { return null }
}

/** The records on both sides of a merged .bmeta; null when it has no markers or a side is not a record of one asset. */
export function recordSides(raw: string | null | undefined): RecordSides | null {
  if (!raw) return null
  const t = splitMerged(raw)
  if (!t) return null
  const ours = readRecord(t.ours)
  const theirs = readRecord(t.theirs)
  if (!ours || !theirs || ours.id !== theirs.id) return null
  const base = t.base !== null ? readRecord(t.base) : null
  return { ours, theirs, base: base && base.id === ours.id ? base : null }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Top-level fields the two sides disagree on. */
export function differingFields(s: RecordSides): string[] {
  const keys = [...new Set([...Object.keys(s.ours), ...Object.keys(s.theirs)])]
  return keys.filter(k => !same((s.ours as Record<string, unknown>)[k], (s.theirs as Record<string, unknown>)[k])).sort()
}

/** Lists merged item by item: the key that says two items are the same one. */
const LIST_KEYS: Record<string, (x: unknown) => string> = {
  tags: x => String(x),
  relations: x => { const r = x as { type?: unknown; to?: unknown; slot?: unknown }; return `${String(r.type)}\0${String(r.to)}\0${String(r.slot ?? '')}` },
  versions: x => { const v = x as { hash?: unknown; at?: unknown }; return `${String(v.hash)}\0${String(v.at)}` }
}

function mergeList(o: unknown, t: unknown, b: unknown, hasBase: boolean, key: (x: unknown) => string, field: string): unknown[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const ol = list(o), tl = list(t)
  const ok = new Set(ol.map(key)), tk = new Set(tl.map(key)), bk = new Set(list(b).map(key))
  const out: unknown[] = []
  const seen = new Set<string>()
  for (const x of [...ol, ...tl]) {
    const k = key(x)
    if (seen.has(k)) continue
    seen.add(k)
    // what the ancestor had and one side took out stays out
    if (hasBase && bk.has(k) && (!ok.has(k) || !tk.has(k))) continue
    out.push(x)
  }
  // the version list stays in the order things happened
  if (field === 'versions') out.sort((a, b2) => String((a as { at?: unknown }).at ?? '').localeCompare(String((b2 as { at?: unknown }).at ?? '')))
  return out
}

/**
 * 「合并两份」: tags, relations and version records from both sides (with the ancestor known, what one side took out
 * stays out); any other field one side changed takes that change; a field both changed keeps this computer's.
 */
export function mergeRecords(s: RecordSides): Record_ {
  const { ours, theirs, base } = s
  const o = ours as Record<string, unknown>, t = theirs as Record<string, unknown>, b = (base ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(o), ...Object.keys(t)])) {
    const ov = o[k], tv = t[k]
    let v: unknown
    if (same(ov, tv)) v = ov
    else if (LIST_KEYS[k]) v = mergeList(ov, tv, b[k], !!base, LIST_KEYS[k], k)
    else if (base && same(ov, b[k])) v = tv
    else if (base && same(tv, b[k])) v = ov
    else v = ov !== undefined ? ov : base ? undefined : tv
    if (v !== undefined) out[k] = v
  }
  return out as Record_
}

/** What a metadata-conflict says about an unreadable .bmeta: the two sides when a merge left them, else that it is broken. */
export function conflictDetails(conflictPath: string, error: string, raw: string | null | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const sides = recordSides(raw)
  if (!sides) return { kind: 'broken', conflictPath, ...extra, error }
  return {
    kind: 'merge', conflictPath, ...extra,
    localTags: sides.ours.tags ?? [], conflictTags: sides.theirs.tags ?? [],
    localModified: sides.ours.modified ?? sides.ours.created ?? null,
    conflictModified: sides.theirs.modified ?? sides.theirs.created ?? null,
    fields: differingFields(sides), hasBase: !!sides.base
  }
}
