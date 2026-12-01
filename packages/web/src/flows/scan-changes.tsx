import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@bowerbird/plugin-sdk/web'
import { AssetThumb } from '../components/AssetThumb'
import { api } from '../lib/api'
import { t } from '../lib/i18n'
import { DialogList, FormDialog, openDialog } from '../overlays/dialogs'
import { rt } from '../shell/runtime'
import { openAsset } from './actions'

/**
 * 「查看」on「{n} 个文件内容变了，已记为新版本」(ADR-084): which files a scan found changed outside Bowerbird (rule R4).
 * Each opens its detail page. The list is what the scan reported; it is not kept after the toast is gone.
 */
const MAX = 200

export async function showScanChanges(ids: string[]): Promise<void> {
  await openDialog(close => <ScanChangesDialog ids={ids} onClose={() => close()} />)
}

export function ScanChangesDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { lib } = rt()
  const shown = React.useMemo(() => ids.slice(0, MAX), [ids])
  const list = useQuery({
    queryKey: ['lib', lib, 'search', 'scan-changes', shown],
    queryFn: () => api.search(lib, { filter: { ids: shown }, sort: 'name', limit: MAX })
  })
  const items = list.data?.items ?? []
  return (
    <FormDialog
      title={t('scan.changes.title', { n: ids.length })}
      description={t('scan.changes.text')}
      onClose={onClose}
      footLeft={ids.length > MAX ? t('scan.changes.more', { n: ids.length - MAX }) : undefined}
      actions={<Button size="lg" variant="primary" onClick={onClose}>{t('common.ok')}</Button>}
    >
      <DialogList className="max-h-[280px]">
        {list.isLoading && <p className="m-0 px-2 py-1.5 text-[12px] text-ink-3">{t('common.loading')}</p>}
        {items.map(a => (
          <button key={a.id} type="button" onClick={() => { onClose(); openAsset(a.id) }}
            className="flex min-h-10 w-full cursor-default items-center gap-2 rounded-sm border-0 bg-transparent px-2 text-left text-ink-1 hover:bg-fill-rest active:bg-fill-hover focus-visible:outline-2 focus-visible:outline-accent-ring">
            <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-xs bg-surface-well text-ink-3"><AssetThumb asset={a} fit="cover" /></span>
            <span className="min-w-0 flex-1 truncate">
              {a.name}
              <small className="block truncate text-[11px] leading-[14px] text-ink-3">{a.path}</small>
            </span>
          </button>
        ))}
        {!list.isLoading && !items.length && <p className="m-0 px-2 py-1.5 text-[12px] text-ink-3">{t('scan.changes.none')}</p>}
      </DialogList>
    </FormDialog>
  )
}
