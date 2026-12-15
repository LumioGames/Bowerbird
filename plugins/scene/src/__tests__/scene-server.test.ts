/**
 * Server side of scenes of every version (ADR-113, ADR-114, ADR-115): relations (models, bases, files the looks use,
 * animation files), problems found at probe time, summary / tech / analysis, and the render inputs that follow the
 * asset's own preview look. Version 1 and 2 files are read as the objects they become; version 3 is read as written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { LocalizedMessage } from '@bowerbird/schema'
import { sceneHandler, type SceneHandlerContext } from '../server/scene'
import { modelSettings } from '../server/settings'
import { renderInputs } from '@bowerbird/three-kit/server/render-inputs'
import type { ComponentDecl } from '../shared/v3/components'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-scene-server-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const lookdev = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  bowerbird: 'lookdev', version: 1, name: 'day', coordinates: 'gltf',
  lights: [
    { id: 'env', type: 'environment', hdr: '../hdr/sky.hdr', strength: 1 },
    { id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2, direction: [0, -1, 0], shadow: true }
  ],
  shading: { default: { shader: 'pbr', params: {} }, rules: [] },
  post: { steps: [{ type: 'antialias', samples: 4 }, { type: 'lut', file: 'ramp.cube' }] },
  background: { type: 'color', color: '#112233' },
  ...over
})

const v1 = {
  bowerbird: 'scene', version: 1,
  items: [{ name: 'boy', file: '../models/boy.glb', clip: 'idle' }, { file: 'models/shore.glb' }],
  cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } }
}

const v2 = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  bowerbird: 'scene', version: 2, name: 'dock', coordinates: 'gltf',
  lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', strength: 5 }], set: { 'background.color': '#223344' } },
  defaults: { camera: 'main', time: 1.5 },
  items: [
    { name: 'boy', file: '../models/boy.glb', clip: 'walk', clipFile: '../models/boy@walk.glb' },
    { name: 'shore', file: '../models/shore.glb' },
    { name: 'again', file: '../models/boy.glb' }
  ],
  cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } },
  timeline: {
    duration: 8, fps: 30,
    tracks: [{ item: 'shore', actions: [{ clip: 'sway', clipFile: '/models/shore@sway.glb', from: 0, to: 4 }, { clip: 'x', clipFile: '../models/boy@walk.glb', from: 4, to: 8 }] }],
    shots: [{ name: '开场', camera: 'main', from: 0, to: 4 }, { name: '收尾', camera: 'main', from: 4, to: 8 }]
  },
  ...over
})

const v3 = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  bowerbird: 'scene', version: 3, name: 'dock', coordinates: 'gltf',
  defaults: { camera: '镜头/main', time: 1.5 },
  objects: [
    { name: '画面', components: { volume: { lookdev: '../look/day.lookdev.json', set: { 'background.color': '#223344' } } }, children: [{ name: 'sun', components: { light: { strength: 5 } } }] },
    { name: 'boy', components: { model: { file: '../models/boy.glb' }, animator: { clip: 'walk', clipFile: '../models/boy@walk.glb' } } },
    { name: 'shore', components: { model: { file: '../models/shore.glb' }, animator: {} } },
    { name: '镜头', children: [
      { name: 'main', position: [0, 2, 5], components: { camera: { target: [0, 0, 0] } } },
      { name: 'close', position: [0, 1, 2], components: { camera: { target: [0, 1, 0] }, volume: { lookdev: '../look/night.lookdev.json', set: { 'background.color': '#000000' } } } },
      { name: 'wide', position: [0, 4, 9], components: { camera: { target: [0, 0, 0] }, volume: { set: { 'background.color': '#445566' } } } }
    ] }
  ],
  timeline: {
    duration: 8, fps: 30,
    tracks: [{ object: 'shore', component: 'animator', clips: [{ clip: 'sway', clipFile: '/models/shore@sway.glb', from: 0, to: 4 }] }],
    shots: [{ name: '开场', camera: '镜头/main', from: 0, to: 4 }]
  },
  ...over
})

const SCENE = 'scenes/dock.scene.json'

/** A library with these LookDev files (by library path). */
const files: Record<string, string> = {}
const put = (rel: string, content: unknown): void => {
  const f = path.join(dir, rel.replace(/\//g, '_'))
  fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content))
  files[rel] = f
}
put('look/day.lookdev.json', lookdev())
put('look/night.lookdev.json', lookdev({ lights: [{ id: 'env', type: 'environment', hdr: 'builtin:night', strength: 1 }, { id: 'sun', type: 'sun', color: '#CCCCFF', strength: 1, direction: [0, -1, 0] }], post: { steps: [] } }))
const library = { getByPath: async (p: string) => (files[p] ? { id: p } : null), filePath: async (id: string) => files[id] ?? null } as never
const settings = (v: Record<string, unknown>) => ({ get: <T,>(k: string) => v[k] as T, all: () => v })

