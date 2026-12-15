import type { AssetDetail, AssetSummary } from '@bowerbird/schema'
import { api, serverMessage } from '../lib/api'
import { discardCount } from '../lib/discard-count'
import { invalidateFor } from '../lib/events'
import { toast, toastError } from '../overlays/toast'
import { rt } from '../shell/runtime'
import { assetsLeaving } from './cache'

export function discardActions(assets: AssetSummary[]) {
  return [true, false].flatMap(mark => {
    const ids = assets.filter(a => Boolean(a.discarded) !== mark).map(a => a.id)
    return ids.length ? [{ id: mark ? 'discard' : 'undiscard', mark, ids }] : []
  })
}

// Read the incoming endpoints after the write, so other assets in this batch no longer count.
async function activeUsers(lib: string, ids: string[]) {
  if (ids.length === 1) {
    const d = await api.assets.get(lib, ids[0])
    return new Set(d.relations.incoming.flatMap(r =>
      r.type !== 'reference' && r.type !== 'source' && r.target && !r.target.discarded ? [r.target.id] : []
    )).size
  }
  // For a large selection, avoid fetching one detail per draft. Only active users count,
  // even though the cleanup preview also protects users that are themselves discarded.
  const preview = await api.discarded.clean(lib, { ids, dryRun: true })
  const users = new Set(preview.reasons.flatMap(r => r.reason === 'in_use' ? r.usedBy.map(u => u.id) : []))
  if (!users.size) return 0
  const { total } = await api.search(lib, { filter: { ids: [...users], discarded: 'exclude', includeAuxiliary: true }, limit: 1 })
  return total
}

export async function setDiscarded(ids: string[], mark: boolean) {
  const { lib, qc } = rt()
  const refresh = (changed: string[], discarded: boolean) => {
    assetsLeaving(qc, lib, changed, discarded)
    invalidateFor(qc, lib, 'asset.updated', { fields: ['discarded'] })
  }
  try {
    const { results } = await api.assets.apply(lib, { items: ids.map(id => ({ id, discarded: mark })) })
    const failed = results.find(r => r.error)
    if (failed?.error) toast({ kind: 'error', title: serverMessage(failed.error) })
    const changed = results.filter(r => r.changed && !r.error && r.id)
    if (!changed.length) return
    const done = changed.map(r => r.id!)
    refresh(done, mark)
    const users = mark ? await activeUsers(lib, done).catch(() => 0) : 0
    toast({
      title: discardCount(mark ? 'marked' : 'restored', done.length),
      description: users ? discardCount('used', users) : undefined,
      undo: async () => {
        const items = changed.map(r => {
          const before = r.changes.find(c => c.field === 'discarded')?.before as AssetDetail['discarded']
          return { id: r.id!, discarded: !mark && before?.note != null ? { note: before.note } : !mark }
        })
        const result = await api.assets.apply(lib, { items })
        refresh(result.results.flatMap(r => r.changed && r.id ? [r.id] : []), !mark)
        const error = result.results.find(r => r.error)?.error
        if (error) throw new Error(serverMessage(error))
      }
    })
  } catch (e) { toastError(e) }
}
