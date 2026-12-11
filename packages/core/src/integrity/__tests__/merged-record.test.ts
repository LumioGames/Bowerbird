/**
 * A record a version control merge left both sides in: the sides read back out of the markers git and Lore write,
 * and「合并两份」(sync-and-integrity.md「合并留下的冲突」).
 */
import { describe, expect, it } from 'vitest'
import { conflictDetails, differingFields, mergeRecords, recordSides, splitMerged } from '../merged-record.js'

const ID = '01a25b33-1421-729e-a2c8-394f1dc805cb'
const H1 = 'sha256:' + '1'.repeat(64)
const H2 = 'sha256:' + '2'.repeat(64)
const H3 = 'sha256:' + '3'.repeat(64)

/** What Lore wrote into boot.png.bmeta in the trial (diff3 style: the ancestor between the sides). */
const LORE = `{
  "bb": 1,
  "id": "${ID}",
  "hash": "${H1}",
  "stage": "runtime",
  "tags": [
<<<<<<< ours
    "定稿",
    "第二个人改过"
||||||| original
    "定稿"
=======
    "定稿",
    "B又改"
>>>>>>> theirs
  ],
  "versions": [
    { "hash": "${H1}", "size": 1, "at": "2026-12-09T14:26:40.188Z", "by": "system:scanner" }
  ],
  "created": { "at": "2026-12-09T14:26:40.188Z", "by": "system:scanner" }
}
`

describe('splitMerged', () => {
  it('reads both sides and the ancestor out of the markers', () => {
    const t = splitMerged(LORE)!
    expect(JSON.parse(t.ours).tags).toEqual(['定稿', '第二个人改过'])
    expect(JSON.parse(t.theirs).tags).toEqual(['定稿', 'B又改'])
    expect(JSON.parse(t.base!).tags).toEqual(['定稿'])
  })

  it('without the ancestor (git\'s default), and with git\'s labels', () => {
    const t = splitMerged('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> feature/x\nd\n')!
    expect(t).toEqual({ ours: 'a\nb\nd\n', theirs: 'a\nc\nd\n', base: null })
  })

  it('no markers, or markers that never close, are not a merge', () => {
    expect(splitMerged('{"a": 1}\n')).toBeNull()
    expect(splitMerged('<<<<<<< ours\na\n=======\nb\n')).toBeNull()
    // a line that only starts like a marker is text
    expect(splitMerged('<<<<<<<< not a marker\n')).toBeNull()
  })
})

describe('recordSides', () => {
  it('both sides must be records of the same asset', () => {
    const s = recordSides(LORE)!
    expect(s.ours.tags).toEqual(['定稿', '第二个人改过'])
    expect(s.base?.tags).toEqual(['定稿'])
    expect(recordSides(LORE.replace(`"id": "${ID}"`, '<<<<<<< ours\n  "id": "a",\n=======\n  "id": "b",\n>>>>>>> theirs'))).toBeNull()
    expect(recordSides('<<<<<<< ours\nnot json\n=======\n{}\n>>>>>>> theirs\n')).toBeNull()
    expect(recordSides(null)).toBeNull()
  })
})

describe('mergeRecords', () => {
  const rec = (o: Record<string, unknown>) => ({ bb: 1, id: ID, hash: H1, stage: 'runtime', ...o }) as never

  it('tags from both sides; with the ancestor, what one side took out stays out', () => {
    const merged = mergeRecords(recordSides(LORE)!)
    expect(merged.tags).toEqual(['定稿', '第二个人改过', 'B又改'])
    const removed = mergeRecords({ ours: rec({ tags: ['b'] }), theirs: rec({ tags: ['a', 'b', 'c'] }), base: rec({ tags: ['a', 'b'] }) })
    expect(removed.tags).toEqual(['b', 'c'])
    // without one, nothing can be known to be taken out
    expect(mergeRecords({ ours: rec({ tags: ['b'] }), theirs: rec({ tags: ['a', 'b'] }), base: null }).tags).toEqual(['b', 'a'])
  })

  it('a field one side changed takes the change; a field both changed keeps this computer\'s', () => {
    const base = rec({ description: 'old', stage: 'production' })
    const m = mergeRecords({ ours: rec({ description: 'mine', stage: 'production' }), theirs: rec({ description: 'theirs', stage: 'runtime' }), base })
    expect(m).toMatchObject({ description: 'mine', stage: 'runtime' })
    // one side added a field
    expect(mergeRecords({ ours: rec({}), theirs: rec({ note: 'x' }), base: rec({}) })).toMatchObject({ note: 'x' })
  })

  it('relations and version records from both sides, versions in the order they happened', () => {
    const v1 = { hash: H1, size: 1, at: '2026-12-01T00:00:00.000Z', by: 'a' }
    const v2 = { hash: H2, size: 1, at: '2026-12-03T00:00:00.000Z', by: 'b' }
    const v3 = { hash: H3, size: 1, at: '2026-12-02T00:00:00.000Z', by: 'c' }
    const r1 = { type: 'source', to: '01a25b32-623e-7539-a133-98682e44610c' }
    const r2 = { type: 'reference', to: '01a25b32-623e-7539-a133-98682e44610d' }
    const m = mergeRecords({ ours: rec({ versions: [v1, v2], relations: [r1] }), theirs: rec({ versions: [v1, v3], relations: [r1, r2] }), base: null })
    expect(m.versions).toEqual([v1, v3, v2])
    expect(m.relations).toEqual([r1, r2])
  })

  it('the fields the two sides disagree on', () => {
    expect(differingFields(recordSides(LORE)!)).toEqual(['tags'])
  })
})

describe('conflictDetails', () => {
  it('a merge left both sides: the two tag lists and what differs; otherwise it is broken', () => {
    expect(conflictDetails('props/boot.png.bmeta', 'JSON: bad', LORE)).toEqual({
      kind: 'merge', conflictPath: 'props/boot.png.bmeta',
      localTags: ['定稿', '第二个人改过'], conflictTags: ['定稿', 'B又改'],
      localModified: { at: '2026-12-09T14:26:40.188Z', by: 'system:scanner' }, conflictModified: { at: '2026-12-09T14:26:40.188Z', by: 'system:scanner' },
      fields: ['tags'], hasBase: true
    })
    expect(conflictDetails('a.bmeta', 'JSON: bad', '{oops')).toEqual({ kind: 'broken', conflictPath: 'a.bmeta', error: 'JSON: bad' })
  })
})
