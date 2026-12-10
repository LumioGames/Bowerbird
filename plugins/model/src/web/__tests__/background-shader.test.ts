/**
 * The background a LookDev draws (ADR-075 §6): its shader declares every uniform it is given, so it compiles —
 * `ShaderMaterial` adds no declarations of its own for custom uniforms. No WebGL here: the materials are built on a
 * stand-in for the LookDev scene and their source is read.
 */
import { describe, expect, it } from 'vitest'
import type * as THREE from 'three'
import { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import { checkLookdev } from '@bowerbird/three-kit/shared/lookdev/format'

const look = (background: Record<string, unknown>) => checkLookdev({
  bowerbird: 'lookdev', version: 1, name: 'B', coordinates: 'gltf',
  lights: [{ id: 'sun', type: 'sun', direction: [0, -1, 0] }],
  shading: { default: { shader: 'pbr' } },
  background
})

type Bg = { mat: THREE.ShaderMaterial; screen: THREE.ShaderMaterial } | null
function background(b: Record<string, unknown>): Bg {
  const build = (LookdevScene.prototype as unknown as { buildBackground(this: unknown): Bg }).buildBackground
  return build.call({ doc: look(b), env: null, envLight: null })
}

const declared = (src: string, name: string) => new RegExp(`uniform\\s+\\w+\\s+${name}\\s*;`).test(src)

describe('the background shader', () => {
  for (const b of [{ type: 'color', color: '#203040' }, { type: 'environment', color: '#203040' }]) {
    it(`declares every uniform it uses: ${b.type}`, () => {
      const bg = background(b)!
      for (const m of [bg.mat, bg.screen]) {
        expect(m.fragmentShader).toContain('bbColor')
        for (const name of Object.keys(m.uniforms)) expect(declared(m.fragmentShader, name), `${b.type}: ${name}`).toBe(true)
      }
    })
  }
  it('a transparent background has none', () => {
    expect(background({ type: 'transparent' })).toBeNull()
  })
})
