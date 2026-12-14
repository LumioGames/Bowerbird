/**
 * The parts list of an ID map (`fields['bowerbird-modeling'].parts`): what passes, what goes into `problems`, and that
 * nothing throws.
 */
import { describe, expect, it } from 'vitest'
import { OBJECT_NAME_PATTERN } from '@bowerbird/modeling-kernel/core/life'
import { PART_SEGMENT, readPartsList } from '../parts.js'

const of = (parts: unknown) => readPartsList({ 'bowerbird-modeling': { parts } })

describe('readPartsList', () => {
  it('no field: no parts and no problems', () => {
    expect(readPartsList(undefined)).toEqual({ parts: [], problems: [] })
    expect(readPartsList(null)).toEqual({ parts: [], problems: [] })
    expect(readPartsList({})).toEqual({ parts: [], problems: [] })
    expect(readPartsList({ 'bowerbird-modeling': {} })).toEqual({ parts: [], problems: [] })
    expect(readPartsList({ other: { parts: [{ color: '#FF0000', name: 'body' }] } })).toEqual({ parts: [], problems: [] })
  })

  it('reads colour, name, material and note', () => {
    expect(of([
      { color: '#E53935', name: 'body', material: 'wood', note: '箱体' },
      { color: '#1e88e5', name: 'lid.band' },
      { color: '#43A047', name: 'lid.knob_2', material: 'iron' }
    ])).toEqual({
      parts: [
        { color: '#E53935', name: 'body', material: 'wood', note: '箱体' },
        { color: '#1e88e5', name: 'lid.band' },
        { color: '#43A047', name: 'lid.knob_2', material: 'iron' }
      ],
      problems: []
    })
  })

  it('a bad colour or name goes into problems, the entry is left out, the rest still read', () => {
    const r = of([
      { color: 'red', name: 'body' },
      { color: '#FF00', name: 'lid' },
      { color: '#00FF00', name: 'Lid' },
      { color: '#0000FF', name: 'lid..band' },
      { color: '#0000FE', name: '2nd' },
      { color: '#FFFF00', name: 'leg' }
    ])
    expect(r.parts).toEqual([{ color: '#FFFF00', name: 'leg' }])
    expect(r.problems).toHaveLength(5)
    expect(r.problems[0]).toContain('第 1 项')
    expect(r.problems[0]).toContain('red')
    expect(r.problems[0]).toContain('#RRGGBB')
    expect(r.problems[2]).toContain('第 3 项')
    expect(r.problems[2]).toContain('Lid')
    for (const p of r.problems) expect(p).toMatch(/[一-鿿]/)
  })

  it('a repeated colour (any case) or name is a problem; the first one stays', () => {
    const r = of([
      { color: '#ff0000', name: 'body' },
      { color: '#FF0000', name: 'lid' },
      { color: '#00FF00', name: 'body' }
    ])
    expect(r.parts).toEqual([{ color: '#ff0000', name: 'body' }])
    expect(r.problems).toHaveLength(2)
    expect(r.problems[0]).toContain('第 2 项')
    expect(r.problems[0]).toContain('第 1 项')
    expect(r.problems[1]).toContain('第 3 项')
    expect(r.problems[1]).toContain('body')
  })

  it('a name the model cannot hold twice: the same last segment under two groups, or a part that is also a group', () => {
    const r = of([
      { color: '#000001', name: 'lid.band' },
      { color: '#000002', name: 'base.band' },
      { color: '#000003', name: 'lid' },
      { color: '#000004', name: 'leg' },
      { color: '#000005', name: 'leg.foot' }
    ])
    expect(r.parts.map(p => p.name)).toEqual(['lid.band', 'leg'])
    expect(r.problems).toHaveLength(3)
    expect(r.problems[0]).toContain('base.band')
    expect(r.problems[1]).toContain('第 3 项')
    expect(r.problems[2]).toContain('leg.foot')
  })

  it('not a list, not an object, wrong types: problems, never a throw', () => {
    expect(of('body').problems).toHaveLength(1)
    expect(of({ color: '#FF0000', name: 'body' }).parts).toEqual([])
    const r = of([null, 3, { color: 1, name: 'a' }, { color: '#FF0000' }, { color: '#00FF00', name: 'b', material: 5 }, { color: '#0000FF', name: 'c', note: [] }])
    expect(r.parts).toEqual([])
    expect(r.problems).toHaveLength(6)
  })

  it('an empty material or note is the same as none', () => {
    expect(of([{ color: '#FF0000', name: 'body', material: '  ', note: '' }])).toEqual({ parts: [{ color: '#FF0000', name: 'body' }], problems: [] })
  })

  it('a name segment follows the kernel\'s object name rule', () => {
    expect(PART_SEGMENT.source).toBe(OBJECT_NAME_PATTERN.source.slice(1, -1))
  })
})
