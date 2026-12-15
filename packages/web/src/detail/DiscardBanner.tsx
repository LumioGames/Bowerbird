import * as React from 'react'
import type { Discarded } from '@bowerbird/schema'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@bowerbird/plugin-sdk/web'
import { setDiscarded } from '../flows/discard'
import { api, serverMessage } from '../lib/api'
import { qk } from '../lib/keys'
import { t } from '../lib/i18n'
import { toastError } from '../overlays/toast'
import { dayTime, who } from '../pages/shared/text'

export function DiscardBanner({ lib, id, stamp }: { lib: string; id: string; stamp: Discarded }) {
  const qc = useQueryClient()
  const [draft, setDraft] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  async function save() {
    if (draft == null || busy) return
    setBusy(true)
    try {
      const { results } = await api.assets.apply(lib, { items: [{ id, discarded: { note: draft } }] })
      if (results[0]?.error) throw new Error(serverMessage(results[0].error))
      await qc.invalidateQueries({ queryKey: qk.asset(lib, id) })
      setDraft(null)
    } catch (e) { toastError(e) }
    finally { setBusy(false) }
  }
  return <div className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-2 text-ink-1">
    <strong>{t('discard.status')} · {who(stamp.by)} · {dayTime(stamp.at)}</strong>
    {draft == null ? <>
      <span className="flex-1 whitespace-pre-wrap break-words">{stamp.note}</span>
      <Button size="sm" onClick={() => setDraft(stamp.note ?? '')}>{t(stamp.note ? 'discard.edit' : 'discard.add')}</Button>
    </> : <>
      <textarea autoFocus className="w2-input flex-1" aria-label={t('discard.note')} value={draft} onChange={e => setDraft(e.target.value)} />
      <Button size="sm" disabled={busy} onClick={() => void save()}>{t('discard.save')}</Button>
      <Button size="sm" disabled={busy} onClick={() => setDraft(null)}>{t('w2.common.cancel')}</Button>
    </>}
    <Button size="sm" disabled={busy} onClick={() => void setDiscarded([id], false)}>{t('act.undiscard')}</Button>
  </div>
}
