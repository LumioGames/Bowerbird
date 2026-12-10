/**
 * A library from before ADR-075 keeps working (ADR-075 §2, ADR-114 §2, scenes.md「默认预览设定」). Its model plugin
 * settings hold the older `defaultEnvironment` (studio / sunset / overcast / night) instead of `lookdev`. Over the REAL
 * kernel and server with the built-in plugins:
 *
 * - the kernel takes the old key (the manifest still declares it, with the library): the settings page, which writes
 *   the stored values plus its change, saves;
 * - the model plugin's server part reads it as the web does (`libraryLookSetting`): the built-in preset of the same
 *   name, unless `lookdev` is written; the thumbnail cache key follows that look;
 * - 「设为默认」writes `lookdev` back without the old key.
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
import { withLibraryLook } from '../../packages/three-kit/src/web/viewer/temp-view'
import { lookdevSetting } from '../../packages/three-kit/src/web/settings'

const REPO = path.resolve(import.meta.dirname, '../..')
const BUILT = fs.existsSync(path.join(REPO, 'plugins', 'model', 'dist', 'server.js'))
const MODEL = 'bowerbird.model'
const CRATE = 'props/crate.glb'

describe.skipIf(!BUILT)('a library that still has the old defaultEnvironment (real kernel)', () => {
  let tmp: string
  let hub: Hub
  let server: RunningServer
  let api: ApiClient
  let lib: string
  let crateId: string

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-old-environment-'))
    const root = path.join(tmp, 'lib')
    fs.mkdirSync(path.join(root, 'props'), { recursive: true })
    fs.writeFileSync(path.join(root, CRATE), makeGlb())
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(REPO, 'plugins')], watch: false })
    lib = (await hub.initLibrary(root, '旧环境')).id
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

  const put = (values: Record<string, unknown>) => api.plugins.putLibrarySettings(lib, MODEL, values)
  const stored = async () => (await api.plugins.librarySettings(lib, MODEL)).values ?? {}
  const crateInputs = async () => {
    const model = (await hub.library(lib)).plugins().format('model')
    return model!.handler!.renderInputs!({ id: crateId, name: 'crate.glb', path: CRATE } as never)
  }
  /** The look in the cache key, and the one the web reads from the same stored values: they are the same. */
  const looks = async () => {
    const key = (await crateInputs()).find(x => 'value' in x && String(x.value).startsWith('look:'))
    return { server: key && 'value' in key ? String(key.value).slice('look:'.length) : null, web: lookdevSetting(await stored()) }
  }

  it('the kernel takes the old key; server and web both read it as the built-in preset of the same name', async () => {
    await put({ defaultEnvironment: 'night', thumbnails: 'preview' })
    expect(await stored()).toEqual({ defaultEnvironment: 'night', thumbnails: 'preview' })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:night' }])
    expect(await looks()).toEqual({ server: 'builtin:night', web: 'builtin:night' })
  })

  it('a written lookdev wins over the old key, on the server as on the web', async () => {
    await put({ defaultEnvironment: 'night', lookdev: 'builtin:sunset', thumbnails: 'full' })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:full' }, { value: 'look:builtin:sunset' }])
    expect(await looks()).toEqual({ server: 'builtin:sunset', web: 'builtin:sunset' })
    // what the old key names no built-in preset: the built-in studio
    await put({ defaultEnvironment: 'asset:0192f3a4', thumbnails: 'preview' })
    expect(await looks()).toEqual({ server: 'builtin:studio', web: 'builtin:studio' })
    // neither written: the built-in studio (`lookdev` has no manifest default, so the old key can be seen)
    await put({ thumbnails: 'preview' })
    expect(await looks()).toEqual({ server: 'builtin:studio', web: 'builtin:studio' })
  })

  it('the settings page (the stored values plus its change) saves with the old key there', async () => {
    await put({ defaultEnvironment: 'sunset' })
    await put({ ...(await stored()), thumbnails: 'preview' })
    expect(await stored()).toEqual({ defaultEnvironment: 'sunset', thumbnails: 'preview' })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:sunset' }])
  })

  it('「设为默认 → 全库」writes lookdev and drops the old key', async () => {
    await put({ defaultEnvironment: 'night', thumbnails: 'preview' })
    await put(withLibraryLook(await stored(), 'builtin:overcast'))
    expect(await stored()).toEqual({ thumbnails: 'preview', lookdev: 'builtin:overcast' })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:builtin:overcast' }])
  })
})
