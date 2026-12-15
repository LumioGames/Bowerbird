import { describe, expect, it } from 'vitest'
import zhShell from '../i18n/zh/shell'
import zhPages from '../i18n/zh/pages'
import zhCanvas from '../i18n/zh/canvas'
import enShell from '../i18n/en/shell'
import enPages from '../i18n/en/pages'
import enCanvas from '../i18n/en/canvas'

// lib/i18n.tsx merges all dictionaries for a language. A duplicate silently replaces the previous translation.
describe('page, shell and canvas dictionaries', () => {
  it.each([['zh', zhShell, zhPages, zhCanvas], ['en', enShell, enPages, enCanvas]] as const)('%s: no key is defined twice', (_lang, ...dicts) => {
    const seen = new Set<string>()
    const duplicates = dicts.flatMap(dict => Object.keys(dict)).filter(key => {
      if (seen.has(key)) return true
      seen.add(key)
      return false
    })
    expect(duplicates).toEqual([])
  })
})