const handler = (v: Record<string, unknown> = {}, components: ComponentDecl[] = [], lib: unknown = library) =>
  sceneHandler({ settings: settings(v) as never, library: lib as never, components: () => components } satisfies SceneHandlerContext)
let n = 0
const sceneAsset = (content: unknown, at = SCENE) => {
  const name = path.basename(at)
  const f = path.join(dir, `s${n++}-${name}`)
  fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content))
  return { path: at, name, absPath: f, read: async () => fs.readFileSync(f) } as never
}
const probe = (content: unknown, h = handler()) => h.probe!(sceneAsset(content))
const paths = (p: { relations?: Array<{ path: string }> }) => p.relations!.map(r => r.path)

describe('relations', () => {
  const EXPECT = [
    'models/boy.glb', 'models/shore.glb',
    'look/day.lookdev.json', 'hdr/sky.hdr', 'look/ramp.cube',
    'models/boy@walk.glb', 'models/shore@sway.glb'
  ]

  it('version 2 lists models, the base, files the look uses and animation files, in that order, once per path', async () => {
    const p = await probe(v2())
    expect(p.relations).toEqual([
      { type: 'source', path: 'models/boy.glb', role: 'boy' },
      { type: 'source', path: 'models/shore.glb', role: 'shore' },
      { type: 'source', path: 'look/day.lookdev.json', role: '画面设定' },
      { type: 'source', path: 'hdr/sky.hdr', role: '画面设定用到的文件' },
      { type: 'source', path: 'look/ramp.cube', role: '画面设定用到的文件' },
      { type: 'source', path: 'models/boy@walk.glb', role: '动作 boy' },
      { type: 'source', path: 'models/shore@sway.glb', role: '动作 shore' }
    ])
  })

  it('version 3 lists the same files for the same scene, and the looks a camera brings', async () => {
    const p = await probe(v3())
    expect(paths(p)).toEqual([
      'models/boy.glb', 'models/shore.glb',
      'look/day.lookdev.json', 'look/night.lookdev.json',
      'hdr/sky.hdr', 'look/ramp.cube',
      'models/boy@walk.glb', 'models/shore@sway.glb'
    ])
    expect(p.relations!.find(r => r.path === 'look/night.lookdev.json')).toEqual({ type: 'source', path: 'look/night.lookdev.json', role: '画面设定' })
  })

  it('a version 3 scene without a camera look lists exactly what version 2 listed', async () => {
    const d = v3()
    ;(d.objects as Array<{ children?: unknown[] }>)[3]!.children!.splice(1, 2)
    expect(paths(await probe(d))).toEqual(EXPECT)
  })

  it('a built-in base has no base relation, and builtin: files are not relations', async () => {
    const p = await probe(v2({ lookdev: { base: 'builtin:studio', lights: [], set: {} } }))
    expect(paths(p)).toEqual(['models/boy.glb', 'models/shore.glb', 'models/boy@walk.glb', 'models/shore@sway.glb'])
  })

  it('a lib: base is a library file from the root, as the web reads it: its relation and the files its look uses', async () => {
    const p = await probe(v2({ lookdev: { base: 'lib:look/day.lookdev.json', lights: [], set: {} } }))
    expect(p.relations!.filter(r => r.role.startsWith('画面设定')).map(r => r.path)).toEqual(['look/day.lookdev.json', 'hdr/sky.hdr', 'look/ramp.cube'])
    // a plugin's preset has none
    const plugin = await probe(v2({ lookdev: { base: 'acme.looks:toon', lights: [], set: {} } }))
    expect(plugin.relations!.filter(r => r.role.startsWith('画面设定'))).toEqual([])
  })

  it('a file the scene itself writes (an added light\'s hdr) is relative to the scene, not to the base', async () => {
    const p = await probe(v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sky', type: 'environment', hdr: 'sky2.hdr' }, { id: 'env', hdr: '../hdr/night.hdr' }], set: {} } }))
    expect(p.relations!.filter(r => r.role === '画面设定用到的文件').map(r => r.path)).toEqual(['hdr/night.hdr', 'scenes/sky2.hdr', 'look/ramp.cube'])
  })

  it('a missing base is still a relation (the kernel reports it unresolved) and nothing is composed', async () => {
    const p = await probe(v2(), handler({}, [], { getByPath: async () => null, filePath: async () => null }))
    expect(paths(p)).toContain('look/day.lookdev.json')
    expect(paths(p)).not.toContain('hdr/sky.hdr')
  })

  it('a camera\'s own look that is missing is a relation too', async () => {
    const lib = { getByPath: async (p: string) => (p === 'look/day.lookdev.json' ? { id: p } : null), filePath: async (id: string) => files[id] ?? null }
    expect(paths(await probe(v3(), handler({}, [], lib)))).toContain('look/night.lookdev.json')
  })
})

describe('problems found at probe time', () => {
  it('names the scene file, the field and the cause when the look does not compose (version 2 file: its own field)', async () => {
    const d = v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', strength: 2 }, { id: 'nope', strength: 1 }], set: {} } })
    await expect(probe(d)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.lights\[1\]：底子 look\/day\.lookdev\.json 里没有灯 nope/)
    const retype = v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', type: 'point' }], set: {} } })
    await expect(probe(retype)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.lights\[0\]\.type：/)
    const set = v2({ lookdev: { base: '../look/day.lookdev.json', lights: [], set: { 'post.steps.nope.strength': 1 } } })
    await expect(probe(set)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.set\["post\.steps\.nope\.strength"\]：底子 look\/day\.lookdev\.json 里没有 post\.steps\.nope\.strength/)
    const invalid = v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', strength: -1 }], set: {} } })
    await expect(probe(invalid)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.lights\[0\]\.strength：合成后的画面设定不合格/)
  })

  it('the same problems in a version 3 file name the object and the component', async () => {
    const d = v3()
    ;(d.objects as Array<{ children?: unknown[] }>)[0]!.children!.push({ name: 'nope', components: { light: { strength: 1 } } })
    await expect(probe(d)).rejects.toThrow(/scenes\/dock\.scene\.json 的 画面\/nope 上的 light.*nope/)
  })

  it('a base that is not a valid LookDev says so, in the words the web uses (scene.err.look.badBase), and names the field', async () => {
    put('look/bad.lookdev.json', { bowerbird: 'nope' })
    const d = v2({ lookdev: { base: '../look/bad.lookdev.json', lights: [], set: {} } })
    await expect(probe(d)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.base：底子 look\/bad\.lookdev\.json 不是有效的画面设定（.+）$/)
    const d3 = v3()
    ;(d3.objects as Array<{ components?: { volume?: { lookdev?: string } } }>)[0]!.components!.volume!.lookdev = '../look/bad.lookdev.json'
    await expect(probe(d3)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 画面 上的 volume\.lookdev：底子 look\/bad\.lookdev\.json 不是有效的画面设定（.+）$/)
  })

  it('a value a camera\'s volume sets that the base does not have names that camera object', async () => {
    const d = v3()
    ;((d.objects as Array<{ children?: Array<{ components?: { volume?: { set?: Record<string, unknown> } } }> }>)[3]!.children![2]!.components!.volume!.set!)['resolution.height'] = 5
    await expect(probe(d)).rejects.toThrow(/scenes\/dock\.scene\.json 的 镜头\/wide 上的 volume\.set\["resolution\.height"\]：底子 look\/day\.lookdev\.json 里没有 resolution\.height/)
  })

  it('a light that is wrong inside a camera\'s own look is found as well', async () => {
    const d = v3()
    ;(d.objects as Array<{ children?: unknown[] }>)[0]!.children!.push({ name: 'moon', components: { light: { strength: 1 } } })
    // `moon` is a patch of the global look and the base has no such light; the camera with its own look gets it as an added light with no type
    await expect(probe(d)).rejects.toThrow(/scenes\/dock\.scene\.json 的 .*moon 上的 light/)
  })

  it('a base that exists but cannot be read is its own problem, not "missing"', async () => {
    const f = path.join(dir, 'broken.lookdev.json')
    fs.writeFileSync(f, 'not json {')
    const mk = (exists: boolean) => handler({}, [], { getByPath: async (p: string) => (exists && p === 'look/day.lookdev.json' ? { id: 'b' } : null), filePath: async () => f })
    await expect(mk(true).probe!(sceneAsset(v2()))).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.base：.*look\/day\.lookdev\.json.*读不出来/)
    await expect(mk(true).probe!(sceneAsset(v3()))).rejects.toThrow(/^scenes\/dock\.scene\.json 的 画面 上的 volume\.lookdev：.*look\/day\.lookdev\.json.*读不出来/)
    expect(paths(await mk(false).probe!(sceneAsset(v2())))).toContain('look/day.lookdev.json')
  })

  it('a file that is not JSON, and a version 3 file with a wrong field, each name the file', async () => {
    await expect(probe('{ nope')).rejects.toThrow(/^scenes\/dock\.scene\.json 不是合法的 JSON/)
    const d = v3()
    ;(d.objects as Array<{ components?: Record<string, unknown> }>)[1]!.components!.model = { file: 5 }
    await expect(probe(d)).rejects.toThrow(/scenes\/dock\.scene\.json.*boy 上的 model/)
  })

  it('a version 2 shot set or track on a light the base does not have passes the probe, as in 2020bf3 (it composes the file\'s own look only)', async () => {
    // day has only `sun`; the file patches sun; a shot sets `key` and a track keys `rim`: refused at their moments in the viewer, not here
    const d = v2()
    ;(d.timeline as { shots: Array<Record<string, unknown>> }).shots[1]!.set = { 'lights.key.strength': 3 }
    ;(d.timeline as { tracks: unknown[] }).tracks.push({ lookdev: 'lights.rim.strength', keys: [{ t: 0, value: 1 }] })
    expect(paths(await probe(d))).toContain('look/day.lookdev.json')
    // a light the file patches but the base lacks is still the file's own lookdev.lights[i]
    const own = v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'key', strength: 2 }], set: {} } })
    await expect(probe(own)).rejects.toThrow(/^scenes\/dock\.scene\.json 的 lookdev\.lights\[0\]：底子 look\/day\.lookdev\.json 里没有灯 key/)
  })

  it('a version 2 file the version 2 checker rejects keeps its error, with the file in front', async () => {
    await expect(probe({ ...v2(), items: [{ name: 'boy' }] })).rejects.toThrow(/^scenes\/dock\.scene\.json：items\[0\]/)
  })
})

