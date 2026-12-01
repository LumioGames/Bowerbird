import { SCANNER_ACTOR, type EventType } from '@bowerbird/schema'

/**
 * 「扫描发现 {名称} 不见了」(copy.md 完整性「外部删除被发现」): when a scan finds that a file was deleted outside
 * Bowerbird (a `missing-file` issue appears), say so on a toast with「查看」→ the integrity page. Findings that arrive
 * together (one scan) share one toast. Pure: the shell passes how to name an asset and how to show the toast.
 */
export interface ScanFindingsDeps {
  nameOf: (assetId: string) => Promise<string | null> | string | null
  show: (names: string[]) => void
  /** How long to wait for more findings of the same scan before showing. */
  delayMs?: number
}

export function createScanFindings(d: ScanFindingsDeps) {
  let pending: string[] = []
  const seen = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = async () => {
    timer = null
    const ids = pending
    pending = []
    const names = (await Promise.all(ids.map(id => Promise.resolve(d.nameOf(id)).catch(() => null)))).filter((n): n is string => !!n)
    if (names.length) d.show(names)
  }
  return {
    handle(type: EventType, data: unknown): void {
      const e = data as { id?: string; type?: string; assetId?: string | null } | null
      if (type === 'issue.resolved' && e?.id) { seen.delete(e.id); return }
      if (type !== 'issue.created' || e?.type !== 'missing-file' || !e.assetId) return
      const key = e.id ?? e.assetId
      if (seen.has(key)) return
      seen.add(key)
      pending.push(e.assetId)
      if (!timer) timer = setTimeout(() => void flush(), d.delayMs ?? 400)
    },
    dispose(): void { if (timer) clearTimeout(timer); timer = null; pending = [] }
  }
}

/* ── the end of a scan (ADR-040: long jobs and scan results report on a toast) ── */

let ownScanAt = 0
/** This browser asked for a scan (重新扫描, 只扫描这个文件夹): its end is reported even when nothing changed. */
export function noteOwnScan(now = Date.now()): void { ownScanAt = now }

/** What one scan found, counted from the events that arrived while it ran. */
export interface ScanSummary {
  /** Files that really appeared. */
  added: number
  /** Existing assets the index took in (`asset.created` with `existing`): a rebuilt index, a first scan on this machine, files that came with their `.bmeta`. */
  indexed: number
  /** Assets whose file content changed outside Bowerbird (rule R4), in the order found. */
  changed: string[]
  /** How many of `changed` got a new version record (they have a `.bmeta`; a file the library only sees has none to keep one in). */
  versioned: number
  issues: number
  /** This browser started the scan. */
  own: boolean
}

export interface ScanSummaryDeps {
  show: (r: ScanSummary) => void
  /** Registering a first-opened folder has its own progress panel and toast. */
  quiet?: () => boolean
  now?: () => number
}

/**
 * What a scan found (ADR-040, ADR-084), reported when it ends: files that appeared (「新增」), existing assets the index
 * took in (「收进索引」— a rebuilt index must not report the whole library as new), files whose content changed outside
 * Bowerbird (rule R4: the scanner rewrote their `.bmeta` with a new version — said, with the list one click away),
 * and new problems. A background scan that found nothing says nothing; one this browser asked for always answers.
 */
export function createScanSummary(d: ScanSummaryDeps) {
  const now = d.now ?? Date.now
  let running = false
  let startedAt = 0
  let added = 0
  let indexed = 0
  let issues = 0
  let versioned = 0
  let changed = new Set<string>()
  return {
    handle(type: EventType, data: unknown): void {
      if (type === 'scan.progress') {
        const e = data as { running?: boolean } | null
        if (e?.running && !running) { running = true; startedAt = now(); added = 0; indexed = 0; issues = 0; versioned = 0; changed = new Set() }
        else if (e && !e.running && running) {
          running = false
          const own = ownScanAt > 0 && ownScanAt >= startedAt - 5_000
          if (own) ownScanAt = 0
          if (d.quiet?.()) return
          if (added || indexed || changed.size || issues || own) d.show({ added, indexed, changed: [...changed], versioned, issues, own })
        }
        return
      }
      if (!running) return
      if (type === 'asset.created') { if ((data as { existing?: boolean } | null)?.existing) indexed++; else added++ }
      else if (type === 'issue.created') issues++
      else if (type === 'asset.updated') {
        const e = data as { id?: string; fields?: string[]; by?: string; version?: number } | null
        if (!e?.id || e.by !== SCANNER_ACTOR || !e.fields?.includes('content') || changed.has(e.id)) return
        changed.add(e.id)
        if ((e.version ?? 0) > 1) versioned++
      }
    }
  }
}

/** The two lines the end of a scan can say: the summary, and the content changes with their own「查看」. */
export function scanSummaryText(r: ScanSummary, tr: (key: string, p?: Record<string, string | number>) => string): { summary: string | null; changed: string | null } {
  const parts = [
    ...(r.added ? [tr('scan.added', { n: r.added })] : []),
    ...(r.indexed ? [tr('scan.indexed', { n: r.indexed })] : []),
    ...(r.issues ? [tr('scan.issues', { n: r.issues })] : [])
  ]
  const n = r.changed.length
  const changed = !n ? null
    : r.versioned === n ? tr('scan.changedVersioned', { n })
      : r.versioned === 0 ? tr('scan.changed', { n })
        : tr('scan.changedSome', { n, m: r.versioned })
  // nothing but content changes: that line is the whole report
  const summary = parts.length ? [tr('scan.done'), ...parts].join(' · ') : n ? null : r.own ? tr('scan.unchanged') : null
  return { summary, changed }
}
