/**
 * The preview look of a model source is taken by the folder the source is in (S2a, ADR-114): the same order three-kit's
 * thumbnails use for the GLB next to it. Pure logic: the shell's settings are a stand-in.
 */
import { describe, expect, it } from 'vitest'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { LookSettingsError } from '@bowerbird/three-kit/web/failure'
import { PreviewLookError } from '@bowerbird/three-kit/shared/preview-look'
import { previewLookId } from '../look'

const SETTINGS = { lookdev: 'builtin:night', lookdevByFolder: [{ folder: 'props', lookdev: 'builtin:sunset' }] }

function shell(o: { settings?: Record<string, unknown>; settingsFails?: boolean; libraryFails?: boolean } = {}): ShellApi & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    library: { id: 'lib' },
    settingsOf: async (library: string, plugin: string) => {
      asked.push(`settingsOf ${library} ${plugin}`)
      if (o.settingsFails) throw new Error('settings unavailable')
      return o.settings ?? SETTINGS
    },
    api: {
      plugins: {
        librarySettings: async (library: string, plugin: string) => {
          asked.push(`librarySettings ${library} ${plugin}`)
          if (o.libraryFails) throw new Error('offline')
          return { values: o.settings ?? SETTINGS }
        }
      }
    }
  } as unknown as ShellApi & { asked: string[] }
}

describe('previewLookId: the look by the folder the source is in', () => {
  it('a source under a folder with its own look gets that look', async () => {
    const s = shell()
    expect(await previewLookId(s, 'lib', 'props/chair/stool.model.ts')).toBe('builtin:sunset')
    expect(s.asked).toEqual(['settingsOf lib bowerbird.model'])
  })

  it('a source elsewhere, or no path at all, gets the library look', async () => {
    expect(await previewLookId(shell(), 'lib', 'ui/x.model.ts')).toBe('builtin:night')
    expect(await previewLookId(shell(), 'lib')).toBe('builtin:night')
  })

  it('the library settings are the fallback when the shell has no settings for it', async () => {
    const s = shell({ settingsFails: true })
    expect(await previewLookId(s, 'lib', 'props/stool.model.ts')).toBe('builtin:sunset')
    expect(s.asked).toEqual(['settingsOf lib bowerbird.model', 'librarySettings lib bowerbird.model'])
  })

  it('a folder listed twice is a PreviewLookError', async () => {
    const twice = { lookdev: 'builtin:night', lookdevByFolder: [{ folder: 'props', lookdev: 'builtin:sunset' }, { folder: 'props', lookdev: 'builtin:studio' }] }
    await expect(previewLookId(shell({ settings: twice }), 'lib', 'props/stool.model.ts')).rejects.toBeInstanceOf(PreviewLookError)
  })

  it('settings that cannot be read either way are a LookSettingsError, never "none set"', async () => {
    await expect(previewLookId(shell({ settingsFails: true, libraryFails: true }), 'lib', 'props/stool.model.ts')).rejects.toBeInstanceOf(LookSettingsError)
  })
})
