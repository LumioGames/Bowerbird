import { describe, expect, it } from 'vitest'
import { gatewayError, redactGatewayText } from '../gateway-text.js'

const fake = 'invented8String7'
const mask = '[redacted]'

describe('configured gateway key', () => {
  it('removes whole echoes before syntax can split the key', () => {
    const key = 'FAke-id/9+ "Ex\\ample'
    const bytes = Buffer.from(key)
    const json = JSON.stringify(key).slice(1, -1)
    for (const echo of [key, key.toUpperCase(), key.toLowerCase(), json, json.replace('/', '\\/'),
      encodeURIComponent(key), new URLSearchParams({ a: key }).toString().slice(2),
      bytes.toString('base64'), bytes.toString('hex'), bytes.toString('hex').toUpperCase(),
      key.slice(0, 10) + '...']) {
      expect(redactGatewayText('echo ' + echo, key)).toBe('echo ' + mask)
    }
    for (const credentials of [key, ':' + key, key + ':', 'fixture:' + key, 'ab:' + key]) {
      expect(redactGatewayText('Basic ' + Buffer.from(credentials).toString('base64'), key)).toBe('Basic ' + mask)
    }
  })

  it('treats invalid settings as absent and leaves short placeholders alone outside machine syntax', () => {
    for (const key of [null, undefined, {}, [], 42, 'local', 'test', 'x', 'none', '1234567']) {
      const plain = 'local test x none 1234567'
      expect(redactGatewayText(plain + ' token=x', key)).toBe(plain + ' token=' + mask)
    }
    expect(redactGatewayText('12345678', '12345678')).toBe(mask)
  })

  it('does not reveal a key cut by the input bound after a previous mask shortens the message', () => {
    const key = 'fakeid:ZZfakesecretZZ0123'
    for (const echo of [key, encodeURIComponent(key)]) {
      const input = 'Bearer 1' + 'X'.repeat(7979) + ' ' + echo
      expect(redactGatewayText(input, key)).toBe('Bearer [redacted] [redacted]')
    }
  })
})

