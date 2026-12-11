/**
 * Which look is on screen and where it comes from (scenes.md「默认预览设定」): its name and「场景自带」「文件夹 …」
 * 「全库默认」「内置」, or「临时」when picked here; and「设为默认 ▾」— this scene (its `lookdev.base`), this folder
 * (`lookdevByFolder`), the whole library (`lookdev`), the last two saying they change the library's settings for
 * everyone. The root carries `data-look-source`, `data-look-folder` and `data-look-id` for tests. In the viewer's
 * 「环境」section and on quick look's title bar.
 */
import * as React from 'react'
import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@bowerbird/plugin-sdk/web'
import type { LookSource as Source } from '../../shared/preview-look'
import { Icon } from '../icons'
import { useT } from '../i18n'

export type ShownSource = Source | 'temp'

export interface SetDefaultMenu {
  /** Shown for a scene only (absent or null: not offered). */
  scene?: { enabled: boolean; onSelect(): void } | null
  folder: { folder: string; enabled: boolean; onSelect(): void }
  library: { enabled: boolean; onSelect(): void }
  busy: boolean
}

export function LookSource({ id, title, source, folder, menu, bar }: {
  /** The preset on screen. */
  id: string
  title: string
  source: ShownSource
  /** The folder row it comes from (source 'folder'). */
  folder?: string
  /** 「设为默认 ▾」; null: not offered here. */
  menu: SetDefaultMenu | null
  /** On a title bar (quick look): one line on the picture. */
  bar?: boolean
}) {
  const tr = useT()
  const label = source === 'scene' ? tr('src.scene')
    : source === 'folder' ? tr('src.folder', { folder: folder || '/' })
      : source === 'library' ? tr('src.library')
        : source === 'builtin' ? tr('src.builtin') : tr('src.temp')
  return (
    <div data-look-source={source} data-look-folder={source === 'folder' ? folder ?? '' : undefined} data-look-id={id}
      className={cn('flex min-w-0 items-center gap-1.5 text-xs', bar ? 'rounded-full bg-material-popover px-2.5 py-1 text-ink-1 shadow-popover backdrop-popover' : 'mb-2')}>
      <span className="min-w-0 truncate text-ink-1" title={title}>{title}</span>
      <span className={cn('shrink-0 rounded-full px-1.5 text-[10px] leading-4', source === 'temp' ? 'bg-accent-soft text-accent-ink' : 'bg-fill-rest text-ink-2')}>{label}</span>
      {menu && (
        <>
          <span className="flex-1" />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={menu.busy}
                className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-ink-2 hover:bg-fill-hover hover:text-ink-1 disabled:opacity-40">
                {tr('src.setDefault')}<Icon name="chevron-down" size={12} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-72">
              {menu.scene && (
                <>
                  <DropdownMenuItem disabled={!menu.scene.enabled} onSelect={menu.scene.onSelect}>{tr('src.thisScene')}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem disabled={!menu.folder.enabled} onSelect={menu.folder.onSelect}>{tr('src.thisFolder', { folder: menu.folder.folder || '/' })}</DropdownMenuItem>
              <DropdownMenuItem disabled={!menu.library.enabled} onSelect={menu.library.onSelect}>{tr('src.wholeLibrary')}</DropdownMenuItem>
              <DropdownMenuLabel className="text-[11px] font-normal text-pretty text-ink-2">{tr('src.everyone')}</DropdownMenuLabel>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  )
}
