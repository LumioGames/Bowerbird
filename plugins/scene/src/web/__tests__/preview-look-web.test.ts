/**
 * Which LookDev an asset previews with on the web (ADR-114, scenes.md「默认预览设定」): the scene's own look, then the
 * folder rows, the library's default and the built-in studio; a scene's look as the preset `scene:<path>` (its base
 * relative to the scene, composed with the scene's changes, errors naming the scene file and field); and the
 * runtime's look (`RuntimeLook`) at one moment of the timeline, changing values in place and building again only when
 * the structure changes (ADR-113). No WebGL: the LookDev scenes are counted by an injected builder.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AssetChangeEvent, ShellApi } from '@bowerbird/plugin-sdk/web'
import { LookdevFileError, resolveLookdev, type Resolved, type Shell } from '@bowerbird/three-kit/web/lookdev/catalog'
import { SceneLookDocError } from '../lookdev/catalog'
import { previewLook } from '@bowerbird/three-kit/web/lookdev/preview-look'
import { drawsMomentLook, RuntimeLook, type BuildLook } from '../runtime/look'
import { createSceneRuntime, type SceneRuntime } from '../runtime/index'
import { forThumbnail } from '@bowerbird/three-kit/shared/lookdev/builtin'
import { checkLookdev } from '@bowerbird/three-kit/shared/lookdev/format'
import { LookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import type { LookdevScene } from '@bowerbird/three-kit/web/lookdev/runtime'
import { SceneLookError } from '../../shared/scene/compose'
import { SceneError } from '../../shared/scene/format'
import { PreviewLookError } from '@bowerbird/three-kit/shared/preview-look'
import { thumbnailChoice } from '@bowerbird/three-kit/web/thumbnail'
import { lookLine } from '@bowerbird/three-kit/web/render'
import { describeFailure, LookSettingsError, toRenderFailure } from '../failure'
import { en, zh } from '../i18n'

/* ───────────── a library in memory ───────────── */

interface LibFile { path: string; text?: string; format?: string }

/** File URLs of the fake libraries (jsdom's Blob has no `text()`, so `fetch` answers from here). */
const served = new Map<string, () => string>()
beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => {
    const text = served.get(url)
    if (!text) return { ok: false, status: 404 }
    const body = text()
    return { ok: true, status: 200, blob: async () => ({ text: async () => body }) }
  })
})
afterAll(() => { vi.unstubAllGlobals() })

let libraries = 0
interface FakeLibrary { shell: Shell & Pick<ShellApi, 'onAssetChange'>; idOf(path: string): string; reads: string[]; emit(c: AssetChangeEvent): void }

function library(files: LibFile[], settings: Record<string, unknown> | 'fails' = {}): FakeLibrary {
  const id = (f: LibFile) => `a${files.indexOf(f)}`
  const byId = (i: string) => files[Number(i.slice(1))]!
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const folder = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const format = (f: LibFile) => f.format ?? (f.path.endsWith('.scene.json') ? 'scene' : 'model')
  const reads: string[] = []
  const handlers = new Set<(c: AssetChangeEvent) => void>()
  const shell = {
    library: { id: `preview-look-web-${libraries++}` },
    api: {
      search: async (_lib: string, q: { filter: { folder: string } }) => ({
        items: files.filter(f => folder(f.path) === q.filter.folder).map(f => ({ id: id(f), name: name(f.path), path: f.path, format: format(f) }))
      }),
      assets: {
        fileUrl: (lib: string, i: string) => {
          const url = `mem://${lib}/${i}`
          served.set(url, () => { reads.push(byId(i).path); return byId(i).text ?? '' })
          return url
        }
      },
      plugins: {
        librarySettings: async () => {
          if (settings === 'fails') throw new Error('offline')
          return { values: settings }
        }
      }
    },
    lookdevContributions: () => [],
    onAssetChange: (h: (c: AssetChangeEvent) => void) => { handlers.add(h); return () => handlers.delete(h) }
  } as unknown as FakeLibrary['shell']
  return {
    shell, reads,
    idOf: path => id(files.find(f => f.path === path)!),
    emit: c => { for (const h of handlers) h(c) }
  }
}

const BASE = {
  bowerbird: 'lookdev', version: 1, name: 'Share', coordinates: 'gltf',
  lights: [
    { id: 'env', type: 'environment', hdr: 'sky.hdr', strength: 1 },
    { id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2, direction: [0, -1, 0], shadow: true }
  ],
  shading: { default: { shader: 'pbr' } },
  background: { type: 'color', color: '#112233' }
}
const BASE_FILE: LibFile = { path: 'look/share.lookdev.json', text: JSON.stringify(BASE) }
const HDR: LibFile = { path: 'look/sky.hdr', text: 'not really an hdr' }
const BOY: LibFile = { path: 'models/boy.glb' }
const SCENE_PATH = 'scenes/dock.scene.json'

function sceneJson(lookdev?: unknown, extra: Record<string, unknown> = {}, version = 2): string {
  return JSON.stringify({
    bowerbird: 'scene', version, items: [{ name: 'boy', file: '../models/boy.glb' }],
    ...(lookdev === undefined ? {} : { lookdev }), ...extra
  })
}
const sceneFile = (lookdev?: unknown, extra: Record<string, unknown> = {}, version = 2): LibFile =>
  ({ path: SCENE_PATH, text: sceneJson(lookdev, extra, version), format: 'scene' })

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(() => { throw new Error('did not reject') }, (e: unknown) => e)
}

