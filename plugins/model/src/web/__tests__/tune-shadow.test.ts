/**
 * Switching a light's shadow off and on again in the panel (ADR-113「阴影」): a light whose `shadow` is a settings
 * object (`{ size, extent, center }`) gets the same object back, not `true`; edits in between keep it.
 */
import { describe, expect, it } from 'vitest'
import { getAt, setAt } from '@bowerbird/three-kit/web/lookdev/tune'

const raw = () => ({
  bowerbird: 'lookdev', version: 1, name: 'S', space: 'linear', coordinates: 'gltf',
  lights: [
    { id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2, direction: [0, -1, 0], shadow: { size: 4096, extent: 6, center: [0, 0, 1] } },
    { id: 'lamp', type: 'point', color: '#FFFFFF', power: 40, position: [0, 1, 0], shadow: true }
  ],
  shading: { default: { shader: 'pbr', params: {} }, rules: [] },
  post: { steps: [] },
  background: { type: 'color', color: '#202020' }
})

describe('the shadow switch keeps the shadow settings', () => {
  it('off, then on: the same object', () => {
    const off = setAt(raw(), ['lights', 0, 'shadow'], false)
    expect(getAt(off, ['lights', 0, 'shadow'])).toBe(false)
    const on = setAt(off, ['lights', 0, 'shadow'], true)
    expect(getAt(on, ['lights', 0, 'shadow'])).toEqual({ size: 4096, extent: 6, center: [0, 0, 1] })
  })
  it('other edits while it is off keep it', () => {
    let r = setAt(raw(), ['lights', 0, 'shadow'], false)
    r = setAt(r, ['lights', 0, 'strength'], 3)
    r = setAt(r, ['background', 'color'], '#101010')
    r = setAt(r, ['lights', 0, 'shadow'], true)
    expect(getAt(r, ['lights', 0, 'shadow'])).toEqual({ size: 4096, extent: 6, center: [0, 0, 1] })
    expect(getAt(r, ['lights', 0, 'strength'])).toBe(3)
  })
  it('a light that had `true` gets `true`; another light\'s settings are not taken', () => {
    let r = setAt(raw(), ['lights', 0, 'shadow'], false)
    r = setAt(r, ['lights', 1, 'shadow'], false)
    r = setAt(r, ['lights', 1, 'shadow'], true)
    expect(getAt(r, ['lights', 1, 'shadow'])).toBe(true)
    r = setAt(r, ['lights', 0, 'shadow'], true)
    expect(getAt(r, ['lights', 0, 'shadow'])).toEqual({ size: 4096, extent: 6, center: [0, 0, 1] })
  })
  it('the input is not changed', () => {
    const before = raw()
    setAt(before, ['lights', 0, 'shadow'], false)
    expect(before.lights[0]!.shadow).toEqual({ size: 4096, extent: 6, center: [0, 0, 1] })
  })
})
