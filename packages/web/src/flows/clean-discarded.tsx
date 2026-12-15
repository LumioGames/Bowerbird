import * as React from 'react'
import type { CleanDiscardedResponse } from '@bowerbird/schema'
import { api, errorText } from '../lib/api'
import { discardCount } from '../lib/discard-count'
import { t } from '../lib/i18n'
import { FormDialog, openDialog } from '../overlays/dialogs'
import { toast, toastError } from '../overlays/toast'
import { libPath, rt } from '../shell/runtime'
import { assetsLeaving } from './cache'

export function cleanDiscarded(selected: string[]) {
  const { lib, go, qc } = rt()
  const scope = selected.length ? { ids: selected } : {}
  return openDialog(close => <CleanDialog lib={lib} ids={scope.ids} close={close} execute={async force => {
    try {
      const result = await api.discarded.clean(lib, { ...scope, force, dryRun: false })
      if (result.trashed) {
        const skipped = new Set(result.reasons.map(r => r.id))
        const candidates = selected.filter(id => !skipped.has(id))
        // A whole-view cleanup (or a concurrent restore) needs the actual trash batch.
        const moved = candidates.length === result.trashed ? candidates
          : (await api.trash.list(lib)).items.filter(item => item.batch === result.batch).map(item => item.assetId)
        assetsLeaving(qc, lib, moved)
      }
      toast({ title: totals(result), action: { label: t('discard.trash'), onClick: () => go(libPath(lib, '/trash')) } })
    } catch (e) { toastError(e) }
    finally { void qc.invalidateQueries({ queryKey: ['lib', lib] }) }
  }} />)
}

function totals(r: CleanDiscardedResponse) {
  return [discardCount('moved', r.trashed), discardCount('rewired', r.rewired), discardCount('skipped', r.skipped)].join(' · ')
}

function CleanDialog({ lib, ids, close, execute }: {
  lib: string; ids?: string[]; close(): void; execute(force: boolean): Promise<void>
}) {
  const [force, setForce] = React.useState(false)
  const [preview, setPreview] = React.useState<CleanDiscardedResponse>()
  const [error, setError] = React.useState('')
  const [attempt, retry] = React.useReducer(n => n + 1, 0)
  React.useEffect(() => {
    let current = true
    setError('')
    api.discarded.clean(lib, { ...(ids && { ids }), force, dryRun: true }).then(
      r => { if (current) setPreview(r) },
      e => { if (current) setError(errorText(e)) }
    )
    return () => { current = false }
  }, [lib, ids, force, attempt])

  return <FormDialog title={t(ids ? 'discard.selected' : 'discard.all')} onClose={close}
    primary={{ label: t('act.trash'), danger: true, disabled: !preview?.trashed, onClick: () => { close(); void execute(force) } }}>
    <div className="grid gap-3">
      <p aria-live="polite">{preview ? totals(preview) : error || t('common.loading')}</p>
      <p>{t('discard.restoreWarning', { days: rt().info?.settings?.trashDays ?? 7 })}</p>
      {error && <button type="button" onClick={retry}>{t('common.retry')}</button>}
      {preview?.reasons.map(r => (
        <div key={r.id} className="break-all">
          <strong>{r.path}</strong> · {t('discard.' + (['cycle', 'parked', 'in_use'].includes(r.reason) ? r.reason : 'other'))}
          <ul>{r.usedBy.map((user, i) => <li key={i}>
            <a className="text-accent-ink underline" href={libPath(lib, '/asset/' + user.id)} target="_blank" rel="noreferrer">{user.path}</a>
          </li>)}</ul>
        </div>
      ))}
      <label className="flex items-center gap-2"><input type="checkbox" checked={force} onChange={e => {
        setPreview(undefined)
        setForce(e.target.checked)
      }} />{t('discard.force')}</label>
      <p className="text-warning-ink">{t('discard.warning')}</p>
    </div>
  </FormDialog>
}
