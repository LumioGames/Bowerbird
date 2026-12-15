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
    const key = 'fakeid:ZZ fakeSecretZZ0123'
    for (const echo of [key, encodeURIComponent(key)]) {
      const input = 'Bearer 1' + 'X'.repeat(7979) + ' ' + echo
      expect(redactGatewayText(input, key)).toBe('Bearer [redacted] [redacted]')
    }
  })
})

describe('truncated gateway text', () => {
  it('drops the unfinished token only when the input exceeds the limit', () => {
    for (const [lead, part] of [[' Bearer ', fake.slice(0, 15)], ['\t', 'eyJhbGciOiJI'], ['\n', 'sk-preview']] as const) {
      const input = 'token='.padEnd(8000 - lead.length - part.length, 'x') + lead + part
      expect(redactGatewayText(input)).toBe('token=' + mask + lead + part)
      expect(redactGatewayText(input + 'more')).toBe('token=' + mask + lead + mask)
    }
  })

  it('discards a bounded tail even without a nearby space', () => {
    const input = 'token='.padEnd(8000 - 513, 'x') + ';' + 'y'.repeat(512)
    expect(redactGatewayText(input + 'more')).toBe('token=' + mask + ';' + mask)
  })
})

describe('credential syntax', () => {
  it('recognizes final words, plurals and a small set of joined names across syntaxes', () => {
    for (const name of ['X-Runtime.Api_Key', 'SERVICE_TOKEN', 'a.b.Credentials', 'redisPasswd', 'Auth.Sign', 'custom-HMAC',
      'APIKey', 'appKeys', 'accessTokens', 'server.sessions', 'apikey', 'authkey', 'accesskey', 'secretkey', 'authtoken', 'accesstoken', 'sessionid']) {
      expect(redactGatewayText('x', '', name)).toBe(mask)
      expect(redactGatewayText(name + '=x; retry')).toBe(name + '=' + mask + '; retry')
      expect(redactGatewayText('--' + name + ' "' + fake + '" next')).toBe('--' + name + ' "' + mask + '" next')
      expect(redactGatewayText('/cb?' + name + '=x&state=y')).toBe('/cb?' + mask)
    }
  })

  it('preserves unrelated words even when they end in a sensitive substring', () => {
    for (const name of ['tokenCount', 'keyId', 'design', 'reassign', 'monkey', 'hotkey', 'turkey', 'possession', 'global.hotkeys']) {
      const text = `/cb?${name}=flat&size=1024 ${name}=x`
      expect(redactGatewayText(text, '', name)).toBe(text)
    }
  })

  it('requires plausible values after spaced options but always masks assignments and hash arrows', () => {
    for (const flag of ['--token', '--api-key']) {
      for (const word of ['to', '"two words"', fake.slice(1)]) expect(redactGatewayText(flag + ' ' + word)).toBe(flag + ' ' + word)
      expect(redactGatewayText(flag + ' ' + fake)).toBe(flag + ' ' + mask)
      expect(redactGatewayText(flag + '=x')).toBe(flag + '=' + mask)
    }
    for (const arrow of ['=>', ' => ']) {
      expect(redactGatewayText('"api_key"' + arrow + '"x y"')).toBe('"api_key"' + arrow + '"' + mask + '"')
    }
  })

  it('recognizes jwt suffixes in both query strings and JSON fields', () => {
    for (const name of ['jwt', 'client.JWT']) {
      expect(redactGatewayText('/cb?' + name + '=x&state=y')).toBe('/cb?' + mask)
      expect(redactGatewayText(JSON.stringify({ [name]: 'x', jwtId: 'y' }))).toBe(JSON.stringify({ [name]: mask, jwtId: 'y' }))
    }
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
    expect(redactGatewayText('credential: ' + fake.slice(0, 8) + ':' + fake.slice(8))).toBe('credential: ' + mask)
    expect(redactGatewayText('Basic ' + Buffer.from('demo:fake-password').toString('base64'))).toBe('Basic ' + mask)
    expect(redactGatewayText('bearer ' + fake.slice(1))).toBe('bearer ' + fake.slice(1))
  })

  it('keeps paths, file names and timestamps in prose, even after credential names', () => {
    for (const value of ['uploads/2026/12/item_01', 'character_turnaround_02.glb', 'hero_character_LOD2.FBX',
      'photo_albedo_2048.png', '2026-12-15T10:20:30Z', '2026-12-15T10:20:30.123+08:00']) {
      const plain = 'object key: ' + value
      expect(redactGatewayText(plain)).toBe(plain)
    }
  })

  it('accepts long mixed-case letter tokens only in explicit authentication contexts', () => {
    const letters = 'AbCd'.repeat(6)
    for (const prefix of ['Bearer ', 'Authorization: ', 'Authorization: Bearer ', 'x-api-key: ']) {
      expect(redactGatewayText(prefix + letters)).toBe(prefix + mask)
      for (const word of [letters.slice(1), letters.toUpperCase(), letters.toLowerCase()]) {
        expect(redactGatewayText(prefix + word)).toBe(prefix + word)
      }
    }
    expect(redactGatewayText('key: ' + letters)).toBe('key: ' + letters)
  })

  it('lowers the minimum only for passwords and secrets with a digit or symbol', () => {
    for (const name of ['dbPassword', 'db_passwd', 'db.pwd', 'client-secret']) {
      for (const value of ['fixture1', 'fixture!']) expect(redactGatewayText(name + ': ' + value)).toBe(name + ': ' + mask)
      for (const value of ['fixtureX', 'short!1']) expect(redactGatewayText(name + ': ' + value)).toBe(name + ': ' + value)
    }
    expect(redactGatewayText('key: fixture1')).toBe('key: fixture1')
  })

  it('masks the entire Cookie header through the end of its line', () => {
    expect(redactGatewayText('Cookie: a=x; b=y; sid=z\r\nRetry: later')).toBe('Cookie: ' + mask + '\r\nRetry: later')
  })

  it('preserves validation messages, header descriptions and unrelated long identifiers', () => {
    for (const plain of ["Unrecognized key: 'aspectRatio'", 'Unexpected token: } at position 118',
      'password: must be at least 8 characters', 'Authorization: Bearer token required',
      'WWW-Authenticate: Bearer realm="api"', 'request id: req_8f3a2b1c9d4e5f60', 'work/hero.2048x2048.png']) {
      expect(redactGatewayText(plain)).toBe(plain)
    }
  })

  it('ignores credential prefixes inside words even with a long suffix', () => {
    for (const start of ['job-sk-', 'a_tsk_', '2AIza', 'xghp_', 'éya29.']) {
      const word = start + 'a1'.repeat(20)
      expect(redactGatewayText(word)).toBe(word)
    }
  })

  it('keeps short suffixes in names and path segments', () => {
    for (const name of ['sk-' + 'a'.repeat(19), 'tsk_build_assets_v3', 'tcli_dev', 'AIzaPreview', 'ya29.demo']) {
      const path = 'cache/' + name + '/data'
      expect(redactGatewayText(path)).toBe(path)
    }
    for (const plain of ['model sk-lite-preview-2026 is not available', 'task tsk_migrate_assets_v2 failed',
      'assets/sk-01/hero.png', 'tsk_force.model.ts', '…/tcli_x/20261215/model.glb']) {
      expect(redactGatewayText(plain)).toBe(plain)
    }
  })

  it('requires a case-sensitive prefix and 20 suffix characters including a digit', () => {
    for (const prefix of ['sk-', 'sk_live_', 'sk_test_', 'tsk_', 'tcli_', 'gsk_', 'hf_', 'r8_', 'xoxb-', 'xoxp-', 'glpat-',
      'github_pat_', 'ghp_', 'ghs_', 'rk_live_', 'nvapi-', 'AIza', 'ya29.']) {
      expect(redactGatewayText(prefix + 'a'.repeat(19) + '1')).toBe(mask)
      for (const suffix of ['a'.repeat(18) + '1', 'letters-and-hyphens-only']) {
        expect(redactGatewayText(prefix + suffix)).toBe(prefix + suffix)
      }
      expect(redactGatewayText('bad (' + prefix + 'Ab-9_'.repeat(8) + ') retry')).toBe('bad ([redacted]) retry')
    }
    for (const prefix of ['SK_', 'sk_', 'HF_', 'Sk-', 'aiza']) {
      const name = prefix + 'Character_Body_Rev4_LOD0.fbx'
      expect(redactGatewayText(name)).toBe(name)
    }
    for (const prefix of ['AKIA', 'ASIA']) {
      expect(redactGatewayText(prefix + 'FAKE1234'.repeat(2))).toBe(mask)
      expect(redactGatewayText(prefix + 'A'.repeat(15))).toBe(prefix + 'A'.repeat(15))
    }
  })

  it('masks split JWT signatures and complete private key blocks without context', () => {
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
    'Bearer '.repeat(1142), 'key:'.repeat(2000), 'https://'.repeat(1000), 'Ab'.repeat(3999) + '=x',
    '--key '.repeat(1333), 'cookie:'.repeat(1142), 'secret: ' + 'a'.repeat(7992)]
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
