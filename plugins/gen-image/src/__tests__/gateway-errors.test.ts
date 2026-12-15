import { describe, expect, it, vi } from 'vitest'
import { callOpenAiImages, previewOpenAiImagesRequest } from '@bowerbird/pipeline-kit'
import { decodeMessage, encodeMessage, localizeMessage, messageOf } from '@bowerbird/schema'
import { callNanoBanana } from '../nano-banana.js'

const baseUrl = 'https://gateway.invalid/v1'
const clients = {
  openai: (apiKey: string, fetch: typeof globalThis.fetch) =>
    callOpenAiImages({ baseUrl, apiKey, model: 'm', prompt: 'x', maxRetries: 0, fetch }),
  gemini: (apiKey: string, fetch: typeof globalThis.fetch) =>
    callNanoBanana({ url: baseUrl + '/interactions', apiKey, body: {}, maxRetries: 0, fetch })
}

describe.each(Object.entries(clients))('%s gateway failures', (_provider, call) => {
  it('reports a missing key for a non-string setting before sending anything', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 400 }))
    await expect(call({} as string, fetch)).rejects.toThrow(/API Key/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([':', '$', '@', ',', ';', '/', '+', '=', '!', '"', '\\'])('masks a configured key containing %s before pattern rules split it', async symbol => {
    const key = 'fakeid' + symbol + 'ZZfakesecretZZ0123'
    const escaped = JSON.stringify(key).slice(1, -1).replaceAll('/', '\\/')
    const message = `denied Bearer ${key} raw ${key} encoded ${encodeURIComponent(key)} escaped ${escaped}`
    const error = await call(key, async () => Response.json({ error: { message } }, { status: 401 })).catch(e => e)
    const stored = encodeMessage(messageOf(error))
    expect(stored).not.toMatch(/fakeid|ZZfakesecret|0123/)
    for (const locale of ['zh-CN', 'en']) {
      expect(localizeMessage(decodeMessage(stored), locale)).toContain('denied Bearer [redacted] raw [redacted] encoded [redacted] escaped [redacted]')
    }
  })

  it('cleans synchronous request errors and rejected fetches before saving the failure', async () => {
    const key = 'fakeid:ZZfakesecretZZ0123'
    const failure = new TypeError(`fetch failed Bearer ${key} ` + 'a'.repeat(499) + 'raw-marker')
    for (const fetch of [() => { throw failure }, async () => { throw failure }]) {
      const err = await call(key, fetch).catch(e => e)
      const stored = encodeMessage(messageOf(err))
      expect(stored).toContain('fetch failed Bearer [redacted]')
      expect(stored).not.toMatch(/fakeid|ZZfakesecret|raw-marker/)
    }
  })

  it.each([200, 502])('never stores a page, a parser excerpt, or unrelated JSON on HTTP %d', async status => {
    for (const body of ['<html>raw-marker' + 'x'.repeat(39069), 'raw-marker', '{"message":"raw-marker"}',
      '{"error":{"message":["raw-marker"]}}', '{"error":"raw-marker"}', '{"status":"raw-marker"}', 'null']) {
      const error = await call('fake-key', async () => new Response(body, { status })).catch(e => e)
      const stored = encodeMessage(messageOf(error))
      expect(stored).not.toContain('raw-marker')
      const saved = decodeMessage(stored)
      expect(localizeMessage(saved, 'en')).toContain(`HTTP ${status}`)
      expect(localizeMessage(saved, 'en')).toMatch(/unexpected.*format/i)
      expect(localizeMessage(saved, 'zh-CN')).toContain('格式')
    }
  })

  it('bounds each field after masking, and the entire reason in both languages', async () => {
    const key = 'fakeid:ZZfakesecretZZ0123'
    const long = (char: string) => char.repeat(490) + key + 'must-not-appear'.repeat(600)
    const error = await call(key, async () => Response.json({
      error: { message: long('m'), code: long('c'), type: long('t'), status: long('s'), moderation_details: { reason: long('r') } }
    }, { status: 400, headers: { 'x-request-id': long('i') } })).catch(e => e)
    const saved = decodeMessage(encodeMessage(messageOf(error)))
    expect(typeof saved).toBe('object')
    expect(JSON.stringify(error)).not.toMatch(/must-not-appear|fakeid|ZZfakesecret/)
    for (const locale of ['zh-CN', 'en']) {
      const text = localizeMessage(saved, locale)
      expect(text.length).toBeLessThanOrEqual(2000)
      expect(text).toContain('m'.repeat(450))
      expect(text).not.toContain((_provider === 'openai' ? 's' : 'c').repeat(100))
    }
  })
})

it.each(['https://svc:假密码@gateway.invalid/v1', baseUrl + '?api-key=fake', baseUrl + '#fake', baseUrl + '?', baseUrl + '#'])(
  'rejects an unsafe OpenAI URL before preview and request (%s)', async url => {
  const fetch = vi.fn(async () => new Response(null, { status: 400 }))
  const request = { apiKey: 'fake-key', baseUrl: url, prompt: 'x', model: 'm', fetch }
  expect(() => previewOpenAiImagesRequest(request)).toThrow('网关地址无效')
  const error = await callOpenAiImages(request).catch(e => e)
  expect(fetch).not.toHaveBeenCalled()
  expect(error.message).toContain('账号密码')
  expect(error.errorI18n.translations.en).toMatch(/username.*password/)
  expect(encodeMessage(messageOf(error))).not.toMatch(/svc|假密码|gateway\.invalid/)
})

it('keeps user-supplied file names and prompt text outside gateway redaction', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 400 }))
  for (const name of ['hero_character.turnaround_sheet.final_version.png', 'refs/concept.blockout_v2.approved_final.jpg',
    '提示词 "a knight?token=gold, bearer of the flame".png']) {
    const err = await callOpenAiImages({ baseUrl, apiKey: 'fake-key', prompt: 'x', model: 'm', fetch,
      inputs: [{ name, path: '/nonexistent/' + name, mime: 'image/png' }] }).catch(e => e)
    const saved = decodeMessage(encodeMessage(messageOf(err)))
    for (const locale of ['zh-CN', 'en']) expect(localizeMessage(saved, locale)).toContain(name)
  }
  expect(fetch).not.toHaveBeenCalled()
})
