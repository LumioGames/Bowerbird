import { describe, expect, it } from 'vitest'
import { maskSecretsWithSchema, restoreSecretsWithSchema, SECRET_PLACEHOLDER } from '../secrets.js'

const PROFILE_SCHEMA = {
  type: 'object',
  properties: {
    apiKey: { type: 'string', writeOnly: true },
    profiles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          baseUrl: { type: 'string' },
          apiKey: { type: 'string', writeOnly: true }
        }
      }
    }
  }
}

describe('schema-aware nested writeOnly secrets', () => {
  it('masks top-level and nested array writeOnly fields without leaking secrets', () => {
    const masked = maskSecretsWithSchema({
      apiKey: String('sk-top'),
      profiles: [
        { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: String('sk-oai-123') },
        { id: 'empty', name: 'Empty', baseUrl: 'https://x.local/v1', apiKey: '' }
      ]
    }, PROFILE_SCHEMA)
    expect(masked.apiKey).toEqual(SECRET_PLACEHOLDER)
    const profiles = masked.profiles as Array<Record<string, unknown>>
    expect(profiles[0]!.apiKey).toEqual(SECRET_PLACEHOLDER)
    expect(profiles[0]!.baseUrl).toBe('https://api.openai.com/v1')
    expect('apiKey' in profiles[1]!).toBe(false)
  })

  it('drops malformed profile data and never carries a saved credential to a different endpoint or profile', () => {
    const stored = { profiles: [{ id: 'one', baseUrl: 'https://old.example', apiKey: String('private-value') }] }
    const masked = maskSecretsWithSchema({ profiles: stored.profiles[0] }, PROFILE_SCHEMA)
    expect(masked.profiles).toBeUndefined()
    for (const profile of [{ id: 'one', baseUrl: 'https://new.example' }, { baseUrl: 'https://old.example' }]) {
      const restored = restoreSecretsWithSchema({ profiles: [{ ...profile, apiKey: SECRET_PLACEHOLDER }] }, stored, PROFILE_SCHEMA)
      expect(JSON.stringify(restored)).not.toContain('private-value')
    }
  })

  it('clears a stored credential in a partial machine-settings update when its service changes', () => {
    const schema = { type: 'object', properties: { apiBase: { type: 'string' }, apiKey: {
      type: 'string', scope: 'machine', writeOnly: true, 'x-credential-bindings': ['apiBase']
    } } }
    const stored = { apiBase: 'https://first.example', apiKey: String('old-key') }
    expect(restoreSecretsWithSchema({ apiBase: 'https://second.example' }, stored, schema)).toEqual({ apiBase: 'https://second.example', apiKey: null })
    expect(restoreSecretsWithSchema({ apiKey: SECRET_PLACEHOLDER }, stored, schema).apiKey).toBe('old-key')
    expect(restoreSecretsWithSchema({ apiBase: 'https://second.example', apiKey: String('new-key') }, stored, schema).apiKey).toBe('new-key')
  })

  it('restores stored nested keys by profile id when placeholder is sent back and updates changed keys', () => {
    const stored = {
      apiKey: String('sk-top'),
      profiles: [
        { id: 'p1', name: 'OpenAI', apiKey: String('sk-keep-me') },
        { id: 'p2', name: 'Gateway', apiKey: String('sk-old-gw') }
      ]
    }
    const incoming = {
      apiKey: { set: true },
      profiles: [
        { id: 'p2', name: 'Gateway Renamed', apiKey: { set: true } },
        { id: 'p1', name: 'OpenAI', apiKey: String('sk-new-oai') },
        { id: 'p3', name: 'New', apiKey: String('sk-brand-new') }
      ]
    }
    const restored = restoreSecretsWithSchema(incoming, stored, PROFILE_SCHEMA)
    expect(restored.apiKey).toBe('sk-top')
    const profiles = restored.profiles as Array<Record<string, unknown>>
    expect(profiles.find(p => p.id === 'p2')!.apiKey).toBe('sk-old-gw')
    expect(profiles.find(p => p.id === 'p1')!.apiKey).toBe('sk-new-oai')
    expect(profiles.find(p => p.id === 'p3')!.apiKey).toBe('sk-brand-new')
  })
})