describe('credential syntax', () => {
  it('recognizes normalized suffixes across field, assignment and command-line syntax', () => {
    for (const name of ['X-Runtime.Api_Key', 'SERVICE_TOKEN', 'a.b.Credentials', 'redisPasswd', 'Auth.Sign', 'custom-HMAC']) {
      expect(redactGatewayText('x', '', name)).toBe(mask)
      expect(redactGatewayText(name + '=x; retry')).toBe(name + '=' + mask + '; retry')
      expect(redactGatewayText('--' + name + ' "two words" next')).toBe('--' + name + ' "' + mask + '" next')
    }
    expect(redactGatewayText('tokenCount=3; keyId=a')).toBe('tokenCount=3; keyId=a')
  })

  it('replaces a complete quoted machine value, respecting escapes and adjacent fields', () => {
    const json = { provider_secret: 'embedded " and spaces', model: 'flux', session: 'x' }
    const safe = { ...json, provider_secret: mask, session: mask }
    for (const stringify of [(v: object) => JSON.stringify(v), (v: object) => JSON.stringify({ error: JSON.stringify(v) })]) {
      expect(redactGatewayText(stringify(json))).toBe(stringify(safe))
    }
    expect(redactGatewayText("token='a b'&auth=Bearer x")).toBe("token='[redacted]'&auth=[redacted]")
  })

  it('drops a whole signed query, including companion fields, and keeps documentation links', () => {
    for (const sep of ['&', ';', '&amp;', '\\u0026', '%26']) {
      expect(redactGatewayText('/file?a=1' + sep + 'api%2Dsecret=x&b=2，失败')).toBe('/file?[redacted]，失败')
    }
    expect(redactGatewayText('/doc?key=value&sort=a')).toBe('/doc?[redacted]')
    expect(redactGatewayText('"/file?a=1&token=\'two words\'&b=2" expired')).toBe('"/file?[redacted]" expired')
    expect(redactGatewayText('/doc%3Faccess%5Fkey%3Dx%26extra%3Dy')).toBe('/doc%3F[redacted]')
    expect(redactGatewayText('/cb#access_token=x&state=y')).toBe('/cb#[redacted]')
    const docs = 'see /doc?code=502&policy=access&topic=keys'
    expect(redactGatewayText(docs)).toBe(docs)
    expect(redactGatewayText('https://user:fake@host/v1')).toBe('https://[redacted]@host/v1')
  })

  it('only masks credential-shaped prose values and keeps the surrounding explanation', () => {
    for (const prefix of ['Vendor-Key: ', 'Bearer ', 'Basic ', 'Authorization: Bearer\r\n ', 'curl -u user:']) {
      const result = redactGatewayText(prefix + fake + ' denied')
      expect(result).toContain(mask)
      expect(result).not.toContain(fake)
      expect(result).toMatch(/ denied$/)
      for (const word of ['required', 'token2', 'unrecognizedParameter', 'short123']) {
        const plain = prefix + word + ' missing'
        expect(redactGatewayText(plain)).toBe(plain)
      }
    }
    expect(redactGatewayText('Cookie: sid=' + fake + '; Path=/')).not.toContain(fake)
    expect(redactGatewayText('credential: ' + fake.slice(0, 8) + ':' + fake.slice(8))).toBe('credential: ' + mask)
    expect(redactGatewayText('Basic ' + Buffer.from('demo:fake-password').toString('base64'))).toBe('Basic ' + mask)
    expect(redactGatewayText('bearer ' + fake.slice(1))).toBe('bearer ' + fake.slice(1))
  })

  it('preserves validation messages, header descriptions and unrelated long identifiers', () => {
    for (const plain of ["Unrecognized key: 'aspectRatio'", 'Unexpected token: } at position 118',
      'password: must be at least 8 characters', 'Authorization: Bearer token required',
      'WWW-Authenticate: Bearer realm="api"', 'request id: req_8f3a2b1c9d4e5f60', 'work/hero.2048x2048.png']) {
      expect(redactGatewayText(plain)).toBe(plain)
    }
  })

  it('masks credential families, split JWT signatures and complete private key blocks without context', () => {
    for (const prefix of ['sk-', 'tsk_', 'gsk_', 'hf_', 'r8_', 'xoxb-', 'xoxp-', 'glpat-', 'github_pat_', 'ghp_', 'AIza']) {
      expect(redactGatewayText('bad ' + prefix + 'FakeOnlyLetters retry')).toBe('bad [redacted] retry')
    }
    for (const value of ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.\nc2lnbmF0\\/dXJl',
      '-----BEGIN RSA PRIVATE KEY-----\nnot real\n-----END RSA PRIVATE KEY-----',
      '-----BEGIN PRIVATE KEY-----\\nnot real\\n-----END PRIVATE KEY-----']) {
      expect(redactGatewayText('bad ' + value + ' retry')).toBe('bad [redacted] retry')
    }
  })
})

it('bounds work on query strings without assignments and other pathological 8,000-character inputs', () => {
  const inputs = ['?' + 'a&'.repeat(3999) + 'a', '?'.repeat(8000), '//' + ':'.repeat(7998), 'authorization:' + ' '.repeat(7986),
    'authorization: digest ' + '\\'.repeat(7978), 'eyJ-'.repeat(2000), 'eyJ' + 'a'.repeat(7997), 'aaaaaaaa.'.repeat(888), 'sk-'.repeat(2666), 'a'.repeat(8000), '-----BEGIN PRIVATE KEY-----'.repeat(296),
    'Bearer '.repeat(1142), 'key:'.repeat(2000), 'https://'.repeat(1000)]
  // Measure work on this thread, excluding time descheduled by other test workers.
  const cpuUsage = process.threadCpuUsage ?? process.cpuUsage
  for (const input of inputs) {
    const start = cpuUsage()
    for (let i = 0; i < 10; i++) redactGatewayText(input, 'fake-key-123')
    const { user, system } = cpuUsage(start)
    expect((user + system) / 1000, input.slice(0, 24)).toBeLessThan(150)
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
