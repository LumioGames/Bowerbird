import * as React from 'react'
import type { BatchRequest, Filter, FolderNode } from '@bowerbird/schema'
import { Checkbox } from '@bowerbird/plugin-sdk/web'
import { api } from '../lib/api'
import { t } from '../lib/i18n'
import { fmtInt } from '../lib/format'
import { toast, toastError } from '../overlays/toast'
import { FormDialog, openDialog } from '../overlays/dialogs'
import { rt } from '../shell/runtime'

/**
 * 「套用到已有文件…」(web-shell.md 文件夹形态, ADR-081). A folder's defaults only reach a file the first time the
 * library sees it; this brings the files already there in line, on request, after saying how many each change touches.
 * Every file follows the default in force in its own folder (inherited item by item, library-format.md「文件夹设置」):
 * a sub folder that sets an item itself is brought in line with its own value, not the parent's. An item no folder
 * sets is not applied (the library's default stage is not a folder default).
 *   - 物料阶段: files whose stage differs get the stage in force;
 *   - 标签: files missing a default tag get it added — tags already there stay;
 *   - 免审: in a review-free folder, files still waiting for review become exempt; verdicts (已通过 / 已打回) stay.
 *     Where a folder says files are reviewed, exempt files can be put back to 待审 — offered, not ticked.
 * Auxiliary files are included, as they are when first seen. Each change is one batch request by query
 * (`BatchRequest.query`). The rules are aligned with the same action on the command line / MCP side, which is
 * delivered on another branch: check them against each other when the two are merged.
 */
type Item = 'stage' | 'review' | 'tags'

export interface ApplyStep {
  kind: 'stage' | 'tag' | 'exempt' | 'pending'
  /** The folder whose default this is ('' = library root). */
  folder: string
  /** The stage, or the tag. */
  value: string
  /** The files this step would change. */
  filter: Filter
  patch: BatchRequest['patch']
  /** Offered but not ticked: it sends files to the review queue. */
  optional?: boolean
}

/**
 * For one item: the folder itself and every folder below that sets the item itself, each with the value in force
 * there and the sub folders its files do not include (they set their own). The folder itself carries what it
 * inherits; `undefined` when no folder sets the item.
 */
export function governing(node: FolderNode, key: Item): Array<{ folder: string; value: string | string[] | undefined; skip: string[] }> {
  const out: Array<{ folder: string; value: string | string[] | undefined; skip: string[] }> = []
  const visit = (top: FolderNode) => {
    const entry = { folder: top.path, value: top.effectiveDefaults.from[key] !== undefined ? top.effectiveDefaults[key] : undefined, skip: [] as string[] }
    out.push(entry)
    const scan = (n: FolderNode) => {
      for (const c of n.children) {
        if (c.effectiveDefaults.from[key] === c.path) { entry.skip.push(c.path); visit(c) }
        else scan(c)
      }
    }
    scan(top)
  }
  visit(node)
  return out
}

/** The changes that bring the files in and below the folder in line with the defaults in force, each with its query. */
export function applySteps(node: FolderNode): ApplyStep[] {
  const scope = (folder: string, skip: string[]): Filter => ({ ...(folder ? { folder } : {}), includeAuxiliary: true, ...(skip.length ? { not: { folder: skip } } : {}) })
  const steps: ApplyStep[] = []
  for (const g of governing(node, 'stage')) {
    if (typeof g.value !== 'string') continue
    const f = scope(g.folder, g.skip)
    steps.push({ kind: 'stage', folder: g.folder, value: g.value, filter: { ...f, not: { ...(f.not ?? {}), stage: [g.value as never] } }, patch: { stage: g.value as never } })
  }
  for (const g of governing(node, 'tags')) {
    for (const tag of Array.isArray(g.value) ? g.value : []) {
      steps.push({ kind: 'tag', folder: g.folder, value: tag, filter: { ...scope(g.folder, g.skip), tags: { none: [tag] }, humanTagsOnly: true }, patch: { tags: { add: [tag] } } })
    }
  }
  for (const g of governing(node, 'review')) {
    if (g.value === 'exempt') steps.push({ kind: 'exempt', folder: g.folder, value: 'exempt', filter: { ...scope(g.folder, g.skip), review: ['pending'] }, patch: { review: { status: 'exempt' } } })
    else if (g.value === 'pending') steps.push({ kind: 'pending', folder: g.folder, value: 'pending', filter: { ...scope(g.folder, g.skip), review: ['exempt'] }, patch: { review: { status: 'pending' } }, optional: true })
  }
  return steps
}

