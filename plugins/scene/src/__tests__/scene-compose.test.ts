import { describe, expect, it } from 'vitest'
import { checkLookdev } from '@bowerbird/three-kit/shared/lookdev/format'
import { SceneLookError, baseSetValue, composeLookdev, momentLook, sameShape } from '../shared/scene/compose'
import { parseScene } from '../shared/scene/format'
import { evaluateScene } from '../shared/scene/timeline'
import { readScene } from '../shared/read'
import { parseSceneV3 } from '../shared/v3/parse'
import { indexObjects } from '../shared/v3/paths'
import type { SceneDocV3 } from '../shared/v3/types'
import type { SceneLookdev } from '../shared/scene/format'
import { parseSceneBase, sceneBaseLookId } from '../shared/scene/base'

const base = (): Record<string, unknown> => ({
  bowerbird: 'lookdev', version: 1, name: 'base', coordinates: 'gltf',
  lights: [
    { id: 'env', type: 'environment', hdr: 'builtin:studio', strength: 1 },
    { id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2, direction: [0, -1, 0], shadow: true }
  ],
  shading: { default: { shader: 'pbr' }, rules: [{ match: { tag: 'x' }, shader: 'pbr', params: { k: 0.5 } }] },
  post: {
    steps: [
      { type: 'antialias', samples: 4 },
      { id: 'vig', type: 'vignette', strength: 0.3, radius: 0.8, color: '#000000' }
    ]
  },
  background: { type: 'color', color: '#112233' }
})
const look = (p: Partial<SceneLookdev> = {}): SceneLookdev => ({ base: 'b', lights: [], set: {}, ...p })
const opts = { sceneCoordinates: 'gltf' as const, baseName: 'b.lookdev.json', scenePath: 'scenes/dock.scene.json' }
const lightsOf = (d: Record<string, unknown>) => d.lights as Array<Record<string, unknown>>
const fail = (fn: () => unknown): SceneLookError => {
  try { fn() } catch (e) { expect(e).toBeInstanceOf(SceneLookError); return e as SceneLookError }
  throw new Error('did not throw')
}