/* ───────────── scene:<path> ───────────── */

describe('scene:<path> presets', () => {
  it('场景引用相对路径底子: composes the base the scene names relative to itself, files read next to the base', async () => {
    const lib = library([BASE_FILE, HDR, BOY, sceneFile({ base: '../look/share.lookdev.json', set: { 'lights.sun.strength': 5 } })])
    const r = await resolveLookdev(lib.shell, `scene:${SCENE_PATH}`)
    expect(r.id).toBe(`scene:${SCENE_PATH}`)
    expect(r.origin).toBe('scene')
    expect(r.path).toBe(SCENE_PATH)
    expect(r.doc.lights.find(l => l.id === 'sun')).toMatchObject({ strength: 5 })
    expect((r.raw.lights as Array<Record<string, unknown>>)[1]).toEqual({ ...BASE.lights[1], strength: 5 })
    // watched: the scene, the base and the files the composed document uses
    expect([...r.watched].sort()).toEqual([lib.idOf(SCENE_PATH), lib.idOf(BASE_FILE.path), lib.idOf(HDR.path)].sort())
    // a file the base names is read next to the base, not next to the scene
    expect(await r.fileUrl('sky.hdr')).toBe(`mem://${lib.shell.library.id}/${lib.idOf(HDR.path)}`)
  })

  it('a file the scene writes (an added light\'s hdr) is read next to the scene, not next to the base', async () => {
    const NIGHT: LibFile = { path: 'scenes/night.hdr', text: 'also not an hdr' }
    const lib = library([BASE_FILE, HDR, NIGHT, BOY, sceneFile({ base: '../look/share.lookdev.json', lights: [{ id: 'moon', type: 'environment', hdr: 'night.hdr' }] })])
    const r = await resolveLookdev(lib.shell, `scene:${SCENE_PATH}`)
    const moon = r.doc.lights.find(l => l.id === 'moon') as { hdr: string }
    expect(moon.hdr).toBe('/scenes/night.hdr')
    expect(await r.fileUrl(moon.hdr)).toBe(`mem://${lib.shell.library.id}/${lib.idOf(NIGHT.path)}`)
    // watched: a change to it reloads the look
    expect(r.watched.has(lib.idOf(NIGHT.path))).toBe(true)
  })

  it('takes a /-rooted base and a built-in one', async () => {
    const rooted = library([BASE_FILE, HDR, BOY, sceneFile('/look/share.lookdev.json')])
    expect((await resolveLookdev(rooted.shell, `scene:${SCENE_PATH}`)).raw).toEqual(BASE)
    // lib: is from the root too (the server reads it the same way: parseSceneBase)
    const lib = library([BASE_FILE, HDR, BOY, sceneFile('lib:look/share.lookdev.json')])
    const fromLib = await resolveLookdev(lib.shell, `scene:${SCENE_PATH}`)
    expect(fromLib.raw).toEqual(BASE)
    expect(fromLib.watched.has(lib.idOf(BASE_FILE.path))).toBe(true)
    const builtin = library([BOY, sceneFile({ base: 'builtin:sunset', lights: [{ id: 'key', strength: 3 }] })])
    const r = await resolveLookdev(builtin.shell, `scene:${SCENE_PATH}`)
    expect(r.doc.lights.find(l => l.id === 'env')).toMatchObject({ hdr: 'builtin:sunset' })
    expect(r.doc.lights.find(l => l.id === 'key')).toMatchObject({ strength: 3 })
    expect([...r.watched]).toEqual([builtin.idOf(SCENE_PATH)])
  })

  it('底子不存在报 noBase: a missing base is the scene\'s lookdev.base, said with the scene file', async () => {
    const lib = library([BOY, sceneFile({ base: '../look/missing.lookdev.json' })])
    const e = await rejection(resolveLookdev(lib.shell, `scene:${SCENE_PATH}`))
    expect(e).toBeInstanceOf(SceneLookDocError)
    const d = e as SceneLookDocError
    expect(d.source).toBe(SCENE_PATH)
    expect(d.problem).toBeInstanceOf(SceneLookError)
    expect((d.problem as SceneLookError).code).toBe('noBase')
    expect(d.problem.field).toBe('lookdev.base')
    expect(d.message).toBe('scenes/dock.scene.json 的 lookdev.base：资产库里没有 look/missing.lookdev.json')
  })

  it('a base that is there but is no valid LookDev is badBase, with the reason, as the server says it; so is a scene named as the base', async () => {
    const lib = library([{ path: 'look/share.lookdev.json', text: '{ nope' }, BOY, sceneFile('../look/share.lookdev.json')])
    const e = await rejection(resolveLookdev(lib.shell, `scene:${SCENE_PATH}`)) as SceneLookDocError
    expect(e).toBeInstanceOf(SceneLookDocError)
    expect((e.problem as SceneLookError).code).toBe('badBase')
    expect(e.message).toMatch(/^scenes\/dock\.scene\.json 的 lookdev\.base：底子 look\/share\.lookdev\.json 不是有效的画面设定（look\/share\.lookdev\.json 的 整个文件：不是合法的 JSON（.+）$/)
    expect(new SceneLookDocError(e.source, e.problem, en).message).toMatch(/^scenes\/dock\.scene\.json, lookdev\.base: The base look\/share\.lookdev\.json is not a valid LookDev \(.+\)$/)
    const itself = library([BOY, sceneFile(`scene:${SCENE_PATH}`)])
    const e2 = await rejection(resolveLookdev(itself.shell, `scene:${SCENE_PATH}`)) as SceneLookDocError
    expect(e2).toBeInstanceOf(SceneLookDocError)
    expect((e2.problem as SceneLookError).code).toBe('badBase')
  })

  it('says a composition error with the scene file and the field I2 names', async () => {
    const noLight = library([BASE_FILE, HDR, BOY, sceneFile({ base: '../look/share.lookdev.json', lights: [{ id: 'lamp', power: 40 }] })])
    const e = await rejection(resolveLookdev(noLight.shell, `scene:${SCENE_PATH}`)) as SceneLookDocError
    expect(e).toBeInstanceOf(SceneLookDocError)
    expect(e.message).toBe('scenes/dock.scene.json 的 lookdev.lights[0]：底子里没有叫 lamp 的光；新加一盏要写 type')
    const retype = library([BASE_FILE, HDR, BOY, sceneFile({ base: '../look/share.lookdev.json', lights: [{ id: 'sun', type: 'point' }] })])
    const e2 = await rejection(resolveLookdev(retype.shell, `scene:${SCENE_PATH}`)) as SceneLookDocError
    expect(e2.message).toBe('scenes/dock.scene.json 的 lookdev.lights[0].type：不能改光的 type（底子里是 sun）')
  })

  it('says a scene file error (C1) the same way', async () => {
    const lib = library([BOY, sceneFile('../look/share.lookdev.json', {}, 1)])
    const e = await rejection(resolveLookdev(lib.shell, `scene:${SCENE_PATH}`)) as SceneLookDocError
    expect(e).toBeInstanceOf(SceneLookDocError)
    expect(e.problem).toBeInstanceOf(SceneError)
    expect(e.message).toBe('scenes/dock.scene.json 的 lookdev：这是 version 2 的字段 lookdev，把 version 改成 2')
  })

  it('refuses a scene without its own look with a plain Error (callers ask previewLook first)', async () => {
    for (const f of [sceneFile(), sceneFile(undefined, {}, 1)]) {
      const e = await rejection(resolveLookdev(library([BOY, f]).shell, `scene:${SCENE_PATH}`))
      expect((e as Error).constructor).toBe(Error)
    }
  })

  it('the store drops a scene look when its base or the scene changes, or files come and go', async () => {
    const lib = library([BASE_FILE, HDR, BOY, sceneFile('../look/share.lookdev.json')])
    const store = new LookdevStore()
    store.attach(lib.shell)
    const id = `scene:${SCENE_PATH}`
    const changes: Array<Set<string>> = []
    store.subscribe(c => changes.push(c))
    const first = await store.get(lib.shell, id)
    lib.emit({ kind: 'updated', id: lib.idOf(BASE_FILE.path), fields: ['content'] })
    await new Promise(r => setTimeout(r, 0))
    expect(changes.at(-1)?.has(id)).toBe(true)
    const second = await store.get(lib.shell, id)
    expect(second).not.toBe(first)
    lib.emit({ kind: 'created', id: 'new', path: 'look/other.lookdev.json' })
    await new Promise(r => setTimeout(r, 0))
    expect(changes.at(-1)?.has(id)).toBe(true)
  })
})

