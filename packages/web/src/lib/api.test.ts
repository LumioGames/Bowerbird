import { afterEach, expect, it } from 'vitest'
import { api, apiFetch, errorText, setApiFetch } from './api'
import { getLocalePref, setLocale, setLocalePref, t } from './i18n'

const was = getLocalePref()
afterEach(() => { setApiFetch(null); setLocalePref(was) })

it('reads the current language for client and direct requests, preserving other headers', async () => {
  const seen: Headers[] = []
  setApiFetch(async (_, init) => {
    seen.push(new Headers(init?.headers))
    return Response.json({})
  })
  setLocale('zh-CN')
  await api.health()
  setLocale('ja')
  await api.health()
  await apiFetch('/x', { headers: { 'accept-language': 'en', 'x-test': 'keep' } })
  expect(seen.map(h => h.get('Accept-Language'))).toEqual(['zh-CN', 'ja', 'ja'])
  expect(seen[2]!.get('x-test')).toBe('keep')
})

it.each([
  ['en', 'en-US', true], ['ja', 'en', true], ['ko', 'ja', false],
  ['en', 'fr', false], ['en', '', false], ['zh-CN', '', true], ['zh-CN', 'ko', false]
] as const)('selects the reason for UI %s and Content-Language "%s"', async (locale, language, detailed) => {
  setLocale(locale)
  const message = language ? 'Missing file a.png' : '资产不存在'
  setApiFetch(async () => Response.json({ error: { code: 'not_found', message } }, {
    status: 404, headers: language ? { 'Content-Language': language } : {}
  }))
  expect(await api.health().catch(errorText)).toBe(detailed ? message : t('err.code.not_found'))
})

it('uses the shell offline message when fetch fails without a response', async () => {
  setLocale('en')
  setApiFetch(async () => { throw new TypeError('Failed to fetch') })
  expect(await api.health().catch(errorText)).toBe(t('err.network'))
  expect(await apiFetch('/x').catch(errorText)).toBe(t('err.network'))
})