describe('composeLookdev', () => {
  it('returns the base when nothing is written, without touching it', () => {
    const b = base(); const copy = structuredClone(b)
    const out = composeLookdev(b, look(), opts)
    expect(out).toEqual(copy)
    expect(b).toEqual(copy)
    expect(out).not.toBe(b)
    checkLookdev(out)
  })

  it('patches one field of one light', () => {
    const out = composeLookdev(base(), look({ lights: [{ id: 'sun', strength: 5 }] }), opts)
    expect(lightsOf(out)[1]).toEqual({ id: 'sun', type: 'sun', color: '#FFFFFF', strength: 5, direction: [0, -1, 0], shadow: true })
  })

  it('removes a light with enabled: false and never writes enabled', () => {
    const out = composeLookdev(base(), look({ lights: [{ id: 'sun', enabled: false }] }), opts)
    expect(lightsOf(out).map(l => l.id)).toEqual(['env'])
    const kept = composeLookdev(base(), look({ lights: [{ id: 'sun', enabled: true, strength: 3 }] }), opts)
    expect(lightsOf(kept)[1]).not.toHaveProperty('enabled')
  })

  it('turns on a light the base has off with enabled: true', () => {
    const b = base(); lightsOf(b)[1]!.enabled = false
    const out = composeLookdev(b, look({ lights: [{ id: 'sun', enabled: true }] }), opts)
    expect(lightsOf(out)[1]!.enabled).toBe(true)
    expect(checkLookdev(out).lights[1]!.enabled).toBe(true)
  })

  it('allows the same type, refuses another', () => {
    expect(() => composeLookdev(base(), look({ lights: [{ id: 'sun', type: 'sun', strength: 1 }] }), opts)).not.toThrow()
    const e = fail(() => composeLookdev(base(), look({ lights: [{ id: 'sun', type: 'point' }] }), opts))
    expect(e.code).toBe('lightType')
    expect(e.field).toBe('lookdev.lights[0].type')
  })

  it('adds a point light at the end; without type it is noLight', () => {
    const out = composeLookdev(base(), look({ lights: [{ id: 'lamp', type: 'point', position: [1, 2, 3], power: 50 }] }), opts)
    expect(lightsOf(out)[2]).toMatchObject({ id: 'lamp', type: 'point', position: [1, 2, 3] })
    const e = fail(() => composeLookdev(base(), look({ lights: [{ id: 'env' }, { id: 'lantern', power: 5 }] }), opts))
    expect(e).toMatchObject({ field: 'lookdev.lights[1]', code: 'noLight' })
  })

  it('points an incomplete new light at its patch', () => {
    const e = fail(() => composeLookdev(base(), look({ lights: [{ id: 'sun', strength: 1 }, { id: 'lamp', type: 'point', power: 5 }] }), opts))
    expect(e.code).toBe('invalid')
    expect(e.field).toBe('lookdev.lights[1]')
    expect(e.detail.reason).toBe('lights[2].position: required')
  })

  it('sets by light id, by index, and by step id', () => {
    const out = composeLookdev(base(), look({
      set: { 'lights.sun.strength': 7, 'post.steps[0].samples': 8, 'post.steps.vig.strength': 0.9, 'shading.rules[0].params.k': 0.1, 'background.color': '#FF0000', 'lights.sun.shadow': false }
    }), opts)
    expect(lightsOf(out)[1]).toMatchObject({ strength: 7, shadow: false })
    const steps = (out.post as { steps: Array<Record<string, unknown>> }).steps
    expect(steps[0]!.samples).toBe(8)
    expect(steps[1]!.strength).toBe(0.9)
    expect(((out.shading as { rules: Array<{ params: Record<string, number> }> }).rules[0]!.params.k)).toBe(0.1)
    expect((out.background as Record<string, unknown>).color).toBe('#FF0000')
  })

  it('takes the shape of a defaulted light field from the checked light', () => {
    const b = base(); delete (lightsOf(b)[1] as Record<string, unknown>).strength
    const out = composeLookdev(b, look({ set: { 'lights.sun.strength': 3 } }), opts)
    expect(lightsOf(out)[1]!.strength).toBe(3)
  })

  it('applies extraSet after set, and uses fieldOf for its errors', () => {
    const out = composeLookdev(base(), look({ set: { 'lights.sun.strength': 1 } }), { ...opts, extraSet: { 'lights.sun.strength': 4 } })
    expect(lightsOf(out)[1]!.strength).toBe(4)
    const e = fail(() => composeLookdev(base(), look(), { ...opts, extraSet: { 'lights.sun.strength': -1 }, fieldOf: p => `timeline.tracks[2]#${p}` }))
    expect(e).toMatchObject({ code: 'invalid', field: 'timeline.tracks[2]#lights.sun.strength' })
    const e2 = fail(() => composeLookdev(base(), look(), { ...opts, extraSet: { 'lights.zzz.strength': 1 }, fieldOf: () => 'timeline.shots[0].set["lights.zzz.strength"]' }))
    expect(e2.field).toBe('timeline.shots[0].set["lights.zzz.strength"]')
  })

  it('reports a missing path', () => {
    for (const p of ['lights.moon.strength', 'post.steps[9].strength', 'post.steps.nope.strength', 'lights.sun.nothing', 'background.foo.bar', 'lights.sun.direction[5]', 'shading.rules.x']) {
      const e = fail(() => composeLookdev(base(), look({ set: { [p]: 1 } }), opts))
      expect(e.code, p).toBe('noPath')
      expect(e.field).toBe(`lookdev.set[${JSON.stringify(p)}]`)
    }
    expect(fail(() => composeLookdev(base(), look({ set: { 'lights.sun': 1 } }), opts)).code).toBe('noPath')
  })

  it('reports a value of another type or length', () => {
    const cases: Array<[string, unknown, string]> = [
      ['lights.sun.strength', true, 'number'],
      ['lights.sun.shadow', 1, 'boolean'],
      ['lights.sun.direction', [0, 1], 'number[3]'],
      ['lights.sun.direction', 3, 'number[3]'],
      ['background.color', 0.5, '#RRGGBB'],
      ['post.steps.vig.strength', '#FFFFFF', 'number']
    ]
    for (const [p, v, expected] of cases) {
      const e = fail(() => composeLookdev(base(), look({ set: { [p]: v as never } }), opts))
      expect(e).toMatchObject({ code: 'valueType', field: `lookdev.set[${JSON.stringify(p)}]` })
      expect(e.detail.expected).toBe(expected)
    }
  })

  it('converts scene directions and positions to the base coordinates', () => {
    const o = { ...opts, sceneCoordinates: 'blender' as const }
    const out = composeLookdev(base(), look({ lights: [{ id: 'sun', direction: [0, 0, -1] }] }), o)
    expect(lightsOf(out)[1]!.direction).toEqual([0, -1, 0])
    const added = composeLookdev(base(), look({ lights: [{ id: 'lamp', type: 'point', position: [1, 2, 3] }] }), o)
    expect(lightsOf(added)[2]!.position).toEqual([1, 3, -2])
    const viaSet = composeLookdev(base(), look({ set: { 'lights.sun.direction': [0, 0, -1] } }), o)
    expect(lightsOf(viaSet)[1]!.direction).toEqual([0, -1, 0])
    // other values are not converted
    const other = composeLookdev(base(), look({ set: { 'lights.sun.strength': 3 } }), o)
    expect(lightsOf(other)[1]!.strength).toBe(3)
  })

  it('converts a shadow centre the same way, from a lights patch, set or a moment of the timeline', () => {
    const o = { ...opts, sceneCoordinates: 'blender' as const }
    const b = base(); lightsOf(b)[1]!.shadow = { size: 2048, extent: 4, center: [0, 0, 0] }
    const patch = composeLookdev(b, look({ lights: [{ id: 'sun', shadow: { size: 2048, extent: 4, center: [1, 2, 3] } }] }), o)
    expect((lightsOf(patch)[1]!.shadow as { center: number[] }).center).toEqual([1, 3, -2])
    const viaSet = composeLookdev(b, look({ set: { 'lights.sun.shadow.center': [1, 2, 3] } }), o)
    expect((lightsOf(viaSet)[1]!.shadow as { center: number[] }).center).toEqual([1, 3, -2])
    const moment = composeLookdev(b, look(), { ...o, extraSet: { 'lights.sun.shadow.center': [1, 2, 3] } })
    expect((lightsOf(moment)[1]!.shadow as { center: number[] }).center).toEqual([1, 3, -2])
    // the extent is a length, not a place
    const extent = composeLookdev(b, look({ set: { 'lights.sun.shadow.extent': 6 } }), o)
    expect((lightsOf(extent)[1]!.shadow as { extent: number }).extent).toBe(6)
  })

  it('reports a composed document that breaks the LookDev rules', () => {
    const e = fail(() => composeLookdev(base(), look({ lights: [{ id: 'sun', strength: -1 }] }), opts))
    expect(e).toMatchObject({ code: 'invalid', field: 'lookdev.lights[0].strength' })
    expect(e.detail.reason).toBe('lights[1].strength: range')
    const e2 = fail(() => composeLookdev(base(), look({ set: { 'post.steps[1].radius': 'x' as never } }), opts))
    expect(e2.code).toBe('valueType')
    const e3 = fail(() => composeLookdev(base(), look({ set: { 'lights.sun.strength': -1 } }), opts))
    expect(e3).toMatchObject({ code: 'invalid', field: 'lookdev.set["lights.sun.strength"]' })
    const e4 = fail(() => composeLookdev(base(), look({ lights: [{ id: 'sun', bogus: 1 }] }), opts))
    expect(e4.code).toBe('invalid')
    expect(e4.field).toBe('lookdev.lights[0].bogus')
  })

  it('reports a base that is there but not a LookDev as badBase (noBase is a base that is not there)', () => {
    const e = fail(() => composeLookdev({ bowerbird: 'nope' }, look(), opts))
    expect(e).toMatchObject({ code: 'badBase', field: 'lookdev.base', detail: { base: 'b.lookdev.json' } })
    expect(String(e.detail.reason)).toMatch(/bowerbird/)
  })

  it('does not change its inputs and is repeatable', () => {
    const b = base(); const l = look({ lights: [{ id: 'sun', direction: [1, 0, 0] }, { id: 'lamp', type: 'point', position: [0, 0, 1] }], set: { 'post.steps[0].samples': 2 } })
    const bc = structuredClone(b); const lc = structuredClone(l)
    const o = { ...opts, sceneCoordinates: 'unity' as const }
    const a1 = composeLookdev(b, l, o)
    const a2 = composeLookdev(b, l, o)
    expect(a1).toEqual(a2)
    expect(b).toEqual(bc)
    expect(l).toEqual(lc)
    lightsOf(a1)[0]!.strength = 99
    expect(lightsOf(b)[0]!.strength).toBe(1)
  })
})

