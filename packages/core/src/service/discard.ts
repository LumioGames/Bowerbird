import {
  formatMessage, type CleanDiscardedResponse, type Guid,
  type Locale, type Relation
} from '@bowerbird/schema'
import { PARKED_PREFIX, type AssetRow, type IndexStore, type RelationRow } from '../index/store.js'
import { msg } from './messages.en.js'

interface Rewrite {
  row: AssetRow
  removed: Relation[]
  added: Relation[]
  kept: Relation[]
}

const blocks = (r: RelationRow) => r.type !== 'source' && r.type !== 'reference'

/** Work from the locked index. No writes, even to the index, while preparing a preview. */
export function planDiscarded(store: IndexStore, candidates: AssetRow[], force: boolean,
  cycles: (from: Guid, to: Guid) => boolean, locale?: Locale, leaving = new Set<Guid>()) {
  const skipped = new Map<Guid, CleanDiscardedResponse['reasons'][number]>()
  // Each new survivor can protect more assets or become a downstream writer.
  for (;;) {
    const plan = planPass(store, candidates.filter(r => !skipped.has(r.id)), force, cycles, leaving, locale)
    if (!plan.blocked.size) {
      plan.reasons.push(...skipped.values())
      return plan
    }
    for (const [id, reason] of plan.blocked) skipped.set(id, reason)
  }
}

function planPass(store: IndexStore, candidates: AssetRow[], force: boolean,
  cycles: (from: Guid, to: Guid) => boolean, leaving: Set<Guid>, locale?: Locale) {
  const blocked = new Map<Guid, CleanDiscardedResponse['reasons'][number]>()
  const moving = new Map(candidates.map(row => [row.id, row]))
  const incoming = new Map(candidates.map(row => [row.id, store.incoming(row.id).filter(r => !leaving.has(r.from_id))]))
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
        if (row) found.push(row)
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
    const relations = store.meta(row).relations ?? []
    const existing = new Set(relations.filter(r => r.type === 'source').map(r => r.to))
    const removed: Relation[] = []
    const kept: Relation[] = []
    const added: Relation[] = []
    for (const r of relations) {
      if (!moving.has(r.to) || (r.type !== 'source' && r.type !== 'reference')) {
        kept.push(r)
        continue
      }
      const targets = r.type === 'source' ? upstream(r.to) : []
      const reason = row.path.startsWith(PARKED_PREFIX) ? 'parked'
        : targets.some(u => !existing.has(u.id) && cycles(id, u.id)) ? 'cycle' : null
      if (reason) {
        // With force the original edge stays in place. Trashing its target will flag it as broken.
        if (force) kept.push(r)
        else blocked.set(r.to, { id: r.to, path: pathOf(moving.get(r.to)!), reason,
          usedBy: [{ id, path: pathOf(row), type: r.type, ...(r.slot ? { slot: r.slot } : {}) }] })
        continue
      }
      removed.push(r)
      for (const u of targets) {
        if (existing.has(u.id)) continue
        existing.add(u.id)
        added.push({
          type: 'source', to: u.id, toHash: u.hash, ...(r.role !== undefined ? { role: r.role } : {}),
          note: formatMessage(msg`经由已清理的 ${moving.get(r.to)!.name}`, locale)
        })
      }
    }
    if (!removed.length) continue
    rewired += added.length
    rewrites.push({ row, removed, added, kept })
  }
  return { moving, rewrites, rewired, reasons, blocked }
}
