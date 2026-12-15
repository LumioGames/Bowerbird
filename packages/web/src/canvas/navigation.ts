import type { CreatorInfo } from '@bowerbird/schema'
import type { NavigateFunction } from 'react-router'
import { libPath } from '../shell/runtime'
import { uid } from './types'

/** A menu choice belongs to this history entry, never to the persistent workspace URL. */
export interface CanvasSeed {
  nodeId: string
  creatorId: string
  output: NonNullable<CreatorInfo['ioRoutes']>[number]['produces']
  role?: string
}
export interface CanvasLocation {
  back: boolean
  seed?: CanvasSeed
}

export function openCanvas(navigate: NavigateFunction, lib: string, options: {
  workspaceId?: string
  folder?: string | null
  seed?: CanvasSeed
  /** Switching canvases in the sidebar keeps the original return destination. */
  replaceCanvas?: CanvasLocation
} = {}) {
  const id = options.workspaceId ?? uid('ws')
  const query = options.folder ? `?folder=${encodeURIComponent(options.folder)}` : ''
  navigate(libPath(lib, `/canvas/${encodeURIComponent(id)}${query}`), {
    replace: !!options.replaceCanvas,
    state: { back: options.replaceCanvas?.back ?? true, seed: options.seed } satisfies CanvasLocation
  })
}
