/**
 * Values of a LookDev that change in place (ADR-113): keyframed look values reach the runtime as a new
 * document of the same shape; `uniformValues` lists every value by its `set` path so only what changed is touched,
 * `{ from }` params follow the light they read, and `sameStructure` says when the runtime must rebuild instead.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { checkLookdev, type LookdevDoc, type Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import { buildChain, type StepFiles } from '@bowerbird/three-kit/web/lookdev/post'
import { surfaceMaterial } from '@bowerbird/three-kit/web/lookdev/shading'
import { boundLightValue, changedValues, sameStructure, shadowRegionOf, uniformValues } from '@bowerbird/three-kit/web/lookdev/values'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>
const base = (): Raw => ({
  bowerbird: 'lookdev', version: 1, name: 'values', coordinates: 'blender',
  resolution: { height: 270, filter: 'nearest' },
  lights: [
    { id: 'env', type: 'environment', hdr: 'builtin:studio', strength: 0.5 },
    { id: 'sky', type: 'hemisphere', sky: '#ffffff', ground: '#202020' },
    { id: 'sun', type: 'sun', direction: [0, 0, -1], strength: 3, shadow: { size: 4096, extent: 6, center: [0, 0, 1] } },
    { id: 'lamp', type: 'point', position: [1, 2, 3], power: 40, shadow: true }
  ],
  shading: {
    default: {
      shader: { file: 'toon.glsl', entry: 'toon', inputs: ['baseColor'], space: 'linear' },
      params: { steps: 4, tint: '#ff8800', sunDir: { from: 'sun.direction' }, ramp: { texture: 'ramp.png' } }
    },
    rules: [{ match: { material: 'skin*' }, params: { steps: 2 } }, { match: { tag: 'glass' }, shader: 'pbr' }]
  },
  post: {
    steps: [
      { type: 'antialias', samples: 4 },
      { id: 'grade', type: 'color', contrast: 1.1, saturation: 0.9 },
      { type: 'bloom', threshold: 0.8 },
      { type: 'shader', shader: { file: 'edge.glsl', entry: 'edge', inputs: ['source', 'uv'], space: 'gamma' }, params: { pxEdgeDark: 0.4, pxEdgeColor: '#000000' } },
      { type: 'tonemap', mode: 'agx' }
    ]
  },
  background: { type: 'shader', shader: { file: 'sky.glsl', entry: 'sky', inputs: ['viewDir'], space: 'linear' }, params: { projectTop: '#3366ff', projectSun: { from: 'sun.direction' } } }
})

const doc = (edit: (r: Raw) => void = () => {}): LookdevDoc => { const r = base(); edit(r); return checkLookdev(r) }
/** Component-wise close (directions and positions go through sign flips: -0 and 0 are the same here). */
const close = (got: unknown, want: number[]) => {
  expect(Array.isArray(got)).toBe(true)
  const g = got as number[]
  expect(g.length).toBe(want.length)
  want.forEach((w, i) => expect(g[i]).toBeCloseTo(w, 12))
}

describe('uniformValues', () => {
  it('lists shading, post, background, light and resolution values by their set path', () => {
    const v = uniformValues(doc())
    expect(v.get('shading.default.params.steps')).toBe(4)
    expect(v.get('shading.default.params.tint')).toBe('#FF8800')
    expect(v.get('shading.default.params.sunDir')).toEqual({ from: 'sun.direction' })
    expect(v.get('shading.default.params.ramp')).toEqual({ texture: 'ramp.png' })
    expect(v.get('shading.rules[0].params.steps')).toBe(2)
    expect(v.get('post.steps[0].samples')).toBe(4)
    expect(v.get('post.steps[1].saturation')).toBe(0.9)
    expect(v.get('post.steps[1].enabled')).toBe(true)
    expect(v.get('post.steps[3].params.pxEdgeDark')).toBe(0.4)
    expect(v.get('post.steps[3].params.pxEdgeColor')).toBe('#000000')
    expect(v.get('background.params.projectTop')).toBe('#3366FF')
    expect(v.get('lights.sun.direction')).toEqual([0, 0, -1])
    expect(v.get('lights.sun.strength')).toBe(3)
    expect(v.get('lights.sun.shadow')).toBe(true)
    expect(v.get('lights.sun.shadow.size')).toBe(4096)
    expect(v.get('lights.sun.shadow.extent')).toBe(6)
    expect(v.get('lights.sun.shadow.center')).toEqual([0, 0, 1])
    expect(v.get('lights.lamp.power')).toBe(40)
    expect(v.get('lights.sky.ground')).toBe('#202020')
    expect(v.get('lights.env.strength')).toBe(0.5)
    expect(v.get('resolution.height')).toBe(270)
  })

  it('leaves out what is structure, not a value (types, ids, files, modes)', () => {
    const keys = [...uniformValues(doc()).keys()]
    for (const k of ['post.steps[1].type', 'post.steps[1].id', 'post.steps[4].mode', 'lights.sun.id', 'lights.sun.type', 'lights.sun.follow', 'lights.env.hdr', 'resolution.filter', 'background.type']) {
      expect(keys).not.toContain(k)
    }
    expect(keys.some(k => k.startsWith('shading.default.shader'))).toBe(false)
  })

  it('lists engine preset values and environment background fields', () => {
    const v = uniformValues(doc(r => {
      r.post = { preset: 'three', values: { toneMappingExposure: 1.4 } }
      r.background = { type: 'environment', opacity: 0.5, blur: 0.2 }
    }))
    expect(v.get('post.values.toneMappingExposure')).toBe(1.4)
    expect(v.get('post.values.bloomEnabled')).toBe(false)
    expect(v.get('background.opacity')).toBe(0.5)
    expect(v.get('background.blur')).toBe(0.2)
    expect(v.get('background.post')).toBe(true)
  })
})

