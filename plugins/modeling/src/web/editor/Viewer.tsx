/**
 * The model source's viewer. A stand-in that shows the file name; the editor card replaces this file.
 */
import type { ViewerProps } from '@bowerbird/plugin-sdk/web'

export function Viewer({ asset }: ViewerProps) {
  const name = asset.path.split('/').pop() ?? asset.path
  return <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground" data-modeling-viewer>{name}</div>
}
