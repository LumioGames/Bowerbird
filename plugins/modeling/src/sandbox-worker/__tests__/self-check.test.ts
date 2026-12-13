import { describe, expect, it } from 'vitest'
import { checkNetworkCut } from '../self-check.js'

/** A scope whose XMLHttpRequest and importScripts either throw (the policy holds) or go through; every call recorded. */
function scope(o: { xhrThrows: boolean; importThrows: boolean }) {
  const calls: unknown[][] = []
  class FakeXhr {
    open(...args: unknown[]) { calls.push(['open', ...args]) }
    send(...args: unknown[]) {
      calls.push(['send', ...args])
      if (o.xhrThrows) throw new Error('NetworkError: Failed to execute send')
    }
  }
  const importScripts = (...urls: unknown[]) => {
    calls.push(['importScripts', ...urls])
    if (o.importThrows) throw new Error('NetworkError: Failed to execute importScripts')
  }
  return { calls, scope: { XMLHttpRequest: FakeXhr, importScripts } }
}

describe('checkNetworkCut: the worker checks the network block before it touches a source (ADR-127)', () => {
  it('passes when both attempts throw, and makes them with exactly these addresses', () => {
    const s = scope({ xhrThrows: true, importThrows: true })
    expect(checkNetworkCut(s.scope)).toEqual({ ok: true })
    expect(s.calls).toEqual([
      ['open', 'GET', 'data:text/plain,bowerbird', false],
      ['send'],
      ['importScripts', 'data:text/javascript,']
    ])
  })

  it('a synchronous request that goes through fails the check', () => {
    expect(checkNetworkCut(scope({ xhrThrows: false, importThrows: true }).scope)).toEqual({ ok: false, reason: 'XMLHttpRequest 没被拦住' })
  })

  it('importScripts that goes through fails the check', () => {
    expect(checkNetworkCut(scope({ xhrThrows: true, importThrows: false }).scope)).toEqual({ ok: false, reason: 'importScripts 没被拦住' })
  })

  it('both going through names both; each attempt is tried on its own', () => {
    const s = scope({ xhrThrows: false, importThrows: false })
    expect(checkNetworkCut(s.scope)).toEqual({ ok: false, reason: 'XMLHttpRequest、importScripts 没被拦住' })
    expect(s.calls.map(c => c[0])).toEqual(['open', 'send', 'importScripts'])
  })

  it('a constructor that throws counts as blocked and does not stop the second attempt', () => {
    const calls: string[] = []
    class Refuses { constructor() { calls.push('new'); throw new Error('refused') } }
    const importScripts = () => { calls.push('importScripts'); throw new Error('blocked') }
    expect(checkNetworkCut({ XMLHttpRequest: Refuses, importScripts })).toEqual({ ok: true })
    expect(calls).toEqual(['new', 'importScripts'])
  })

  it('without XMLHttpRequest or importScripts the check cannot be made, so it does not pass', () => {
    const missing = { ok: false, reason: '这个环境没有 XMLHttpRequest 或 importScripts，检查不了' }
    const s = scope({ xhrThrows: true, importThrows: true })
    expect(checkNetworkCut({ importScripts: s.scope.importScripts })).toEqual(missing)
    expect(checkNetworkCut({ XMLHttpRequest: s.scope.XMLHttpRequest })).toEqual(missing)
    expect(checkNetworkCut({ XMLHttpRequest: 'not a function', importScripts: s.scope.importScripts })).toEqual(missing)
    expect(checkNetworkCut({})).toEqual(missing)
    expect(s.calls).toEqual([])
  })
})
