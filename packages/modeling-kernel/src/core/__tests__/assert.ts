/**
 * The handful of `node:assert/strict` calls the tests moved from LGAsset use, written on vitest's `expect` so the
 * moved assertions read as they did there. Each one fails the test with vitest's own diff.
 */
import { expect } from 'vitest'

type ErrorCheck = RegExp | ((e: unknown) => boolean) | (abstract new (...args: never[]) => unknown) | Record<string, unknown>

function check(e: unknown, want: ErrorCheck, message?: string): void {
  if (want instanceof RegExp) {
    expect(String(e), message).toMatch(want)
    return
  }
  if (typeof want === 'function') {
    if (want.prototype !== undefined && Object.prototype.isPrototypeOf.call(Error.prototype, want.prototype as object)) {
      expect(e, message).toBeInstanceOf(want)
      return
    }
    expect((want as (e: unknown) => boolean)(e), message ?? `报错不对：${String(e)}`).toBe(true)
    return
  }
  for (const key of Object.keys(want)) {
    const v = want[key]
    const got = (e as Record<string, unknown>)[key]
    if (v instanceof RegExp) expect(String(got), message).toMatch(v)
    else expect(got, message).toStrictEqual(v)
  }
}

export const assert = {
  ok(value: unknown, message?: string): void {
    expect(value, message).toBeTruthy()
  },
  equal(actual: unknown, expected: unknown, message?: string): void {
    expect(actual, message).toBe(expected)
  },
  notEqual(actual: unknown, expected: unknown, message?: string): void {
    expect(actual, message).not.toBe(expected)
  },
  deepEqual(actual: unknown, expected: unknown, message?: string): void {
    expect(actual, message).toStrictEqual(expected)
  },
  notDeepEqual(actual: unknown, expected: unknown, message?: string): void {
    expect(actual, message).not.toStrictEqual(expected)
  },
  match(value: string, re: RegExp, message?: string): void {
    expect(value, message).toMatch(re)
  },
  doesNotMatch(value: string, re: RegExp, message?: string): void {
    expect(value, message).not.toMatch(re)
  },
  throws(fn: () => unknown, want?: ErrorCheck | string, message?: string): void {
    let thrown = false
    let caught: unknown
    try {
      fn()
    } catch (e) {
      thrown = true
      caught = e
    }
    const msg = typeof want === 'string' ? want : message
    expect(thrown, msg ?? '应当抛错').toBe(true)
    if (want !== undefined && typeof want !== 'string') check(caught, want, msg)
  },
  doesNotThrow(fn: () => unknown, message?: string): void {
    try {
      fn()
    } catch (e) {
      expect.fail(`${message ?? '不应当抛错'}：${String(e)}`)
    }
  },
  fail(message?: string): never {
    return expect.fail(message ?? '失败')
  },
}