/* ───────────── previewLook ───────────── */

describe('previewLook', () => {
  const model = (path: string) => ({ path, format: 'model' })

  it('a scene with its own look previews with it', async () => {
    const lib = library([BASE_FILE, BOY, sceneFile('../look/share.lookdev.json')], { lookdev: 'builtin:night' })
    expect(await previewLook(lib.shell, { path: SCENE_PATH, format: 'scene' })).toEqual({ id: `scene:${SCENE_PATH}`, source: 'scene' })
  })

  it('a scene without one, or a version 1 scene, takes the folder / library / built-in order', async () => {
    const rows = { lookdevByFolder: [{ folder: 'scenes', lookdev: 'builtin:sunset' }] }
    expect(await previewLook(library([BOY, sceneFile()], rows).shell, { path: SCENE_PATH, format: 'scene' }))
      .toEqual({ id: 'builtin:sunset', source: 'folder', folder: 'scenes' })
    expect(await previewLook(library([BOY, sceneFile(undefined, {}, 1)]).shell, { path: SCENE_PATH, format: 'scene' }))
      .toEqual({ id: 'builtin:studio', source: 'builtin' })
  })

  it('文件夹设定命中: the deepest folder row holding the asset wins', async () => {
    const lib = library([BOY], {
      lookdev: 'builtin:night',
      lookdevByFolder: [{ folder: 'chars', lookdev: 'look/share.lookdev.json' }, { folder: '/chars/hero/', lookdev: 'builtin:sunset' }]
    })
    expect(await previewLook(lib.shell, model('chars/hero/boy.glb'))).toEqual({ id: 'builtin:sunset', source: 'folder', folder: 'chars/hero' })
    expect(await previewLook(lib.shell, model('chars/girl.glb'))).toEqual({ id: 'lib:look/share.lookdev.json', source: 'folder', folder: 'chars' })
  })

  it('全库默认: the library\'s lookdev setting, or the old defaultEnvironment', async () => {
    expect(await previewLook(library([BOY], { lookdev: 'look/share.lookdev.json' }).shell, model('models/boy.glb')))
      .toEqual({ id: 'lib:look/share.lookdev.json', source: 'library' })
    expect(await previewLook(library([BOY], { defaultEnvironment: 'sunset' }).shell, model('models/boy.glb')))
      .toEqual({ id: 'builtin:sunset', source: 'library' })
  })

  it('内置兜底: nothing set (or settings unreadable) is the built-in studio', async () => {
    expect(await previewLook(library([BOY]).shell, model('models/boy.glb'))).toEqual({ id: 'builtin:studio', source: 'builtin' })
    expect(await previewLook(library([BOY], 'fails').shell, model('models/boy.glb'))).toEqual({ id: 'builtin:studio', source: 'builtin' })
  })

  it('a folder listed twice throws PreviewLookError (the UI says look.err.folderTwice)', async () => {
    const lib = library([BOY], { lookdevByFolder: [{ folder: 'chars', lookdev: 'builtin:night' }, { folder: 'chars/', lookdev: 'builtin:sunset' }] })
    const e = await rejection(previewLook(lib.shell, model('chars/boy.glb')))
    expect(e).toBeInstanceOf(PreviewLookError)
    expect((e as PreviewLookError).detail).toEqual({ folder: 'chars' })
  })

  it('reads the file only for scenes', async () => {
    const lib = library([BASE_FILE, BOY, sceneFile('../look/share.lookdev.json')])
    await previewLook(lib.shell, model(BOY.path))
    expect(lib.reads).toEqual([])
    await previewLook(lib.shell, { path: SCENE_PATH, format: 'scene' })
    expect(lib.reads).toEqual([SCENE_PATH])
  })
})

