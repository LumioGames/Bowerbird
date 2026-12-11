/**
 * The scene plugin's own settings (manifest `contributes.settings`, this machine): how the timeline writes time
 * (`timeDisplay`), what its wheel does (`wheel`) and whether it opens folded (`timelinePanel`). Read through the API
 * each time a scene viewer mounts: the shell tells a plugin nothing when settings change (no event for machine
 * settings), so a change made on the settings page applies to the next scene opened, without reloading the page.
 * Until the first read, or when it fails, the defaults apply; until a later read, the last one.
 */
import * as React from 'react'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { SCENE_PLUGIN_ID } from '../shared/v3/components'
import type { TimeDisplay, WheelMode } from './workspace/time-view'

export interface SceneSettings {
  timeDisplay: TimeDisplay
  wheel: WheelMode
  /** The timeline when a scene opens and this browser has not folded or opened it yet. */
  timelinePanel: 'open' | 'folded'
}

export const DEFAULT_SCENE_SETTINGS: SceneSettings = { timeDisplay: 'seconds', wheel: 'scroll', timelinePanel: 'open' }

const pick = <V extends string>(v: unknown, allowed: readonly V[], fallback: V): V => (allowed.includes(v as V) ? v as V : fallback)

/** The settings in saved values (anything not known: the default). */
export function sceneSettingsOf(values: Record<string, unknown> | null | undefined): SceneSettings {
  const v = values ?? {}
  return {
    timeDisplay: pick(v.timeDisplay, ['seconds', 'timecode', 'frames'] as const, DEFAULT_SCENE_SETTINGS.timeDisplay),
    wheel: pick(v.wheel, ['scroll', 'zoom'] as const, DEFAULT_SCENE_SETTINGS.wheel),
    timelinePanel: pick(v.timelinePanel, ['open', 'folded'] as const, DEFAULT_SCENE_SETTINGS.timelinePanel)
  }
}

let pending: Promise<SceneSettings> | null = null
/** What the last read gave (null: none yet). */
let last: SceneSettings | null = null

/** This machine's scene settings: the read in flight or done, or a new one (`fresh`). */
export function loadSceneSettings(shell: Pick<ShellApi, 'api'>, fresh = false): Promise<SceneSettings> {
  if (fresh || !pending) {
    const read: Promise<SceneSettings> = shell.api.plugins.machineSettings(SCENE_PLUGIN_ID)
      .then(r => {
        const v = sceneSettingsOf(r?.values as Record<string, unknown> | undefined)
        if (pending === read) last = v
        return v
      })
      .catch(() => { if (pending === read) pending = null; return last ?? DEFAULT_SCENE_SETTINGS })
    pending = read
  }
  return pending
}

/** The settings, read again when the viewer mounts (the last read, or the defaults, until it answers). */
export function useSceneSettings(shell: Pick<ShellApi, 'api'>): SceneSettings {
  const [s, setS] = React.useState<SceneSettings>(() => last ?? DEFAULT_SCENE_SETTINGS)
  React.useEffect(() => {
    let live = true
    void loadSceneSettings(shell, true).then(v => { if (live) setS(v) })
    return () => { live = false }
  }, [shell])
  return s
}

/** Forget what was read (tests). */
export function forgetSceneSettings(): void { pending = null; last = null }
