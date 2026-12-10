/**
 * Under the look's name in the scene viewer (closeout finding 8): the look on screen can become this scene's default
 * (`volume.lookdev` of the global look, through the scene file), and nothing else here. The folder and library
 * defaults are the model plugin's settings (`lookdevByFolder`, `lookdev`); the scene viewer does not write them, it
 * opens that plugin's settings page.
 */
import * as React from 'react'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { PLUGIN_ID } from '@bowerbird/three-kit/web/settings'
import { useT } from '../i18n'

export function LookDefaults({ shell, canSave, busy, onSaveScene }: {
  shell: Pick<ShellApi, 'navigate'>
  /** The look on screen can be written as the scene's base (a library file or a built-in). */
  canSave: boolean
  busy: boolean
  onSaveScene(): void
}) {
  const tr = useT()
  return (
    <div data-look-defaults className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
      <button type="button" data-look-scene-default disabled={!canSave || busy} onClick={onSaveScene}
        className="inline-flex h-6 items-center rounded-md px-1.5 text-ink-2 hover:bg-fill-hover hover:text-ink-1 disabled:opacity-40">
        {tr('src.sceneDefault')}
      </button>
      <button type="button" data-model-settings onClick={() => shell.navigate({ to: 'settings', section: PLUGIN_ID })}
        className="min-w-0 text-left text-pretty text-accent-ink hover:underline">
        {tr('src.otherDefaults')}
      </button>
    </div>
  )
}