describe('changedValues', () => {
  it('two documents of the same shape that differ in one param differ in exactly that entry', () => {
    const a = doc(), b = doc(r => { r.post.steps[1].saturation = 1.3 })
    expect(sameStructure(a, b)).toBe(true)
    expect([...changedValues(a, b)]).toEqual(['post.steps[1].saturation'])
    const c = doc(r => { r.shading.default.params.tint = '#00ff00' })
    expect([...changedValues(a, c)]).toEqual(['shading.default.params.tint'])
    const d = doc(r => { r.background.params.projectTop = '#000000' })
    expect([...changedValues(a, d)]).toEqual(['background.params.projectTop'])
  })

  it('nothing changed: nothing listed', () => {
    expect(changedValues(doc(), doc()).size).toBe(0)
  })

  it('a { from } param changes with the light field it reads', () => {
    const a = doc(), b = doc(r => { r.lights[2].direction = [0.5, -0.5, -1] })
    expect([...changedValues(a, b)].sort()).toEqual(['background.params.projectSun', 'lights.sun.direction', 'shading.default.params.sunDir'])
    // another field of the same light does not move the bound direction
    const c = doc(r => { r.lights[2].strength = 5 })
    expect([...changedValues(a, c)]).toEqual(['lights.sun.strength'])
  })
})

describe('boundLightValue', () => {
  it('reads the light field in three.js space: directions normalised, positions in metres', () => {
    // Blender: Z up; straight down is [0, 0, -1] → three [0, -1, 0]
    close(boundLightValue(doc(), 'sun.direction'), [0, -1, 0])
    close(boundLightValue(doc(r => { r.lights[2].direction = [0, 2, 0] }), 'sun.direction'), [0, 0, -1])
    close(boundLightValue(doc(), 'lamp.position'), [1, 3, -2])
    expect(boundLightValue(doc(), 'sun.strength')).toBe(3)
    expect(boundLightValue(doc(), 'sky.ground')).toBe('#202020')
    const unreal = doc(r => { r.coordinates = 'unreal' })
    close(boundLightValue(unreal, 'lamp.position'), [0.02, 0.03, -0.01])
  })

  it('an unknown light or field reads as nothing', () => {
    expect(boundLightValue(doc(), 'moon.direction')).toBeUndefined()
    expect(boundLightValue(doc(), 'sun.position')).toBeUndefined()
  })
})

