/**
 * The scene plugin's own settings (manifest `contributes.settings`, this machine): how the timeline writes time
 * (`timeDisplay`), what its wheel does (`wheel`) and whether it opens folded (`timelinePanel`). Read once through the
 * API like the model settings (`@bowerbird/three-kit/web/settings`); until then, or when that fails, the defaults apply.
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

/** This machine's scene settings, read once per page. */
export function loadSceneSettings(shell: Pick<ShellApi, 'api'>): Promise<SceneSettings> {
  pending ??= shell.api.plugins.machineSettings(SCENE_PLUGIN_ID)
    .then(r => sceneSettingsOf(r?.values as Record<string, unknown> | undefined))
    .catch(() => { pending = null; return DEFAULT_SCENE_SETTINGS })
  return pending
}

/** The settings once read (the defaults until then). */
export function useSceneSettings(shell: Pick<ShellApi, 'api'>): SceneSettings {
  const [s, setS] = React.useState<SceneSettings>(DEFAULT_SCENE_SETTINGS)
  React.useEffect(() => {
    let live = true
    void loadSceneSettings(shell).then(v => { if (live) setS(v) })
    return () => { live = false }
  }, [shell])
  return s
}

/** Forget what was read (tests; the settings page changed them). */
export function forgetSceneSettings(): void { pending = null }
