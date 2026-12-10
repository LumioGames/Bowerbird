/**
 * A scene's thumbnail follows its look (ADR-113, ADR-075 §11), over the REAL kernel and server with the built-in
 * plugins: once its thumbnail is rendered,
 *
 * - changing the scene's `lookdev.lights` queues a new thumbnail (the cache key changed);
 * - an environment light the scene adds names its HDR next to the scene file: the file is in the scene's render
 *   inputs, and changing that file on disk queues a new thumbnail too.
 *
 * The kernel loads the plugins' built server parts: needs `pnpm build`, skipped otherwise.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { startServer, type RunningServer } from '@bowerbird/server'
import { createApiClient, type ApiClient, type RenderTask } from '@bowerbird/schema'
import { makeGlb } from '@bowerbird/plugin-sdk/testing'

const REPO = path.resolve(import.meta.dirname, '../..')
const BUILT = ['model', 'scene'].every(p => fs.existsSync(path.join(REPO, 'plugins', p, 'dist', 'server.js')))
const SCENE = 'scenes/dock.scene.json'
const DAY = {
  bowerbird: 'lookdev', version: 1, name: 'Day', coordinates: 'gltf',
  lights: [{ id: 'sun', type: 'sun', direction: [0, -1, 0], strength: 2 }],
  shading: { default: { shader: 'pbr' } },
  background: { type: 'color', color: '#202020' }
}
const scene = (lights: unknown[]) => JSON.stringify({
  bowerbird: 'scene', version: 2, items: [{ name: 'crate', file: '../props/crate.glb' }],
  lookdev: { base: '../looks/day.lookdev.json', lights, set: {} }
}, null, 2)

describe.skipIf(!BUILT)('a scene\'s thumbnail key follows its look (real kernel)', () => {
  let tmp: string
  let root: string
  let hub: Hub
  let server: RunningServer
  let api: ApiClient
  let lib: string
  let sceneId: string

  const until = async <T,>(what: string, get: () => Promise<T | null | undefined>, ms = 60_000): Promise<T> => {
    const deadline = Date.now() + ms
    for (;;) {
      const v = await get()
      if (v) return v
      if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
      await new Promise(r => setTimeout(r, 100))
    }
  }
  const webp = (s: string) => new Blob([`WEBP:${s}`], { type: 'image/webp' })
  /** Render what waits as a page would; the scene's own tasks are listed. */
  const drain = async (): Promise<RenderTask[]> => {
    const done: RenderTask[] = []
    for (let task = (await api.render.next(lib, [sceneId])).task; task; task = (await api.render.next(lib, [sceneId])).task) {
      await api.render.submit(lib, task.job, task.kind === 'thumbnail' ? { thumb: webp(task.assetId), turnaround: webp('turn') } : { turnaround: webp('turn') }, { aspect: 1 })
      if (task.assetId === sceneId) done.push(task)
    }
    return done
  }
  /** The scene's next thumbnail task, after a rescan picked up what changed on disk. */
  const sceneTaskAfter = async (change: () => void): Promise<RenderTask> => {
    change()
    await api.libraries.rescan(lib)
    return until('a new thumbnail task for the scene', async () => {
      const task = (await api.render.next(lib, [sceneId])).task
      if (!task) return null
      if (task.assetId !== sceneId) {
        await api.render.submit(lib, task.job, { thumb: webp(task.assetId), turnaround: webp('turn') }, { aspect: 1 })
        return null
      }
      return task
    })
  }
  const inputs = async () => {
    const handler = (await hub.library(lib)).plugins().format('scene')!.handler!
    return handler.renderInputs!({ id: sceneId, name: 'dock.scene.json', path: SCENE, absPath: path.join(root, SCENE) } as never)
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-scene-key-'))
    root = path.join(tmp, 'lib')
    for (const d of ['looks', 'props', 'scenes']) fs.mkdirSync(path.join(root, d), { recursive: true })
    fs.writeFileSync(path.join(root, 'looks/day.lookdev.json'), JSON.stringify(DAY))
    fs.writeFileSync(path.join(root, 'props/crate.glb'), makeGlb())
    fs.writeFileSync(path.join(root, 'scenes/sky.hdr'), 'first sky')
    fs.writeFileSync(path.join(root, SCENE), scene([]))
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(REPO, 'plugins')], watch: false })
    lib = (await hub.initLibrary(root, '场景缩略图')).id
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, print: () => undefined })
    api = createApiClient({ baseUrl: server.url, actor: 'user:test' })
    sceneId = await until('the scene probed', async () => (await api.search(lib, { limit: 50 })).items.find(a => a.path === SCENE && a.format === 'scene')?.id)
    // its first thumbnail, rendered
    await until('the scene\'s first thumbnail task', async () => ((await drain()).some(t => t.kind === 'thumbnail') ? true : null))
    expect(await drain()).toEqual([])
  }, 120_000)

  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('changing lookdev.lights queues a new thumbnail', async () => {
    const task = await sceneTaskAfter(() => fs.writeFileSync(path.join(root, SCENE), scene([{ id: 'sun', strength: 5 }])))
    expect(task.kind).toBe('thumbnail')
    // rendered (the re-probe may hand it out under a newer job), then nothing else waits for the scene
    expect((await drain()).every(t => t.kind === 'thumbnail' || t.kind === 'summary')).toBe(true)
    expect(await drain()).toEqual([])
  }, 90_000)

  it('an HDR the scene adds is read next to the scene: it is an input, and changing it queues a new thumbnail', async () => {
    await sceneTaskAfter(() => fs.writeFileSync(path.join(root, SCENE), scene([{ id: 'sky', type: 'environment', hdr: 'sky.hdr' }])))
    await drain()
    expect(await inputs()).toContainEqual({ path: 'scenes/sky.hdr' })
    const task = await sceneTaskAfter(() => fs.writeFileSync(path.join(root, 'scenes/sky.hdr'), 'second sky'))
    expect(task.kind).toBe('thumbnail')
  }, 90_000)
})
