import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { createApiClient, type ApiClient } from '@bowerbird/schema'
import { buildApp } from '../app.js'
import { createFakeHub, LIB } from './fake-hub.js'

describe('canvas routes with the real kernel and typed HTTP client', () => {
  let tmp: string
  let hub: Hub
  let app: Awaited<ReturnType<typeof buildApp>>
  let api: ApiClient
  let lib: string
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-canvas-http-'))
    const root = path.join(tmp, 'library')
    fs.mkdirSync(root)
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [], watch: false, processing: false })
    lib = (await hub.initLibrary(root)).id
    app = await buildApp({ hub, host: '127.0.0.1' })
    api = createApiClient({ fetch: async (url, init) => {
      const res = await app.inject({ method: init!.method as 'GET' | 'PUT' | 'DELETE', url: String(url),
        headers: init!.headers as Record<string, string>, payload: init!.body as string | undefined })
      return new Response(res.statusCode === 204 ? null : res.body, { status: res.statusCode })
    } })
  })
  afterEach(async () => {
    await app?.close()
    await hub?.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('lists saved titles, reflects renames and deletes the same encoded id as GET and PUT', async () => {
    expect(await api.canvases.list(lib)).toEqual({ canvases: [] })
    const id = 'ws:a__b'
    await api.canvases.put(lib, id, { id, title: 'First', versions: [{ nodes: [1] }] })
    const { workspace } = await api.canvases.put(lib, id, { id, title: 'Second', versions: [{ nodes: [1] }] })
    expect(await api.canvases.list(lib)).toEqual({ canvases: [{ id, title: 'Second', updatedAt: workspace!.updatedAt }] })
    await api.canvases.remove(lib, id)
    expect(await api.canvases.get(lib, id)).toEqual({ workspace: null })
    expect(await api.canvases.list(lib)).toEqual({ canvases: [] })
    await expect(api.canvases.remove(lib, id)).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })

  it('rejects unsafe identifiers and scopes both operations to a real library', async () => {
    await expect(api.canvases.remove(lib, 'a..b')).rejects.toMatchObject({ status: 400, code: 'validation_failed' })
    await expect(api.canvases.list('missing')).rejects.toMatchObject({ status: 404 })
    await expect(api.canvases.remove('missing', 'canvas')).rejects.toMatchObject({ status: 404 })
  })
})

it('reports unsupported for both canvas commands on a kernel with only get and save', async () => {
  const fake = createFakeHub({ svc: { canvas: async () => null, saveCanvas: async (_id, ws) => ws } })
  const app = await buildApp({ hub: fake.hub, host: '127.0.0.1' })
  try {
    const base = `/api/v1/libraries/${LIB}/canvases`
    for (const method of ['GET', 'DELETE'] as const) {
      const res = await app.inject({ method, url: method === 'GET' ? base : base + '/ws-test' })
      expect(res.statusCode).toBe(501)
      expect(res.json().error).toMatchObject({ code: 'unsupported', message: '这个版本的内核还不支持列出和删除画布' })
    }
  } finally {
    await app.close()
    fake.cleanup()
  }
})
