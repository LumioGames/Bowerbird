import * as React from 'react'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { useLibraryId } from '../lib/library'
import { t } from '../lib/i18n'
import { libPath } from '../shell/runtime'
import { openAssetDetail } from '../detail/nav'
import { useAsset, useLineage } from '../pages/shared/queries'
import { folderOf } from '../pages/shared/text'
import { Btn } from '../pages/shared/ui'
import { uid } from './types'
import type { CanvasLocation } from './navigation'
import { CreationCanvas } from './CreationCanvas'

/** Blank and asset-based workspaces share a URL. Keep old /canvas/new links as a redirect. */
export function CanvasPage() {
  const lib = useLibraryId()
  const { workspaceId } = useParams()
  const location = useLocation()
  const [newId] = React.useState(() => uid('ws'))
  if (!workspaceId || workspaceId === 'new') {
    return <Navigate replace to={libPath(lib, `/canvas/${newId}${location.search}`)} state={location.state} />
  }
  return <Workspace key={`${lib}/${workspaceId}`} lib={lib} workspaceId={workspaceId} />
}

function Workspace({ lib, workspaceId }: { lib: string; workspaceId: string }) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [entry] = React.useState(() => location.state as CanvasLocation | null)
  const assetId = workspaceId.startsWith('asset-') ? workspaceId.slice(6) : ''
  const asset = useAsset(lib, assetId)
  const lineage = useLineage(lib, assetId, { depth: 3, direction: 'both' })
  const back = () => entry?.back ? navigate(-1) : navigate(libPath(lib), { replace: true })

  // A menu choice is a one-off instruction. Refresh and history traversal must never insert another node.
  React.useEffect(() => {
    if (location.state?.seed) navigate({ search: location.search }, { replace: true, state: { back: entry?.back } })
  }, [location.state, location.search, entry, navigate])

  if (assetId && (asset.isPending || lineage.isPending)) {
    return <div className="flex items-center gap-2 p-3"><Btn icon="chevron-left" onClick={back}>{t('common.back')}</Btn>{t('common.loading')}</div>
  }

  return (
    <div className="h-full min-h-0 flex-1">
      <CreationCanvas lib={lib} workspaceId={workspaceId} asset={asset.data} lineage={lineage.data}
        folder={asset.data ? folderOf(asset.data.path) : params.get('folder') ?? ''}
        seed={entry?.seed} onBack={back}
        onOpenAsset={id => openAssetDetail(navigate, lib, id, { from: location.pathname + location.search, fromLabel: t('side.canvases') })} />
    </div>
  )
}