describe('components of other plugins', () => {
  const emitter: ComponentDecl = {
    type: 'community.audio:emitter', plugin: 'community.audio', displayName: '音效点', icon: 'volume',
    fields: { type: 'object', additionalProperties: false, properties: { volume: { type: 'number', minimum: 0, maximum: 1 } } }, animatable: { volume: 'number' }
  }
  const withEmitter = (volume: unknown) => {
    const d = v3()
    ;(d.objects as Array<{ components?: Record<string, unknown> }>)[2]!.components!['community.audio:emitter'] = { volume }
    return d
  }

  it('a component of a plugin that is not enabled opens the scene and shows as a notice, not an error', async () => {
    const p = await probe(withEmitter(2))
    expect(p.analysis!.notices).toEqual(['组件 community.audio:emitter 来自没启用的插件 community.audio'])
    expect(p.tech).toMatchObject({ objects: 8, version: 3 })
  })

  it('once the plugin contributes it, the fields are checked and the object is named', async () => {
    const h = handler({}, [emitter])
    expect((await probe(withEmitter(0.5), h)).analysis!.notices).toBeUndefined()
    await expect(probe(withEmitter(2), h)).rejects.toThrow(/scenes\/dock\.scene\.json.*shore 上的 community\.audio:emitter.*volume.*不能大于 1/)
  })
})

