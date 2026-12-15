import { expect, it } from 'vitest'
import { matchLocale } from '@bowerbird/schema'
import { resolveLocale } from './index.js'

it('resolves both flag spellings before the environment and ignores positional flags', () => {
  const env = { BOWERBIRD_LANG: 'ko', LANG: 'zh_CN.UTF-8' }
  expect(resolveLocale(['mcp', '--lang', 'en'], env)).toBe('en')
  expect(resolveLocale(['--lang=ja', 'mcp'], env)).toBe('ja')
  expect(resolveLocale(['--', '--lang=en'], env)).toBe('ko')
  expect(resolveLocale(['--lang=en'], { BOWERBIRD_LANG: 'fr' })).toBe('en')
})

it('uses POSIX precedence, then Intl, falling back to English for unsupported system locales', () => {
  const env = { LC_MESSAGES: 'ja_JP.UTF-8', LANG: 'zh_CN.UTF-8' }
  expect(resolveLocale([], { ...env, LC_ALL: 'ko_KR' })).toBe('ko')
  expect(resolveLocale([], env)).toBe('ja')
  expect(resolveLocale([], { LANG: 'zh.UTF-8' })).toBe('zh-CN')
  expect(resolveLocale([], { LANG: 'fr_FR' })).toBe('en')
  expect(resolveLocale([], {})).toBe(matchLocale([Intl.DateTimeFormat().resolvedOptions().locale]) ?? 'en')
})

it('rejects unsupported explicit choices and missing values with all supported languages', () => {
  for (const argv of [['--lang'], ['--lang=fr'], ['--lang', 'de'], []]) {
    expect(() => resolveLocale(argv, { BOWERBIRD_LANG: 'es' })).toThrow(/zh-CN, en, ja, ko/)
  }
})

it.each(['', '  \t'])('ignores blank BOWERBIRD_LANG %j', async BOWERBIRD_LANG => {
  expect(resolveLocale([], { BOWERBIRD_LANG, LANG: 'ja_JP.UTF-8' })).toBe('ja')
})
