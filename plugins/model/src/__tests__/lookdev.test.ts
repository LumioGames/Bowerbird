/**
 * LookDev documents (ADR-075): the check names the field that is wrong, rules match by file / path / tag /
 * material, coordinates and units convert into three.js space, thumbnails drop the screen-wide steps, and the
 * server names the files a thumbnail depends on.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkLookdev, parseLookdev, referencedFiles, resolvePath, LookdevError, PRESET_VALUES, SURFACE_FIELDS, POST_FIELDS, BACKGROUND_FIELDS } from '@bowerbird/three-kit/shared/lookdev/format'
import { azElFromDir, dirFromAzEl, fromThreeDir, globMatch, matches, toThreeDir, toThreePos, blenderPowerToIntensity } from '@bowerbird/three-kit/shared/lookdev/space'
import { builtinDoc, builtinJson, BUILTIN_IDS, forThumbnail, legacyEnvironment, settingToId } from '@bowerbird/three-kit/shared/lookdev/builtin'
import { renderInputs } from '@bowerbird/three-kit/server/render-inputs'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { en, zh } from '../web/i18n'

const base = { bowerbird: 'lookdev', version: 1, name: 't' }

function fails(doc: unknown): LookdevError {
  try { checkLookdev(doc) } catch (e) { if (e instanceof LookdevError) return e; throw e }
  throw new Error('accepted')
}

/** The daytime look from an in-house game project, migrated as the user docs show (docs/lookdev.md). */
const dayLook = {
  ...base,
  name: '白天晴天',
  space: 'gamma',
  coordinates: 'gltf',
  lights: [
    { id: 'sky', type: 'hemisphere', sky: '#FFFBF2', ground: '#BCC79E', strength: 0.74 },
    { id: 'sun', type: 'sun', color: '#FFEFD2', strength: 1.15, direction: [0.42, -1, -0.3] }
  ],
  shading: {
    default: {
      shader: { file: 'project-look.glsl', entry: 'projectShade', inputs: ['baseColor', 'normal', 'viewDir'], space: 'gamma' },
      params: {
        projectHemiSky: { from: 'sky.sky' }, projectHemiGround: { from: 'sky.ground' }, projectHemiI: { from: 'sky.strength' },
        projectSunColor: { from: 'sun.color' }, projectSunI: { from: 'sun.strength' }, projectSunDir: { from: 'sun.direction' },
        projectDiffuse: [0.92, 0.92, 0.948], projectEmissive: 0.18, projectSpecular: 0.08, projectSpecPower: 24
      }
    },
    rules: [{ match: { file: 'boat*' }, params: { projectDiffuse: [1, 1, 1.03], projectEmissive: 0.22 } }]
  },
  post: {
    preset: 'babylon',
    values: {
      samples: 4, bloomEnabled: true, bloomThreshold: 0.99, bloomWeight: 0.32, bloomKernel: 64, bloomScale: 0.5,
      exposure: 1.1, contrast: 1.04, toneMappingEnabled: false,
      vignetteEnabled: true, vignetteWeight: 0.7, vignetteStretch: 0.5, vignetteColor: '#0D383D', vignetteCameraFov: 0.6,
      colorCurvesEnabled: true, globalSaturation: 10, sharpenEnabled: true, edgeAmount: 0.18
    }
  },
  background: { type: 'shader', shader: { file: 'project-sky.glsl', entry: 'projectSky', inputs: ['viewDir'], space: 'gamma' } }
}

