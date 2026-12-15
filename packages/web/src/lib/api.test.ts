import { afterEach, expect, it } from 'vitest'
import { api, apiFetch, errorText, serverMessage, setApiFetch } from './api'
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

it('sends the selected language for both scopes of plugin settings and uses the returned reason', async () => {
  const languages: (string | null)[] = []
  setApiFetch(async (_, init) => {
    languages.push(new Headers(init?.headers).get('Accept-Language'))
    return Response.json({ error: { code: 'validation_failed', message: 'Invalid gateway URL' } }, {
      status: 400, headers: { 'Content-Language': 'en' }
    })
  })
  setLocale('ja')
  expect(await api.plugins.putLibrarySettings('lib', 'test', {}).catch(errorText)).toBe('Invalid gateway URL')
  setLocale('ko')
  expect(await api.plugins.putMachineSettings('test', {}).catch(errorText)).toBe('Invalid gateway URL')
  expect(languages).toEqual(['ja', 'ko'])
})

it('keeps the language of each successful batch response with its individual errors', async () => {
  setLocale('ja')
  const failure = { code: 'conflict', message: 'Image already exists' }
  setApiFetch(async input => String(input).endsWith('/apply')
    ? Response.json({ results: [{ error: failure }] }, { headers: { 'Content-Language': 'en' } })
    : Response.json({ failed: [{ ...failure, message: '旧服务' }] }))
  const [apply, batch] = await Promise.all([
    api.assets.apply('lib', { items: [] }), api.assets.batch('lib', { ids: [], patch: {} })
  ])
  expect(serverMessage(apply.results[0]!.error!)).toBe(failure.message)
  expect(serverMessage(batch.failed[0]!)).toBe(t('err.code.conflict'))
})

it('reads localized plugin exceptions in the current UI language', () => {
  const error = Object.assign(new Error('渲染失败'), { errorI18n: { source: '渲染失败', translations: { en: 'Could not render' } } })
  setLocale('ko')
  expect(errorText(error)).toBe('Could not render')
  setLocale('zh-CN')
  expect(errorText(error)).toBe('渲染失败')
})