/* ───────────── RuntimeLook ───────────── */

class FakeLook {
  static made = 0
  applied: Resolved[] = []
  disposed = false
  region: unknown = null
  /** What applyValues answers (I5 says false for switches it cannot take in place). */
  accept = true
  constructor(public resolved: Resolved) { FakeLook.made++ }
  applyValues(next: Resolved): boolean {
    this.applied.push(next)
    if (!this.accept) return false
    this.resolved = next
    return true
  }
  setShadowRegion(r: unknown): void { this.region = r }
  dispose(): void { this.disposed = true }
}
const fake = (l: LookdevScene) => l as unknown as FakeLook
let failNext = false
const build: BuildLook = async (_hub, _stage, r) => {
  if (failNext) { failNext = false; throw new Error('shader did not compile') }
  return new FakeLook(r) as unknown as LookdevScene
}

const TIMELINE = { duration: 4, tracks: [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 4, value: 3 }] }] }
/**
 * A version 3 scene whose sun the timeline hides from 2 s on: the light is off then — a field the base leaves at its
 * default, now written: another shape of document.
 */
const SWITCH = {
  bowerbird: 'scene', version: 3,
  objects: [{ name: '画面', components: { volume: { lookdev: '../look/share.lookdev.json' } }, children: [{ name: 'sun', components: { light: {} } }] }],
  timeline: { duration: 4, fps: 30, tracks: [{ object: '画面/sun', property: 'visible', keys: [{ t: 0, value: true }, { t: 2, value: false }] }], shots: [] }
}
const ASSET = { name: 'dock.scene.json', path: SCENE_PATH, tags: [] }

/**
 * A scene without members (its look is what is tested) on the runtime, over a library holding the base. The runtime
 * is made as `bb render` and thumbnails make it: without knowing the preview look first (a version 2 shot `set` needs
 * no base value — it ends in a `null` key).
 */
async function runtimeOf(lookdev: unknown, extra: Record<string, unknown>, files: LibFile[] = [BASE_FILE, HDR]) {
  const json = extra.version === 3 ? extra : { bowerbird: 'scene', version: 2, items: [], ...(lookdev === undefined ? {} : { lookdev }), ...extra }
  const file: LibFile = { path: SCENE_PATH, text: JSON.stringify(json), format: 'scene' }
  const lib = library([...files, file])
  const rt = await createSceneRuntime({ json: JSON.parse(file.text!), file: SCENE_PATH }, { shell: lib.shell as unknown as ShellApi })
  return { rt, lib }
}
async function sceneLook(lookdev: unknown = '../look/share.lookdev.json', timeline: unknown = TIMELINE) {
  const { rt, lib } = await runtimeOf(lookdev, timeline === SWITCH ? SWITCH : { timeline })
  const made = FakeLook.made
  const look = await RuntimeLook.create(rt, null, { hub: {} as never, stage: {} as never, shell: lib.shell, asset: ASSET }, build)
  return { look, rt, built: () => FakeLook.made - made }
}