describe('checking a document', () => {
  it('accepts the migrated daytime look and fills defaults', () => {
    const d = checkLookdev(dayLook)
    expect(d.space).toBe('gamma')
    expect(d.lights.map(l => l.id)).toEqual(['sky', 'sun'])
    expect(d.lights[1]).toMatchObject({ enabled: true, follow: 'world', shadow: false })
    expect('preset' in d.post && d.post.values.bloomThreshold).toBe(0.99)
    expect('preset' in d.post && d.post.values.fxaaEnabled).toBe(PRESET_VALUES.babylon.fxaaEnabled!.def)
    expect(referencedFiles(d).sort()).toEqual(['project-look.glsl', 'project-sky.glsl'])
  })

  it('names the field that is wrong, and why', () => {
    expect(fails({ ...base, bowerbird: 'look' })).toMatchObject({ field: 'bowerbird', code: 'notLookdev' })
    expect(fails({ ...base, version: 2 })).toMatchObject({ field: 'version', code: 'version' })
    expect(fails({ ...base, colour: 1 })).toMatchObject({ field: 'colour', code: 'unknownField' })
    expect(fails({ ...base, lights: [{ id: 'a', type: 'sun' }] })).toMatchObject({ field: 'lights[0].direction', code: 'required' })
    expect(fails({ ...base, lights: [{ id: 'a', type: 'sun', direction: [0, -1] }] })).toMatchObject({ field: 'lights[0].direction', code: 'type' })
    expect(fails({ ...base, lights: [{ id: 'a', type: 'sun', direction: [0, -1, 0], color: 'red' }] })).toMatchObject({ field: 'lights[0].color', code: 'type' })
    expect(fails({ ...base, lights: [{ id: 'a', type: 'laser' }] })).toMatchObject({ field: 'lights[0].type', code: 'enum' })
    expect(fails({ ...base, lights: [{ id: 'a', type: 'hemisphere', sky: '#FFFFFF', ground: '#000000' }, { id: 'a', type: 'hemisphere', sky: '#FFFFFF', ground: '#000000' }] }))
      .toMatchObject({ field: 'lights[1].id', code: 'duplicateId' })
    expect(fails({ ...base, post: { steps: [{ type: 'exposure', ev: 99 }] } })).toMatchObject({ field: 'post.steps[0].ev', code: 'range' })
    expect(fails({ ...base, post: { steps: [{ type: 'glow' }] } })).toMatchObject({ field: 'post.steps[0].type', code: 'enum' })
    expect(fails({ ...base, post: { preset: 'babylon', values: { bloomThreshhold: 1 } } })).toMatchObject({ field: 'post.values.bloomThreshhold', code: 'unknownField' })
    expect(fails({ ...base, shading: { rules: [{ match: {} }] } })).toMatchObject({ field: 'shading.rules[0].match', code: 'required' })
    expect(fails({ ...base, shading: { default: { shader: { file: 'a.glsl', entry: 'f', inputs: ['albedo'] } } } })).toMatchObject({ field: 'shading.default.shader.inputs[0]', code: 'enum' })
  })

  it('checks light bindings against the lights of the document', () => {
    const doc = structuredClone(dayLook)
    doc.shading.default.params.projectSunDir = { from: 'moon.direction' }
    expect(fails(doc)).toMatchObject({ field: 'shading.default.params.projectSunDir.from', code: 'unknownLight' })
    doc.shading.default.params.projectSunDir = { from: 'sky.direction' }
    expect(fails(doc)).toMatchObject({ code: 'unknownLightField' })
  })

  it('refuses tone mapping and built-in PBR in a gamma LookDev', () => {
    expect(fails({ ...base, space: 'gamma', shading: { default: { shader: 'unlit' } }, post: { steps: [{ type: 'tonemap', mode: 'aces' }] } })).toMatchObject({ field: 'post.steps[0].mode', code: 'enum' })
    expect(fails({ ...base, space: 'gamma' })).toMatchObject({ field: 'shading.default.shader', code: 'enum' })
  })

  it('a shadow may be a set of settings (ADR-113): shadow stays a boolean, shadowMap carries size, extent, center', () => {
    const sun = (shadow: unknown) => ({ ...base, lights: [{ id: 's', type: 'sun', direction: [0, -1, 0], ...(shadow === undefined ? {} : { shadow }) }] })
    expect(checkLookdev(sun(undefined)).lights[0]).toMatchObject({ shadow: false, shadowMap: { size: 2048 } })
    expect(checkLookdev(sun(false)).lights[0]).toMatchObject({ shadow: false, shadowMap: { size: 2048 } })
    expect(checkLookdev(sun(true)).lights[0]).toMatchObject({ shadow: true, shadowMap: { size: 2048 } })
    expect(checkLookdev(sun({})).lights[0]).toMatchObject({ shadow: true, shadowMap: { size: 2048 } })
    const s = checkLookdev(sun({ size: 4096, extent: 6, center: [0, 1, 0] })).lights[0]
    expect(s).toMatchObject({ shadow: true, shadowMap: { size: 4096, extent: 6, center: [0, 1, 0] } })
    expect((s as { shadowMap: object }).shadowMap).toEqual({ size: 4096, extent: 6, center: [0, 1, 0] })
    expect(fails(sun({ size: 3000 }))).toMatchObject({ field: 'lights[0].shadow.size', code: 'enum', detail: { allowed: '512, 1024, 2048, 4096, 8192' } })
    expect(fails(sun({ size: '4096' }))).toMatchObject({ field: 'lights[0].shadow.size', code: 'enum' })
    expect(fails(sun({ extent: 0 }))).toMatchObject({ field: 'lights[0].shadow.extent', code: 'range' })
    expect(fails(sun({ center: [0, 0] }))).toMatchObject({ field: 'lights[0].shadow.center', code: 'type' })
    expect(fails(sun({ bias: 0.1 }))).toMatchObject({ field: 'lights[0].shadow.bias', code: 'unknownField' })
    expect(fails(sun('soft'))).toMatchObject({ field: 'lights[0].shadow', code: 'type' })
    const point = checkLookdev({ ...base, lights: [{ id: 'p', type: 'point', position: [0, 1, 0], shadow: { size: 512 } }] }).lights[0]
    expect(point).toMatchObject({ shadow: true, shadowMap: { size: 512 } })
    const spot = checkLookdev({ ...base, lights: [{ id: 'p', type: 'spot', position: [0, 1, 0], direction: [0, -1, 0], shadow: { extent: 2 } }] }).lights[0]
    expect(spot).toMatchObject({ shadow: true, shadowMap: { size: 2048, extent: 2 } })
    expect(fails({ ...base, lights: [{ id: 'h', type: 'hemisphere', sky: '#FFFFFF', ground: '#000000', shadow: true }] })).toMatchObject({ field: 'lights[0].shadow', code: 'unknownField' })
  })

  it('a post step may carry an id (ADR-113), used once', () => {
    const d = checkLookdev({ ...base, post: { steps: [{ type: 'exposure', ev: 1, id: 'expo' }, { type: 'color', id: 'grade' }, { type: 'tonemap' }] } })
    const steps = (d.post as { steps: Array<{ id?: string }> }).steps
    expect(steps.map(s => s.id)).toEqual(['expo', 'grade', undefined])
    expect('id' in steps[2]!).toBe(false)
    expect(fails({ ...base, post: { steps: [{ type: 'exposure', id: 'a' }, { type: 'tonemap', id: 'a' }] } })).toMatchObject({ field: 'post.steps[1].id', code: 'duplicateStepId', detail: { id: 'a' } })
    const twice = fails({ ...base, post: { steps: [{ type: 'exposure', id: 'a' }, { type: 'tonemap', id: 'a' }] } })
    expect(describeLookdevError(twice, zh)).toBe(' 的 post.steps[1].id：后期步骤的 id「a」重复了')
    expect(describeLookdevError(twice, en)).toBe(', post.steps[1].id: Post step id "a" is used twice')
    expect(fails({ ...base, post: { steps: [{ type: 'exposure', id: '' }] } })).toMatchObject({ field: 'post.steps[0].id', code: 'type' })
    expect(fails({ ...base, post: { steps: [{ type: 'exposure', id: 3 }] } })).toMatchObject({ field: 'post.steps[0].id', code: 'type' })
  })

  it('reports text that is not JSON', () => {
    expect(() => parseLookdev('{ "bowerbird": ')).toThrow(LookdevError)
  })

  it('has six built-in presets in the same format', () => {
    for (const id of BUILTIN_IDS) {
      const d = builtinDoc(id, id)
      expect(d.space).toBe('linear')
      expect(d.lights[0]).toMatchObject({ type: 'environment', hdr: `builtin:${id}` })
      expect(referencedFiles(d)).toEqual([])
    }
    expect(builtinJson('studio', 'x').post).toEqual({ steps: [{ type: 'antialias', samples: 4 }, { type: 'exposure', ev: 0 }, { type: 'tonemap', mode: 'aces' }] })
  })

  it('validates generic resolution (height or scale + filter), depth/normal post inputs, and time across surface/post/background', () => {
    const withHeight = checkLookdev({
      ...base,
      resolution: { height: 216, filter: 'nearest' },
      shading: { default: { shader: { file: 'water.glsl', entry: 'water', inputs: ['baseColor', 'normal', 'viewDir', 'time'] } } },
      post: {
        steps: [
          { type: 'shader', shader: { file: 'outline.glsl', entry: 'outline', inputs: ['source', 'depth', 'normal', 'uv', 'resolution', 'time'] } },
          { type: 'exposure', ev: 0 }
        ]
      },
      background: { type: 'shader', shader: { file: 'sky.glsl', entry: 'sky', inputs: ['viewDir', 'uv', 'resolution', 'time'] } }
    })
    expect(withHeight.resolution).toEqual({ enabled: true, height: 216, filter: 'nearest' })
    expect(referencedFiles(withHeight).sort()).toEqual(['outline.glsl', 'sky.glsl', 'water.glsl'])

    // scale mode defaults filter to 'linear'
    const withScale = checkLookdev({
      ...base,
      resolution: { scale: 0.5, enabled: false },
      post: { preset: 'babylon', values: {} }
    })
    expect(withScale.resolution).toEqual({ enabled: false, scale: 0.5, filter: 'linear' })

    // strict validation errors on resolution
    expect(fails({ ...base, resolution: {} })).toMatchObject({ field: 'resolution', code: 'resolutionConflict' })
    expect(fails({ ...base, resolution: { height: 216, scale: 0.5 } })).toMatchObject({ field: 'resolution', code: 'resolutionConflict' })
    expect(fails({ ...base, resolution: { height: 216.5 } })).toMatchObject({ field: 'resolution.height', code: 'type' })
    expect(fails({ ...base, resolution: { height: 0 } })).toMatchObject({ field: 'resolution.height', code: 'range' })
    expect(fails({ ...base, resolution: { height: 9999 } })).toMatchObject({ field: 'resolution.height', code: 'range' })
    expect(fails({ ...base, resolution: { scale: 0.05 } })).toMatchObject({ field: 'resolution.scale', code: 'range' })
    expect(fails({ ...base, resolution: { scale: 3 } })).toMatchObject({ field: 'resolution.scale', code: 'range' })
    expect(fails({ ...base, resolution: { height: 720, filter: 'cubic' } })).toMatchObject({ field: 'resolution.filter', code: 'enum' })
    expect(fails({ ...base, resolution: { height: 720, width: 1280 } })).toMatchObject({ field: 'resolution.width', code: 'unknownField' })
    expect(fails({ ...base, post: { steps: [{ type: 'shader', shader: { file: 'a.glsl', entry: 'f', inputs: ['shadow'] } }] } })).toMatchObject({ field: 'post.steps[0].shader.inputs[0]', code: 'enum' })
  })
})