/** The batch endpoint takes at most this many assets from a query at a time. */
const BATCH_CAP = 10_000

/** Run one step until its query is empty (each pass changes what it finds, so the next pass finds the rest). */
export async function runStep(lib: string, step: ApplyStep, count: number, batch: typeof api.assets.batch = api.assets.batch): Promise<{ updated: string[]; failed: number }> {
  const updated: string[] = []
  let failed = 0
  for (let pass = 0; pass <= Math.ceil(count / BATCH_CAP); pass++) {
    const r = await batch(lib, { query: { filter: step.filter }, patch: step.patch })
    updated.push(...r.updated)
    failed += r.failed.length
    if (r.updated.length + r.failed.length < BATCH_CAP || !r.updated.length) break
  }
  return { updated, failed }
}

export async function applyFolderDefaults(node: FolderNode, displayName: string): Promise<void> {
  const { lib, qc } = rt()
  try {
    const steps = applySteps(node)
    if (!steps.length) { toast({ title: t('defaults.unset') }); return }
    const counts = await Promise.all(steps.map(s => api.search(lib, { filter: s.filter, limit: 1 }).then(r => r.total)))
    const todo = steps.map((step, i) => ({ step, count: counts[i]! })).filter(x => x.count > 0)
    if (!todo.length) { toast({ title: t('defaults.none') }); return }
    const chosen = await openDialog<ApplyStep[]>(close => <ApplyDialog name={displayName} root={node.path} todo={todo} onDone={v => close(v)} />)
    if (!chosen?.length) return
    const changed = new Set<string>()
    let failed = 0
    for (const { step, count } of todo.filter(x => chosen.includes(x.step))) {
      const r = await runStep(lib, step, count)
      for (const id of r.updated) changed.add(id)
      failed += r.failed
    }
    for (const k of ['browse', 'browse-facets', 'search', 'info', 'views', 'tags', 'vocabulary']) void qc.invalidateQueries({ queryKey: ['lib', lib, k] })
    toast(failed
      ? { title: t('defaults.appliedSome', { n: fmtInt(changed.size), m: fmtInt(failed) }), kind: 'warning' }
      : { title: t('defaults.applied', { n: fmtInt(changed.size) }) })
  } catch (e) { toastError(e) }
}

/** A step in words; a sub folder's own default names the sub folder (relative to `root`, the folder asked about). */
export function stepLabel(step: ApplyStep, root = step.folder): string {
  const what = step.kind === 'stage' ? t('defaults.step.stage', { stage: t('stage.short.' + step.value) })
    : step.kind === 'tag' ? t('defaults.step.tag', { tag: step.value })
      : step.kind === 'exempt' ? t('defaults.step.exempt') : t('defaults.step.pending')
  if (step.folder === root) return what
  const folder = root && step.folder.startsWith(root + '/') ? step.folder.slice(root.length + 1) : step.folder
  return t('defaults.step.in', { folder, what })
}

function ApplyDialog({ name, root, todo, onDone }: { name: string; root: string; todo: Array<{ step: ApplyStep; count: number }>; onDone: (v?: ApplyStep[]) => void }) {
  const [on, setOn] = React.useState<ReadonlySet<ApplyStep>>(() => new Set(todo.filter(x => !x.step.optional).map(x => x.step)))
  const toggle = (s: ApplyStep, v: boolean) => setOn(cur => { const next = new Set(cur); if (v) next.add(s); else next.delete(s); return next })
  return (
    <FormDialog
      title={t('defaults.title', { name })}
      description={t('defaults.text')}
      onClose={() => onDone()}
      primary={{ label: t('defaults.apply'), disabled: on.size === 0, onClick: () => onDone(todo.map(x => x.step).filter(s => on.has(s))) }}
    >
      <div className="grid max-h-[280px] gap-1.5 overflow-auto" data-defaults-steps>
        {todo.map(({ step, count }) => (
          <label key={`${step.kind}:${step.folder}:${step.value}`} className="flex cursor-default items-center gap-2 text-[13px] text-ink-1">
            <Checkbox checked={on.has(step)} onCheckedChange={v => toggle(step, v === true)} />
            <span className="min-w-0 flex-1 truncate">{stepLabel(step, root)}</span>
            <span className="shrink-0 tabular-nums text-ink-2">{t('defaults.count', { n: fmtInt(count) })}</span>
          </label>
        ))}
      </div>
    </FormDialog>
  )
}
