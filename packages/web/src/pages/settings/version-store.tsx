import { Link } from 'react-router'
import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, serverMessage } from '../../lib/api'
import { t } from '../../lib/i18n'
import { storedMessage, storeName } from '../../lib/stored-message'
import { COMMIT_FAILED_ISSUE, versionStoreApi } from '../../lib/version-store'
import { toast } from '../../overlays/toast'
import { Btn, Skeleton, Tag } from '../shared/ui'
import { at, errText } from '../shared/text'
import { Card } from './parts'

export const versionStoreKey = (lib: string) => ['lib', lib, 'version-store'] as const

/**
 * 版本库状态 on the settings page of a version plugin (versioning.md「状态与同步」): which version plugin the library
 * uses (and, when it is not this one, which other plugin took its place), the plugin's own status, changes not
 * saved as versions yet, the last commit that failed (再试一次), and 同步 when the store can sync.
 */
export function VersionStoreCard({ lib, pluginId }: { lib: string; pluginId: string }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: versionStoreKey(lib), queryFn: () => versionStoreApi.get(lib) })
  const [busy, setBusy] = React.useState<'sync' | 'retry' | null>(null)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: versionStoreKey(lib) })
    void qc.invalidateQueries({ queryKey: ['lib', lib, 'issues'] })
    void qc.invalidateQueries({ queryKey: ['lib', lib, 'info'] })
  }

  const sync = async () => {
    setBusy('sync')
    try {
      const r = await versionStoreApi.sync(lib)
      if (r.conflicts.length) toast({ kind: 'warning', title: t('set.vs.syncConflicts'), description: r.conflicts.join('\n') })
      else if (r.pulled || r.pushed) toast({ kind: 'success', title: t('set.vs.synced', { pulled: r.pulled, pushed: r.pushed }) })
      else toast({ title: t('set.vs.upToDate') })
    } catch (e) { toast({ kind: 'error', title: errText(e) }) }
    finally { setBusy(null); refresh() }
  }
  const retry = async () => {
    setBusy('retry')
    try {
      const r = await api.issues.resolve(lib, COMMIT_FAILED_ISSUE, { action: 'retry' })
      if (r?.failed?.length) toast({ kind: 'error', title: serverMessage(r.failed[0]!) })
      else toast({ kind: 'success', title: t('iss.done.commitRetry') })
    } catch (e) { toast({ kind: 'error', title: errText(e) }) }
    finally { setBusy(null); refresh() }
  }

  const info = q.data
  const mine = !!info?.store && info.store.id === pluginId
  const message = storedMessage(info?.status, 'message', info?.store?.id)
  const statusError = storedMessage(info, 'statusError', info?.store?.id)
  return (
    <Card>
      <div className="flex items-center justify-between gap-2 pb-2" data-testid="version-store">
        <div>
          <h3 className="w2-st__h3 m-0">{t('set.vs.title')}</h3>
          <p className="m-0 mt-0.5 text-[12px] text-ink-3">{t('set.vs.sub')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Btn size="sm" variant="ghost" icon="refresh-cw" disabled={q.isFetching} onClick={() => void q.refetch()}>{t('set.vs.refresh')}</Btn>
          {mine && info.canSync && <Btn size="sm" icon="refresh-cw" disabled={busy !== null} onClick={() => void sync()}>{busy === 'sync' ? t('set.vs.syncing') : t('set.vs.sync')}</Btn>}
        </div>
      </div>
      {q.isPending ? <Skeleton rows={2} />
        : q.isError ? <p className="m-0 text-[12px] text-danger-ink" role="alert">{t('set.vs.statusError', { error: errText(q.error) })}</p>
          : !info!.store ? <p className="m-0 text-[12px] text-ink-2">{t('set.vs.none')} <Link to={`/libraries/${encodeURIComponent(lib)}/settings/plugins`}>{t('ver.pluginSettings')}</Link></p>
            : !mine ? <p className="m-0 text-[12px] text-ink-2" data-level="warning">{t('set.vs.notUsed', { used: storeName(info!.store) })}</p>
              : (
                <div className="grid gap-1.5 text-[12px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <b className="text-ink-1">{t('set.vs.using', { name: storeName(info!.store) })}</b>
                    {info!.status && !info!.status.ready && <Tag small>{t('set.vs.notReady')}</Tag>}
                    {info!.status && <Tag small>{t(info!.status.dirty ? 'set.vs.dirty' : 'set.vs.clean')}</Tag>}
                    {info!.status?.remoteReachable === false && <Tag small>{t('set.vs.offline')}</Tag>}
                  </div>
                  {message && <p className="m-0 text-ink-2">{message}</p>}
                  {statusError && <p className="m-0 text-danger-ink" role="alert">{t('set.vs.statusError', { error: statusError })}</p>}
                  {info!.unused.length > 0 && <p className="m-0 text-ink-3">{t('set.vs.unused', { names: info!.unused.join('、') })}</p>}
                  {info!.failed && (
                    <div className="flex flex-wrap items-center gap-2" data-level="warning" role="status">
                      <span className="text-danger-ink">{t('set.vs.failed', { at: at(info!.failed.at), error: storedMessage(info!.failed, 'error', pluginId), n: info!.failed.paths })}</span>
                      <Btn size="sm" disabled={busy !== null} onClick={() => void retry()}>{t('set.vs.retry')}</Btn>
                    </div>
                  )}
                </div>
              )}
    </Card>
  )
}