describe('paths, settings', () => {
  it('resolves paths against the document, `/` from the library root', () => {
    expect(resolvePath('art/look/day.lookdev.json', 'project.glsl')).toBe('art/look/project.glsl')
    expect(resolvePath('art/look/day.lookdev.json', '../hdr/sky.hdr')).toBe('art/hdr/sky.hdr')
    expect(resolvePath('art/look/day.lookdev.json', '/env/a.hdr')).toBe('env/a.hdr')
  })
  it('turns a setting into a preset id; the old environment names are the built-ins', () => {
    expect(settingToId('')).toBe('builtin:studio')
    expect(settingToId('looks/day.lookdev.json')).toBe('lib:looks/day.lookdev.json')
    expect(settingToId('builtin:night')).toBe('builtin:night')
    expect(settingToId('acme:toon')).toBe('acme:toon')
    expect(legacyEnvironment('sunset')).toBe('builtin:sunset')
    expect(legacyEnvironment('asset:1')).toBeNull()
  })
})

describe('matching rules', () => {
  const t = { file: 'boat-lv4.glb', path: 'props/boats/boat-lv4.glb', tags: ['船', 'Prop'], material: 'Hull_Wood' }
  it('globs with * and ? only, whole string, any case', () => {
    expect(globMatch('boat*', 'Boat-lv4.glb')).toBe(true)
    expect(globMatch('boat?lv4.glb', 'boat-lv4.glb')).toBe(true)
    expect(globMatch('boat', 'boat-lv4.glb')).toBe(false)
    expect(globMatch('a.b', 'axb')).toBe(false)
  })
  it('needs every condition given; a path without wildcards is a folder', () => {
    expect(matches({ file: 'boat*' }, t)).toBe(true)
    expect(matches({ path: 'props/boats' }, t)).toBe(true)
    expect(matches({ path: 'props/boat' }, t)).toBe(false)
    expect(matches({ path: 'props/*/boat-*.glb' }, t)).toBe(true)
    expect(matches({ tag: 'prop' }, t)).toBe(true)
    expect(matches({ material: 'hull_*' }, t)).toBe(true)
    expect(matches({ file: 'boat*', material: 'Sail*' }, t)).toBe(false)
  })
})