describe('summary, tech and analysis', () => {
  it('summarises the same object tree and component reminder in Chinese and English', async () => {
    const s = await handler().summarize!(sceneAsset({
      bowerbird: 'scene', version: 3, name: 'dock', objects: [
        { name: 'boat', components: { model: { file: 'boat.glb' }, 'test.audio:player': {} } },
        { name: 'main', components: { camera: {} } }
      ]
    }))
    expect(s.text).toBe([
      'dock.scene.json（dock）：3D 场景 · 2 个物体 · 1 个模型 · 1 个镜头 · 坐标 gltf',
      '物体：', '  - boat：模型 boat.glb · test.audio:player', '  - main：镜头', '镜头：main',
      '提醒：组件 test.audio:player 来自没启用的插件 test.audio'
    ].join('\n'))
    expect(s.textI18n?.source).toBe(s.text)
    expect(s.textI18n?.translations.en).toBe([
      'dock.scene.json (dock) is a 3D scene with 2 objects, 1 model and 1 camera in gltf coordinates.',
      'Objects:', '  - boat: model boat.glb · test.audio:player', '  - main: camera', 'Cameras: main.',
      'Note: The test.audio:player component comes from the disabled plugin test.audio.'
    ].join('\n'))
  })

  it('version 2: tech has objects, models, cameras, coordinates, duration and shots; analysis names the look, defaults and timeline', async () => {
    const p = await probe(v2())
    // dock: 画面 + its light, 3 items, the 镜头 group and its camera
    expect(p.tech).toMatchObject({ objects: 7, models: 2, cameras: 1, coordinates: 'gltf', duration: 8, shots: 2, version: 2, title: 'dock' })
    expect(p.badge).toBe('3 个模型')
    expect(p.analysis).toMatchObject({
      lookdev: { base: '../look/day.lookdev.json', changes: 2 },
      defaults: { camera: '镜头/main', time: 1.5 },
      timeline: { duration: 8, fps: 30, shots: ['开场', '收尾'], tracks: 1 },
      cameras: ['镜头/main']
    })
  })

  it('version 3 reads as written', async () => {
    const p = await probe(v3())
    expect(p.tech).toMatchObject({ objects: 8, models: 2, cameras: 3, version: 3, shots: 1 })
    expect(p.analysis).toMatchObject({ cameras: ['镜头/main', '镜头/close', '镜头/wide'], lookdev: { base: '../look/day.lookdev.json', changes: 2 } })
    expect(p.text).toContain('boy')
    expect(p.text).toContain('镜头/close')
  })

  it('the summary text names the objects, the look, defaults, timeline, shots and each model\'s animation', async () => {
    const { text: t, textI18n } = await handler().summarize!(sceneAsset(v2()))
    expect(t.split('\n')[0]).toBe('dock.scene.json（dock）：3D 场景 · 7 个物体 · 3 个模型 · 1 个镜头 · 坐标 gltf')
    expect(t).toContain('文件是 version 2')
    expect(t).toContain('- boy：模型 ../models/boy.glb · 动作 walk（来自 ../models/boy@walk.glb）')
    expect(t).toContain('画面设定：画面，底子 ../look/day.lookdev.json，改了 2 处')
    expect(t).toContain('默认：镜头 镜头/main，时刻 1.5 秒')
    expect(t).toContain('时间轴：时长 8 秒 · 30 fps · 2 个分镜')
    expect(t).toContain('分镜：开场（镜头 镜头/main，0–4 秒）、收尾')
    expect(t).toContain('动作轨道 shore：sway（来自 /models/shore@sway.glb） 0–4 秒')
    const en = textI18n?.translations.en
    expect(en).toContain('  - 画面: look (base ../look/day.lookdev.json)')
    expect(en).toContain('The look at 画面 uses ../look/day.lookdev.json as its base with 2 changes.')
    expect(en).toContain('The default camera is 镜头/main and the default time is 1.5 s.')
    expect(en).toContain('The timeline lasts 8 s at 30 fps and has 2 shots and 1 track.')
    expect(en).toContain('Animation track for shore: sway (from /models/shore@sway.glb) 0–4 s, x (from ../models/boy@walk.glb) 4–8 s.')
    expect(en).toContain('Shots: 开场 (camera 镜头/main, 0–4 s), 收尾')
    const { text: t3, textI18n: v3Message } = await handler().summarize!(sceneAsset(v3()))
    expect(t3).not.toContain('文件是 version')
    expect(v3Message?.translations.en).toContain('Cameras: 镜头/main, 镜头/close, 镜头/wide.')
  })

  it('version 1 scenes read as the objects they become', async () => {
    const p = await probe(v1)
    expect(p.relations).toEqual([
      { type: 'source', path: 'models/boy.glb', role: 'boy' },
      { type: 'source', path: 'scenes/models/shore.glb', role: 'shore' }
    ])
    // two items, the 镜头 group and its camera
    expect(p.tech).toEqual({ objects: 4, models: 2, cameras: 1, coordinates: 'gltf', version: 1 })
    expect(p.analysis).toMatchObject({ name: '', coordinates: 'gltf', cameras: ['镜头/main'], version: 1 })
    const summary = await handler().summarize!(sceneAsset(v1, 'scenes/a.scene.json'))
    expect(summary.text).toBe([
      'a.scene.json：3D 场景 · 4 个物体 · 2 个模型 · 1 个镜头 · 坐标 gltf',
      '文件是 version 1，按 version 3 的物体树读出（可用动作 bowerbird.scene:upgrade 升级）',
      '物体：',
      '  - boy：模型 ../models/boy.glb · 动作 idle',
      '  - shore：模型 models/shore.glb',
      '  - 镜头',
      '    - main：镜头 @ [0, 2, 5]',
      '镜头：镜头/main'
    ].join('\n'))
    expect(summary.textI18n?.translations.en).toContain('  - 镜头\n    - main: camera')
    expect(summary.textI18n?.translations.en).toContain('Cameras: 镜头/main.')
  })

  it('lists the exact camera paths returned by the probe in every scene version', async () => {
    for (const scene of [v1, v2({ items: [{ name: '镜头', file: 'boat.glb' }], timeline: undefined }), v3()]) {
      const p = await probe(scene)
      const summary = await handler().summarize!(sceneAsset(scene))
      const paths = summary.textI18n?.translations.en?.match(/^Cameras: (.+)\.$/m)?.[1]?.split(', ')
      expect(paths).toEqual(p.analysis!.cameras)
    }
  })

  it('keeps English for 200 objects with 93-character rows, including position and model path', async () => {
    const objects = Array.from({ length: 200 }, (_, i) => ({
      name: String(i).padStart(20, 'x'), position: [12.34, 56.78, 90.12],
      components: { model: { file: '../models/environment/props/buildings.glb' } }
    }))
    const scene = { bowerbird: 'scene', version: 3, objects }
    expect((await probe(scene)).analysis!.objects).toHaveLength(200)
    const s = await handler().summarize!(sceneAsset(scene))
    expect(s.text.split('\n')[2]).toHaveLength(93)
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    const rows = en.split('\n').filter(line => line.startsWith('  - '))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(200)
    expect(s.text.match(/^  - /gm)).toHaveLength(rows.length)
    expect(s.text).toContain(`还有 ${200 - rows.length} 个物体未列出。`)
    expect(en).toContain(`${200 - rows.length} more objects are not listed.`)
    expect(Math.max(s.text.length, en.length)).toBeLessThanOrEqual(12_000)
    expect(en.length + 1 + rows[0]!.length).toBeGreaterThan(12_000)
  })

  it('keeps the last whole item at exactly 12,000 characters and omits it one character over', async () => {
    const summarize = (padding: number) => handler().summarize!(sceneAsset({
      bowerbird: 'scene', version: 3, objects: [{ name: 'first' }, { name: 'last' + 'x'.repeat(padding) }]
    }))
    const base = await summarize(0)
    const extra = 12_000 - base.textI18n!.translations.en!.length
    const exact = await summarize(extra)
    expect(exact.textI18n!.translations.en).toHaveLength(12_000)
    expect(exact.text).toContain('  - last')
    expect(exact.text).not.toContain('未列出')
    const over = await summarize(extra + 1)
    expect(over.text).toMatch(/  - first\n还有 1 个物体未列出。$/)
    expect(over.textI18n!.translations.en).toMatch(/  - first\n1 more object is not listed\.$/)
  })

  it('does not reserve an omission line longer than the complete list at the boundary', async () => {
    const summary = (name: string) => handler().summarize!(sceneAsset({ bowerbird: 'scene', version: 3, name, objects: [{ name: 'a' }] }))
    const sample = await summary('n')
    const exact = await summary('n'.repeat(12_001 - sample.textI18n!.translations.en!.length))
    expect(exact.textI18n!.translations.en).toHaveLength(12_000)
    expect(exact.text).toMatch(/  - a$/)
  })

  it('also keeps English when JSON escaping would exceed the limit on the stored message', async () => {
    const objects = [{ name: 'first' }, { name: 'escaped' + '\u0001'.repeat(6000) }, { name: 'last' }]
    const s = await handler().summarize!(sceneAsset({ bowerbird: 'scene', version: 3, objects }))
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    expect(en).toMatch(/  - first\n2 more objects are not listed\.$/)
    expect(s.text).toMatch(/  - first\n还有 2 个物体未列出。$/)
  })

  it('shares space with camera paths, keeping the same complete path prefix in both languages', async () => {
    const objects = Array.from({ length: 220 }, (_, i) => ({ name: `view-${i}-${'x'.repeat(60)}`, components: { camera: {} } }))
    const scene = { bowerbird: 'scene', version: 3, objects: [{ name: '镜头', children: objects }] }
    const cameras = (await probe(scene)).analysis!.cameras as string[]
    expect(cameras).toHaveLength(220)
    const s = await handler().summarize!(sceneAsset(scene))
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    expect(Math.max(s.text.length, en.length)).toBeLessThanOrEqual(12_000)
    const shown = en.match(/^Cameras: (.+)\.$/m)![1]!.split(', ')
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(200)
    expect(shown).toEqual(cameras.slice(0, shown.length))
    expect(s.text).toContain(`镜头：${shown.join('、')}\n还有 ${220 - shown.length} 个镜头未列出。`)
    expect(en).toContain(`${220 - shown.length} more cameras are not listed.`)
    expect(en).toContain('    - view-0-')
  })

  it('caps even short camera lists at 200 paths', async () => {
    const objects = Array.from({ length: 201 }, (_, i) => ({ name: `cam${i}`, components: { camera: {} } }))
    const s = await handler().summarize!(sceneAsset({ bowerbird: 'scene', version: 3, objects }))
    expect(s.text).toMatch(/cam198、cam199\n还有 1 个镜头未列出。$/)
    expect(s.textI18n!.translations.en).toMatch(/cam198, cam199\.\n1 more camera is not listed\.$/)
  })

  it('keeps room for objects and cameras even when there are hundreds of animation tracks', async () => {
    const actors = Array.from({ length: 400 }, (_, i) => ({ name: `actor-${i}`, components: { model: { file: 'a.glb' }, animator: {} } }))
    const tracks = actors.map(o => ({ object: o.name, component: 'animator', clips: [{ clip: 'go', from: 0, to: 1 }] }))
    const scene = { bowerbird: 'scene', version: 3, objects: [...actors, { name: 'main', components: { camera: {} } }], timeline: { duration: 1, tracks } }
    const s = await handler().summarize!(sceneAsset(scene))
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    expect(en.length).toBeLessThanOrEqual(12_000)
    expect(en).toContain('  - actor-0: model a.glb')
    expect(en).toContain('Cameras: main.')
    const shown = en.match(/Animation track for /g)!.length
    expect(shown).toBeLessThanOrEqual(200)
    expect(en).toContain(`${400 - shown} more animation clips are not listed.`)
  })

  it('includes the timeline, shots and action segments in the same budget', async () => {
    const spans = Array.from({ length: 200 }, (_, from) => ({ from, to: from + 1 }))
    const shots = spans.map(span => ({ ...span, name: `shot-${span.from}-${'s'.repeat(50)}`, camera: '镜头/main' }))
    const clips = spans.map(span => ({ ...span, clip: `move-${span.from}-${'m'.repeat(50)}` }))
    const scene = v3({ timeline: { duration: 200, shots, tracks: [{ object: 'shore', component: 'animator', clips }] } })
    const s = await handler().summarize!(sceneAsset(scene))
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    expect(Math.max(s.text.length, en.length)).toBeLessThanOrEqual(12_000)
    expect(en).toContain('Cameras: 镜头/main, 镜头/close, 镜头/wide.')
    expect(en).toContain('Animation track for shore: move-0-')
    expect(en).toContain('Shots: shot-0-')
    expect(en).toContain(`${200 - en.match(/move-/g)!.length} more animation clips are not listed.`)
    expect(en).toContain(`${200 - en.match(/shot-/g)!.length} more shots are not listed.`)
    expect((await probe(scene)).analysis!.timeline).toMatchObject({ shots: shots.map(s => s.name) })
  })

  it('lists up to 200 objects and keeps full counts and camera paths for large scenes', async () => {
    const objects = Array.from({ length: 600 }, (_, i) => ({
      name: `building-${i}`, components: { model: { file: `../models/building-${i}.glb` } }
    }))
    const small = await handler().summarize!(sceneAsset({ bowerbird: 'scene', version: 3, objects: objects.slice(0, 200) }))
    expect(small.text.split('\n')).toEqual([
      'dock.scene.json：3D 场景 · 200 个物体 · 200 个模型 · 0 个镜头 · 坐标 gltf', '物体：',
      ...objects.slice(0, 200).map(o => `  - ${o.name}：模型 ${o.components.model.file}`)
    ])
    const scene = { bowerbird: 'scene', version: 3, objects: [...objects.slice(0, 599), { name: 'end', components: { camera: {} } }] }
    const s = await handler().summarize!(sceneAsset(scene))
    const en = LocalizedMessage.parse(s.textI18n).translations.en!
    expect(s.text).toContain('600 个物体 · 599 个模型 · 1 个镜头')
    expect(en).toContain('600 objects, 599 models and 1 camera')
    expect(s.text.split('\n').slice(2, 202)).toEqual(small.text.split('\n').slice(2))
    expect(en.match(/^  - /gm)).toHaveLength(200)
    expect(s.text).toMatch(/还有 400 个物体未列出。\n镜头：end$/)
    expect(en).toMatch(/400 more objects are not listed\.\nCameras: end\.$/)
  })
})

