import { beforeEach, describe, expect, it } from 'vitest'
import type { FolderNode, SmartView } from '@bowerbird/schema'
import { endArrival, expectArrival, getPlace, homeTarget, isArrival, locSearch, resetPlaceCache, setPlace, validLoc } from './place'
import { stateFromParams } from './query'

const folder = (path: string, children: FolderNode[] = []): FolderNode => ({ path, name: path.split('/').pop() ?? '', count: 0, modified: null, effectiveDefaults: { from: {} }, children })
const tree = folder('', [folder('props', [folder('props/chest')]), folder('audio')])
const views = [{ name: 'AI 生成待审', query: {} }] as SmartView[]

beforeEach(() => { localStorage.clear(); resetPlaceCache() })

describe('what this browser remembers per library (ADR-080, ADR-081)', () => {
  it('keeps the last location and the「只看成品」switch apart for every library', () => {
    setPlace('lib-a', { loc: { type: 'folder', path: 'props/chest' } })
    setPlace('lib-b', { loc: { type: 'view', id: 'pending' }, finishedOnly: true })
    setPlace('lib-a', { finishedOnly: false })
    resetPlaceCache() // as after a reload
    expect(getPlace('lib-a')).toEqual({ loc: { type: 'folder', path: 'props/chest' } })
    expect(getPlace('lib-b')).toEqual({ loc: { type: 'view', id: 'pending' }, finishedOnly: true })
    expect(getPlace('never-opened')).toEqual({})
  })

  it('the first time nothing is remembered:「全部」, switch off', () => {
    expect(getPlace('lib').loc).toBeUndefined()
    expect(getPlace('lib').finishedOnly).toBeUndefined()
    expect(homeTarget(getPlace('lib').loc, {})).toBeNull()
  })

  it('survives a damaged or foreign value', () => {
    localStorage.setItem('bowerbird.places', '{"lib":{"loc":{"type":"folder"},"finishedOnly":"yes"},"x":7}')
    resetPlaceCache()
    expect(getPlace('lib')).toEqual({})
    localStorage.setItem('bowerbird.places', 'not json')
    resetPlaceCache()
    expect(getPlace('lib')).toEqual({})
    expect(validLoc({ type: 'view', id: 'trash' })).toBeNull()
    expect(validLoc({ type: 'smart', name: '' })).toBeNull()
    expect(validLoc({ type: 'folder', path: '' })).toEqual({ type: 'folder', path: '' })
  })

  it('only the location goes into the address it leads back to — never words or filters', () => {
    expect(locSearch({ type: 'all' })).toBe('')
    expect(locSearch({ type: 'view', id: 'untagged' })).toBe('?view=untagged')
    expect(locSearch({ type: 'smart', name: 'AI 生成待审' })).toBe('?smart=AI+%E7%94%9F%E6%88%90%E5%BE%85%E5%AE%A1')
    const s = stateFromParams(new URLSearchParams(locSearch({ type: 'folder', path: 'props/chest 2' }).slice(1)))
    expect(s.loc).toEqual({ type: 'folder', path: 'props/chest 2' })
    expect(s.text).toBe('')
    expect(s.filter).toEqual({})
  })
})

describe('arriving at a library’s home', () => {
  it('goes back to the remembered folder, view or smart folder while it still exists', () => {
    expect(homeTarget({ type: 'folder', path: 'props/chest' }, { folders: tree })).toEqual({ type: 'folder', path: 'props/chest' })
    expect(homeTarget({ type: 'view', id: 'pending' }, {})).toEqual({ type: 'view', id: 'pending' })
    expect(homeTarget({ type: 'smart', name: 'AI 生成待审' }, { views })).toEqual({ type: 'smart', name: 'AI 生成待审' })
    expect(homeTarget({ type: 'folder', path: '' }, {})).toEqual({ type: 'folder', path: '' })
  })

  it('a folder or smart folder that is gone leads to「全部」', () => {
    expect(homeTarget({ type: 'folder', path: 'props/deleted' }, { folders: tree })).toBeNull()
    expect(homeTarget({ type: 'smart', name: '删掉了' }, { views })).toBeNull()
    expect(homeTarget({ type: 'all' }, { folders: tree })).toBeNull()
  })

  it('waits for the folder tree or the smart folders before deciding', () => {
    expect(homeTarget({ type: 'folder', path: 'props' }, {})).toBeUndefined()
    expect(homeTarget({ type: 'smart', name: 'AI 生成待审' }, {})).toBeUndefined()
  })

  it('an arrival is announced once; after it, the bare address is「全部」', () => {
    endArrival()
    expect(isArrival('/libraries/a')).toBe(false)
    expectArrival('/libraries/a/')
    expect(isArrival('/libraries/a')).toBe(true)
    expect(isArrival('/libraries/b')).toBe(false)
    endArrival()
    expect(isArrival('/libraries/a')).toBe(false)
  })
})
