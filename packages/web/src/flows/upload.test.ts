import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { getLocalePref, setLocale, setLocalePref, t } from '../lib/i18n'
import { cancelAllUploads, clearFinishedUploads, enqueueAll, retryUpload, useUploads } from './upload'

it('sends the current language on XHR upload and retry and localizes failures', () => {
  const was = getLocalePref()
  const { result, unmount } = renderHook(useUploads)
  const xhr = {
    open: vi.fn(), setRequestHeader: vi.fn(), send: vi.fn(), upload: {},
    status: 404, responseText: JSON.stringify({ error: { code: 'not_found', message: 'Missing a.png' } }),
    getResponseHeader: (name: string) => name === 'Content-Language' ? 'en' : null,
    onload: () => {}, ontimeout: () => {}
  }
  vi.stubGlobal('XMLHttpRequest', class { constructor() { return xhr } })
  try {
    setLocale('en')
    act(() => enqueueAll('L', [{ name: 'a.png', file: new File(['a'], 'a.png'), dest: '' }], {}))
    const item = result.current[0]!
    act(() => item.send())
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('Accept-Language', 'en')
    act(() => xhr.onload())
    expect(result.current[0]!.error).toBe('Missing a.png')
    setLocale('ko')
    act(() => retryUpload(item.id))
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('Accept-Language', 'ko')
    act(() => xhr.ontimeout())
    expect(result.current[0]!.error).toBe(t('up.disconnected'))
  } finally {
    unmount()
    cancelAllUploads()
    clearFinishedUploads()
    vi.unstubAllGlobals()
    setLocalePref(was)
  }
})