describe('coordinates and units', () => {
  it('converts directions and positions into three.js space', () => {
    expect(toThreeDir([0, 0, 1], 'blender')).toEqual([0, 1, -0])
    expect(toThreeDir([0, 1, 0], 'blender')).toEqual([0, 0, -1])
    expect(toThreeDir([0.42, -1, -0.3], 'babylon')).toEqual([0.42, -1, 0.3])
    expect(toThreeDir([1, 0, 0], 'unreal')).toEqual([0, 0, -1])
    expect(toThreePos([100, 200, 300], 'unreal')).toEqual([2, 3, -1])
    for (const c of ['blender', 'gltf', 'unity', 'babylon', 'unreal'] as const) {
      expect(fromThreeDir(toThreeDir([0.3, -0.5, 0.8], c), c).map(v => +v.toFixed(6))).toEqual([0.3, -0.5, 0.8])
    }
  })
  it('a point light in watts is radiant intensity P / 4π', () => {
    expect(blenderPowerToIntensity(4 * Math.PI)).toBeCloseTo(1)
  })
  it('the dial and the direction agree', () => {
    const { az, el } = azElFromDir(dirFromAzEl(40, 42))
    expect(az).toBeCloseTo(40)
    expect(el).toBeCloseTo(42)
  })
})

