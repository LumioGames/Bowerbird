import { describe, expect, it } from 'vitest'
import type { Vocabulary } from '@bowerbird/schema'
import { applyCompletion, complete } from './complete'
import { getLocalePref, setLocalePref } from '../lib/i18n'

const vocabulary = {
  stages: [], reviews: [], relationTypes: [], templates: [],
  formats: [{ id: 'model', displayName: '模型', plugin: 'bowerbird.model', count: 3 }, { id: 'image', displayName: '图片', plugin: 'bowerbird.image', count: 9 }],
  tags: [{ name: '宝箱', count: 12 }, { name: '道具', count: 40 }],
  methods: [{ id: 'community.forge/model', count: 1 }],
  actors: [{ id: 'agent:modeler', count: 3 }],
  designObjects: [{ id: '0192f3a4-7c1e-7b52-9d06-4e8a51c0d201', name: 'chest.md', title: '宝箱' }]
} as Vocabulary

describe('search syntax completion', () => {
  it('offers keys with their Chinese meaning', () => {
    const r = complete('st', 2, { vocabulary })
    expect(r.items[0]).toMatchObject({ insert: 'stage:', detail: '物料阶段', done: false })
  })

  it('finds a key by its meaning', () => {
    const r = complete('面数', 2, { vocabulary })
    expect(r.items.map(i => i.insert)).toContain('tris:')
  })

  it('offers values from the library after key:', () => {
    expect(complete('format:', 7, { vocabulary }).items.map(i => i.label)).toEqual(['model', 'image'])
    expect(complete('tag:宝', 5, { vocabulary }).items.map(i => i.insert)).toEqual(['tag:宝箱'])
    expect(complete('belongs:', 8, { vocabulary }).items[0]).toMatchObject({ label: 'chest', detail: '宝箱' })
    expect(complete('method:comm', 11, { vocabulary }).items[0]!.label).toBe('community.forge/model')
    expect(complete('folder:pr', 9, { folders: ['props', 'props/chest'] }).items[0]).toMatchObject({ insert: 'folder:props/', done: false })
  })

  it('a finished value is inserted with a space so it becomes a chip', () => {
    const r = complete('chest format:mo', 15, { vocabulary })
    const out = applyCompletion('chest format:mo', r.items[0]!, r.start, r.end)
    expect(out.text).toBe('chest format:model ')
    expect(out.caret).toBe(out.text.length)
  })

  it('a key is inserted without a space so values follow', () => {
    const r = complete('rev', 3, { vocabulary })
    const out = applyCompletion('rev', r.items[0]!, r.start, r.end)
    expect(out.text).toBe('review:')
  })

  it('nothing for an empty word', () => {
    expect(complete('chest ', 6, { vocabulary }).items).toEqual([])
  })
})

describe('completion for leaving things out (ADR-082)', () => {
  it('offers the minus keys and the file name key', () => {
    expect(complete('-', 1, { vocabulary }).items.map(i => i.insert)).toEqual(expect.arrayContaining(['-tag:', '-stage:', '-format:', '-folder:', '-name:']))
    expect(complete('na', 2, { vocabulary }).items[0]).toMatchObject({ insert: 'name:', detail: '文件名' })
    expect(complete('-fo', 3, { vocabulary }).items.map(i => i.insert)).toEqual(['-format:', '-folder:'])
  })

  it('a minus key offers the values of its plain form and inserts them with the minus', () => {
    expect(complete('-format:', 8, { vocabulary }).items.map(i => i.insert)).toEqual(['-format:model', '-format:image'])
    expect(complete('-stage:ru', 9, { vocabulary }).items.map(i => i.insert)).toEqual(['-stage:runtime'])
    expect(complete('-folder:pr', 10, { folders: ['props', 'props/chest'] }).items[0]).toMatchObject({ insert: '-folder:props/', done: false })
    expect(complete('-is:', 4, { vocabulary }).items.map(i => i.label)).toEqual(['issue', 'stale', 'missing', 'discarded'])
    // where a minus means nothing there is nothing to offer
    expect(complete('-when:', 6, { vocabulary }).items).toEqual([])
  })
})

describe('what a key means, in the interface language', () => {
  it('says it in English in the English interface, and finds a key by its English meaning', () => {
    const was = getLocalePref()
    try {
      setLocalePref('en')
      expect(complete('st', 2, { vocabulary }).items[0]).toMatchObject({ insert: 'stage:', detail: 'Stage' })
      expect(complete('-fo', 3, { vocabulary }).items.map(i => i.detail)).toEqual(['Not this format', 'Not in this folder'])
      expect(complete('na', 2, { vocabulary }).items[0]).toMatchObject({ insert: 'name:', detail: 'File name' })
      expect(complete('triang', 6, { vocabulary }).items.map(i => i.insert)).toContain('tris:')
      // a key that starts with what was typed comes first, whatever other keys' meanings happen to contain
      for (const [typed, key] of [['ta', 'tag:'], ['tag', 'tag:'], ['me', 'method:'], ['wi', 'width:'], ['ed', 'editor:'], ['fo', 'format:']] as const) {
        expect(complete(typed, typed.length, { vocabulary }).items[0]!.insert, typed).toBe(key)
      }
    } finally { setLocalePref(was) }
  })

  it('every key the syntax offers has its meaning in every language', async () => {
    const { SYNTAX_KEYS } = await import('@bowerbird/schema')
    const { DICTS } = await import('../lib/i18n')
    for (const [lang, dict] of Object.entries(DICTS)) for (const k of SYNTAX_KEYS) expect(dict['ac.key.' + k.key], `${lang} ac.key.${k.key}`).toBeTruthy()
    // Chinese says what the schema says
    for (const k of SYNTAX_KEYS) expect(DICTS['zh-CN']['ac.key.' + k.key]).toBe(k.label)
  })
})
