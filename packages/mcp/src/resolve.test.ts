import { expect, it } from 'vitest'
import { createApiClient } from '@bowerbird/schema'
import { errorText, resolveAssetId, resolveLibrary } from './resolve.js'

it('keeps local API errors in Chinese until rendering and preserves conflict details', async () => {
  const client = createApiClient({ fetch: async () => Response.json({
    items: [{ id: 'a', path: '参考' }], issues: [{ assetId: 'b', path: '参考' }], libraries: []
  }) })
  const error = await resolveAssetId(client, 'lib', '参考', undefined, 'en').catch(e => e)
  expect(error.message).toBe('路径 参考 同时对应磁盘上的现有资产和已缺失的资产记录，请改用 GUID 指定要操作的资产：a、b')
  expect(errorText(error)).toBe('conflict: The path 参考 matches both an existing asset on disk and a missing asset record. Specify the asset by GUID: a, b {"path":"参考","ids":["a","b"]}')
  expect(errorText(await resolveLibrary(client).catch(e => e), 'en')).toBe('not_found: No libraries are registered on the server.')
})

it.each([['en', 'Specific reason'], [undefined, '旧服务原文']])('preserves server error text with Content-Language %s', async (language, message) => {
  const client = createApiClient({ fetch: async () => Response.json({ error: { code: 'not_found', message } },
    { status: 404, headers: language ? { 'Content-Language': language } : {} }) })
  expect(errorText(await resolveLibrary(client).catch(e => e), 'en')).toBe('not_found: ' + message)
})