describe('thumbnails (ADR-075 §11)', () => {
  it('drop the background and the screen-wide steps', () => {
    const t = forThumbnail(dayLook)
    expect(t.background).toEqual({ type: 'transparent' })
    expect((t.post as { values: Record<string, unknown> }).values).toMatchObject({ bloomEnabled: false, sharpenEnabled: false, vignetteEnabled: false, exposure: 1.1 })
    const s = forThumbnail({ ...base, post: { steps: [{ type: 'bloom' }, { type: 'exposure', ev: 1 }, { type: 'vignette' }, { type: 'tonemap' }] } })
    expect((s.post as { steps: Array<{ type: string }> }).steps.map(x => x.type)).toEqual(['exposure', 'tonemap'])
    expect(() => checkLookdev(t)).not.toThrow()
  })

  it('depend on the preview look and its files only when thumbnails are not the studio', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-lookdev-'))
    fs.writeFileSync(path.join(dir, 'day.lookdev.json'), JSON.stringify({ ...dayLook, shading: { ...dayLook.shading, default: { ...dayLook.shading.default, params: { ...dayLook.shading.default.params, projectRamp: { texture: '../tex/ramp.png' } } } } }))
    const files: Record<string, string> = { 'look/day.lookdev.json': path.join(dir, 'day.lookdev.json') }
    // as the kernel reads them (core settingsReader): a key the manifest declares `scope: library` comes from the
    // library's values, else its default; any other key is not the library's (read on this machine, here: nothing)
    const props = (JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as { bowerbird: { contributes: { settings: { properties: Record<string, { scope?: string; default?: unknown }> } } } })
      .bowerbird.contributes.settings.properties
    const settings = (v: Record<string, unknown>) => {
      const get = <T,>(k: string) => (props[k]?.scope === 'library' && v[k] !== undefined ? v[k] : props[k]?.default) as T
      return { get, all: () => Object.fromEntries(Object.keys(props).map(k => [k, get(k)])) }
    }
    const library = {
      getByPath: async (p: string) => (files[p] ? { id: p } : null),
      filePath: async (id: string) => files[id] ?? null
    } as never
    expect(await renderInputs({ settings: settings({}), library }, 'm/a.glb')).toEqual([])
    // the old switch (ADR-114 §2): true reads as preview, false as the default; an explicit `thumbnails` wins
    expect(await renderInputs({ settings: settings({ thumbnailLookdev: true }), library }, 'm/a.glb')).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:studio' }])
    expect(await renderInputs({ settings: settings({ thumbnailLookdev: false }), library }, 'm/a.glb')).toEqual([])
    expect(await renderInputs({ settings: settings({ thumbnailLookdev: true, thumbnails: 'studio' }), library }, 'm/a.glb')).toEqual([])
    expect(await renderInputs({ settings: settings({ thumbnails: 'full' }), library }, 'm/a.glb')).toEqual([{ value: 'thumbnails:full' }, { value: 'look:builtin:studio' }])
    // the older `defaultEnvironment` (ADR-075): the built-in preset of the same name, unless `lookdev` is written
    expect(await renderInputs({ settings: settings({ thumbnails: 'full', defaultEnvironment: 'night' }), library }, 'm/a.glb')).toEqual([{ value: 'thumbnails:full' }, { value: 'look:builtin:night' }])
    expect(await renderInputs({ settings: settings({ thumbnails: 'full', defaultEnvironment: 'night', lookdev: 'builtin:sunset' }), library }, 'm/a.glb')).toEqual([{ value: 'thumbnails:full' }, { value: 'look:builtin:sunset' }])
    expect(await renderInputs({ settings: settings({ thumbnailLookdev: true, lookdev: 'look/day.lookdev.json' }), library }, 'm/a.glb')).toEqual([
      { value: 'thumbnails:preview' },
      { value: 'look:lib:look/day.lookdev.json' },
      { path: 'look/day.lookdev.json' },
      { path: 'look/project-look.glsl' },
      { path: 'tex/ramp.png' },
      { path: 'look/project-sky.glsl' }
    ])
  })
})