describe('files the scene itself writes', () => {
  it('are read relative to the scene file, like items[].file: written as paths from the library root', () => {
    const added = composeLookdev(base(), look({ lights: [{ id: 'sky', type: 'environment', hdr: '../hdr/sky.hdr' }] }), opts)
    expect(lightsOf(added).find(l => l.id === 'sky')!.hdr).toBe('/hdr/sky.hdr')
    const patched = composeLookdev(base(), look({ lights: [{ id: 'env', hdr: 'night.hdr' }] }), opts)
    expect(lightsOf(patched).find(l => l.id === 'env')!.hdr).toBe('/scenes/night.hdr')
    // from the root and built-in names stay as written; the base's own files are not touched
    expect(lightsOf(composeLookdev(base(), look({ lights: [{ id: 'env', hdr: '/hdr/a.hdr' }] }), opts))[0]!.hdr).toBe('/hdr/a.hdr')
    expect(lightsOf(composeLookdev(base(), look({ lights: [{ id: 'env', hdr: 'builtin:night' }] }), opts))[0]!.hdr).toBe('builtin:night')
    const b = base(); lightsOf(b)[0]!.hdr = 'sky.hdr'
    expect(lightsOf(composeLookdev(b, look({ lights: [{ id: 'env', strength: 2 }] }), opts))[0]!.hdr).toBe('sky.hdr')
  })
})

