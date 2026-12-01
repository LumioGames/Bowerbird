import { describe, expect, it, vi } from 'vitest'
import type { FolderNode } from '@bowerbird/schema'
import { applySteps, governing, runStep, stepLabel, type ApplyStep } from './folder-defaults'

type Eff = FolderNode['effectiveDefaults']
const folder = (path: string, effective: Partial<Eff> = {}, children: FolderNode[] = []): FolderNode =>
  ({ path, name: path.split('/').pop() ?? '', count: 1, modified: null, effectiveDefaults: { from: {}, ...effective }, children })

/* props/ sets stage, tags and review itself; props/wip sets its own stage (props/wip/old inherits that);
   props/icons sets its own tags; props/free is review-free on its own; props/chest inherits everything */
const inherited: Partial<Eff> = { stage: 'runtime', tags: ['道具'], review: 'pending', from: { stage: 'props', tags: 'props', review: 'props' } }
const props = folder('props', inherited, [
  folder('props/chest', inherited, [folder('props/chest/tex', inherited)]),
  folder('props/wip', { ...inherited, stage: 'production', from: { ...inherited.from!, stage: 'props/wip' } }, [
    folder('props/wip/old', { ...inherited, stage: 'production', from: { ...inherited.from!, stage: 'props/wip' } })
  ]),
  folder('props/icons', { ...inherited, tags: ['图标'], from: { ...inherited.from!, tags: 'props/icons' } }),
  folder('props/free', { ...inherited, review: 'exempt', from: { ...inherited.from!, review: 'props/free' } })
])

describe('套用到已有文件 (ADR-081): every file follows the default in force in its own folder', () => {
  it('the folder itself, and every folder below that sets the item itself — whose files the parent then leaves out', () => {
    expect(governing(props, 'stage')).toEqual([{ folder: 'props', value: 'runtime', skip: ['props/wip'] }, { folder: 'props/wip', value: 'production', skip: [] }])
    expect(governing(props, 'tags')).toEqual([{ folder: 'props', value: ['道具'], skip: ['props/icons'] }, { folder: 'props/icons', value: ['图标'], skip: [] }])
    expect(governing(props, 'review').map(g => `${g.folder}=${g.value}`)).toEqual(['props=pending', 'props/free=exempt'])
  })

  it('a folder asked about on its own carries what it inherits from above', () => {
    const chest = props.children[0]!
    expect(governing(chest, 'stage')).toEqual([{ folder: 'props/chest', value: 'runtime', skip: [] }])
  })

  it('the stage steps find the files whose stage differs, auxiliary files included; the sub folder gets its own stage', () => {
    const steps = applySteps(props).filter(s => s.kind === 'stage')
    expect(steps).toEqual([
      { kind: 'stage', folder: 'props', value: 'runtime', filter: { folder: 'props', includeAuxiliary: true, not: { folder: ['props/wip'], stage: ['runtime'] } }, patch: { stage: 'runtime' } },
      { kind: 'stage', folder: 'props/wip', value: 'production', filter: { folder: 'props/wip', includeAuxiliary: true, not: { stage: ['production'] } }, patch: { stage: 'production' } }
    ])
  })

  it('one step per default tag: files without that human tag get it added, nothing is removed', () => {
    const steps = applySteps(props).filter(s => s.kind === 'tag')
    expect(steps.map(s => `${s.folder}:${s.value}`)).toEqual(['props:道具', 'props/icons:图标'])
    expect(steps[0]).toMatchObject({ filter: { folder: 'props', includeAuxiliary: true, not: { folder: ['props/icons'] }, tags: { none: ['道具'] }, humanTagsOnly: true }, patch: { tags: { add: ['道具'] } } })
  })

  it('免审: files still waiting for review become exempt, verdicts stay; back to 待审 is offered, not ticked', () => {
    const steps = applySteps(props)
    expect(steps.find(s => s.kind === 'exempt')).toEqual({ kind: 'exempt', folder: 'props/free', value: 'exempt', filter: { folder: 'props/free', includeAuxiliary: true, review: ['pending'] }, patch: { review: { status: 'exempt' } } })
    expect(steps.find(s => s.kind === 'pending')).toEqual({ kind: 'pending', folder: 'props', value: 'pending', filter: { folder: 'props', includeAuxiliary: true, not: { folder: ['props/free'] }, review: ['exempt'] }, patch: { review: { status: 'pending' } }, optional: true })
  })

  it('an item no folder sets is not applied: the library’s default stage is not a folder default', () => {
    expect(applySteps(folder('audio'))).toEqual([])
    expect(applySteps(folder('audio', { tags: ['音效'], from: { tags: 'audio' } })).map(s => s.kind)).toEqual(['tag'])
    // the library root has no folder condition
    const root = folder('', { stage: 'production', from: { stage: '' } }, [props])
    expect(applySteps(root)[0]!.filter).toEqual({ includeAuxiliary: true, not: { folder: ['props'], stage: ['production'] } })
  })

  it('says each step in words; a sub folder’s own default names the sub folder', () => {
    expect(applySteps(props).map(s => stepLabel(s, 'props'))).toEqual([
      '物料阶段改为「运行时」', 'wip · 物料阶段改为「生产」', '加上标签「道具」', 'icons · 加上标签「图标」', '免审的改回待审', 'free · 待审的改为免审'
    ])
  })
})

describe('running a step', () => {
  const step: ApplyStep = { kind: 'stage', folder: 'props', value: 'runtime', filter: { folder: 'props', not: { stage: ['runtime'] } }, patch: { stage: 'runtime' } }
  const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `id${from + i}`)

  it('sends the step as one batch request by query', async () => {
    const batch = vi.fn().mockResolvedValue({ updated: ids(12), failed: [] })
    const r = await runStep('lib', step, 12, batch)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch).toHaveBeenCalledWith('lib', { query: { filter: step.filter }, patch: step.patch })
    expect(r).toEqual({ updated: ids(12), failed: 0 })
  })

  it('more files than one request takes: asks again until the query is empty', async () => {
    const batch = vi.fn()
      .mockResolvedValueOnce({ updated: ids(10_000), failed: [] })
      .mockResolvedValueOnce({ updated: ids(10_000, 10_000), failed: [] })
      .mockResolvedValueOnce({ updated: ids(500, 20_000), failed: [] })
    const r = await runStep('lib', step, 20_500, batch)
    expect(batch).toHaveBeenCalledTimes(3)
    expect(r.updated).toHaveLength(20_500)
  })

  it('stops when a pass changes nothing, and counts what failed', async () => {
    const batch = vi.fn().mockResolvedValue({ updated: [], failed: ids(10_000).map(id => ({ id, code: 'conflict', message: 'x' })) })
    const r = await runStep('lib', step, 30_000, batch)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ updated: [], failed: 10_000 })
  })
})
