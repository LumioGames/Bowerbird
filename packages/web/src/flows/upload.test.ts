import { createElement } from 'react'
import { File as NodeFile } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { QueryClient } from '@tanstack/react-query'
import { toAssetSummary } from '@bowerbird/schema'
import { api } from '../lib/api'
import { detail, gid } from '../pages/shared/test/fake'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { getLocalePref, setLocale, setLocalePref, t } from '../lib/i18n'
import { setRuntime } from '../shell/runtime'
import { toast } from '../overlays/toast'
import { cancelAllUploads, clearFinishedUploads, ConflictDialog, enqueueAll, retryUpload, sameContent, useUploads } from './upload'

vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))

it.each([
  ['references', 0, null],
  ['references', 1, '已上传 1 个，跳过 1 个同名的'],
  ['props/chest', 0, '已上传 1 个文件到 props/chest'],
  ['props/chest', 1, '已上传 1 个文件到 props/chest，跳过 1 个同名的']
] as const)('reports completion for target %s with %i skipped only when needed', (folder, skipped, title) => {
  const { result, unmount } = renderHook(useUploads)
  setRuntime({ lib: 'L', info: undefined, qc: new QueryClient(), go: vi.fn(), navigate: vi.fn(), currentFolder: () => 'references' })
  try {
    act(() => enqueueAll('L', [{ name: 'a.png', file: new File(['a'], 'a.png'), dest: folder }], {}, { folder, skipped }))
    result.current[0]!.onFinish!(true)
    if (title === null) expect(toast).not.toHaveBeenCalled()
    else expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title }))
  } finally {
    unmount()
    cancelAllUploads()
    clearFinishedUploads()
    setRuntime(null)
    vi.mocked(toast).mockClear()
  }
})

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

it('compares bytes, not the displayed size, for library and in-batch conflicts', async () => {
  const file = (data: string) => new NodeFile([data], 'a.txt') as unknown as File
  const stored = detail({ id: gid(1), name: 'a.txt', size: 3, hash: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })
  const existing = toAssetSummary(stored)
  const get = vi.spyOn(api.assets, 'get').mockResolvedValue({ ...stored, discarded: null })
  vi.stubGlobal('crypto', webcrypto)
  try {
    expect(await sameContent('L', file('ab'), existing)).toBe(false)
    expect(get).not.toHaveBeenCalled()
    expect(await sameContent('L', file('abc'), existing)).toBe(true)
    expect(await sameContent('L', file('abd'), existing)).toBe(false)
    expect(await sameContent('L', file('abc'), null, file('abc'))).toBe(true)
    expect(await sameContent('L', file('abd'), null, file('abc'))).toBe(false)
  } finally {
    get.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('allows a choice while comparing and cancels the pending read immediately', () => {
  const cancel = vi.fn()
  const file = { name: 'a.txt', dest: '', file: new File(['a'], 'a.txt') }
  const other = new File(['b'], 'a.txt')
  other.stream = () => new ReadableStream({ cancel })
  const onDone = vi.fn()
  const view = render(createElement(ConflictDialog, {
    lib: 'L', existing: null, onDone,
    q: { file, existing: { kind: 'batch', file: { ...file, file: other } }, more: false }
  }))
  try {
    expect(view.getByRole('status').textContent).toBe(t('up.comparing'))
    const choices = ['up.skip', 'up.both', 'up.replace'].map(key => view.getByRole('button', { name: t(key) }))
    expect(cancel).not.toHaveBeenCalled()
    fireEvent.click(choices[1]!)
    expect(onDone).toHaveBeenCalledWith({ choice: 'keep-both', rest: false })
    expect(cancel).toHaveBeenCalledOnce()
  } finally { view.unmount() }
})
