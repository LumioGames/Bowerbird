import { describe, expect, it } from 'vitest'
import {
  absorbTyped, buildQuery, chipsOf, effectiveSort, EMPTY_STATE, finishedApplies, paramsFromState, removeChip, smartQueryOf,
  stateFromParams, stateFromSmart, toggleValue, valueState, type BrowseState
} from './query'

const sp = (s: string) => new URLSearchParams(s)

describe('browse query in the address', () => {
  it('reads location, conditions and free words from the URL', () => {
    const s = stateFromParams(sp('folder=props/chest&q=stage:runtime%20tag:宝箱%20宝箱'))
    expect(s.loc).toEqual({ type: 'folder', path: 'props/chest' })
    expect(s.filter.stage).toEqual(['runtime'])
    expect(s.filter.tags?.all).toEqual(['宝箱'])
    expect(s.text).toBe('宝箱')
  })

  it('round-trips conditions through the text syntax', () => {
    const s: BrowseState = { ...EMPTY_STATE, loc: { type: 'view', id: 'pending' }, text: 'chest', filter: { format: ['model'], tags: { none: ['废弃'] }, tech: { triangles: { lt: 5000 } } }, extras: {} }
    const back = stateFromParams(paramsFromState(s))
    expect(back.loc).toEqual(s.loc)
    expect(back.text).toBe('chest')
    expect(back.filter.format).toEqual(['model'])
    expect(back.filter.tags?.none).toEqual(['废弃'])
    expect(back.filter.tech?.triangles).toEqual({ lt: 5000 })
  })

  it('keeps the tag mode, human-only and auxiliary switches', () => {
    const s = stateFromParams(sp('q=tag:a%20tag:b&tags=any&human=1&aux=1'))
    expect(s.tagMode).toBe('any')
    expect(s.filter.tags?.any).toEqual(['a', 'b'])
    expect(s.filter.humanTagsOnly).toBe(true)
    expect(s.filter.includeAuxiliary).toBe(true)
    const p = paramsFromState(s)
    expect(p.get('tags')).toBe('any')
    expect(p.get('human')).toBe('1')
  })
})

describe('search box ↔ filter panel', () => {
  it('turns a finished key:value into a chip and keeps the word being typed', () => {
    const r = absorbTyped(EMPTY_STATE, 'stage:runtime chest', false)
    expect(r.changed).toBe(true)
    expect(r.filter.stage).toEqual(['runtime'])
    expect(r.input).toBe('chest')
  })

  it('leaves the token under the caret alone until Enter', () => {
    const typing = absorbTyped(EMPTY_STATE, 'stage:runt', false)
    expect(typing.changed).toBe(false)
    expect(typing.input).toBe('stage:runt')
    const enter = absorbTyped(EMPTY_STATE, 'stage:runtime', true)
    expect(enter.filter.stage).toEqual(['runtime'])
    expect(enter.input).toBe('')
  })

  it('a condition added in the panel shows as a chip, and removing the chip clears the panel', () => {
    const s: BrowseState = { ...EMPTY_STATE, filter: { review: ['pending'], hasIssues: true } }
    const chips = chipsOf(s)
    expect(chips).toEqual([{ key: 'review', value: 'pending' }, { key: 'is', value: 'issue' }])
    const after = removeChip(s, chips[1]!)
    expect(after.filter.hasIssues).toBeUndefined()
    expect(after.filter.review).toEqual(['pending'])
  })

  it('removes tech conditions one comparator at a time', () => {
    const s = { filter: { tech: { width: { gte: 512, lte: 2048 } } }, extras: {} }
    const r = removeChip(s, { key: 'width', value: '>=512' })
    expect(r.filter.tech?.width).toEqual({ lte: 2048 })
    const r2 = removeChip({ ...s, filter: r.filter }, { key: 'width', value: '<=2048' })
    expect(r2.filter.tech).toBeUndefined()
  })

  it('removes relative time chips with their range', () => {
    const s = stateFromParams(sp('q=when:week'))
    expect(s.filter.modified?.after).toBeTruthy()
    const r = removeChip(s, { key: 'when', value: 'week' })
    expect(r.filter.modified).toBeUndefined()
    expect(r.extras.when).toBeUndefined()
  })

  it('last modifier (editor:) and one run\'s outputs (batch:) become chips and go away with them (ADR-072, ADR-070)', () => {
    const r = absorbTyped(EMPTY_STATE, 'editor:agent:slicer batch:bat_shop ', false)
    expect(r.filter).toMatchObject({ modifiedBy: 'agent:slicer', batch: 'bat_shop' })
    const s = { ...EMPTY_STATE, filter: r.filter, extras: r.extras }
    expect(chipsOf(s)).toEqual([{ key: 'editor', value: 'agent:slicer' }, { key: 'batch', value: 'bat_shop' }])
    expect(stateFromParams(paramsFromState(s)).filter).toMatchObject({ modifiedBy: 'agent:slicer', batch: 'bat_shop' })
    const a = removeChip(s, { key: 'editor', value: 'agent:slicer' })
    expect(a.filter.modifiedBy).toBeUndefined()
    expect(removeChip({ ...s, filter: a.filter }, { key: 'batch', value: 'bat_shop' }).filter).toEqual({})
  })
})