describe('sameStructure', () => {
  const same = (edit: (r: Raw) => void) => sameStructure(doc(), doc(edit))
  it('values of any kind may change in place', () => {
    expect(same(r => { r.lights[2].color = '#ffeedd' })).toBe(true)
    expect(same(r => { r.lights[2].shadow = { size: 8192, extent: 12, center: [1, 1, 1] } })).toBe(true)
    expect(same(r => { r.lights[3].position = [0, 0, 9] })).toBe(true)
    expect(same(r => { r.resolution = { height: 540, filter: 'nearest' } })).toBe(true)
    expect(same(r => { r.post.steps[0].samples = 8 })).toBe(true)
    expect(same(r => { r.post.steps[2].threshold = 0.2 })).toBe(true)
    expect(same(r => { r.post.steps[3].params.pxEdgeColor = '#FFFFFF' })).toBe(true)
  })

  it('what the built scene is made of needs a rebuild', () => {
    expect(same(r => { r.lights.reverse() })).toBe(false)
    expect(same(r => { r.lights[2].id = 'key'; r.shading.default.params.sunDir = { from: 'key.direction' }; r.background.params.projectSun = { from: 'key.direction' } })).toBe(false)
    expect(same(r => { r.lights[3].enabled = false })).toBe(false)
    expect(same(r => { r.lights[3].shadow = false })).toBe(false)
    expect(same(r => { r.lights[0].hdr = 'builtin:night' })).toBe(false)
    expect(same(r => { r.lights.pop() })).toBe(false)
    expect(same(r => { r.shading.default.shader = { ...r.shading.default.shader, entry: 'toon2' } })).toBe(false)
    expect(same(r => { r.shading.rules[0].shader = 'unlit' })).toBe(false)
    expect(same(r => { r.shading.rules[0].match = { material: 'hair*' } })).toBe(false)
    expect(same(r => { r.shading.default.params.extra = 1 })).toBe(false)
    expect(same(r => { r.shading.default.params.steps = '#FFFFFF' })).toBe(false)
    expect(same(r => { r.shading.default.params.ramp = { texture: 'other.png' } })).toBe(false)
    expect(same(r => { r.shading.default.params.sunDir = { from: 'lamp.position' } })).toBe(false)
    expect(same(r => { r.post.steps[1].enabled = false })).toBe(false)
    expect(same(r => { r.post.steps[4].mode = 'aces' })).toBe(false)
    expect(same(r => { r.post.steps[2].radius = 32 })).toBe(false)
    expect(same(r => { r.post.steps.splice(1, 1) })).toBe(false)
    expect(same(r => { r.post.steps[3].params.pxEdgeDark = [1, 2] })).toBe(false)
    expect(same(r => { r.background = { type: 'color', color: '#000000' } })).toBe(false)
    expect(same(r => { r.coordinates = 'gltf' })).toBe(false)
  })

  it('engine presets: switches and modes are structure, numbers are values', () => {
    const preset = (values: Record<string, unknown>) => doc(r => { r.post = { preset: 'babylon', values } })
    expect(sameStructure(preset({ exposure: 1 }), preset({ exposure: 1.6, contrast: 1.2, vignetteColor: '#FF0000' }))).toBe(true)
    expect(sameStructure(preset({ bloomEnabled: true }), preset({ bloomEnabled: true, bloomWeight: 0.5, bloomThreshold: 0.2 }))).toBe(true)
    expect(sameStructure(preset({}), preset({ vignetteEnabled: true }))).toBe(false)
    expect(sameStructure(preset({}), preset({ toneMappingType: 'aces' }))).toBe(false)
    expect(sameStructure(preset({ bloomEnabled: true }), preset({ bloomEnabled: true, bloomKernel: 32 }))).toBe(false)
    expect(sameStructure(preset({}), doc())).toBe(false)
  })
})

describe('shadowRegionOf', () => {
  it('turns a written extent and centre into three.js space; leaves what is not written', () => {
    const sun = (d: LookdevDoc) => d.lights.find(l => l.id === 'sun')!
    const written = shadowRegionOf(sun(doc()), 'blender')
    close(written.center, [0, 1, 0]); expect(written.extent).toBe(6)
    const unreal = doc(r => { r.coordinates = 'unreal'; r.lights[2].shadow = { size: 2048, extent: 600, center: [100, 0, 0] } })
    const cm = shadowRegionOf(sun(unreal), 'unreal')
    close(cm.center, [0, 0, -1]); expect(cm.extent).toBe(6)
    const auto = doc(r => { r.lights[2].shadow = true })
    expect(shadowRegionOf(sun(auto), 'blender')).toEqual({})
    const onlyExtent = doc(r => { r.lights[2].shadow = { size: 1024, extent: 2 } })
    expect(shadowRegionOf(sun(onlyExtent), 'blender')).toEqual({ extent: 2 })
    expect(shadowRegionOf(doc().lights[0]!, 'blender')).toEqual({})
  })
})

/* ───────────── values change in place: no shader is built again ───────────── */

const EDGE = 'uniform float pxEdgeDark; uniform vec3 pxEdgeColor; uniform vec3 pxSun;\nvec4 edge(sampler2D src, vec2 uv) { return texture2D(src, uv) * pxEdgeDark + vec4(pxEdgeColor + pxSun, 0.0); }'
const TOON = 'uniform float steps; uniform vec3 tint; uniform vec3 sunDir;\nvec3 toon(vec3 baseColor) { return baseColor * steps + tint + sunDir; }'

/** A renderer that only records which material each full-screen pass draws with (no WebGL here). */
function recorder() {
  const seen: THREE.ShaderMaterial[] = []
  const r = { setRenderTarget() {}, render(o: THREE.Mesh) { seen.push(o.material as THREE.ShaderMaterial) } } as unknown as THREE.WebGLRenderer
  return { r, seen }
}

