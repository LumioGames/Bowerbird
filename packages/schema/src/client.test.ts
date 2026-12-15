import { expect, it } from 'vitest'
import { createApiClient } from './client.js'

it('only sets Accept-Language when configured and reads a locale callback per request', async () => {
  const languages: (string | null)[] = []
  const fetch: typeof globalThis.fetch = async (_, init) => {
    languages.push(new Headers(init?.headers).get('Accept-Language'))
    return Response.json({})
  }
  await createApiClient({ fetch }).health()
  await createApiClient({ fetch, locale: 'en' }).health()
  let locale: 'ja' | 'ko' = 'ja'
  const client = createApiClient({ fetch, locale: () => locale })
  await client.health()
  locale = 'ko'
  await client.health()
  expect(languages).toEqual([null, 'en', 'ja', 'ko'])
})