describe('RuntimeLook', () => {
  it('在只改数值时不重建（构造次数不变）: values go in place through applyValues', async () => {
    const { look, built } = await sceneLook()
    expect(built()).toBe(1)
    const first = look.look
    const l = await look.at(2, null)
    expect(l).toBe(first)
    expect(built()).toBe(1)
    expect(fake(l).applied).toHaveLength(1)
    expect(fake(l).applied[0]!.doc.lights.find(x => x.id === 'sun')).toMatchObject({ strength: 2 })
    // the same moment again: nothing is composed or applied
    await look.at(2, null)
    expect(fake(l).applied).toHaveLength(1)
    await look.at(4, null)
    expect(fake(l).applied).toHaveLength(2)
    expect(fake(l).applied[1]!.doc.lights.find(x => x.id === 'sun')).toMatchObject({ strength: 3 })
    expect(built()).toBe(1)
  })

  it('builds again when the shape changes, disposing the old look and keeping the shadow region', async () => {
    const { look, built } = await sceneLook('../look/share.lookdev.json', SWITCH)
    const first = look.look
    const region = { center: { x: 1 }, radius: 4 } as never
    look.setShadowRegion(region)
    expect(fake(first).region).toBe(region)
    const next = await look.at(3, null)
    expect(next).not.toBe(first)
    expect(look.look).toBe(next)
    expect(built()).toBe(2)
    expect(fake(first).disposed).toBe(true)
    expect(fake(next).region).toBe(region)
    expect(fake(next).resolved.raw.lights).toContainEqual(expect.objectContaining({ id: 'sun', enabled: false }))
  })

  it('builds again when applyValues cannot take the values in place', async () => {
    const { look, built } = await sceneLook()
    const first = look.look
    fake(first).accept = false
    const next = await look.at(4, null)
    expect(fake(first).applied).toHaveLength(1)
    expect(next).not.toBe(first)
    expect(built()).toBe(2)
    expect(fake(first).disposed).toBe(true)
  })

  it('a failed build keeps the last working look', async () => {
    const { look, built } = await sceneLook('../look/share.lookdev.json', SWITCH)
    const first = look.look
    failNext = true
    await expect(look.at(3, null)).rejects.toThrow('shader did not compile')
    expect(look.look).toBe(first)
    expect(fake(first).disposed).toBe(false)
    expect(built()).toBe(1)
    // the same moment is tried again, not taken from the cache
    expect(await look.at(3, null)).not.toBe(first)
  })

  it('a base that is not there fails create with noBase', async () => {
    const e = await rejection(sceneLook('../look/missing.lookdev.json'))
    expect(e).toBeInstanceOf(SceneLookDocError)
    expect(((e as SceneLookDocError).problem as SceneLookError).code).toBe('noBase')
  })

  it('dispose disposes the current look', async () => {
    const { look } = await sceneLook()
    const first = look.look
    look.dispose()
    expect(fake(first).disposed).toBe(true)
  })
})

/* ───────────── version 1 / 2: errors name the file's own fields ───────────── */

/**
 * A file read as version 1 or 2 is drawn through the runtime (viewer, thumbnails, the grid's hover, `bb render`), but
 * its look's errors name the fields the file has, as 2020bf3 did (ADR-115 §7; 2020bf3 preview-look-web.test.ts
 * 156-200, 378-391, failure.test.ts 75-85): `lookdev.base`, `lookdev.lights[i]`, `lookdev.set["p"]`,
 * `timeline.tracks[i]`, `timeline.shots[i].set["p"]`, `lookdev`.
 */