describe('sameShape', () => {
  it('is true when only settable values differ', () => {
    const a = composeLookdev(base(), look(), opts)
    const b = composeLookdev(base(), look({ lights: [{ id: 'sun', strength: 9, direction: [1, 0, 0], shadow: false }], set: { 'background.color': '#000000', 'post.steps.vig.strength': 0.1 } }), opts)
    expect(sameShape(a, b)).toBe(true)
  })
  it('is false when structure differs', () => {
    const a = composeLookdev(base(), look(), opts)
    expect(sameShape(a, composeLookdev(base(), look({ lights: [{ id: 'sun', enabled: false }] }), opts))).toBe(false)
    expect(sameShape(a, composeLookdev(base(), look({ lights: [{ id: 'sun', shadow: { size: 1024 } }] }), opts))).toBe(false)
    const c = base(); (lightsOf(c)[0] as Record<string, unknown>).hdr = 'builtin:night'
    expect(sameShape(a, c)).toBe(false)
    const d = base(); (d.background as Record<string, unknown>).type = 'transparent'
    expect(sameShape(a, d)).toBe(false)
  })
})

describe('parseSceneBase (server and web read lookdev.base the same way)', () => {
  const S = 'scenes/dock.scene.json'
  it('builtin:, a plugin preset, lib: from the root, a path relative to the scene or from the root', () => {
    expect(parseSceneBase(S, 'builtin:sunset')).toEqual({ kind: 'builtin', id: 'builtin:sunset' })
    expect(parseSceneBase(S, 'acme.looks:toon')).toEqual({ kind: 'plugin', id: 'acme.looks:toon' })
    expect(parseSceneBase(S, 'lib:looks/x.lookdev.json')).toEqual({ kind: 'library', path: 'looks/x.lookdev.json' })
    expect(parseSceneBase(S, 'lib:/looks/x.lookdev.json')).toEqual({ kind: 'library', path: 'looks/x.lookdev.json' })
    expect(parseSceneBase(S, '../looks/x.lookdev.json')).toEqual({ kind: 'library', path: 'looks/x.lookdev.json' })
    expect(parseSceneBase(S, '/looks/x.lookdev.json')).toEqual({ kind: 'library', path: 'looks/x.lookdev.json' })
    expect(parseSceneBase(S, ' x.lookdev.json ')).toEqual({ kind: 'library', path: 'scenes/x.lookdev.json' })
    // a *.lookdev.json is a library file even when its name looks like a prefix
    expect(parseSceneBase(S, 'acme.looks:toon.lookdev.json')).toEqual({ kind: 'library', path: 'scenes/acme.looks:toon.lookdev.json' })
  })
  it('the preset id: lib:<library path> for a library file, else as written', () => {
    expect(sceneBaseLookId(S, 'lib:looks/x.lookdev.json')).toBe('lib:looks/x.lookdev.json')
    expect(sceneBaseLookId(S, '../looks/x.lookdev.json')).toBe('lib:looks/x.lookdev.json')
    expect(sceneBaseLookId(S, 'builtin:night')).toBe('builtin:night')
    expect(sceneBaseLookId(S, 'acme.looks:toon')).toBe('acme.looks:toon')
  })
})

