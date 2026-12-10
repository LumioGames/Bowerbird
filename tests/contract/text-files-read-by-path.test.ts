/**
 * A file the document plugin shows as text is still an ordinary library file that others read by its path (ADR-093).
 * The case that matters: the model plugin's LookDev (ADR-075, ADR-076) reads `*.lookdev.json` presets and the `.glsl`
 * shader files they name by library path, and the document plugin claims both as formats. Over the REAL kernel and
 * server with the built-in plugins, on the samples `fixtures/scripts/generate-text-formats.mjs` writes:
 *
 * - both files are document assets (text cell, type mark, text in the search index);
 * - the model viewer's reader lists the preset, reads it and reads the shader, byte for byte;
 * - the model plugin's server part names both files as what a thumbnail depends on, and the kernel has their
 *   fingerprints.
 *
 * The kernel loads the plugins' built server parts: needs `pnpm build`, skipped otherwise.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { startServer, type RunningServer } from '@bowerbird/server'
import { createApiClient, type ApiClient, type AssetSummary } from '@bowerbird/schema'
import { makeGlb } from '@bowerbird/plugin-sdk/testing'
import { libraryEntries, resolveLookdev, type Shell } from '../../packages/three-kit/src/web/lookdev/catalog'

const REPO = path.resolve(import.meta.dirname, '../..')
const BUILT = ['doc', 'model', 'search-keyword'].every(p => fs.existsSync(path.join(REPO, 'plugins', p, 'dist', 'server.js')))
const LOOK = 'looks/town-day.lookdev.json'
const SHADER = 'looks/town-toon.glsl'

describe.skipIf(!BUILT)('LookDev reads its preset and shader files after the document plugin claims them (real kernel)', () => {
  let tmp: string
  let root: string
  let hub: Hub
  let server: RunningServer
  let api: ApiClient
  let lib: string
  let files: Array<{ path: string; as: string | null }>
  const byPath = new Map<string, AssetSummary>()

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-text-by-path-'))
    root = path.join(tmp, 'lib')
    files = JSON.parse(execFileSync(process.execPath, [path.join(REPO, 'fixtures/scripts/generate-text-formats.mjs'), root, '--json'], { cwd: REPO, encoding: 'utf8' })).files
    // a model next to the look, so the model plugin has something to render with it
    fs.writeFileSync(path.join(root, 'looks', 'crate.glb'), makeGlb())
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [path.join(REPO, 'plugins')], watch: false })
    lib = (await hub.initLibrary(root, '文本格式')).id
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, print: () => undefined })
    api = createApiClient({ baseUrl: server.url, actor: 'user:test' })
    // every file indexed, and each one the document plugin reads probed (its type mark is there)
    const deadline = Date.now() + 90_000
    const late = (what: string, data: unknown) => { if (Date.now() > deadline) throw new Error(`the sample library was not processed in time (${what}): ${JSON.stringify(data)}`) }
    for (;;) {
      const items = (await api.search(lib, { limit: 200 })).items
      byPath.clear()
      for (const a of items) byPath.set(a.path, a)
      const ready = files.every(f => { const a = byPath.get(f.path); return !!a && (f.as ? a.badge === f.as : true) }) && byPath.get('looks/crate.glb')?.format === 'model'
      if (ready) break
      late('probe', items.map(a => [a.path, a.format, a.badge]))
      await new Promise(r => setTimeout(r, 100))
    }
    // the full-text index is a later stage than the probe: wait until every text file has been through it
    for (const f of files.filter(x => x.as)) {
      for (;;) {
        const stages = (await api.assets.get(lib, byPath.get(f.path)!.id)).stages
        if (stages.some(s => s.stage === 'index' && s.status === 'done')) break
        late(`index of ${f.path}`, stages)
        await new Promise(r => setTimeout(r, 100))
      }
    }
  }, 120_000)

  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('the document plugin claims the shader and the preset; binary content stays unknown', () => {
    expect(byPath.get(SHADER)).toMatchObject({ format: 'doc', plugin: 'bowerbird.doc', badge: 'GLSL', thumbnail: null, auxiliary: false, cellText: { title: 'town-toon.glsl' } })
    expect(byPath.get(SHADER)!.cellText!.excerpt!.split('\n')[2]).toBe('uniform vec3 toonSky;')
    expect(byPath.get(LOOK)).toMatchObject({ format: 'doc', plugin: 'bowerbird.doc', badge: 'JSON', auxiliary: false })
    expect(byPath.get('data/packed.cfg')).toMatchObject({ format: 'unknown', plugin: null, badge: null, cellText: null })
    for (const f of files.filter(x => x.as)) expect(byPath.get(f.path), f.path).toMatchObject({ format: 'doc', badge: f.as })
  })

  it('the text of a source file is in the search index', async () => {
    // a function only the shader has; its entry point is also named in the preset, which is a document too
    expect((await api.search(lib, { q: 'toonBand', limit: 20 })).items.map(a => a.path)).toEqual([SHADER])
    expect((await api.search(lib, { q: 'toonShade', sort: 'name', limit: 20 })).items.map(a => a.path)).toEqual([LOOK, SHADER])
    expect((await api.search(lib, { q: 'potion_large', limit: 20 })).items.map(a => a.path)).toEqual(['data/items.csv'])
  })

  it('the original-file endpoint hands out a claimed file byte for byte', async () => {
    for (const p of [SHADER, LOOK, 'config/export.yaml']) {
      const r = await fetch(api.assets.fileUrl(lib, byPath.get(p)!.id))
      expect(r.status).toBe(200)
      expect(Buffer.from(await r.arrayBuffer()).equals(fs.readFileSync(path.join(root, p))), p).toBe(true)
    }
  })

  it('the model viewer lists the preset, reads it and reads the shader it names', async () => {
    const shell = { api, library: { id: lib }, lookdevContributions: () => [] } as unknown as Shell
    // the shader mentions「lookdev」in its text and now comes back from the same search: only presets are listed
    expect(await libraryEntries(shell)).toEqual([{ id: 'lib:' + LOOK, title: 'town-day', origin: 'library', path: LOOK }])
    const look = await resolveLookdev(shell, 'lib:' + LOOK)
    expect(look).toMatchObject({ title: '星落镇 · 白天', origin: 'library', path: LOOK })
    expect(look.doc.shading.default.shader).toMatchObject({ file: 'town-toon.glsl', entry: 'toonShade' })
    const glsl = await (await look.fetchFile('town-toon.glsl')).text()
    expect(glsl).toBe(fs.readFileSync(path.join(root, SHADER), 'utf8'))
    expect(await look.fileUrl('town-toon.glsl')).toBe(api.assets.fileUrl(lib, byPath.get(SHADER)!.id))
    // both files are watched: a change to either reloads the preset
    expect([...look.watched].sort()).toEqual([byPath.get(LOOK)!.id, byPath.get(SHADER)!.id].sort())
  })

  const crateInputs = async () => {
    const svc = await hub.library(lib)
    const model = svc.plugins().format('model')
    expect(model?.pluginId).toBe('bowerbird.model')
    const crate = await api.assets.get(lib, byPath.get('looks/crate.glb')!.id)
    return model!.handler!.renderInputs!({ id: crate.id, name: crate.name, path: crate.path } as never)
  }

  it('the model plugin\'s server part names both files as thumbnail inputs, and the kernel has their fingerprints', async () => {
    // a library from before ADR-114 keeps the old switch: it still saves, and reads as `thumbnails: preview`
    await api.plugins.putLibrarySettings(lib, 'bowerbird.model', { thumbnailLookdev: true, lookdev: LOOK })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:preview' }, { value: 'look:lib:' + LOOK }, { path: LOOK }, { path: SHADER }])
    // what the kernel puts in the cache key for those paths: the content hash it indexed
    for (const p of [LOOK, SHADER]) {
      const detail = await api.assets.get(lib, byPath.get(p)!.id)
      expect(detail.hash, p).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(detail.path).toBe(p)
    }
  })

  it('the same with the setting a library has since ADR-114 (thumbnails)', async () => {
    await api.plugins.putLibrarySettings(lib, 'bowerbird.model', { thumbnails: 'full', lookdev: LOOK })
    expect(await crateInputs()).toEqual([{ value: 'thumbnails:full' }, { value: 'look:lib:' + LOOK }, { path: LOOK }, { path: SHADER }])
    await api.plugins.putLibrarySettings(lib, 'bowerbird.model', { lookdev: LOOK })
    expect(await crateInputs()).toEqual([])
  })
})