describe('version 1 / 2 files: the look\'s errors name the file\'s own fields (as 2020bf3)', () => {
  const lookAt = async (lookdev: unknown, extra: Record<string, unknown> = {}, files: LibFile[] = [BASE_FILE, HDR]) => {
    const { rt, lib } = await runtimeOf(lookdev, extra, files)
    return { rt, create: () => RuntimeLook.create(rt, null, { hub: {} as never, stage: {} as never, shell: lib.shell, asset: ASSET }, build) }
  }
  const failing = async (p: Promise<unknown>) => {
    const e = await rejection(p)
    expect(e).toBeInstanceOf(SceneLookDocError)
    return e as SceneLookDocError
  }
  const CAMS = { cameras: { wide: { position: [0, 1, 5], target: [0, 0, 0] } } }

  it('a missing base is lookdev.base, said with the scene file — in the viewer, a thumbnail and bb render alike', async () => {
    const e = await failing((await lookAt({ base: '../look/missing.lookdev.json' })).create())
    expect((e.problem as SceneLookError).code).toBe('noBase')
    expect(e.problem.field).toBe('lookdev.base')
    expect(e.message).toBe('scenes/dock.scene.json 的 lookdev.base：资产库里没有 look/missing.lookdev.json')
    // the failure the viewer shows and the render worker reports (2020bf3 failure.test.ts)
    expect(describeFailure(e, zh)).toEqual({ title: '无法加载场景', detail: 'scenes/dock.scene.json 的 lookdev.base：资产库里没有 look/missing.lookdev.json' })
    expect(describeFailure(e, en)).toEqual({ title: 'Could not load scene', detail: 'scenes/dock.scene.json, lookdev.base: look/missing.lookdev.json is not in the library' })
    expect(toRenderFailure(e)).toMatchObject({ retryable: false, message: '无法加载场景: scenes/dock.scene.json 的 lookdev.base：资产库里没有 look/missing.lookdev.json' })
    // the string form of lookdev is the same field
    const str = await failing((await lookAt('../look/missing.lookdev.json')).create())
    expect(str.message).toBe('scenes/dock.scene.json 的 lookdev.base：资产库里没有 look/missing.lookdev.json')
  })

  it('a base that is no valid LookDev is badBase on lookdev.base', async () => {
    const e = await failing((await lookAt({ base: '../look/share.lookdev.json' }, {}, [{ path: 'look/share.lookdev.json', text: '{ nope' }])).create())
    expect((e.problem as SceneLookError).code).toBe('badBase')
    expect(e.message).toMatch(/^scenes\/dock\.scene\.json 的 lookdev\.base：底子 look\/share\.lookdev\.json 不是有效的画面设定（look\/share\.lookdev\.json 的 整个文件：不是合法的 JSON（.+）$/)
    expect(new SceneLookDocError(e.source, e.problem, en).message).toMatch(/^scenes\/dock\.scene\.json, lookdev\.base: The base look\/share\.lookdev\.json is not a valid LookDev \(.+\)$/)
  })

  it('a light patch is lookdev.lights[i] (its place in the file), a field of it lookdev.lights[i].field', async () => {
    const lamp = await failing((await lookAt({ base: '../look/share.lookdev.json', lights: [{ id: 'lamp', power: 40 }] })).create())
    expect(lamp.message).toBe('scenes/dock.scene.json 的 lookdev.lights[0]：底子里没有叫 lamp 的光；新加一盏要写 type')
    const retype = await failing((await lookAt({ base: '../look/share.lookdev.json', lights: [{ id: 'sun', type: 'point' }] })).create())
    expect(retype.message).toBe('scenes/dock.scene.json 的 lookdev.lights[0].type：不能改光的 type（底子里是 sun）')
    // i is the index in the file's lookdev.lights; a field the composed look refuses is that patch's field
    const second = await failing((await lookAt({ base: '../look/share.lookdev.json', lights: [{ id: 'sun', strength: 3 }, { id: 'env', strength: -1 }] })).create())
    expect(second.problem.field).toBe('lookdev.lights[1].strength')
    // a light only a key track names (no lookdev.lights entry) is that track, at the moments it holds a value (as
    // 2020bf3: the LookDev path is refused where the base has no such light)
    const keyed = await lookAt({ base: '../look/share.lookdev.json' }, {
      timeline: { duration: 4, tracks: [{ lookdev: 'lights.key.strength', keys: [{ t: 0, value: 1 }] }], shots: [] }
    })
    const k = await failing((await keyed.create()).at(1, null))
    expect(k.problem.field).toBe('timeline.tracks[0]')
    expect((k.problem as SceneLookError).code).toBe('noPath')
  })

  it('a value of lookdev.set is lookdev.set["p"]', async () => {
    const e = await failing((await lookAt({ base: '../look/share.lookdev.json', set: { 'lights.sun.strength': true } })).create())
    expect(e.message).toBe('scenes/dock.scene.json 的 lookdev.set["lights.sun.strength"]：要和底子里的一样是 number')
  })

  it('a key track\'s value is timeline.tracks[i] (the file\'s track), at the moment it is wrong', async () => {
    // a shot `set` track goes before the file's lookdev tracks in version 3: the index is still the file's
    const { rt, create } = await lookAt('../look/share.lookdev.json', {
      ...CAMS,
      timeline: {
        duration: 4,
        tracks: [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: true }] }],
        shots: [{ name: 'open', camera: 'wide', from: 0, to: 4, set: { 'background.color': '#000000' } }]
      }
    })
    const look = await create()
    const e = await failing(look.at(1, rt.cameraAt(1)))
    expect(e.problem.field).toBe('timeline.tracks[0]')
    expect(e.message).toBe('scenes/dock.scene.json 的 timeline.tracks[0]：要和底子里的一样是 number')
    const neg = await lookAt('../look/share.lookdev.json', { timeline: { duration: 4, tracks: [{ lookdev: 'lights.sun.strength', keys: [{ t: 0, value: 1 }, { t: 2, value: -1 }] }], shots: [] } })
    const e2 = await failing((await neg.create()).at(3, null))
    expect(e2.problem.field).toBe('timeline.tracks[0]')
  })

  it('a shot\'s set is timeline.shots[i].set["p"] of the shot playing, as that shot spells the path', async () => {
    const { rt, create } = await lookAt('../look/share.lookdev.json', {
      ...CAMS,
      timeline: {
        duration: 6, tracks: [],
        shots: [
          { name: 'open', camera: 'wide', from: 0, to: 2, set: { 'post.steps[1].ev': -2 } },
          // a value of another kind than the light field takes: still read, refused at its moment (as in version 2)
          { name: 'mid', camera: 'wide', from: 2, to: 4, set: { 'lights.sun.color': 5 } },
          { name: 'still', camera: 'wide', from: 4, to: 5 },
          // the same value as the first shot's, spelt another way (C1): one track, each shot named as it spells it
          { name: 'close', camera: 'wide', from: 5, to: 6, set: { 'post.steps[01].ev': -4 } }
        ]
      }
    })
    const look = await create()
    expect((await failing(look.at(1, rt.cameraAt(1)))).problem.field).toBe('timeline.shots[0].set["post.steps[1].ev"]')
    const mid = await failing(look.at(3, rt.cameraAt(3)))
    expect(mid.message).toBe('scenes/dock.scene.json 的 timeline.shots[1].set["lights.sun.color"]：要和底子里的一样是 #RRGGBB')
    await look.at(4.5, rt.cameraAt(4.5)) // nothing set in this shot: fine
    expect((await failing(look.at(5.5, rt.cameraAt(5.5)))).problem.field).toBe('timeline.shots[3].set["post.steps[01].ev"]')
    // a light the base does not have, named only by a shot's set: the look is made; that shot's moments are refused,
    // naming it (2020bf3 preview-look-web.test.ts 385-390), and the moments outside it draw
    const zzz = await lookAt('../look/share.lookdev.json', {
      ...CAMS, timeline: { duration: 6, tracks: [], shots: [{ name: 'open', camera: 'wide', from: 0, to: 4, set: { 'lights.zzz.strength': 1 } }, { name: 'after', camera: 'wide', from: 4, to: 6 }] }
    })
    const zl = await zzz.create()
    expect((await failing(zl.at(1, zzz.rt.cameraAt(1)))).problem.field).toBe('timeline.shots[0].set["lights.zzz.strength"]')
    await zl.at(5, zzz.rt.cameraAt(5))
  })

  it('a version 1 file with a version 2 field says lookdev, as before', async () => {
    const e = await rejection(runtimeOf('../look/share.lookdev.json', { version: 1 }))
    expect(describeFailure(e, zh).detail).toBe('scenes/dock.scene.json 的 lookdev：这是 version 2 的字段 lookdev，把 version 改成 2')
  })

  it('a version 3 file keeps naming the object and the component', async () => {
    const v3 = { bowerbird: 'scene', version: 3, objects: [{ name: '画面', components: { volume: { lookdev: '../look/missing.lookdev.json' } } }] }
    const e = await failing((await lookAt(undefined, v3)).create())
    expect(e.message).toBe('scenes/dock.scene.json 的 画面 上的 volume.lookdev：资产库里没有 look/missing.lookdev.json')
  })
})

