import { describe, expect, it } from 'vitest'
import { gatewayError, redactGatewayText } from '../gateway-text.js'

// All credentials are invented. Check fragments too, in case only a prefix was masked.
const S = 'ZZsecretZZ9f8e7d6c5b4a' // generic secret without a known prefix
const literalFragments = /AbCdEf|ABCDEF|FAKE|wxyz|\*{4}|012345|mnopqrs|abcdefghij/
const jwtFragments = /eyJ|NiJ9|In0|c2ln|dXJl|ZmFrZQ/
const cases: [string, string, RegExp?][] = [
  // --- Bearer / Authorization
  ['bearer std', `Authorization: Bearer ${S}`],
  ['bearer lower multi-space', `authorization:    bearer     ${S}`],
  ['bearer UPPER', `AUTHORIZATION: BEARER ${S}`],
  ['bearer tab', `Bearer\t${S}`],
  ['bearer alone', `sent Bearer ${S} to upstream`],
  ['bearer newline split', `Authorization: Bearer\n${S}`],
  ['bearer CRLF folded', `Authorization: Bearer\r\n ${S}`],
  ['bearer nbsp', `Authorization: Bearer ${S}`],
  ['bearer %20', `Authorization: Bearer%20${S}`],
  ['bearer + in url form', `Authorization=Bearer+${S}`],
  ['auth = form', `Authorization=${S}`],
  ['auth Key scheme', `Authorization: Key ${S}`],
  ['auth ApiKey scheme', `Authorization: ApiKey ${S}`],
  ['auth Bot scheme', `Authorization: Bot ${S}`],
  ['auth Basic', `Authorization: Basic dXNlcjpwYXNzd29yZA==`, /dXNlcj|cmQA|cmQ|d29yZA/],
  ['proxy-authorization', `Proxy-Authorization: Basic dXNlcjpwYXNzd29yZA==`, /dXNlcj|cmQA|cmQ|d29yZA/],
  ['auth raw value', `Authorization: ${S}`],
  ['auth json', `{"authorization":"Bearer ${S}"}`],
  ['auth json spaced', `{"Authorization" : "${S}"}`],
  ['auth json escaped', `{"error":"{\\"Authorization\\":\\"Bearer ${S}\\"}"}`],
  ['auth json escaped raw', `{"error":"{\\"Authorization\\":\\"${S}\\"}"}`],
  ['auth python repr', `{'Authorization': 'Bearer ${S}'}`],
  ['auth go map', `map[Authorization:[Bearer ${S}]]`],
  ['auth go map raw', `map[X-Api-Key:[${S}]]`],
  // --- api key headers
  ['x-api-key', `x-api-key: ${S}`],
  ['X-API-KEY', `X-API-KEY: ${S}`],
  ['api-key', `api-key: ${S}`],
  ['x-goog-api-key', `x-goog-api-key: ${S}`],
  ['apikey header', `apikey: ${S}`],
  ['api_key header', `api_key: ${S}`],
  ['x-api-key json', `{"x-api-key":"${S}"}`],
  ['x-api-key json escaped', `{\\"x-api-key\\":\\"${S}\\"}`],
  ['x-api-key =', `x-api-key=${S}`],
  ['x-auth-token', `X-Auth-Token: ${S}`],
  ['cookie', `Cookie: session=${S}`],
  ['set-cookie', `Set-Cookie: sid=${S}; Path=/`],
  ['x-tripo header', `X-Tripo-Api-Key: ${S}`],
  // --- JSON fields
  ['json api_key', `{"api_key":"${S}"}`],
  ['json apiKey', `{"apiKey": "${S}"}`],
  ['json key', `{"key":"${S}"}`],
  ['json token', `{"token":"${S}"}`],
  ['json access_token', `{"access_token":"${S}"}`],
  ['json secret', `{"client_secret":"${S}"}`],
  ['json password', `{"password":"${S}"}`],
  // --- query strings
  ['?key=', `https://h.example/v1/models?key=${S}`],
  ['&token=', `https://h.example/v1/f?a=1&token=${S}`],
  ['access_token', `https://h.example/f?access_token=${S}&x=1`],
  ['bare access_token=', `invalid access_token=${S} supplied`],
  ['bare key=', `request had key=${S}`],
  ['X-Amz-Signature', `https://b.s3.amazonaws.com/o.glb?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAFAKEFAKEFAKE0001%2F20261215&X-Amz-Signature=${S}`],
  ['X-Amz &amp;', `<a href="https://b.s3.amazonaws.com/o.glb?X-Amz-Algorithm=AWS4-HMAC-SHA256&amp;X-Amz-Credential=AKIAFAKEFAKEFAKE0001&amp;X-Amz-Signature=${S}">`],
  ['X-Amz \\u0026', `{"url":"https://b.s3.amazonaws.com/o.glb?X-Amz-Algorithm=AWS4-HMAC-SHA256\\u0026X-Amz-Credential=AKIAFAKEFAKEFAKE0001\\u0026X-Amz-Signature=${S}"}`],
  ['sig=', `https://acct.blob.core.windows.net/c/o.png?sv=2024-01-01&se=2026-12-16&sr=b&sp=r&sig=${S}`],
  ['Signature CloudFront', `https://d.cloudfront.net/m.glb?Policy=eyJTdGF0ZW1lbnQiOltdfQ__&Signature=${S}&Key-Pair-Id=KFAKEFAKEFAKE`],
  ['Policy only', `https://d.cloudfront.net/m.glb?Policy=${S}`],
  ['x-oss-signature', `https://b.oss-cn-hangzhou.aliyuncs.com/o.png?x-oss-credential=LTAIfake&x-oss-signature=${S}`],
  ['OSSAccessKeyId', `https://b.oss-cn-hangzhou.aliyuncs.com/o.png?OSSAccessKeyId=LTAIfake&Expires=1&Signature=${S}`],
  ['q-signature COS', `https://b.cos.ap-shanghai.myqcloud.com/o.png?q-sign-algorithm=sha1&q-ak=AKIDfake&q-signature=${S}`],
  ['X-Tos-Signature', `https://b.tos-cn-beijing.volces.com/o.png?X-Tos-Credential=AKLTfake&X-Tos-Signature=${S}`],
  ['password=', `https://h.example/f?user=a&password=${S}`],
  ['secret=', `https://h.example/f?client_secret=${S}`],
  ['code=', `https://h.example/cb?code=${S}`],
  ['id_token=', `https://h.example/cb?id_token=${S}`],
  ['auth_token=', `https://h.example/cb?auth_token=${S}`],
  ['subscription-key', `https://h.example/f?subscription-key=${S}`],
  ['jwt=', `https://h.example/f?jwt=${S}`],
  ['fragment token', `https://h.example/cb#access_token=${S}&token_type=bearer`],
  ['encoded ?', `https%3A%2F%2Fh.example%2Ff%3Fkey%3D${S}`],
  ['query ; sep', `https://h.example/f?a=1;sig=${S}`],
  ['query after CJK', `下载 https://h.example/f?a=1&sig=${S}，失败`],
  ['query in quotes', `GET "https://h.example/f?a=1&sig=${S}" failed`],
  ['query in parens', `(https://h.example/f?a=1&sig=${S})`],
  ['URL newline in query', `https://h.example/f?a=1\n&sig=${S}`],
  // --- userinfo
  ['userinfo', `https://user:${S}@h.example/v1`],
  ['userinfo fetch err', `Request cannot be constructed from a URL that includes credentials: https://user:${S}@h.example/v1/images/generations`],
  // --- literals
  ['sk-', `key sk-proj-AbCdEf0123456789xyz bad`, literalFragments],
  ['sk- masked by openai', `Incorrect API key provided: sk-proj-********************wxyz.`, literalFragments],
  ['sk_ underscore', `sk_live_AbCdEf0123456789`, literalFragments],
  ['SK- upper', `SK-ABCDEF0123456789`, literalFragments],
  ['tsk_', `tsk_AbCdEf0123456789-_x`, literalFragments],
  ['tcli_', `tcli_AbCdEf0123456789abcdef`, literalFragments],
  ['AIza', `AIzaSyFAKE0123456789abcdefghijklmnopqrs`, literalFragments],
  ['AIza glued', `keyAIzaSyFAKE0123456789abcdefghijklmnopqrs`, literalFragments],
  ['AKIA', `AKIAFAKEFAKEFAKE0001`, literalFragments],
  ['ghp_', `ghp_FAKEfakeFAKEfake0123456789abcdefghij`, literalFragments],
  ['JWT', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.c2lnbmF0dXJlZmFrZQ`, jwtFragments],
  ['JWT split by newline', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.\nc2lnbmF0dXJlZmFrZQ`, jwtFragments],
  ['JWT 2 segments', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0`, jwtFragments],
  ['JWT json-escaped slash', `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.c2lnbmF0\\/dXJlZmFrZQ`, jwtFragments],
  ['ya29 google oauth', `ya29.a0FAKEfakeFAKEfake_0123456789-abcdef`, literalFragments],
  ['hex 64', `token 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0 rejected`],
]

describe('gateway credential forms', () => {
  it.each(cases)('%s', (_label, input, fragments) => {
    const output = redactGatewayText(input)
    expect(output).toContain('[redacted]')
    expect(output).not.toMatch(fragments ?? /ZZsecret|9f8e7d6c5b4a|AKIAFAKE/)
  })

  it.each(['apiKey', 'key', 'token', 'access_token', 'id-token', 'auth_token', 'secret', 'private_key',
    'client_secret', 'password', 'signature', 'credential', 'authorization', 'cookie', 'subscription-key'])(
    'keeps the key but removes the whole value of %s', name => {
      expect(redactGatewayText(S, '', name)).toBe('[redacted]')
      for (const quote of ['"', "'", '\\"']) {
        const field = quote + name + quote
        const output = redactGatewayText(`{${field}: ${quote}a ${S}, b${quote}, "model":"flux"}`)
        expect(output).toBe(`{${field}: ${quote}[redacted]${quote}, "model":"flux"}`)
      }
    })

  it('masks encoded, escaped, uppercased and abbreviated echoes of a configured key', () => {
    const key = 'gw-ZZsecret/9f8e+7d6c=='
    for (const echo of [key, encodeURIComponent(key), key.replace('/', '\\/'), key.toUpperCase(), key.slice(0, 12) + '...']) {
      expect(redactGatewayText('bad key ' + echo, key)).toBe('bad key [redacted]')
    }
  })

  it('does not reveal a key split by the input bound after an earlier redaction shortens the message', () => {
    const key = 'fakeid:ZZfakesecretZZ0123'
    for (const echo of [key, encodeURIComponent(key)]) {
      const input = 'Bearer ' + 'X'.repeat(7980) + ' ' + echo
      expect(redactGatewayText(input, key)).toBe('Bearer [redacted] [redacted]')
    }
  })

  it('masks short assignments, quoted headers and assignments containing a scheme', () => {
    for (const pair of ['token: abcdef', 'signature: abc', 'id_token=Bearer ' + S, 'Cookie: "opaque"; test=' + S,
      'Authorization: "abc" ' + S, 'api_key: missing or malformed ' + S]) {
      expect(redactGatewayText(pair)).toMatch(/^[\w-]+[:=] ?\[redacted\]$/)
    }
  })

  it('keeps redacting through escaped delimiters, including nested JSON', () => {
    for (const text of [
      `url?token="${S}"`, `url?x=1&token='${S}'`, `url?sig=\\"${S}\\"`, `a=1\\u0026sig=${S}`,
      'Bearer fake$' + S, JSON.stringify({ error: JSON.stringify({ token: 'embedded " ' + S, model: 'flux' }) })
    ]) {
      const output = redactGatewayText(text)
      expect(output).toContain('[redacted]')
      expect(output).not.toContain(S)
    }
  })

  it('drops header values through the end of the line, including folded authentication schemes', () => {
    for (const header of ['Authorization', 'Cookie', 'Set-Cookie', 'X-Auth-Token', 'apikey', 'api_key']) {
      expect(redactGatewayText(`${header}: private value, ${S}; attr=other\r\nretry`)).toBe(`${header}: [redacted]\r\nretry`)
    }
    expect(redactGatewayText(`Authorization: Key\r\n\t${S}\nretry`)).toBe('Authorization: [redacted]\nretry')
  })
})

const plain = [
  'Invalid size 1536x1024: width must be a multiple of 16',
  'work/chest/old_chest.model.ts',
  'textures/hero_character.turnaround_sheet.final_version.png',
  'concept/dragon-knight.front-view.2048x2048.png',
  '#E53935 #1e88e5',
  '550e8400-e29b-41d4-a716-446655440000',
  'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  'blake3:af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262',
  "Invalid value at 'generation_config.image_config.aspect_ratio' (TYPE_STRING)",
  'Unknown name "imageConfig" at \'generationConfig.responseModalities.imageConfig\': Cannot find field.',
  'requests.exceptions.ConnectionError: HTTPSConnectionPool(host=\'upstream\', port=443): Max retries exceeded',
  'botocore.exceptions.ClientError: An error occurred (AccessDenied)',
  'google.api_core.exceptions.InvalidArgument: 400 Request contains an invalid argument.',
  'https://generativelanguage.googleapis.com/v1beta/interactions',
  'https://tripo-data.rg1.data.tripo3d.com/tcli_x/20261215/model.glb',
  'storage.googleapis.com.example-bucket',
  'version 3.12.10 of tripo-mcp 0.1.14',
  'Invalid bearer token',
  'Bearer authentication is required for this endpoint',
  'Missing bearer token in request',
  'The Authorization: header is missing',
  'api-key: missing or malformed',
  'Check your API-Key: it has no quota left for gpt-image-2.6',
  'GET /v1/models?pageSize=200&pageToken=abc returned 500',
  'see https://example.com/docs?topic=keys for help',
  'see https://example.com/docs?key=value&sort=asc for help',
  '提示词：一只猫？key=喵 的写法对吗',
  'assets/sk-01/hero.png',
  'model gpt-image-2.6-sunburst task-sk-12 disk-full',
  'tsk_force.model.ts',
  'prompt: draw a token: golden coin, signature: artist',
  'request id: req_8f3a2b1c9d4e5f60718293a4b5c6d7e8',
  'job 20261215T102030.123456789Z.attempt-0003',
  'The image_generation.partial_images.output_format field is not supported',
  'candidates[0].content.parts[1].inlineData.mimeType',
]
describe('ordinary gateway text', () => {
  it.each(plain)('keeps %s', input => {
    expect(redactGatewayText(input)).toBe(input)
  })
})

it('bounds work on query strings without assignments and other pathological 8,000-character inputs', () => {
  const inputs = ['?' + 'a&'.repeat(3999) + 'a', '?'.repeat(8000), '//' + ':'.repeat(7998), 'authorization:' + ' '.repeat(7986),
    'authorization: digest ' + '\\'.repeat(7978), 'eyJ-'.repeat(2000), 'eyJ' + 'a'.repeat(7997), 'aaaaaaaa.'.repeat(888), 'sk-'.repeat(2666)]
  for (const input of inputs) {
    const start = performance.now()
    for (let i = 0; i < 10; i++) redactGatewayText(input, 'fake-key-123')
    expect(performance.now() - start).toBeLessThan(150)
  }
  expect(redactGatewayText('a'.repeat(8000) + 'outside')).not.toContain('outside')
})

it('keeps a safe fetch error name and code, without preserving a raw cause or a long message', () => {
  const key = 'fakeid:ZZfakesecretZZ0123'
  const cause = new Error('untrusted text ' + key)
  for (const message of ['fetch failed', 'x'.repeat(490) + key + 'y'.repeat(500)]) {
    const err = gatewayError(Object.assign(new TypeError(message, { cause }), { code: 'E_FAKE' }), key) as Error
    expect(err).toMatchObject({ name: 'TypeError', code: 'E_FAKE' })
    expect(err.message.length).toBeLessThanOrEqual(500)
    expect(err.message).not.toContain('fakeid')
    expect(err.cause).toBeUndefined()
  }
})
