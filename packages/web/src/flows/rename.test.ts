import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

vi.mock('../lib/api', async original => ({ ...await original<typeof import('../lib/api')>(), api: (await import('../pages/shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

import { fakeApi, detail, gid, lineage, relation, resetFakeApi, summary } from '../pages/shared/test/fake'
import { setRuntime } from '../shell/runtime'
import { toast } from '../overlays/toast'
import { renameAsset } from './actions'
import { toSummary } from './cache'

const tex = detail({ id: gid(1), name: 'chest_basecolor.png' })
const model = detail({ id: gid(2), name: 'chest.glb', format: 'model', relations: { outgoing: [relation({ type: 'uses', from: gid(2), to: gid(1), slot: 'chest_basecolor.png', target: summary({ id: gid(1), name: 'chest_basecolor.png' }) })], incoming: [] } })
const other = detail({ id: gid(3), name: 'barrel.glb', format: 'model' })
let qc: QueryClient

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  setRuntime({ lib: 'lib1', qc, go: vi.fn(), info: undefined, navigate: vi.fn(), currentFolder: () => null })
  qc.setQueryData(['lib', 'lib1', 'browse', {}], { pages: [{ items: [tex, model, other].map(a => toSummary(a)), total: 3, cursor: null }], pageParams: [null] })
  for (const a of [tex, model, other]) qc.setQueryData(['lib', 'lib1', 'asset', a.id], a)
  qc.setQueryData(['lib', 'lib1', 'asset', other.id, 'lineage', { direction: 'up' }], lineage(other.id, [other], []))
  qc.setQueryData(['lib', 'lib1', 'asset', model.id, 'lineage', { direction: 'up' }], lineage(model.id, [model], []))
  qc.setQueryData(['lib', 'lib1', 'asset', gid(4), 'lineage', { direction: 'down' }], lineage(gid(4), [tex], [{ type: 'source', from: gid(4), to: tex.id, stale: false, broken: false }]))
})
afterEach(() => { resetFakeApi(); setRuntime(null); vi.mocked(toast).mockReset() })

const stale = (key: unknown[]) => qc.getQueryState(key)!.isInvalidated

it('renaming an asset refreshes the details and graphs of the other assets that show it', async () => {
  const renamed = { ...tex, name: 'chest_albedo.png', path: 'props/chest/chest_albedo.png' }
  fakeApi.assets.move.mockResolvedValue(renamed)
  await expect(renameAsset(tex.id, 'chest_albedo.png')).resolves.toBe(true)

  expect(qc.getQueryData(['lib', 'lib1', 'asset', tex.id])).toEqual(renamed)
  // the model uses the texture (its relation list shows the name), the graph of gid(4) has it as a node
  expect(stale(['lib', 'lib1', 'asset', model.id])).toBe(true)
  expect(stale(['lib', 'lib1', 'asset', gid(4), 'lineage', { direction: 'down' }])).toBe(true)
  // nothing to read again where the texture does not appear
  expect(stale(['lib', 'lib1', 'asset', other.id])).toBe(false)
  expect(stale(['lib', 'lib1', 'asset', other.id, 'lineage', { direction: 'up' }])).toBe(false)
  expect(stale(['lib', 'lib1', 'asset', model.id, 'lineage', { direction: 'up' }])).toBe(false)

  // the undo renames it back: the others are read again once more
  for (const k of [['lib', 'lib1', 'asset', model.id]]) qc.setQueryData(k, model)
  fakeApi.assets.move.mockResolvedValue(tex)
  await vi.mocked(toast).mock.calls[0]![0].undo!()
  expect(stale(['lib', 'lib1', 'asset', model.id])).toBe(true)
})
