/**
 * Standalone Day-0 Creation Canvas route (`/libraries/:lib/canvas/new` and `/libraries/:lib/canvas/:workspaceId`).
 */
import * as React from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useLibraryId } from '../lib/library'
import { libPath } from '../shell/runtime'
import { uid } from './types'
import { CreationCanvas } from './CreationCanvas'

export function CanvasPage() {
  const lib = useLibraryId()
  const { workspaceId } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const folder = params.get('folder') ?? ''

  // Stable workspace ID for `/canvas/new` so edits persist cleanly across reloads
  const stableId = React.useMemo(() => {
    if (workspaceId && workspaceId !== 'new') return workspaceId
    return uid('ws')
  }, [workspaceId])

  React.useEffect(() => {
    if (!workspaceId || workspaceId === 'new') {
      const qs = folder ? `?folder=${encodeURIComponent(folder)}` : ''
      navigate(libPath(lib, `/canvas/${encodeURIComponent(stableId)}${qs}`), { replace: true })
    }
  }, [workspaceId, lib, stableId, folder, navigate])

  return (
    <div className="h-full min-h-0 flex-1">
      <CreationCanvas key={`${lib}/${stableId}`} lib={lib} workspaceId={stableId} folder={folder} standalone />
    </div>
  )
}