const postDoc = (edit: (r: Raw) => void = () => {}) => doc(r => {
  r.post = {
    steps: [
      { type: 'exposure', ev: 0.5 },
      { type: 'color', contrast: 1.1, saturation: 0.9 },
      { type: 'vignette', strength: 0.4, radius: 0.5, color: '#000000' },
      { type: 'sharpen', edge: 0.3 },
      { type: 'shader', shader: { file: 'edge.glsl', entry: 'edge', inputs: ['source', 'uv'], space: 'linear' }, params: { pxEdgeDark: 0.4, pxEdgeColor: '#000000', pxSun: { from: 'sun.direction' } } }
    ]
  }
  edit(r)
})

describe('changing values in place', () => {
  it('the post chain takes new step values and bound lights into the same compiled materials', () => {
    let cur = postDoc()
    const files: StepFiles = {
      glsl: () => EDGE, texture: () => new THREE.Texture(), lut: () => new THREE.Data3DTexture(), part: () => null,
      light: f => new THREE.Vector3(...(boundLightValue(cur, f) as Vec3))
    }
    const chain = buildChain(cur, files)
    const { r, seen } = recorder()
    const src = new THREE.Texture()
    chain.run(r, src, 8, 8, 'linear')
    const before = seen.map(m => ({ m, version: m.version, fs: m.fragmentShader }))
    const by = (u: string) => seen.find(m => u in m.uniforms)!
    expect(by('bbK').uniforms.bbK!.value).toBeCloseTo(Math.SQRT2)

    const next = postDoc(r => {
      r.post.steps[0].ev = 1; r.post.steps[1].saturation = 1.5; r.post.steps[2].color = '#FFFFFF'; r.post.steps[3].edge = 2
      r.post.steps[4].params.pxEdgeDark = 0.8; r.lights[2].direction = [0, 1, 0]
    })
    expect(sameStructure(cur, next)).toBe(true)
    chain.update(next)
    cur = next
    seen.length = 0
    chain.run(r, src, 8, 8, 'linear')
    // the same materials, not marked for a new compile, with the same shader text
    expect(seen.map(m => ({ m, version: m.version, fs: m.fragmentShader }))).toEqual(before)
    expect(by('bbK').uniforms.bbK!.value).toBe(2)
    expect(by('bbSat').uniforms.bbSat!.value).toBe(1.5)
    expect((by('bbRadius').uniforms.bbColor!.value as THREE.Vector3).toArray()).toEqual([1, 1, 1])
    expect((by('bbAmounts').uniforms.bbAmounts!.value as THREE.Vector2).toArray()).toEqual([2, 1])
    expect(by('pxEdgeDark').uniforms.pxEdgeDark!.value).toBe(0.8)
    // the { from } param reads the sun's new direction (Blender [0, 1, 0] → three [0, 0, -1])
    const sun = (by('pxSun').uniforms.pxSun!.value as THREE.Vector3).toArray()
    sun.forEach((x, i) => expect(x).toBeCloseTo([0, 0, -1][i]!, 12))
    chain.dispose()
  })

  it('antialias samples change the scene target only', () => {
    const a = doc(r => { r.post = { steps: [{ type: 'antialias', samples: 4 }] } })
    const chain = buildChain(a, { glsl: () => '', texture: () => new THREE.Texture(), lut: () => new THREE.Data3DTexture(), part: () => null, light: () => 0 })
    expect(chain.samples).toBe(4)
    chain.update(doc(r => { r.post = { steps: [{ type: 'antialias', samples: 1 }] } }))
    expect(chain.samples).toBe(0)
    chain.dispose()
  })

  it('a surface material takes new params and re-reads bound lights without a new program', () => {
    let cur = doc()
    const ctx = { work: 'linear' as const, texture: () => new THREE.Texture(), light: (f: string) => new THREE.Vector3(...(boundLightValue(cur, f) as Vec3)) }
    const params = { steps: 4, tint: '#FF8800', sunDir: { from: 'sun.direction' } }
    const sm = surfaceMaterial(new THREE.MeshStandardMaterial(), { file: 'toon.glsl', src: TOON, entry: 'toon', inputs: ['baseColor'], space: 'linear' }, params, ctx)
    const version = sm.material.version, fs = sm.material.fragmentShader, defines = { ...sm.material.defines }
    cur = doc(r => { r.lights[2].direction = [0, 1, 0] })
    sm.setParams({ ...params, steps: 2, tint: '#FFFFFF' })
    expect(sm.material.uniforms.steps!.value).toBe(2)
    expect((sm.material.uniforms.tint!.value as THREE.Vector3).toArray()).toEqual([1, 1, 1])
    const d = (sm.material.uniforms.sunDir!.value as THREE.Vector3).toArray()
    d.forEach((x, i) => expect(x).toBeCloseTo([0, 0, -1][i]!, 12))
    expect(sm.material.version).toBe(version)
    expect(sm.material.fragmentShader).toBe(fs)
    expect(sm.material.defines).toEqual(defines)
    sm.material.dispose()
  })
})
