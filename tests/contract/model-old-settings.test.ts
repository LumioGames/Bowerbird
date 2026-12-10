/**
 * A library from before ADR-114 keeps working (ADR-114 §2, scenes.md「默认预览设定」). Its model plugin settings hold
 * the old switch `thumbnailLookdev: true`. Over the REAL kernel and server with the built-in plugins:
 *
 * - the model viewer's「设为默认」(this folder / the whole library) saves: what it writes back has the old switch as
 *   `thumbnails: preview`, without the old key;
 * - the settings page, which writes the stored values plus its change, saves too (the old key is still declared);
 * - the model plugin's server part reads the old switch as `preview`: the thumbnail cache key follows the preview look.
 *
 * The kernel loads the plugins' built server parts: needs `pnpm build`, skipped otherwise.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { startServer, type RunningServer } from '@bowerbird/server'
import { createApiClient, type ApiClient } from '@bowerbird/schema'
import { makeGlb } from '@bowerbird/plugin-sdk/testing'
import { withFolderLook, withLibraryLook } from '../../packages/three-kit/src/web/viewer/temp-view'

const REPO = path.resolve(import.meta.dirname, '../..')
const BUILT = fs.existsSync(path.join(REPO, 'plugins', 'model', 'dist', 'server.js'))
const MODEL = 'bowerbird.model'
const LOOK = 'looks/day.lookdev.json'
const CRATE = 'props/crate.glb'
const DAY = {
  bowerbird: 'lookdev', version: 1, name: 'Day', coordinates: 'gltf',
  lights: [{ id: 'sun', type: 'sun', direction: [0, -1, 0], strength: 2 }],
  shading: { default: { shader: 'pbr' } },
  background: { type: 'color', color: '#202020' }
}

describe.skipIf(!BUILT)('a library that still has the old thumbnailLookdev switch (real kernel)', () => {
  let tmp: string
  let hub: Hub
  let server: RunningServer
  let api: ApiClient
  let lib: string
  let crateId: string

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-old-settings-'))
    const root = path.join(tmp, 'lib')
    fs.mkdirSync(path.join(root, 'looks'), { recursive: true })
    fs.mkdirSync(path.join(root, 'props'), { recursive: true })
    fs.writeFileSync(path.join(root, LOOK), JSON.stringify(DAY))
    fs.writeFileSync(path.join(root, CRATE), makeGlb())
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(REPO, 'plugins')], watch: false })
    lib = (await hub.initLibrary(root, '旧设置')).id
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, print: () => undefined })
    api = createApiClient({ baseUrl: server.url, actor: 'user:test' })
    const deadline = Date.now() + 60_000
    for (;;) {
      const crate = (await api.search(lib, { limit: 50 })).items.find(a => a.path === CRATE && a.format === 'model')
      if (crate) { crateId = crate.id; break }
      if (Date.now() > deadline) throw new Error('the model was not probed in time')
      await new Promise(r => setTimeout(r, 100))
    }
  }, 90_000)

  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  /** The library as an old Bowerbird left it. */
  const oldLibrary = () => api.plugins.putLibrarySettings(lib, MODEL, { thumbnailLookdev: true })
  const stored = async () => (await api.plugins.librarySettings(lib, MODEL)).values ?? {}
  const crateInputs = async () => {
    const model = (await hub.library(lib)).plugins().format('model')
    return model!.handler!.renderInputs!({ id: crateId, name: 'crate.glb', path: CRATE } as never)
  }

  it('「设为默认 → 全库」saves; the old switch is written as thumbnails: preview; the cache key follows the look', async () => {
    await oldLibrary()
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:studio' }])
    // what Viewer.tsx setLookDefault does: read the stored values, change them, put the whole set back
    await api.plugins.putLibrarySettings(lib, MODEL, withLibraryLook(await stored(), LOOK))
    expect(await stored()).toEqual({ thumbnails: 'preview', lookdev: LOOK })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:' + LOOK }, { path: LOOK }])
  })

  it('「设为默认 → 这个文件夹」saves the same way', async () => {
    await oldLibrary()
    await api.plugins.putLibrarySettings(lib, MODEL, withFolderLook(await stored(), 'props', 'builtin:sunset'))
    expect(await stored()).toEqual({ thumbnails: 'preview', lookdevByFolder: [{ folder: 'props', lookdev: 'builtin:sunset' }] })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:sunset' }])
  })

  it('the settings page (the stored values plus its change) saves, and the old switch still reads as preview', async () => {
    await oldLibrary()
    await api.plugins.putLibrarySettings(lib, MODEL, { ...(await stored()), lookdev: LOOK })
    expect(await stored()).toEqual({ thumbnailLookdev: true, lookdev: LOOK })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:' + LOOK }, { path: LOOK }])
    // an explicit `thumbnails` wins over the old switch
    await api.plugins.putLibrarySettings(lib, MODEL, { ...(await stored()), thumbnails: 'studio' })
    expect(await crateInputs()).toEqual([])
  })
})
