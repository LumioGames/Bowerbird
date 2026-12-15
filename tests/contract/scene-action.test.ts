import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createHub } from '@bowerbird/core'
import { makeGlb } from '@bowerbird/plugin-sdk/testing'
import { formatMessage, messageOf, type ActionRunRequest } from '@bowerbird/schema'

const plugins = path.resolve(import.meta.dirname, '../../plugins')
const built = ['model', 'scene'].every(p => fs.existsSync(path.join(plugins, p, 'dist/server.js')))

it.skipIf(!built)('completes an empty scene render and protects a concurrent edit during placement', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-place-'))
  const root = path.join(tmp, 'lib')
  fs.mkdirSync(root)
  const file = path.join(root, 'stage.scene.json')
  const initial = JSON.stringify({
    bowerbird: 'scene', version: 3, coordinates: 'gltf', defaults: { camera: 'Camera' },
    objects: [
      { name: 'Camera', position: [4, 3, 6], components: { camera: { projection: 'persp', fov: 45, target: [0, 0, 0] } } },
      { name: 'Volume', components: { volume: {} } }
    ]
  })
  fs.writeFileSync(file, initial)
  fs.writeFileSync(path.join(root, 'tree.glb'), makeGlb())
  const hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [plugins], watch: false })
  const ctx = { actor: 'user:test', isLocal: true }
  try {
    const lib = await hub.library((await hub.initLibrary(root, 'Stage')).id)
    await lib.ready?.()
    const assets = () => lib.search({ limit: 10 }, ctx).then(r => r.items)
    await vi.waitFor(async () => expect((await assets()).map(a => a.format)).toEqual(expect.arrayContaining(['scene', 'model'])), { timeout: 15000 })
    const list = await assets()
    const target = list.find(a => a.format === 'scene')!.id
    const req: ActionRunRequest = { target, ids: [list.find(a => a.format === 'model')!.id] }
    for (const [locale, title, picker] of [
      ['en', 'Add to scene…', 'Choose a scene'], ['ja', 'シーンに追加…', 'シーンを選択'], ['ko', '씬에 추가…', '씬 선택']
    ] as const) {
      const run = (target?: string) => lib.runAction!('bowerbird.scene:place', { ids: req.ids, target }, { ...ctx, locale })
        .catch(e => formatMessage(messageOf(e), locale))
      await expect(run()).resolves.toBe(`“${title}” requires a target asset.`)
      await expect(run(req.ids[0])).resolves.toContain(`“${picker}”`)
    }
    // The worker returns an opaque image (empty-thumbnail.test.ts). Submit both variants to the real pipeline.
    await vi.waitFor(async () => {
      const task = await lib.renderNext([target])
      if (task) {
        const image = new TextEncoder().encode('WEBP:stage')
        await lib.renderSubmit(task.job, task.kind === 'thumbnail' ? { thumb: image, turnaround: image } : { turnaround: image }, { aspect: 1 })
        if (task.assetId === target) expect((await lib.job(task.job)).status).toBe('done')
      }
      expect((await lib.get(target, ctx)).thumbState).toBe('ready')
    }, { timeout: 15000 })
    expect((await lib.get(target, ctx)).issues).toEqual([])
    const action = lib.plugins().actions().find(a => a.pluginId === 'bowerbird.scene' && a.action.id === 'place')!.action
    const run = action.run.bind(action)
    const changed = initial + '\n'
    vi.spyOn(action, 'run').mockImplementationOnce(async (...args) => {
      const result = await run(...args)
      fs.writeFileSync(file, changed)
      return result
    })
    const job = await lib.runAction!('bowerbird.scene:place', req, ctx)
    await vi.waitFor(async () => expect((await lib.job(job.id)).status).toBe('failed'), { timeout: 5000 })
    expect((await lib.job(job.id)).error).toContain('在动作读取以后改过了')
    expect(fs.readFileSync(file, 'utf8')).toBe(changed)
    fs.writeFileSync(file, JSON.stringify({
      bowerbird: 'scene', version: 1, items: [{ file: 'tree.glb' }], cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } }
    }))
    const legacy = await lib.runAction!('bowerbird.scene:place', req, ctx)
    await vi.waitFor(async () => expect(await lib.job(legacy.id)).toMatchObject({
      status: 'failed', retryable: false, error: expect.stringContaining('升级到 version 3'), outputs: []
    }), { timeout: 5000 })
    for (const [locale, name] of [['en', 'New scene'], ['zh-CN', '新场景']] as const) {
      const created = await lib.startCreate('bowerbird.scene:scene', { inputs: [], params: {} }, { ...ctx, locale })
      await vi.waitFor(async () => expect((await lib.job(created.id)).status).toBe('done'), { timeout: 5000 })
      expect(fs.existsSync(path.join(root, name + '.scene.json'))).toBe(true)
    }
  } finally {
    await hub.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}, 45000)
