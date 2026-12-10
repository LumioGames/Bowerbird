/**
 * The scene plugin's own settings (closeout finding 18): the shell says nothing when a plugin's settings change, so
 * the viewer reads them again each time it mounts — a change on the settings page applies to the next scene opened,
 * without reloading the page; until that read answers, the last one stands.
 */
import * as React from 'react'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { DEFAULT_SCENE_SETTINGS, forgetSceneSettings, loadSceneSettings, useSceneSettings } from '../settings'
import { cleanup, render } from '../workspace/__tests__/render'

afterEach(() => { cleanup(); forgetSceneSettings() })

function shellWith(read: () => Promise<{ values: Record<string, unknown> }>): Pick<ShellApi, 'api'> {
  return { api: { plugins: { machineSettings: vi.fn(read) } } as unknown as ShellApi['api'] }
}

function Probe({ shell }: { shell: Pick<ShellApi, 'api'> }) {
  const s = useSceneSettings(shell)
  return <p data-s>{s.timeDisplay} {s.wheel} {s.timelinePanel}</p>
}

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

describe('scene settings', () => {
  it('are read again when a viewer mounts: a change made meanwhile applies to the next one', async () => {
    let saved: Record<string, unknown> = { timeDisplay: 'frames' }
    const shell = shellWith(async () => ({ values: saved }))
    const first = render(<Probe shell={shell} />)
    expect(first.container.textContent).toBe('seconds scroll open')
    await flush()
    expect(first.container.textContent).toBe('frames scroll open')
    first.unmount()
    // the settings page saves new values; no event says so
    saved = { timeDisplay: 'timecode', wheel: 'zoom', timelinePanel: 'folded' }
    let answer!: () => void
    const held = new Promise<void>(r => { answer = r })
    const slow = shellWith(async () => { await held; return { values: saved } })
    const second = render(<Probe shell={slow} />)
    // until the new read answers, the last one stands (not the defaults)
    expect(second.container.textContent).toBe('frames scroll open')
    answer()
    await flush()
    expect(second.container.textContent).toBe('timecode zoom folded')
    expect(slow.api.plugins.machineSettings).toHaveBeenCalledTimes(1)
  })

  it('a read that fails keeps the last values (the defaults before any)', async () => {
    const failing = shellWith(async () => { throw new Error('offline') })
    expect(await loadSceneSettings(failing, true)).toEqual(DEFAULT_SCENE_SETTINGS)
    const ok = shellWith(async () => ({ values: { wheel: 'zoom' } }))
    expect(await loadSceneSettings(ok, true)).toEqual({ ...DEFAULT_SCENE_SETTINGS, wheel: 'zoom' })
    expect(await loadSceneSettings(failing, true)).toEqual({ ...DEFAULT_SCENE_SETTINGS, wheel: 'zoom' })
    // without `fresh`, the read done is reused
    expect(await loadSceneSettings(ok)).toEqual({ ...DEFAULT_SCENE_SETTINGS, wheel: 'zoom' })
  })
})
