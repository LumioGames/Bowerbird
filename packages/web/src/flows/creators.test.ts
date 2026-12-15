import { describe, expect, it } from 'vitest'
import type { CreatorInfo } from '@bowerbird/schema'
import { creatorFits, creatorInputFor } from './creators'
import { summary } from '../pages/shared/test/fake'

const creator = (inputs: CreatorInfo['inputs']): CreatorInfo =>
  ({ id: 'community.forge:model', pluginId: 'community.forge', pluginName: 'Forge', displayName: '生成模型', params: {}, inputs })

describe('creatorFits', () => {
  const sheet = summary({ id: 'a', name: 'chest_turnaround.png', format: 'image', hasViews: true })
  const concept = summary({ id: 'b', name: 'chest_concept.png', format: 'image' })
  const doc = summary({ id: 'c', name: 'chest.md', format: 'doc' })

  it('an input that needs a turnaround sheet fits only an asset with a view grid', () => {
    const c = creator([{ role: '四视图', formats: ['image'], views: true, required: true }])
    expect(creatorFits(c, [sheet])).toBe(true)
    expect(creatorFits(c, [concept])).toBe(false)
    expect(creatorFits(c, [doc])).toBe(false)
  })
  it('without `views` any asset of the format fits; one asset only; a missing file never fits', () => {
    const c = creator([{ role: '参考图', formats: ['image'], required: true }])
    expect(creatorFits(c, [concept])).toBe(true)
    expect(creatorFits(c, [sheet])).toBe(true)
    expect(creatorFits(c, [sheet, concept])).toBe(false)
    expect(creatorFits(c, [summary({ id: 'd', name: 'x.png', format: 'image', flags: ['missing'] })])).toBe(false)
    expect(creatorFits(creator([]), [concept])).toBe(false)
    expect(creatorFits(c, [])).toBe(false)
  })
  it('offers all-optional creators and selects just the first compatible role', () => {
    const c = creator([
      { role: 'turnaround', formats: ['image'], views: true, required: false },
      { role: 'image', formats: ['image'], required: false },
      { role: 'model', formats: ['model'], required: false }
    ])
    expect(creatorFits(c, [concept])).toBe(true)
    expect(creatorFits(c, [doc])).toBe(false)
    expect(creatorInputFor(c, [sheet])?.role).toBe('turnaround')
    expect(creatorInputFor(c, [concept])?.role).toBe('image')
    expect(creatorInputFor(c, [summary({ id: 'm', name: 'chest.glb', format: 'model' })])?.role).toBe('model')
  })
  it('prefers the first matching required input but allows other required roles to be filled later', () => {
    const c = creator([
      { role: 'reference', required: false },
      { role: 'input', formats: ['image'], required: true },
      { role: 'other', formats: ['image'], required: true }
    ])
    expect(creatorInputFor(c, [concept])?.role).toBe('input')
    expect(creatorInputFor(c, [doc])?.role).toBe('reference')
    expect(creatorFits(c, [doc])).toBe(true)
  })
})
