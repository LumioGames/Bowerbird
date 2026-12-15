import { beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { setLocale } from '../lib/i18n'
import { setPluginTexts } from '../plugins/text'
import { runPluginAction, startCreator } from './creators'
import { emitLibraryEvent } from '../lib/events'

const mocks = vi.hoisted(() => ({
  pick: vi.fn(), form: vi.fn(), run: vi.fn(), toast: vi.fn(), navigate: vi.fn()
}))
vi.mock('../shell/picker', () => ({ pickAsset: mocks.pick }))
vi.mock('../overlays/dialogs', () => ({ openDialog: mocks.form, FormDialog: ({ children }: React.PropsWithChildren) => children }))
vi.mock('../overlays/toast', () => ({ toast: mocks.toast, toastError: vi.fn() }))
vi.mock('../shell/runtime', async original => ({
  ...await original<typeof import('../shell/runtime')>(),
  rt: () => ({ lib: 'lib', currentFolder: () => '', navigate: mocks.navigate, qc: { invalidateQueries: vi.fn() } })
}))
vi.mock('../lib/api', () => ({ api: { actions: { run: mocks.run }, jobs: { get: async () => ({ id: 'job', status: 'running' }) } } }))
const action = {
  id: 'test:place', pluginId: 'test', pluginName: 'Test', title: 'Place',
  target: { formats: ['scene'], title: 'Choose' }, params: { properties: { n: { type: 'number' } } }
}
beforeEach(() => { vi.clearAllMocks() })

it('picks once before the form and opens the target on completion', async () => {
  mocks.pick.mockResolvedValue({ id: 'dest' })
  mocks.form.mockResolvedValue({ n: 1 })
  mocks.run.mockResolvedValue({ id: 'job', status: 'running' })
  await runPluginAction(action, ['a', 'b'])
  expect(mocks.pick).toHaveBeenCalledExactlyOnceWith(action.target)
  expect(mocks.pick).toHaveBeenCalledBefore(mocks.form)
  expect(mocks.form).toHaveBeenCalledBefore(mocks.run)
  expect(mocks.run).toHaveBeenCalledWith('lib', action.id, { ids: ['a', 'b'], target: 'dest', params: { n: 1 } })
  expect(mocks.toast).not.toHaveBeenCalled()
  emitLibraryEvent('job.updated', { id: 'job', status: 'done', message: 'OK' })
  const toast = mocks.toast.mock.calls[0]![0]
  expect(toast.action.label()).toBe('打开')
  toast.action.onClick()
  expect(mocks.navigate).toHaveBeenCalledWith('/libraries/lib/asset/dest', expect.anything())
})

it.each([599, 600])('shows start only if still running at 600 ms (finished at %i)', async ms => {
  vi.useFakeTimers()
  try {
    mocks.pick.mockResolvedValue({ id: 'dest' })
    mocks.run.mockResolvedValue({ id: 'job', status: 'running' })
    await runPluginAction({ ...action, params: {} }, ['a'])
    vi.advanceTimersByTime(ms)
    expect(mocks.toast).toHaveBeenCalledTimes(ms === 600 ? 1 : 0)
    emitLibraryEvent('job.updated', { id: 'job', status: 'done', message: 'OK' })
    vi.advanceTimersByTime(1000)
    expect(mocks.toast).toHaveBeenCalledTimes(ms === 600 ? 2 : 1)
    expect(mocks.toast.mock.lastCall![0].action.label()).toBe('打开')
  } finally { vi.useRealTimers() }
})

it('stops on picker cancellation and falls back to the action title', async () => {
  mocks.pick.mockResolvedValue(null)
  await runPluginAction({ ...action, target: { formats: ['scene'] } }, ['a'])
  expect(mocks.pick).toHaveBeenCalledWith({ formats: ['scene'], title: 'Place' })
  expect(mocks.form).not.toHaveBeenCalled()
  expect(mocks.run).not.toHaveBeenCalled()
})

it('shows the reason instead of an open button on failure', async () => {
  mocks.pick.mockResolvedValue({ id: 'dest' })
  mocks.run.mockResolvedValue({ id: 'failed', status: 'failed', error: 'Changed' })
  await runPluginAction({ ...action, params: {} }, ['a'])
  expect(mocks.form).not.toHaveBeenCalled()
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ kind: 'error', title: expect.any(Function) })
  expect(mocks.toast.mock.calls[0]![0].title()).toBe('Changed')
})

it.each([['en', 'New scene'], ['zh-CN', '新场景']] as const)('prefills creator string defaults in %s', async (locale, name) => {
  const pluginId = 'bowerbird.scene'
  setPluginTexts([{
    id: pluginId, packageName: pluginId, version: '1.0.0', displayName: 'Scene', builtin: true, status: 'enabled',
    contributes: [], formats: [], hasWeb: true, settings: null, missingTools: [], consecutiveFailures: null,
    update: null, source: 'builtin', l10n: { en: { 新场景: 'New scene' } }
  }])
  setLocale(locale)
  try {
    mocks.form.mockImplementationOnce(open => {
      const dialog = render(open(vi.fn()))
      expect(dialog.getAllByRole('textbox').map(el => (el as HTMLInputElement).value)).toEqual([name, '新场景', 'untouched'])
      expect(dialog.getByRole('combobox')).toHaveProperty('value', '新场景')
      expect(dialog.getByDisplayValue('untouched')).toBeTruthy()
    })
    await startCreator({
      id: pluginId + ':scene', pluginId, pluginName: 'Scene', displayName: 'Scene', inputs: [],
      params: { properties: { name: { type: 'string', default: '新场景' }, fixed: { type: 'string', const: '新场景', default: '新场景' },
        mode: { type: 'string', enum: ['a', '新场景'], default: '新场景', 'x-widget': 'select' }, other: { type: 'string', default: 'untouched' } } }
    })
    expect(mocks.form).toHaveBeenCalledOnce()
  } finally {
    cleanup()
    setPluginTexts([])
    setLocale('zh-CN')
  }
})
