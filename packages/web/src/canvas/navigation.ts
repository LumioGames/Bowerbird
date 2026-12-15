import type { CreatorInfo } from '@bowerbird/schema'
import type { NavigateFunction } from 'react-router'
import { t } from '../lib/i18n'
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

/** Node buttons and Quick Look both push a detail entry over the canvas, whose history state retains its origin. */
export function canvasDetailOrigin(lib: string, from?: string) {
  if (from?.startsWith(libPath(lib, '/canvas/'))) return { fromLabel: t('side.canvases'), canvasDelta: -1 }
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
