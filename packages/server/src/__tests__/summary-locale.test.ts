import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createHub } from '@bowerbird/core'
import { AssetDetail } from '@bowerbird/schema'
import { buildApp } from '../app.js'

it('serves a cached English summary while asset detail keeps the source and translations', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-summary-'))
  const root = path.join(tmp, 'library')
  fs.mkdirSync(root)
  const hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.resolve(import.meta.dirname, '../../../../plugins')], watch: false })
  const app = await buildApp({ hub, host: '127.0.0.1' })
  try {
    const lib = await hub.initLibrary(root)
    const svc = await hub.library(lib.id)
    await svc.ready?.()
    const ctx = { actor: 'user:test', isLocal: true }
    const { asset } = await svc.register({ fields: {}, file: { name: 'note.txt', data: Buffer.from('Hello.') } }, ctx)
    const url = `/api/v1/libraries/${lib.id}/assets/${asset!.id}`
    const headers = { 'accept-language': 'en-US' }
    const source = '标题：note.txt\n\nHello.'
    const en = 'The title is “note.txt”.\n\nHello.'
    await vi.waitFor(async () => {
      const detail = await app.inject({ url, headers })
      expect(detail.statusCode).toBe(200)
      expect(AssetDetail.parse(detail.json())).toMatchObject({ summary: source, summaryI18n: { source, translations: { en } } })
    }, { timeout: 4000 })
    const response = await app.inject({ url: url + '/summary', headers })
    expect(response.headers['content-language']).toBe('en')
    expect(response.headers.vary).toContain('Accept-Language')
    expect(response.json().text).toBe(en)
    expect((await app.inject({ url: url + '/summary' })).json().text).toBe(source)
  } finally {
    app.sse.closeAll()
    await app.close()
    await hub.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
