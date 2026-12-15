import {
  formatMessage, type CleanDiscardedResponse, type Guid,
  type Locale, type Relation
} from '@bowerbird/schema'
import type { AssetRow, IndexStore, RelationRow } from '../index/store.js'
import { msg } from './messages.en.js'

interface Rewrite {
  row: AssetRow
  removed: Relation[]
  added: Relation[]
  kept: Relation[]
}

const blocks = (r: RelationRow) => r.type !== 'source' && r.type !== 'reference'

/** Work from the locked index. No writes, even to the index, while preparing a preview. */
export function planDiscarded(store: IndexStore, candidates: AssetRow[], force: boolean, locale?: Locale) {
  const moving = new Map(candidates.map(row => [row.id, row]))
  const incoming = new Map(candidates.map(row => [row.id, store.incoming(row.id)]))
  // A skipped asset is a survivor. Everything it uses must survive too, transitively.
  if (!force) {
    const queue = candidates.filter(row => incoming.get(row.id)!.some(r => blocks(r) && !moving.has(r.from_id)))
    for (const row of queue) {
      if (!moving.delete(row.id)) continue
      for (const r of store.outgoing(row.id)) {
        const target = moving.get(r.to_id)
        if (target && blocks(r)) queue.push(target)
      }
    }
  }

  const reasons: CleanDiscardedResponse['reasons'] = []
  const writers = new Set<Guid>()
  const pathOf = (row: AssetRow) => store.originalPath(row.id) ?? row.path
  for (const row of candidates) {
    const outside = incoming.get(row.id)!.filter(r => !moving.has(r.from_id))
    if (moving.has(row.id)) {
      for (const r of outside) if (!blocks(r)) writers.add(r.from_id)
    } else {
      const usedBy = outside.filter(blocks).map(r => ({
        id: r.from_id, path: pathOf(store.row(r.from_id)!), type: r.type, ...(r.slot ? { slot: r.slot } : {})
      }))
      reasons.push({ id: row.id, path: pathOf(row), reason: 'in_use', usedBy })
    }
  }

  // Stop at the first surviving source on each branch. A shared ancestor is added at most once.
  const sources = new Map<Guid, AssetRow[]>()
  function upstream(id: Guid): AssetRow[] {
    const cached = sources.get(id)
    if (cached) return cached
    const found: AssetRow[] = []
    const seen = new Set([id])
    for (const current of seen) {
      if (!moving.has(current)) {
        const row = store.row(current)
        if (row && !row.missing) found.push(row)
        continue
      }
      for (const r of store.outgoing(current)) if (r.type === 'source') seen.add(r.to_id)
    }
    sources.set(id, found)
    return found
  }

  const rewrites: Rewrite[] = []
  let rewired = 0
  for (const id of writers) {
    const row = store.row(id)!
    const removed: Relation[] = []
    const kept: Relation[] = []
    for (const r of store.meta(row).relations ?? []) {
      if (moving.has(r.to) && (r.type === 'source' || r.type === 'reference')) removed.push(r)
      else kept.push(r)
    }
    const existing = new Set(kept.filter(r => r.type === 'source').map(r => r.to))
    const added: Relation[] = []
    for (const r of removed) {
      if (r.type !== 'source') continue
      for (const u of upstream(r.to)) {
        if (existing.has(u.id)) continue
        existing.add(u.id)
        added.push({
          type: 'source', to: u.id, toHash: u.hash, ...(r.role !== undefined ? { role: r.role } : {}),
          note: formatMessage(msg`经由已清理的 ${moving.get(r.to)!.name}`, locale)
        })
      }
    }
    rewired += added.length
    rewrites.push({ row, removed, added, kept })
  }
  return { moving, rewrites, rewired, reasons }
}
