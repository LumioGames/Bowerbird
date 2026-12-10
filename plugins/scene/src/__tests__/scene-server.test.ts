/**
 * Server side of version 2 scenes (ADR-113, ADR-114): relations (members, base, files the look uses, action
 * files), problems found at probe time, summary / tech / analysis, version 1 unchanged, and the render inputs that
 * follow the asset's own preview look. Written before the code (card J2).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseScene } from '../shared/scene/format'
import { sceneHandler, sceneProbeResult, sceneReferences, sceneSummaryText } from '../server/scene'
import { renderInputs } from '@bowerbird/three-kit/server/render-inputs'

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

const SCENE = 'scenes/dock.scene.json'
const doc2 = (over: Record<string, unknown> = {}) => parseScene(JSON.stringify(v2(over)))

describe('relations', () => {
  it('lists members, the base, files the look uses and action files, in that order, once per path', () => {
    const refs = sceneReferences(SCENE, doc2(), lookdev())
    expect(refs).toEqual([
      { path: 'models/boy.glb', role: 'boy', field: 'items[0].file' },
      { path: 'models/shore.glb', role: 'shore', field: 'items[1].file' },
      { path: 'look/day.lookdev.json', role: '画面设定', field: 'lookdev.base' },
      { path: 'hdr/sky.hdr', role: '画面设定用到的文件', field: 'lookdev' },
      { path: 'look/ramp.cube', role: '画面设定用到的文件', field: 'lookdev' },
      { path: 'models/boy@walk.glb', role: '动作 boy', field: 'items[0].clipFile' },
      { path: 'models/shore@sway.glb', role: '动作 shore', field: 'timeline.tracks[0].actions[0].clipFile' }
    ])
  })

  it('keeps the first role when the same path appears again', () => {
    const refs = sceneReferences(SCENE, doc2(), lookdev())
    expect(refs.filter(r => r.path === 'models/boy@walk.glb')).toHaveLength(1)
    expect(refs.filter(r => r.path === 'models/boy.glb')).toEqual([{ path: 'models/boy.glb', role: 'boy', field: 'items[0].file' }])
  })

  it('a built-in base has no base relation, and builtin: files are not relations', () => {
    const d = doc2({ lookdev: { base: 'builtin:studio', lights: [], set: {} } })
    const paths = sceneReferences(SCENE, d, null).map(r => r.path)
    expect(paths).toEqual(['models/boy.glb', 'models/shore.glb', 'models/boy@walk.glb', 'models/shore@sway.glb'])
  })

  it('the probe turns them into source relations', () => {
    const p = sceneProbeResult(SCENE, doc2(), lookdev())
    expect(p.relations).toHaveLength(7)
    expect(p.relations![2]).toEqual({ type: 'source', path: 'look/day.lookdev.json', role: '画面设定' })
  })

  it('a lib: base is a library file from the root, as the web reads it: its relation and the files its look uses', () => {
    const d = doc2({ lookdev: { base: 'lib:look/day.lookdev.json', lights: [], set: {} } })
    expect(sceneReferences(SCENE, d, lookdev()).filter(r => r.role.startsWith('画面设定'))).toEqual([
      { path: 'look/day.lookdev.json', role: '画面设定', field: 'lookdev.base' },
      { path: 'hdr/sky.hdr', role: '画面设定用到的文件', field: 'lookdev' },
      { path: 'look/ramp.cube', role: '画面设定用到的文件', field: 'lookdev' }
    ])
    // a plugin's preset has none
    const plugin = doc2({ lookdev: { base: 'acme.looks:toon', lights: [], set: {} } })
    expect(sceneReferences(SCENE, plugin, null).filter(r => r.role.startsWith('画面设定'))).toEqual([])
  })

  it('a file the scene itself writes (an added light\'s hdr) is relative to the scene, not to the base', () => {
    const d = doc2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sky', type: 'environment', hdr: 'sky2.hdr' }, { id: 'env', hdr: '../hdr/night.hdr' }], set: {} } })
    const files = sceneReferences(SCENE, d, lookdev()).filter(r => r.role === '画面设定用到的文件').map(r => r.path)
    expect(files).toEqual(['hdr/night.hdr', 'scenes/sky2.hdr', 'look/ramp.cube'])
  })

  it('a missing base is still a relation (the kernel reports it unresolved) and nothing is composed', () => {
    const p = sceneProbeResult(SCENE, doc2(), null)
    expect(p.relations!.map(r => r.path)).toContain('look/day.lookdev.json')
    expect(p.relations!.map(r => r.path)).not.toContain('hdr/sky.hdr')
  })
})

describe('problems found at probe time', () => {
  it('names the scene file, the field and the cause when the look does not compose', () => {
    const d = doc2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'nope', strength: 1 }], set: {} } })
    expect(() => sceneProbeResult(SCENE, d, lookdev())).toThrow(/scenes\/dock\.scene\.json.*lookdev\.lights\[0\].*nope/)
  })

  it('a base that is not a valid LookDev says so, in the words the web uses (scene.err.look.badBase)', () => {
    const d = doc2({ lookdev: { base: '../look/day.lookdev.json', lights: [], set: {} } })
    expect(() => sceneProbeResult(SCENE, d, { bowerbird: 'nope' })).toThrow(/^scenes\/dock\.scene\.json：lookdev\.base 底子 look\/day\.lookdev\.json 不是有效的画面设定（.+）$/)
  })

  it('a base that exists but cannot be read is its own problem, not "missing"', async () => {
    const f = path.join(dir, 'broken.lookdev.json')
    fs.writeFileSync(f, 'not json {')
    const text = JSON.stringify(v2())
    const sf = path.join(dir, 'dock.scene.json')
    fs.writeFileSync(sf, text)
    const mk = (exists: boolean) => sceneHandler({
      settings: { get: () => undefined } as never,
      library: { getByPath: async (p: string) => (exists && p === 'look/day.lookdev.json' ? { id: 'b' } : null), filePath: async () => f } as never
    })
    const asset = { path: SCENE, name: 'dock.scene.json', absPath: sf, read: async () => fs.readFileSync(sf) } as never
    await expect(mk(true).probe!(asset)).rejects.toThrow(/look\/day\.lookdev\.json.*读不出来/)
    const missing = await mk(false).probe!(asset)
    expect(missing.relations!.map(r => r.path)).toContain('look/day.lookdev.json')
  })
})

describe('summary, tech and analysis', () => {
  it('adds duration, shots, lookdev, defaults and timeline for version 2', () => {
    const p = sceneProbeResult(SCENE, doc2(), lookdev())
    expect(p.tech).toMatchObject({ duration: 8, shots: 2, items: 3, models: 2 })
    expect(p.analysis).toMatchObject({
      lookdev: { base: '../look/day.lookdev.json', changes: 2 },
      defaults: { camera: 'main', time: 1.5 },
      timeline: { duration: 8, fps: 30, shots: ['开场', '收尾'], tracks: 1 }
    })
  })

  it('the summary text says the look, defaults, timeline, shots and each member\'s actions', () => {
    const t = sceneSummaryText('dock.scene.json', doc2())
    expect(t).toContain('画面设定：底子 ../look/day.lookdev.json，改了 2 处')
    expect(t).toContain('默认：镜头 main，时刻 1.5 秒')
    expect(t).toContain('时间轴：时长 8 秒 · 30 fps · 2 个分镜')
    expect(t).toContain('分镜：开场（镜头 main，0–4 秒）、收尾（镜头 main，4–8 秒）')
    expect(t).toContain('动作 walk（来自 ../models/boy@walk.glb）')
    expect(t).toContain('动作轨道：sway（来自 /models/shore@sway.glb） 0–4 秒')
  })

  it('version 1 scenes read exactly as before', () => {
    const d = parseScene(JSON.stringify(v1))
    const p = sceneProbeResult('scenes/a.scene.json', d, null)
    expect(p.relations).toEqual([
      { type: 'source', path: 'models/boy.glb', role: 'boy' },
      { type: 'source', path: 'scenes/models/shore.glb', role: 'shore' }
    ])
    expect(p.tech).toEqual({ items: 2, models: 2, cameras: 1, coordinates: 'gltf' })
    expect(p.analysis).toEqual({
      name: '', coordinates: 'gltf',
      items: [{ name: 'boy', file: '../models/boy.glb', clip: 'idle' }, { name: 'shore', file: 'models/shore.glb' }],
      cameras: ['main']
    })
    expect(sceneSummaryText('a.scene.json', d)).toBe([
      'a.scene.json：3D 场景 · 2 个成员 · 1 个镜头 · 坐标 gltf',
      '  - boy：../models/boy.glb @ [0, 0, 0] · 动作 idle',
      '  - shore：models/shore.glb @ [0, 0, 0]',
      '镜头：main'
    ].join('\n'))
  })
})

describe('render inputs follow the asset\'s own preview look', () => {
  const files: Record<string, string> = {}
  const put = (rel: string, content: unknown) => {
    const f = path.join(dir, rel.replace(/\//g, '_'))
    fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content))
    files[rel] = f
  }
  put('look/day.lookdev.json', lookdev())
  put('look/night.lookdev.json', lookdev({ lights: [{ id: 'env', type: 'environment', hdr: 'builtin:night', strength: 1 }] }))
  const library = { getByPath: async (p: string) => (files[p] ? { id: p } : null), filePath: async (id: string) => files[id] ?? null } as never
  const settings = (v: Record<string, unknown>) => ({ get: <T,>(k: string) => v[k] as T, all: () => v })

  it('studio thumbnails depend on nothing, whatever the folder rows say', async () => {
    expect(await renderInputs({ settings: settings({ thumbnails: 'studio', lookdevByFolder: [{ folder: 'a', lookdev: 'look/day.lookdev.json' }] }), library }, 'a/m.glb')).toEqual([])
  })

  it('a folder row changes the key of that folder only', async () => {
    const s = settings({ thumbnails: 'preview', lookdevByFolder: [{ folder: 'a', lookdev: 'look/day.lookdev.json' }] })
    const inA = await renderInputs({ settings: s, library }, 'a/b/m.glb')
    const inB = await renderInputs({ settings: s, library }, 'b/m.glb')
    expect(inA).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:look/day.lookdev.json' }, { path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' }])
    expect(inB).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:studio' }])
    const s2 = settings({ thumbnails: 'preview', lookdevByFolder: [{ folder: 'a', lookdev: 'look/night.lookdev.json' }] })
    expect(await renderInputs({ settings: s2, library }, 'a/b/m.glb')).not.toEqual(inA)
    expect(await renderInputs({ settings: s2, library }, 'b/m.glb')).toEqual(inB)
  })

  it('a folder listed twice is look:invalid', async () => {
    const s = settings({ thumbnails: 'full', lookdevByFolder: [{ folder: 'a', lookdev: 'builtin:night' }, { folder: 'a/', lookdev: 'builtin:sunset' }] })
    expect(await renderInputs({ settings: s, library }, 'a/m.glb')).toEqual([{ value: 'thumbnails:full' }, { value: 'look:invalid' }])
  })

  const handler = (v: Record<string, unknown>) => sceneHandler({ settings: settings(v) as never, library })
  const sceneAsset = (name: string, content: unknown) => {
    const f = path.join(dir, name)
    fs.writeFileSync(f, JSON.stringify(content))
    return { path: `scenes/${name}`, name, absPath: f, read: async () => fs.readFileSync(f) } as never
  }

  it('a scene with its own look lists base, composed files, members, action files and the mode, even in studio mode', async () => {
    const out = await handler({}).renderInputs!(sceneAsset('own.scene.json', v2()))
    expect(out).toEqual([
      { path: 'models/boy.glb' }, { path: 'models/shore.glb' },
      { path: 'models/boy@walk.glb' }, { path: 'models/shore@sway.glb' },
      { path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' },
      { value: 'thumbnails:studio' }
    ])
  })

  it('a file the scene adds is in the key at its path relative to the scene', async () => {
    const out = await handler({}).renderInputs!(sceneAsset('hdr.scene.json', v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'env', hdr: 'dusk.hdr' }], set: {} } })))
    expect(out.slice(4)).toEqual([{ path: 'look/day.lookdev.json' }, { path: 'scenes/dusk.hdr' }, { path: 'look/ramp.cube' }, { value: 'thumbnails:studio' }])
  })

  it('a lib: base is read from the library root: its file and the files its look uses are in the key', async () => {
    const out = await handler({}).renderInputs!(sceneAsset('lib.scene.json', v2({ lookdev: { base: 'lib:look/day.lookdev.json', lights: [], set: {} } })))
    expect(out.slice(4)).toEqual([{ path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' }, { value: 'thumbnails:studio' }])
  })

  it('changing lookdev.lights in the scene file changes its own content hash (kernel) while the inputs keep naming the base files', async () => {
    const a = await handler({}).renderInputs!(sceneAsset('l1.scene.json', v2()))
    const b = await handler({}).renderInputs!(sceneAsset('l2.scene.json', v2({ lookdev: { base: '../look/day.lookdev.json', lights: [{ id: 'sun', strength: 9 }], set: {} } })))
    expect(b).toEqual(a)
  })

  it('a scene without its own look takes the folder look; in studio mode it only lists members and actions', async () => {
    const noLook = v2({ lookdev: undefined })
    const studio = await handler({}).renderInputs!(sceneAsset('n1.scene.json', noLook))
    expect(studio).toEqual([{ path: 'models/boy.glb' }, { path: 'models/shore.glb' }, { path: 'models/boy@walk.glb' }, { path: 'models/shore@sway.glb' }])
    const prev = await handler({ thumbnails: 'preview', lookdev: 'look/day.lookdev.json' }).renderInputs!(sceneAsset('n2.scene.json', noLook))
    expect(prev.slice(4)).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:look/day.lookdev.json' }, { path: 'look/day.lookdev.json' }, { path: 'hdr/sky.hdr' }, { path: 'look/ramp.cube' }])
  })
})