/* ───────────── version 3: the look of a moment ───────────── */

describe('momentLook (version 3)', () => {
  const doc3 = (objects: Array<Record<string, unknown>>, timeline?: Record<string, unknown>): SceneDocV3 =>
    parseSceneV3({ bowerbird: 'scene', version: 3, coordinates: 'gltf', objects, ...(timeline ? { timeline } : {}) }, 'scenes/dock.scene.json').doc
  const b = { raw: base(), name: 'b.lookdev.json' }
  const at = (doc: SceneDocV3, t: number | null, cam: string | null) =>
    momentLook(doc, indexObjects(doc), t, cam, b, { scenePath: 'scenes/dock.scene.json' })
  const vig = (d: Record<string, unknown>) => ((d.post as { steps: Array<Record<string, unknown>> }).steps[1]!.strength)

  const priority = () => doc3([
    { name: '画面', components: { volume: { lookdev: 'b.lookdev.json', set: { 'post.steps.vig.strength': 0.4 } } } },
    { name: 'near', position: [0, 0, 5], components: { camera: { target: [0, 0, 0] }, volume: { set: { 'post.steps.vig.strength': 0.6 } } } },
    { name: 'far', position: [0, 0, 9], components: { camera: { target: [0, 0, 0] } } }
  ], { duration: 4, tracks: [{ object: 'near', component: 'volume', property: 'post.steps.vig.strength', keys: [{ t: 2, value: 0.9 }, { t: 4, value: 0.9 }] }] })

  it('ranks the four levels: keys, the camera volume, the global volume, the base', () => {
    const doc = priority()
    expect(vig(at(doc, null, null).raw)).toBe(0.4)                    // global volume over the base (0.3)
    expect(vig(at(doc, null, 'near').raw)).toBe(0.6)                  // the camera's volume over the global one
    expect(vig(at(doc, 3, 'near').raw)).toBe(0.9)                     // keys over the camera's volume
    expect(vig(at(doc, 3, 'far').raw)).toBe(0.4)                      // another camera: neither its volume nor its keys
    const bare = doc3([{ name: 'x' }])
    expect(vig(at(bare, 0, null).raw)).toBe(0.3)                      // nothing: the base as it is
  })

  it('gives a camera volume only to pictures from that camera, and a key the same key', () => {
    const doc = priority()
    expect(at(doc, 3, 'near').key).not.toBe(at(doc, 3, 'far').key)
    expect(at(doc, 3, 'near').key).toBe(at(doc, 3.5, 'near').key)
    expect(at(doc, 3, 'far').extraSet).toEqual({})
  })

  it('patches a base light with a light child of the global volume and adds the other lights', () => {
    const doc = doc3([
      { name: '画面', components: { volume: { lookdev: 'b.lookdev.json' } }, children: [
        { name: 'sun', components: { light: { strength: 5 } } },
        { name: 'env', visible: false, components: { light: {} } }
      ] },
      { name: 'rig', position: [1, 0, 0], children: [{ name: 'lamp', position: [0, 2, 0], components: { light: { type: 'point', power: 3, color: '#ffffff' } } }] }
    ])
    const lights = lightsOf(at(doc, 0, null).raw)
    expect(lights.map(l => l.id)).toEqual(['sun', 'lamp'])
    expect(lights[0]).toMatchObject({ id: 'sun', type: 'sun', strength: 5, direction: [0, -1, 0] })
    expect(lights[1]).toMatchObject({ id: 'lamp', type: 'point', power: 3, position: [1, 2, 0] })
    checkLookdev(at(doc, 0, null).raw)
  })

  it('names the object and component behind an error, or the track', () => {
    const doc = doc3([
      { name: '画面', components: { volume: { lookdev: 'b.lookdev.json', set: { 'post.steps.nope.strength': 1 } } } }
    ])
    try { at(doc, 0, null); throw new Error('did not throw') } catch (e) {
      expect(e).toBeInstanceOf(SceneLookError)
      expect((e as SceneLookError).field).toBe('画面 上的 volume.set["post.steps.nope.strength"]')
    }
    const keyed = doc3([{ name: '画面', components: { volume: { lookdev: 'b.lookdev.json' } } }],
      { duration: 1, tracks: [{ object: '画面', component: 'volume', property: 'post.steps.vig.strength', keys: [{ t: 0, value: [1, 2] }] }] })
    try { at(keyed, 0, null); throw new Error('did not throw') } catch (e) {
      expect((e as SceneLookError).field).toBe('轨道 画面 · volume.post.steps.vig.strength')
    }
  })

  it('composes a converted version 2 scene as version 2 did, at every moment', () => {
    const v2 = {
      bowerbird: 'scene', version: 2, name: 'route', coordinates: 'gltf',
      lookdev: { base: 'b.lookdev.json', lights: [{ id: 'sun', direction: [0.2, -1, 0.1] }], set: { 'post.steps.vig.strength': 0.4 } },
      items: [{ name: 'walker', file: 'p.glb' }],
      cameras: { wide: { position: [0, 4, 10], target: [0, 1, 0] }, follow: { position: [0, 2, 6], target: [0, 1, 0] } },
      timeline: {
        duration: 6,
        tracks: [
          { lookdev: 'lights.sun.direction', keys: [{ t: 0, value: [0.2, -1, 0.1] }, { t: 6, value: [-0.2, -1, 0.3] }] },
          { lookdev: 'post.steps.vig.radius', interp: 'step', keys: [{ t: 0, value: 0.8 }, { t: 4, value: 0.6 }] }
        ],
        shots: [{ name: 'a', camera: 'wide', from: 0, to: 2 }, { name: 'b', camera: 'follow', from: 2, to: 4, set: { 'post.steps.vig.strength': 0.7 } }]
      }
    }
    const old = parseScene(JSON.stringify(v2))
    const read = readScene(v2, 'scenes/dock.scene.json')
    const ix = indexObjects(read.doc)
    for (const t of [0, 1, 2, 2.5, 3.9, 4, 5, 6]) {
      const s = evaluateScene(old, t)
      const shot = s.shot ? old.timeline!.shots.find(x => x.name === s.shot) : undefined
      const keys = Object.fromEntries(Object.entries(s.set).filter(([k]) => !(k in old.lookdev!.set) && !(shot?.set && k in shot.set)))
      const before = composeLookdev(base(), old.lookdev!, { ...opts, extraSet: { ...(shot?.set ?? {}), ...keys } })
      const cam = s.camera === null ? null : [...read.origins!].find(([, o]) => o.kind === 'camera' && o.name === s.camera)![0]
      expect(momentLook(read.doc, ix, t, cam, b, { scenePath: 'scenes/dock.scene.json' }).raw, `at ${t}`).toEqual(before)
    }
  })
})

describe('baseSetValue', () => {
  it('reads a value of the base, a defaulted light field, in the scene coordinates', () => {
    expect(baseSetValue(base(), 'post.steps.vig.strength', 'gltf')).toBe(0.3)
    expect(baseSetValue(base(), 'lights.sun.strength', 'gltf')).toBe(2)
    expect(baseSetValue(base(), 'lights.sun.direction', 'gltf')).toEqual([0, -1, 0])
    expect(baseSetValue(base(), 'post.steps.nope.strength', 'gltf')).toBeUndefined()
    expect(baseSetValue(base(), 'lights.sun', 'gltf')).toBeUndefined()
  })
})
