import { describe, expect, it } from 'vitest'
import { MODEL_PLUGIN, modelSettings } from '../settings.js'

describe("modelSettings: the model plugin's library settings as a reader (S2a)", () => {
  it("reads bowerbird.model's settings, afresh at each call", () => {
    const asked: string[] = []
    let values: Record<string, unknown> = { thumbnails: 'preview' }
    const reader = modelSettings({ settingsOf: (plugin: string) => { asked.push(plugin); return values } })
    expect(MODEL_PLUGIN).toBe('bowerbird.model')
    expect(reader.get('thumbnails')).toBe('preview')
    values = { thumbnails: 'full', lookdev: 'builtin:night' }
    expect(reader.get('thumbnails')).toBe('full')
    expect(reader.all()).toEqual({ thumbnails: 'full', lookdev: 'builtin:night' })
    expect(reader.get('missing')).toBeUndefined()
    expect(asked.every(p => p === 'bowerbird.model')).toBe(true)
  })
})
