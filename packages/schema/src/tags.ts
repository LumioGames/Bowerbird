/**
 * Pure tag governance helpers shared by kernel, MCP/CLI and web shell (ADR-103):
 * similarity scoring (whitespace/separator/case-insensitive), soft field-overlap hints for review/stage words,
 * and high-precision duplicate-pair detection for the /tags management page.
 */

export type TagFieldHintKind = 'review' | 'stage'

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[n]!
}

/** Normalized similarity 0..1 of two strings (1 = equal). */
export function similarity(a: string, b: string): number {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  if (!x.length && !y.length) return 1
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length)
}

/** Canonical comparison key ignoring case, whitespace and common separators (`3D 设定图` ↔ `3d_设定图` ↔ `3D设定图`). */
export function compactTag(s: string): string {
  return s.toLowerCase().replace(/[\s·・\-_/]+/g, '')
}

/** Similarity tier between two tags: 3 = identical compact form, 2 = substring, 1 = small typo, 0 = unrelated. */
export function tagSimilarityScore(a: string, b: string): number {
  const ta = compactTag(a)
  const tb = compactTag(b)
  if (!ta || !tb) return 0
  if (ta === tb) return 3
  if (Math.min(ta.length, tb.length) >= 2 && (ta.includes(tb) || tb.includes(ta))) return 2
  const d = levenshtein(ta, tb)
  const maxLen = Math.max(ta.length, tb.length)
  return (maxLen >= 3 && d <= 1) || (maxLen >= 6 && d <= 2) ? 1 : 0
}

/**
 * Existing tags close to `tag`: identical apart from case/spaces/separators, one containing the other, a small edit
 * distance, or `tag` matching an alias of an existing tag. Most used first, at most `limit`.
 */
export function similarTags(tag: string, existing: Map<string, number>, aliases: Map<string, string>, limit = 5): string[] {
  const hits = new Map<string, number>()
  for (const name of existing.keys()) {
    if (name === tag) continue
    const score = tagSimilarityScore(tag, name)
    if (score) hits.set(name, Math.max(hits.get(name) ?? 0, score))
  }
  // an old name kept as an alias points to the tag it became
  for (const [alias, canonical] of aliases) {
    if (canonical === tag || !existing.has(canonical)) continue
    const score = tagSimilarityScore(tag, alias)
    if (score) hits.set(canonical, Math.max(hits.get(canonical) ?? 0, score))
  }
  return [...hits]
    .sort((a, b) => b[1] - a[1] || (existing.get(b[0]) ?? 0) - (existing.get(a[0]) ?? 0) || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([n]) => n)
}

const REVIEW_HINT_WORDS = new Set([
  '待审', '待审核', '待验收', '未审', '未验收', '已验收', '验收通过', '已通过', '通过',
  '打回', '退回', '驳回', '免审', '定稿', '已定稿', '终稿', '作者已定',
  'pending', 'approved', 'rejected', 'exempt', 'final', 'wip'
])

const STAGE_HINT_WORDS = new Set([
  '参考素材', '生产物料', '运行时物料', '运行时', '成品', '交付物',
  'reference', 'production', 'runtime'
])

/**
 * Soft non-blocking hint when a tag exact-matches (ignoring case/spaces/separators) a review-status or stage word
 * (ADR-103). Never matches descriptive compound tags such as「定稿四视图」or「参考图」.
 */
export function tagFieldHint(tag: string): TagFieldHintKind | null {
  const key = compactTag(tag)
  if (!key) return null
  if (REVIEW_HINT_WORDS.has(key)) return 'review'
  if (STAGE_HINT_WORDS.has(key)) return 'stage'
  return null
}

export interface SimilarTagPair {
  /** Less-used tag (recommended merge source). */
  from: string
  /** More-used tag (recommended merge target). */
  into: string
  score: number
}

/**
 * High-precision suspected duplicate pairs among existing tags (ADR-103): identical compact form (`3D设定图` / `3D 设定图`)
 * or a 1-2 character typo on longer names (`揭晓鱼卡` / `揭晓与鱼卡`). Excludes generic substring relationships
 * (`图标` / `鱼图标`) and distinct 2-character tags (`动画` / `动图`) so the /tags page has minimal noise.
 */
export function findSimilarTagPairs(tags: ReadonlyArray<{ name: string; count: number }>): SimilarTagPair[] {
  const items = tags.map(t => ({ name: t.name, count: t.count, compact: compactTag(t.name) }))
  const pairs: Array<SimilarTagPair & { intoCount: number }> = []
  for (let i = 0; i < items.length; i++) {
    const a = items[i]!
    if (!a.compact) continue
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!
      if (!b.compact) continue
      let score = 0
      if (a.compact === b.compact) {
        score = 3
      } else if (a.compact.replace(/\d+/g, '#') === b.compact.replace(/\d+/g, '#')) {
        // Differing only in numbers (e.g. `第1关` / `第2关`, `2D设定` / `3D设定`, `tag_01` / `tag_02`): intentional series, not typos.
        continue
      } else {
        const minLen = Math.min(a.compact.length, b.compact.length)
        const maxLen = Math.max(a.compact.length, b.compact.length)
        const d = levenshtein(a.compact, b.compact)
        if ((minLen >= 3 && d === 1) || (minLen >= 5 && maxLen >= 6 && d <= 2)) score = 1
      }
      if (!score) continue
      const aFirst = a.count < b.count || (a.count === b.count && a.name > b.name)
      const from = aFirst ? a : b
      const into = aFirst ? b : a
      pairs.push({ from: from.name, into: into.name, score, intoCount: into.count })
    }
  }
  return pairs
    .sort((x, y) => y.score - x.score || y.intoCount - x.intoCount || (x.into < y.into ? -1 : x.into > y.into ? 1 : x.from < y.from ? -1 : 1))
    .map(({ from, into, score }) => ({ from, into, score }))
}
