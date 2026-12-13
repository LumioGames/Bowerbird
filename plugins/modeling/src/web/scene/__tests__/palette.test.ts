/** The part-ID colours (V1): 24 that are told apart easily; parts without a colour of their own take them in order of their full names. */
import { describe, expect, it } from 'vitest'
import { ID_PALETTE, idColorsFor } from '../palette'

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const dist = (a: string, b: string) => { const x = rgb(a), y = rgb(b); return Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!) }

describe('ID_PALETTE', () => {
  it('24 colours, any two at least 48 apart in RGB', () => {
    expect(ID_PALETTE).toHaveLength(24)
    for (const c of ID_PALETTE) expect(c).toMatch(/^#[0-9a-f]{6}$/)
    for (let i = 0; i < ID_PALETTE.length; i++) for (let j = i + 1; j < ID_PALETTE.length; j++) {
      expect(dist(ID_PALETTE[i]!, ID_PALETTE[j]!), `${ID_PALETTE[i]} ${ID_PALETTE[j]}`).toBeGreaterThanOrEqual(48)
    }
  })
})

describe('idColorsFor', () => {
  it('parts without a colour take the palette in order of their full names', () => {
    const c = idColorsFor(['seat', 'leg.2', 'leg.1'])
    expect(c).toEqual({ 'leg.1': ID_PALETTE[0], 'leg.2': ID_PALETTE[1], seat: ID_PALETTE[2] })
  })

  it('given colours are kept, and the palette skips a colour already given', () => {
    const c = idColorsFor(['b', 'a', 'c'], { b: ID_PALETTE[0]!.toUpperCase(), z: '#000000' })
    expect(c.b).toBe(ID_PALETTE[0])
    expect(c.a).toBe(ID_PALETTE[1])
    expect(c.c).toBe(ID_PALETTE[2])
    expect(c.z).toBeUndefined()
  })

  it('more parts than the palette has still get colours, all different', () => {
    const names = Array.from({ length: 40 }, (_, i) => `p${String(i).padStart(2, '0')}`)
    const c = idColorsFor(names)
    expect(new Set(Object.values(c)).size).toBe(40)
    for (const v of Object.values(c)) expect(v).toMatch(/^#[0-9a-f]{6}$/)
  })
})
