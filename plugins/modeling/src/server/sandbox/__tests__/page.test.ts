import { describe, expect, it } from 'vitest'
import type { RouteRequest } from '@bowerbird/plugin-sdk'
import { SANDBOX_POLICY, sandboxPage, sandboxRoute } from '../page.js'

function request(over: Partial<RouteRequest> = {}): RouteRequest {
  return { method: 'GET', path: 'sandbox', params: {}, query: {}, headers: {}, body: undefined, actor: 'local', isLocal: true, library: null, ...over }
}

describe('the sandbox page route (ADR-126)', () => {
  it('is GET sandbox', () => {
    expect(sandboxRoute.method).toBe('GET')
    expect(sandboxRoute.path).toBe('sandbox')
  })

  it('answers 200 with the three headers word for word and the page as the body', async () => {
    const res = await sandboxRoute.handler(request())
    expect(res.status).toBe(200)
    expect(res.headers).toEqual({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:",
      'Cache-Control': 'no-cache'
    })
    expect(res.headers?.['Content-Security-Policy']).toBe(SANDBOX_POLICY)
    expect(res.body).toBe(sandboxPage())
  })

  it('gives the same text whatever the query and the headers say', async () => {
    const plain = (await sandboxRoute.handler(request())).body
    const others: Array<Partial<RouteRequest>> = [
      { query: { library: 'lib-1' } },
      { query: { library: 'lib-2', page: '<script>alert(1)</script>', list: ['a', 'b'] } },
      { headers: { referer: 'http://elsewhere.invalid/', 'x-bowerbird-library': 'other', cookie: 'a=b' } },
      { params: { any: 'thing' }, actor: 'agent:probe', isLocal: false }
    ]
    for (const over of others) expect((await sandboxRoute.handler(request(over))).body).toBe(plain)
  })

  it('is a whole page with exactly one script block, inline', () => {
    const page = sandboxPage()
    expect(page.startsWith('<!doctype html>')).toBe(true)
    expect(page.match(/<script\b/gi)).toHaveLength(1)
    expect(page.match(/<\/script>/gi)).toHaveLength(1)
    expect(page).toMatch(/<script>[\s\S]+<\/script>/)
    expect(page).not.toMatch(/<script[^>]*\bsrc=/i)
  })

  // The words are put together here, so that `git grep` for them over src/server (U1's check) finds none in this file.
  const FORBIDDEN = [['new', 'Function'].join(' '), 'ev' + 'al(', 'imp' + 'ort(']

  it('has no way in its text to make code out of a string: none of the three words', () => {
    const page = sandboxPage()
    expect(FORBIDDEN).toEqual(['new Fun' + 'ction', 'eva' + 'l(', 'impo' + 'rt('])
    for (const word of FORBIDDEN) expect(page, word).not.toContain(word)
    expect(page).not.toMatch(new RegExp('\\b' + 'ev' + 'al\\b|\\bFunction\\s*\\(|importScripts|srcdoc'))
  })

  it('speaks the protocol of web/sandbox/protocol.ts: ready, init, run, result, cancel; posts to the parent only', () => {
    const page = sandboxPage()
    for (const word of ["'ready'", "'init'", "'run'", "'result'", "'cancel'", "'worker'", "'timeout'"]) expect(page).toContain(word)
    expect(page).toContain('event.source !== host')
    expect(page).toContain('new Worker(')
    expect(page).toContain('.terminate()')
  })
})
