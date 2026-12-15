import { expect, it } from 'vitest'
import { connect } from './connect.js'
import { errorText } from './resolve.js'

it.each([undefined, 'en'] as const)('sends the locale to both discovery endpoints (%s)', async locale => {
  const requests: Array<[string, string | null]> = []
  const connection = await connect({
    home: '/dev/null', defaultUrl: 'http://example.test', want: { library: '库' }, locale,
    fetch: async (url, init) => {
      requests.push([String(url), new Headers(init?.headers).get('Accept-Language')])
      return Response.json({ libraries: [{ id: 'a', name: '库' }] })
    }
  })
  expect(connection.library).toBe('a')
  expect(requests).toEqual(['health', 'libraries'].map(p => ['http://example.test/api/v1/' + p, locale ?? 'zh-CN']))
})

it('explains a missing server and a running server with the wrong library', async () => {
  const error = await connect({ home: '/dev/null' }).catch(e => e)
  expect(errorText(error)).toBe('连不上 Bowerbird 服务：没有在运行的 Bowerbird 服务')
  expect(errorText(error, 'en')).toBe('Could not connect to the Bowerbird server: No Bowerbird server is running.')
  const mismatch = await connect({ home: '/dev/null', locale: 'en', defaultUrl: 'http://example.test',
    want: { library: '库' }, fetch: async () => Response.json({ libraries: [] }) }).catch(e => e)
  expect(errorText(mismatch)).toBe('Could not connect to the Bowerbird server: The running Bowerbird server does not have this library open.')
})
