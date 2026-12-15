import { beforeEach, expect, it, vi } from 'vitest'
import { runPluginAction } from './creators'
import { emitLibraryEvent } from '../lib/events'

const mocks = vi.hoisted(() => ({
  pick: vi.fn(), form: vi.fn(), run: vi.fn(), toast: vi.fn(), navigate: vi.fn()
}))
vi.mock('../shell/picker', () => ({ pickAsset: mocks.pick }))
vi.mock('../overlays/dialogs', () => ({ openDialog: mocks.form }))
vi.mock('../overlays/toast', () => ({ toast: mocks.toast, toastError: vi.fn() }))
vi.mock('../shell/runtime', async original => ({
  ...await original<typeof import('../shell/runtime')>(),
  rt: () => ({ lib: 'lib', navigate: mocks.navigate, qc: { invalidateQueries: vi.fn() } })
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
  expect(toast.action.label).toBe('打开')
  toast.action.onClick()
  expect(mocks.navigate).toHaveBeenCalledWith('/libraries/lib/asset/dest', expect.anything())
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
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ kind: 'error', title: 'Changed' })
})