describe('request', () => {
  it('relevance only with a query word', () => {
    expect(effectiveSort({ ...EMPTY_STATE }).sort).toBe('modified')
    expect(effectiveSort({ ...EMPTY_STATE, text: 'chest' }).sort).toBe('relevance')
    expect(effectiveSort({ ...EMPTY_STATE, sort: 'relevance' }).sort).toBe('modified')
    expect(effectiveSort({ ...EMPTY_STATE, sort: 'name' })).toEqual({ sort: 'name', order: 'asc' })
  })

  it('merges the location with the conditions', () => {
    const q = buildQuery({ ...EMPTY_STATE, loc: { type: 'folder', path: 'props' }, filter: { stage: ['runtime'] } })
    expect(q.filter).toEqual({ folder: 'props', stage: ['runtime'] })
    const p = buildQuery({ ...EMPTY_STATE, loc: { type: 'view', id: 'pending' } })
    expect(p.filter?.review).toEqual(['pending'])
  })

  it('resolves a design object name to its GUID', () => {
    const s = stateFromParams(sp('q=belongs:chest'))
    const q = buildQuery(s, null, n => (n === 'chest' ? '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201' : null))
    expect(q.filter?.relation).toEqual({ type: 'belongs', to: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201' })
  })

  it('a smart folder keeps relative times as syntax and comes back as chips', () => {
    const s = stateFromParams(sp('folder=props&q=when:week%20review:pending'))
    const saved = smartQueryOf(s)
    expect(saved.q).toBe('when:week')
    expect(saved.filter?.modified).toBeUndefined()
    expect(saved.filter?.folder).toBe('props')
    const back = stateFromSmart({ name: 'x', builtin: false, query: saved, count: 0 })
    expect(back.extras.when).toBe('week')
    expect(back.filter.review).toEqual(['pending'])
    expect(back.editSmart).toBe('x')
  })
})

describe('leaving things out (ADR-082)', () => {
  it('reads exclusions and file names from the address and writes them back the same', () => {
    const q = 'stage:runtime -stage:reference -format:doc -folder:refs/ -folder:"wip shots" name:chest -name:_preview -method:manual -by:agent -editor:agent:me -is:issue 宝箱'
    const s = stateFromParams(sp('folder=props&q=' + encodeURIComponent(q)))
    expect(s.filter).toEqual({
      stage: ['runtime'], name: ['chest'], hasIssues: false,
      not: { stage: ['reference'], format: ['doc'], folder: ['refs/', 'wip shots'], name: ['_preview'], method: ['manual'], by: ['agent'], modifiedBy: ['agent:me'] }
    })
    expect(s.text).toBe('宝箱')
    expect(paramsFromState(s).get('q')).toBe('stage:runtime -stage:reference -format:doc -is:issue -folder:refs/ -folder:"wip shots" name:chest -name:_preview -method:manual -by:agent -editor:agent:me 宝箱')
    expect(stateFromParams(paramsFromState(s)).filter).toEqual(s.filter)
  })

  it('typing `-key:value` becomes a chip; every such chip can be removed again', () => {
    let s: BrowseState = EMPTY_STATE
    const r = absorbTyped(s, '-folder:refs/ -stage:reference -name:_tmp name:hero -review:rejected -is:stale ', false)
    expect(r.changed).toBe(true)
    expect(r.input).toBe('')
    s = { ...s, filter: r.filter, extras: r.extras }
    expect(chipsOf(s).map(c => `${c.key}:${c.value}`)).toEqual(['-stage:reference', '-review:rejected', '-is:stale', '-folder:refs/', 'name:hero', '-name:_tmp'])
    for (const chip of chipsOf(s)) s = { ...s, ...removeChip(s, chip) }
    expect(s.filter).toEqual({})
  })

  it('asking for a value that was left out takes it off the other side, and the other way round', () => {
    const left = absorbTyped(EMPTY_STATE, '-stage:runtime -format:image ', false).filter
    expect(left).toEqual({ not: { stage: ['runtime'], format: ['image'] } })
    const asked = absorbTyped({ ...EMPTY_STATE, filter: left }, 'stage:runtime ', false).filter
    expect(asked).toEqual({ stage: ['runtime'], not: { format: ['image'] } })
    expect(absorbTyped({ ...EMPTY_STATE, filter: asked }, '-stage:runtime ', false).filter).toEqual(left)
  })

  it('the panel chip of such a field has three states: asked for, left out (⌥-click), neither', () => {
    let f = toggleValue({}, 'stage', 'runtime', false)
    expect(f).toEqual({ stage: ['runtime'] })
    expect(valueState(f, 'stage', 'runtime')).toBe('asked')
    f = toggleValue(f, 'stage', 'runtime', true)
    expect(f).toEqual({ not: { stage: ['runtime'] } })
    expect(valueState(f, 'stage', 'runtime')).toBe('left')
    // a plain click on a value that is left out clears it; so does ⌥-click
    expect(toggleValue(f, 'stage', 'runtime', false)).toEqual({})
    expect(toggleValue(f, 'stage', 'runtime', true)).toEqual({})
    expect(valueState({}, 'stage', 'runtime')).toBeNull()
    expect(toggleValue({ issue: ['missing-file'] }, 'issue', 'stale-upstream', true)).toEqual({ issue: ['missing-file'], not: { issue: ['stale-upstream'] } })
  })

  it('a folder location and what the person leaves out both apply', () => {
    const s = stateFromParams(sp('folder=props&q=' + encodeURIComponent('-folder:props/refs -name:_old')))
    expect(buildQuery(s).filter).toMatchObject({ folder: 'props', not: { folder: ['props/refs'], name: ['_old'] } })
  })
})

describe('「只看成品」(ADR-081)', () => {
  const at = (q: string) => stateFromParams(sp(q))
  it('has a say in「全部」and in folders, searched or not', () => {
    expect(finishedApplies(at(''))).toBe(true)
    expect(finishedApplies(at('folder=props/chest'))).toBe(true)
    expect(finishedApplies(at('folder=props&q=' + encodeURIComponent('tag:宝箱 chest')))).toBe(true)
    expect(buildQuery(at('folder=props&q=chest'), null, undefined, 'only')).toMatchObject({ q: 'chest', filter: { folder: 'props', stage: ['runtime'] } })
    expect(buildQuery(at(''), null, undefined, 'only').filter).toEqual({ stage: ['runtime'] })
  })

  it('not in 未打标签, 待审, a smart folder, or while a smart folder is being edited', () => {
    for (const q of ['view=untagged', 'view=pending', 'smart=AI', 'edit=AI']) {
      expect(finishedApplies(at(q)), q).toBe(false)
      expect(buildQuery(at(q), null, undefined, 'only').filter?.stage, q).toBeUndefined()
    }
  })

  it('a stage named in the search or the panel — asked for or left out — decides instead', () => {
    for (const q of ['stage:production', 'stage:runtime', '-stage:reference']) {
      const s = at('folder=props&q=' + encodeURIComponent(q))
      expect(finishedApplies(s), q).toBe(false)
      expect(buildQuery(s, null, undefined, 'only')).toEqual(buildQuery(s))
    }
  })

  it('what it hides is the same query for everything that is not runtime; off, the query is untouched', () => {
    const s = at('folder=props&q=' + encodeURIComponent('-format:doc chest'))
    expect(buildQuery(s, null, undefined, 'rest')).toMatchObject({ q: 'chest', filter: { folder: 'props', not: { format: ['doc'], stage: ['runtime'] } } })
    expect(buildQuery(s, null, undefined, 'rest').filter?.stage).toBeUndefined()
    expect(buildQuery(s, null, undefined, undefined).filter).toEqual({ folder: 'props', not: { format: ['doc'] } })
    // a saved smart folder never carries the switch
    expect(smartQueryOf(s).filter).toEqual({ folder: 'props', not: { format: ['doc'] } })
  })
})

it('uses the discarded view query and round-trips a removable is:discarded chip', () => {
  const s = stateFromParams(sp('view=discarded'))
  expect(buildQuery(s).filter).toMatchObject({ discarded: 'only', includeAuxiliary: true })
  expect(buildQuery(s, { builtin: true, name: 'discarded', count: 2, query: { filter: { discarded: 'only', folder: 'f' } } }).filter?.folder).toBe('f')
  const parsed = absorbTyped(EMPTY_STATE, 'is:discarded ', false)
  const back = stateFromParams(paramsFromState({ ...EMPTY_STATE, filter: parsed.filter }))
  expect(back.filter.discarded).toBe('only')
  expect(removeChip(back, chipsOf(back)[0]).filter.discarded).toBeUndefined()
})
