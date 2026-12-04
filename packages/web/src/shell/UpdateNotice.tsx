import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { qk } from '../lib/keys'
import { t, useLocale } from '../lib/i18n'
import { Icon } from '../components/Icon'

/**
 * Quiet floating restart notice shown when the running Bowerbird server detects that its package version or
 * built files changed on disk since startup (ADR-102). Renders nothing during normal runs.
 */
export function UpdateNotice() {
  useLocale()
  const q = useQuery({
    queryKey: qk.health(),
    queryFn: () => api.health(),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: false
  })
  const [dismissed, setDismissed] = React.useState<string | null>(null)
  const data = q.data
  if (!data?.updateAvailable) return null
  const key = data.latestVersion ?? 'updated'
  if (dismissed === key) return null
  const text = data.latestVersion && data.latestVersion !== data.version
    ? t('update.version', { from: data.version, to: data.latestVersion })
    : t('update.rebuilt')
  return (
    <div
      role="status"
      data-update-banner=""
      className="fixed bottom-4 left-4 z-40 flex max-w-md items-center gap-2 rounded-md border border-warning-line bg-surface-elev px-3 py-2 text-[12px] text-ink-1 shadow-lg"
    >
      <Icon name="refresh-cw" size={16} className="shrink-0 text-warning-ink" />
      <span className="min-w-0 flex-1">{text}</span>
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={() => setDismissed(key)}
        className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-fill-rest hover:text-ink-1"
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}
