import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { api } from '../lib/api'
import { mergeRegistry } from './registry'
import { useRenderWorker } from './render-worker'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function start() {
  const next = vi.spyOn(api.render, 'next').mockResolvedValue({ task: null })
  const registry = mergeRegistry([])
  const hook = renderHook(() => useRenderWorker('lib', registry, {} as ShellApi))
  return { next, ...hook }
}

it.each(['pointermove', 'pointerdown', 'wheel', 'keydown'])('checks for %s again before claiming a task', async type => {
  const { next } = start()
  window.dispatchEvent(new Event(type))
  await vi.advanceTimersByTimeAsync(799)
  expect(next).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(500)
  expect(next).toHaveBeenCalledOnce()
})

it('allows a render after five seconds of continuous movement', async () => {
  const { next } = start()
  for (let i = 0; i < 25; i++) {
    window.dispatchEvent(new Event('pointermove'))
    await vi.advanceTimersByTimeAsync(200)
    if (i < 24) expect(next).not.toHaveBeenCalled()
  }
  expect(next).toHaveBeenCalledOnce()
})

it('rechecks movement inside the browser idle callback and cancels a pending callback on unmount', async () => {
  const idle = vi.fn((callback: IdleRequestCallback) => window.setTimeout(callback, 100))
  const cancel = vi.fn((id: number) => window.clearTimeout(id))
  vi.stubGlobal('requestIdleCallback', idle)
  vi.stubGlobal('cancelIdleCallback', cancel)
  const { next, unmount } = start()
  window.dispatchEvent(new Event('pointermove'))
  await vi.advanceTimersByTimeAsync(800)
  expect(next).not.toHaveBeenCalled()
  expect(idle).toHaveBeenCalledTimes(2)
  unmount()
  expect(cancel).toHaveBeenCalledWith(idle.mock.results[1]!.value)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not count time in a hidden tab against the input delay', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const { next } = start()
  await vi.advanceTimersByTimeAsync(6000)
  hidden.mockReturnValue(false)
  window.dispatchEvent(new Event('pointermove'))
  await vi.advanceTimersByTimeAsync(799)
  expect(next).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(500)
  expect(next).toHaveBeenCalledOnce()
})

it('keeps hidden pages idle even at the deadline and stops polling on unmount', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const { next, unmount } = start()
  await vi.advanceTimersByTimeAsync(6000)
  expect(next).not.toHaveBeenCalled()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})