/* ───────────── a look per moment: one rule for the viewer, thumbnails and bb render ───────────── */

describe('a look per moment for a scene without its own look whose timeline changes look values (P1-2)', () => {
  const PREVIEW = 'lib:look/share.lookdev.json'
  const CAMS = { cameras: { wide: { position: [0, 1, 5], target: [0, 0, 0] } } }
  const SHOTS = {
    ...CAMS,
    timeline: {
      duration: 4,
      tracks: [{ lookdev: 'background.color', keys: [{ t: 0, value: '#000000' }, { t: 4, value: '#FFFFFF' }] }],
      shots: [{ name: 'open', camera: 'wide', from: 0, to: 2 }, { name: 'close', camera: 'wide', from: 2, to: 4, set: { 'lights.sun.strength': 7 } }]
    }
  }
  const create = (rt: SceneRuntime, lib: FakeLibrary, finish?: (r: Resolved) => Resolved) =>
    RuntimeLook.create(rt, PREVIEW, { hub: {} as never, stage: {} as never, shell: lib.shell, asset: ASSET, ...(finish ? { finish } : {}) }, build)

  it('drawn on a look per moment: its own look; else the preview look when the timeline changes it; else none', async () => {
    expect(drawsMomentLook((await runtimeOf('../look/share.lookdev.json', SHOTS)).rt, PREVIEW)).toBe(true)
    const none = (await runtimeOf(undefined, SHOTS)).rt
    expect(drawsMomentLook(none, PREVIEW)).toBe(true)
    // the preview look not known yet: nothing to build
    expect(drawsMomentLook(none, null)).toBe(false)
    // nothing in the look changes over time: the preview look is drawn as it is
    expect(drawsMomentLook((await runtimeOf(undefined, CAMS)).rt, PREVIEW)).toBe(false)
  })

  it('the shot\'s set and the key tracks go on the preview look at each moment (keyframes, then the shot, then the base)', async () => {
    const { rt, lib } = await runtimeOf(undefined, SHOTS)
    const look = await create(rt, lib)
    const at = async (t: number) => fake(await look.at(t, rt.cameraAt(t))).resolved
    const one = await at(1)
    expect(one.doc.lights.find(l => l.id === 'sun')).toMatchObject({ strength: 2 })
    expect(one.raw.background).toEqual({ type: 'color', color: '#404040' })
    const three = await at(3)
    expect(three.doc.lights.find(l => l.id === 'sun')).toMatchObject({ strength: 7 })
    expect(three.raw.background).toEqual({ type: 'color', color: '#bfbfbf' })
    // the base is the preview look itself: its files are read next to it
    expect(await three.fileUrl('sky.hdr')).toBe(`mem://${lib.shell.library.id}/${lib.idOf(HDR.path)}`)
  })

  it('the same moment composes the same values whichever caller asks: a thumbnail only trims what it draws afterwards', async () => {
    const { rt, lib } = await runtimeOf(undefined, SHOTS)
    const viewer = await create(rt, lib)
    const thumb = await create(rt, lib, r => ({ ...r, raw: forThumbnail(r.raw), doc: checkLookdev(forThumbnail(r.raw)) }))
    const cam = rt.cameraAt(3)
    const v = fake(await viewer.at(3, cam)).resolved, th = fake(await thumb.at(3, cam)).resolved
    expect(th.raw.lights).toEqual(v.raw.lights)
    expect(th.doc.lights.find(l => l.id === 'sun')).toMatchObject({ strength: 7 })
    expect(th.raw.background).toEqual({ type: 'transparent' })
  })

  it('a preview look that cannot be read is said as itself, not as a lookdev.base the scene does not have', async () => {
    const { rt, lib } = await runtimeOf(undefined, SHOTS, [])
    const e = await rejection(create(rt, lib))
    expect(e).toBeInstanceOf(LookdevFileError)
    expect((e as LookdevFileError).file).toBe('look/share.lookdev.json')
  })

  it('the viewer, thumbnails and bb render all take a scene\'s look by one rule', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
    // the runtime's look per moment, by the runtime's rule (drawsMomentLook)
    for (const f of ['render.ts', 'thumbnail.ts', 'viewer/Viewer.tsx']) {
      expect(src(f), f).toMatch(/\bdrawsMomentLook\(/)
      expect(src(f), f).toMatch(/RuntimeLook\.create\(/)
    }
    expect(fs.existsSync(path.join(__dirname, '..', 'lookdev', 'scene-look.ts'))).toBe(false)
  })
})

/* ───────────── the look a thumbnail is drawn with: the worker's shell, never a guess ───────────── */

describe('thumbnailChoice (P2-3: the render worker hands the shell; without settings the task is tried again)', () => {
  const boy = { name: 'boy.glb', path: BOY.path, format: 'model' }

  it('reads the settings of the shell it is given', async () => {
    const lib = library([BOY], { thumbnails: 'full', lookdev: 'builtin:sunset' })
    expect(await thumbnailChoice(boy, undefined, lib.shell as unknown as ShellApi)).toEqual({ id: 'builtin:sunset', own: false, mode: 'full' })
    expect(await thumbnailChoice(boy, undefined, library([BOY]).shell as unknown as ShellApi)).toEqual({ id: 'builtin:studio', own: false, mode: 'studio' })
  })

  it('no shell, or settings that cannot be read: a retryable failure, not the built-in studio', async () => {
    const none = await rejection(thumbnailChoice(boy, undefined, null))
    expect(none).toBeInstanceOf(LookSettingsError)
    expect(toRenderFailure(none)).toMatchObject({ retryable: true, message: expect.stringContaining('资产库设置') })
    expect(toRenderFailure(none).errorI18n?.translations.en).toMatch(/library settings/)
    const offline = await rejection(thumbnailChoice(boy, undefined, library([BOY], 'fails').shell as unknown as ShellApi))
    expect(offline).toBeInstanceOf(LookSettingsError)
    expect(toRenderFailure(offline)).toMatchObject({ retryable: true, message: expect.stringContaining('offline') })
  })

  it('the worker\'s entry points take the shell as their third argument; no page-wide wait for one', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'thumbnail.ts'), 'utf8')
    expect(src).toMatch(/export function renderThumbnail\(asset: AssetDetail, source: FileSource, options\?: ThumbnailOptions\)/)
    expect(src).toMatch(/export function renderSummary\(asset: AssetDetail, source: FileSource, options\?: ThumbnailOptions\)/)
    expect(src).not.toMatch(/SHELL_WAIT_MS|shellSoon/)
  })
})