describe('the published JSON Schema (lookdev.schema.json)', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../lookdev.schema.json'), 'utf8'))
  const consts = (list: Array<{ properties: { type: { const: string } } }>) => list.map(x => x.properties.type.const)
  it('lists the same lights, post steps and backgrounds as the checker', () => {
    expect(consts(schema.properties.lights.items.oneOf)).toEqual(['environment', 'hemisphere', 'sun', 'point', 'spot'])
    expect(consts(schema.properties.post.oneOf[0].properties.steps.items.oneOf)).toEqual(['antialias', 'bloom', 'exposure', 'tonemap', 'color', 'lut', 'vignette', 'sharpen', 'shader', 'part'])
    expect(consts(schema.properties.background.oneOf)).toEqual(['environment', 'color', 'transparent', 'shader'])
    expect(schema.properties.post.oneOf[1].properties.preset.enum).toEqual(Object.keys(PRESET_VALUES))
    expect(Object.keys(schema.properties)).toEqual(['bowerbird', 'version', 'name', 'space', 'coordinates', 'resolution', 'lights', 'shading', 'post', 'background'])
  })
  it('names the same surface, post, background fields and resolution schema as the checker', () => {
    const shader = schema.properties.shading.properties.default.properties.shader.oneOf[1]
    expect(shader.properties.inputs.items.enum).toEqual(Object.keys(SURFACE_FIELDS))
    const postShader = schema.properties.post.oneOf[0].properties.steps.items.oneOf.find((s: { properties: { type: { const: string } } }) => s.properties.type.const === 'shader')
    expect(postShader.properties.shader.properties.inputs.items.enum).toEqual(Object.keys(POST_FIELDS))
    const bgShader = schema.properties.background.oneOf.find((b: { properties: { type: { const: string } } }) => b.properties.type.const === 'shader')
    expect(bgShader.properties.shader.oneOf[0].properties.inputs.items.enum).toEqual(Object.keys(BACKGROUND_FIELDS))
    expect(schema.properties.resolution).toEqual({ $ref: '#/$defs/resolution' })
    expect(schema.$defs.resolution.oneOf[0].properties.height).toMatchObject({ type: 'integer', minimum: 1, maximum: 4096 })
    expect(schema.$defs.resolution.oneOf[1].properties.scale).toMatchObject({ type: 'number', minimum: 0.1, maximum: 2 })
  })
  it('describes the shadow settings and the post step id like the checker (ADR-113)', () => {
    const lights = schema.properties.lights.items.oneOf as Array<{ properties: Record<string, { oneOf?: unknown[]; $ref?: string }> & { type: { const: string } } }>
    for (const type of ['sun', 'point', 'spot']) {
      expect(lights.find(l => l.properties.type.const === type)!.properties.shadow, type).toEqual({ $ref: '#/$defs/shadow' })
    }
    for (const type of ['environment', 'hemisphere']) expect(lights.find(l => l.properties.type.const === type)!.properties.shadow, type).toBeUndefined()
    const shadow = schema.$defs.shadow
    expect(shadow.oneOf[0]).toMatchObject({ type: 'boolean', default: false })
    const settings = shadow.oneOf[1]
    const sun = (s: unknown) => fails({ ...base, lights: [{ id: 's', type: 'sun', direction: [0, -1, 0], shadow: s }] }).detail.allowed
    expect(Object.keys(settings.properties).join(', ')).toBe(sun({ zzz: 1 }))
    expect(settings.properties.size.enum.join(', ')).toBe(sun({ size: 3 }))
    expect(settings.properties.size.default).toBe(2048)
    expect(settings.properties.extent).toMatchObject({ type: 'number', exclusiveMinimum: 0 })
    const steps = schema.properties.post.oneOf[0].properties.steps.items.oneOf as Array<{ properties: Record<string, unknown> & { type: { const: string } } }>
    for (const s of steps) expect(s.properties.id, s.properties.type.const).toEqual({ $ref: '#/$defs/stepId' })
    expect(schema.$defs.stepId).toMatchObject({ type: 'string', minLength: 1 })
  })
})