describe('render inputs follow the asset\'s own preview look', () => {
  const sets = settings

  it('studio thumbnails depend on nothing, whatever the folder rows say', async () => {
    expect(await renderInputs({ settings: sets({ thumbnails: 'studio', lookdevByFolder: [{ folder: 'a', lookdev: 'look/day.lookdev.json' }] }) as never, library }, 'a/m.glb')).toEqual([])
  })

  it('a scene with its own look lists models, animation files, base, composed files and the mode, even in studio mode', async () => {
    const out = await handler().renderInputs!(sceneAsset(v2()))
    expect(out).toEqual([
      { path: 'models/boy.glb' }, { path: 'models/shore.glb' },
      { path: 'models/boy@walk.glb' }, { path: 'models/shore@sway.glb' },
      { path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' },
      { value: 'thumbnails:studio' }
    ])
  })

  it('a camera\'s own look is in the key', async () => {
    const out = await handler().renderInputs!(sceneAsset(v3()))
    expect(out).toContainEqual({ path: 'look/night.lookdev.json' })
    expect(out.at(-1)).toEqual({ value: 'thumbnails:studio' })
  })

  it('a file the scene adds is in the key at its path relative to the scene', async () => {
    const out = await handler().renderInputs!(sceneAsset(v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'env', hdr: 'dusk.hdr' }], set: {} } })))
    expect(out.slice(4)).toEqual([{ path: 'look/day.lookdev.json' }, { path: 'scenes/dusk.hdr' }, { path: 'look/ramp.cube' }, { value: 'thumbnails:studio' }])
  })

  it('a lib: base is read from the library root: its file and the files its look uses are in the key', async () => {
    const out = await handler().renderInputs!(sceneAsset(v2({ lookdev: { base: 'lib:look/day.lookdev.json', lights: [], set: {} } })))
    expect(out.slice(4)).toEqual([{ path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' }, { value: 'thumbnails:studio' }])
  })

  it('changing the scene\'s own lights changes its content hash (kernel) while the inputs keep naming the base files', async () => {
    const a = await handler().renderInputs!(sceneAsset(v2()))
    const b = await handler().renderInputs!(sceneAsset(v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', strength: 9 }], set: {} } })))
    expect(b).toEqual(a)
  })

  it('a scene without a global look takes the folder look; in studio mode it only lists models and animation files', async () => {
    const noLook = v2({ lookdev: undefined })
    const studio = await handler().renderInputs!(sceneAsset(noLook))
    expect(studio).toEqual([{ path: 'models/boy.glb' }, { path: 'models/shore.glb' }, { path: 'models/boy@walk.glb' }, { path: 'models/shore@sway.glb' }])
    const prev = await handler({ thumbnails: 'preview', lookdev: 'look/day.lookdev.json' }).renderInputs!(sceneAsset(noLook))
    expect(prev.slice(4)).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:look/day.lookdev.json' }, { path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' }])
  })

  it('the preview look comes from the model plugin\'s settings read through settingsOf, at each call', async () => {
    let current: Record<string, unknown> = { thumbnails: 'preview', lookdevByFolder: [{ folder: 'scenes', lookdev: 'look/day.lookdev.json' }] }
    const asked: string[] = []
    const reader = modelSettings({ settingsOf: id => { asked.push(id); return Object.freeze({ ...current }) } })
    const h = sceneHandler({ settings: reader, library, components: () => [] })
    const noLook = v2({ lookdev: undefined })
    const a = await h.renderInputs!(sceneAsset(noLook))
    expect(a).toContainEqual({ value: 'look:lib:look/day.lookdev.json' })
    expect(asked.every(id => id === 'bowerbird.model')).toBe(true)
    current = { thumbnails: 'preview', lookdevByFolder: [{ folder: 'scenes', lookdev: 'look/night.lookdev.json' }] }
    const b = await h.renderInputs!(sceneAsset(noLook))
    expect(b).toContainEqual({ value: 'look:lib:look/night.lookdev.json' })
    expect(reader.get('thumbnails')).toBe('preview')
    expect(reader.all()).toMatchObject({ thumbnails: 'preview' })
  })

  it('a global volume with no base of its own still follows the preview settings\' thumbnails mode', async () => {
    const d = v3()
    ;(d.objects as Array<{ components?: { volume?: Record<string, unknown> } }>)[0]!.components!.volume = { set: { 'background.color': '#223344' } }
    const out = await handler().renderInputs!(sceneAsset(d))
    expect(out.at(-1)).toEqual({ value: 'thumbnails:studio' })
  })
})