/* ───────────── the render summary says where the look came from, in the page's words ───────────── */

describe('lookLine (P2-7: bb render\'s look line)', () => {
  it('names the look and its source through i18n, like the viewer\'s source label', () => {
    expect(lookLine({ id: 'lib:looks/dusk.lookdev.json', source: 'folder', folder: 'rig' }, zh)).toBe('LookDev looks/dusk.lookdev.json（文件夹 rig）')
    expect(lookLine({ id: 'lib:looks/dusk.lookdev.json', source: 'folder', folder: '' }, zh)).toBe('LookDev looks/dusk.lookdev.json（文件夹 /）')
    expect(lookLine({ id: 'lib:looks/dusk.lookdev.json', source: 'library' }, zh)).toBe('LookDev looks/dusk.lookdev.json（全库默认）')
    expect(lookLine({ id: 'builtin:studio', source: 'builtin' }, zh)).toBe('LookDev builtin:studio（内置）')
    expect(lookLine({ id: `scene:${SCENE_PATH}`, source: 'scene' }, zh)).toBe(`LookDev scene:${SCENE_PATH}（场景自带）`)
    expect(lookLine({ id: 'builtin:night', source: 'param' }, zh)).toBe('LookDev builtin:night（参数 lookdev）')
    expect(lookLine({ id: 'builtin:night', source: 'param' }, en)).toBe('LookDev builtin:night (lookdev parameter)')
    expect(lookLine({ id: 'lib:looks/dusk.lookdev.json', source: 'library' }, en)).toBe('LookDev looks/dusk.lookdev.json (Library default)')
  })
})
