import { makeLib, cleanupTmp, ctx as user } from '../../service/__tests__/harness.js'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Creator, JobContext } from '@bowerbird/plugin-sdk'
import { openMemoryIndexDb } from '../../index/db.js'
import { createQueryEngine } from '../../index/query.js'
import { createEventBus } from '../../events.js'
import { silentLogger } from '../../log.js'
import { createPipelineImpl, type PipelineImpl } from '../pipeline.js'
import { createPluginHostImpl } from '../../plugins/host.js'
import { CanvasStore } from '../../canvases/store.js'
import { initialLibraryJson } from '../../service/service.js'
import { FakeDeps, fakeHandle, pluginsWith, tmp } from './fakes.js'
import { fakeLibrary, libraryJson, machine, tmpDir, writePlugin } from '../../plugins/__tests__/helpers.js'

const pipes: PipelineImpl[] = []
afterEach(async () => {
  for (const p of pipes.splice(0)) await p.stop()
})

describe('generation primitives: waiting-pick, candidates, checkpoint resume & canvas store', () => {
  it('stages candidates into waiting-pick, rejects path traversal, picks new or replaceAsset, and cleans up', async () => {
    const db = openMemoryIndexDb()
    const base = tmp()
    const pluginId = 'bowerbird.gen-test'
    const pluginTmp = path.join(base, 'tmp', pluginId)
    fs.mkdirSync(pluginTmp, { recursive: true })
    const candA = path.join(pluginTmp, 'a.png')
    const candB = path.join(pluginTmp, 'b.png')
    fs.writeFileSync(candA, Buffer.from('PNG_A'))
    fs.writeFileSync(candB, Buffer.from('PNG_B'))
    const outside = path.join(base, 'outside.png')
    fs.writeFileSync(outside, Buffer.from('SECRET'))

    let replacedCalls = 0
    const deps = new FakeDeps(db)
    const replacedDeps = Object.assign(deps, {
      async replaceAsset(id: string) {
        replacedCalls++
        return { info: { id, name: 'replaced.png', path: 'props/replaced.png' } as never }
      }
    })

    const creator: Creator = {
      id: 'make',
      displayName: 'Test Creator',
      params: {},
      inputs: [],
      async run(req, job: JobContext) {
        if ((req.params as { escape?: boolean })?.escape) {
          await job.stageCandidates!([{ cid: 'bad', label: 'Bad', tempPath: outside, mime: 'image/png', kind: 'image' }])
          return
        }
        await job.stageCandidates!([
          { cid: 'c1', label: 'A', tempPath: candA, mime: 'image/png', kind: 'image', meta: { width: 1024 } },
          { cid: 'c2', label: 'B', tempPath: candB, mime: 'image/png', kind: 'image', meta: { width: 1024 } }
        ])
      }
    }

    const plugins = pluginsWith([], { creatorsList: [{ pluginId, pluginName: 'GenTest', pluginVersion: '0.1.0', creator }] })
    const events = createEventBus()
    const query = createQueryEngine({ db, plugins, thumbnailUrl: () => null, log: silentLogger })
    const pipe = createPipelineImpl({ db, library: fakeHandle(base), plugins, query, deps: replacedDeps, events, log: silentLogger, cleanIntervalMs: 0 })
    pipes.push(pipe)
    pipe.start()

    // 1. Path traversal outside plugin tmpDir is rejected
    const badJob = await pipe.startCreate(`${pluginId}:make`, { params: { escape: true }, inputs: [], delivery: 'pick' }, { actor: 'user:lin', isLocal: true })
    await pipe.idle()
    expect(pipe.job(badJob.id)?.status).toBe('failed')
    expect(pipe.job(badJob.id)?.error).toContain('临时目录')

    // 2. Valid candidates enter waiting-pick and survive job queries
    const job = await pipe.startCreate(`${pluginId}:make`, { params: {}, inputs: [], delivery: 'pick', folder: 'props' }, { actor: 'user:lin', isLocal: true })
    await pipe.idle()
    expect(pipe.job(job.id)).toMatchObject({ status: 'waiting-pick', delivery: 'pick', candidateCount: 2 })
    const listed = pipe.candidates!(job.id)
    expect(listed.candidates.map(c => c.cid)).toEqual(['c1', 'c2'])
    expect(pipe.candidateFile!(job.id, 'c1').absPath).toBe(fs.realpathSync(candA))

    // 3. Picking with replaceAssetId + discardOthers updates asset and deletes unpicked file
    const targetGuid = '0195a000-0000-7000-8000-000000000001'
    const picked = await pipe.pickCandidates!(job.id, { cids: ['c1'], replaceAssetId: targetGuid, discardOthers: true }, { actor: 'user:lin', isLocal: true })
    expect(replacedCalls).toBe(1)
    expect(picked.job.status).toBe('done')
    expect(fs.existsSync(candB)).toBe(false)
    expect(fs.existsSync(candA)).toBe(true)
  })

  it('keeps identity and records the creator, prompt and new provenance when finalizing another version', async () => {
    const t = await makeLib({ realEngines: true })
    try {
      const pluginId = 'test.image'
      const dir = path.join(t.svc.paths.tmpDir, pluginId)
      fs.mkdirSync(dir, { recursive: true })
      const tempPath = path.join(dir, 'new.png')
      fs.writeFileSync(tempPath, 'new')
      const creator: Creator = {
        id: 'make', displayName: 'Paint', params: {}, inputs: [],
        async run(_, job) {
          await job.stageCandidates!([{ cid: 'one', label: 'one', mime: 'image/png', kind: 'image', tempPath,
            registerDefaults: { stage: 'runtime', provenance: { method: 'test.image/make', prompt: 'new scene' } } }])
        }
      }
      t.plugins.creators = () => [{ pluginId, pluginVersion: '1', pluginName: 'Image', creator }]
      const asset = (await t.svc.register({ fields: { folder: '', provenance: { method: 'old' } },
        file: { name: 'art.png', data: Buffer.from('old') } }, user)).asset!
      const before = t.sidecar('art.png').versions!.length
      const job = await t.svc.startCreate('test.image:make', { inputs: [], params: { prompt: 'new scene' }, delivery: 'pick' }, user)
      await t.real!.idle()
      const result = await t.svc.pickJobCandidates(job.id, { cids: ['one'], replaceAssetId: asset.id, discardOthers: false }, user)
      expect(result.assets[0]).toMatchObject({ id: asset.id, stage: asset.stage })
      const meta = t.sidecar('art.png')
      expect(meta.versions).toHaveLength(before + 1)
      expect(meta.versions!.at(-1)?.note).toBe('Paint · new scene')
      expect(meta.provenance).toMatchObject({ method: 'test.image/make', prompt: 'new scene' })
    } finally { await t.close(); cleanupTmp() }
  })

  it('finalizes inputs before running, previews without writes and reuses finalized assets', async () => {
    const db = openMemoryIndexDb()
    const base = tmp()
    const pluginId = 'bowerbird.gen-test'
    const deps = new FakeDeps(db)
    const outputs: string[] = []
    const creator: Creator = {
      id: 'make', displayName: 'Variants', params: {}, inputs: [], acceptsCandidates: true,
      async run(req, job) {
        if (req.dryRun) { job.progress(1, 'preview'); return }
        if (req.inputs.length) outputs.push(req.inputs[0]!.asset.id)
        const dir = path.join(base, 'tmp', pluginId, job.id)
        fs.mkdirSync(dir, { recursive: true })
        await job.stageCandidates!(['first', 'second'].map(cid => {
          const file = path.join(dir, job.id + '-' + cid + '.png')
          fs.writeFileSync(file, cid)
          return { cid, kind: 'image', label: cid, mime: 'image/png', tempPath: file }
        }))
      }
    }
    const plugins = pluginsWith([], { creatorsList: [{ pluginId, pluginName: 'Variants', pluginVersion: '1', creator }] })
    const pipe = createPipelineImpl({ db, library: fakeHandle(base), plugins, deps, events: createEventBus(), log: silentLogger,
      query: createQueryEngine({ db, plugins, thumbnailUrl: () => null, log: silentLogger }), cleanIntervalMs: 0 })
    pipes.push(pipe)
    pipe.start()
    const ctx = { actor: 'user:studio', isLocal: true }
    const parent = await pipe.startCreate(pluginId + ':make', { params: {}, inputs: [], delivery: 'pick', folder: 'concepts' }, ctx)
    await pipe.idle()
    const run = (cid: string, dryRun = false) => pipe.startCreate(pluginId + ':make', { params: {}, delivery: 'pick', dryRun,
      inputs: [{ role: 'base', candidateRef: { jobId: parent.id, cid } }] }, ctx)
    const preview = await run('second', true)
    expect(preview.message).toContain('会先把候选 ' + parent.id + '/second 定稿')
    expect(pipe.job(preview.id)).toBeFalsy()
    expect(deps.registered).toHaveLength(0)
    await expect(run('missing')).rejects.toThrow('候选不存在：missing')
    expect(outputs).toEqual([])
    const child = await run('second')
    await pipe.idle()
    const sourceId = pipe.candidates!(parent.id).candidates[1]!.pickedAssetId!
    expect(outputs).toEqual([sourceId])
    await run('second')
    await pipe.idle()
    expect(outputs).toEqual([sourceId, sourceId])
    expect(deps.registered).toHaveLength(1)
    expect(deps.registered[0]!.req).toMatchObject({ folder: 'concepts', provenance: { method: pluginId + '/make' } })
    // A legacy job may still name another candidate. Finalizing its output must leave that candidate alone.
    db.prepare("UPDATE jobs SET params_json = json_insert(params_json, '$.inputs[#]', json(?)) WHERE id = ?")
      .run(JSON.stringify({ role: 'other', candidateRef: { jobId: parent.id, cid: 'first' } }), child.id)
    const pick = () => pipe.pickCandidates!(child.id, { cids: ['first'], discardOthers: false }, ctx)
    const [first, again] = await Promise.all([pick(), pick()])
    expect(again.assets[0]!.id).toBe(first.assets[0]!.id)
    expect(deps.registered).toHaveLength(2)
    const ancestors = pipe.candidates!(parent.id).candidates
    expect(ancestors[0]!.pickedAssetId).toBeUndefined()
    expect(deps.registered[1]!.ctx.inputs).toEqual([{ role: 'base', id: ancestors[1]!.pickedAssetId }])
    fs.unlinkSync(pipe.candidateFile!(parent.id, 'first').absPath)
    await expect(run('first')).rejects.toThrow('候选文件不存在')
    await pipe.discardCandidates!(parent.id)
    await expect(run('first')).rejects.toThrow('该任务当前不处于等待挑选状态')
    expect(outputs).toEqual([sourceId, sourceId])
  })

  it('resumes checkpointed external create jobs after restart without duplicating submission', async () => {
    const db = openMemoryIndexDb()
    const base = tmp()
    const pluginId = 'bowerbird.gen-model'
    const events = createEventBus()
    const deps = new FakeDeps(db)

    let submitCount = 0
    let resumeCount = 0
    let checkpointSaved: (() => void) | null = null
    const savedPromise = new Promise<void>(r => { checkpointSaved = r })

    const creator: Creator = {
      id: 'model',
      displayName: 'Model',
      params: {},
      inputs: [],
      async run(_req, job) {
        if (job.checkpoint?.remoteTaskId) {
          resumeCount++
          job.progress(1, `resumed ${String(job.checkpoint.remoteTaskId)}`)
          return
        }
        submitCount++
        await job.saveCheckpoint!({ remoteTaskId: 'tripo_task_42' })
        checkpointSaved?.()
        // Wait until aborted by simulated server stop
        await new Promise<void>((_res, rej) => {
          job.signal.addEventListener('abort', () => rej(new Error('aborted')))
        })
      }
    }

    const plugins = pluginsWith([], { creatorsList: [{ pluginId, pluginName: 'Model', pluginVersion: '0.1.0', creator }] })
    const query = createQueryEngine({ db, plugins, thumbnailUrl: () => null, log: silentLogger })

    // Run 1: saves checkpoint then stops mid-flight
    const pipe1 = createPipelineImpl({ db, library: fakeHandle(base), plugins, query, deps, events, log: silentLogger, cleanIntervalMs: 0 })
    pipe1.start()
    const started = await pipe1.startCreate(`${pluginId}:model`, { params: {}, inputs: [] }, { actor: 'user:lin', isLocal: true })
    await savedPromise
    await pipe1.stop()
    expect(pipe1.job(started.id)?.status).toBe('running')

    // Run 2: restarts pipeline on the same DB — should auto-resume from checkpoint
    const pipe2 = createPipelineImpl({ db, library: fakeHandle(base), plugins, query, deps, events, log: silentLogger, cleanIntervalMs: 0 })
    pipes.push(pipe2)
    pipe2.start()
    await pipe2.idle()

    expect(submitCount).toBe(1)
    expect(resumeCount).toBe(1)
    expect(pipe2.job(started.id)?.status).toBe('done')
    expect(pipe2.job(started.id)?.message).toContain('tripo_task_42')
  })

  it('supports optionalBuiltin plugins: disabled by default, toggleable per library, and runs diagnose()', async () => {
    const base = tmpDir()
    const builtin = path.join(base, 'builtin')
    const installDir = path.join(base, 'home', 'plugins')
    fs.mkdirSync(installDir, { recursive: true })
    writePlugin(builtin, 'gen-opt', {
      id: 'bowerbird.gen-opt',
      displayName: 'Optional Gen',
      manifest: { optionalBuiltin: true, contributes: { creators: [{ id: 'gen' }] } },
      server: `export default {
        activate(ctx) {
          ctx.register.creator({ id: 'gen', displayName: 'Gen', params: {}, inputs: [], async run() {} })
        },
        async diagnose() {
          return { state: 'ready', summary: 'ok', steps: [{ id: 's1', label: 'cfg', status: 'pass', detail: 'ok' }] }
        }
      }`
    })
    const cfg = machine()
    const h = createPluginHostImpl({ builtinDirs: [builtin], installDir, machineConfig: cfg.get, saveMachineConfig: cfg.save, log: silentLogger, events: createEventBus() })
    await h.discover()
    const lib = fakeLibrary(base, libraryJson({}))
    const lp = await h.forLibrary(lib)
    expect(h.list(lib).find(p => p.id === 'bowerbird.gen-opt')).toMatchObject({ builtin: true, optionalBuiltin: true, status: 'disabled' })
    expect(lp.creators()).toHaveLength(0)

    await h.setEnabled('bowerbird.gen-opt', true, lib)
    expect(h.list(lib).find(p => p.id === 'bowerbird.gen-opt')).toMatchObject({ status: 'enabled', hasDiagnose: true })
    expect(lp.creators()).toHaveLength(1)
    const diag = await h.diagnose!('bowerbird.gen-opt', lib)
    expect(diag.state).toBe('ready')

    await h.setEnabled('bowerbird.gen-opt', false, lib)
    expect(h.list(lib).find(p => p.id === 'bowerbird.gen-opt')?.status).toBe('disabled')
    await h.close()
  })

  it('initializing a folder that already has files declares the always-on built-ins only, not an optionalBuiltin one (ADR-104)', async () => {
    const base = tmpDir()
    const builtin = path.join(base, 'builtin')
    const installDir = path.join(base, 'home', 'plugins')
    fs.mkdirSync(installDir, { recursive: true })
    writePlugin(builtin, 'fmt', { id: 'bowerbird.fmt', manifest: { contributes: { formats: [{ id: 'fmt', extensions: ['.fmt'] }] } }, server: 'export default { activate() {} }' })
    writePlugin(builtin, 'gen-opt', { id: 'bowerbird.gen-opt', manifest: { optionalBuiltin: true, contributes: { creators: [{ id: 'gen' }] } }, server: 'export default { activate() {} }' })
    const cfg = machine()
    const h = createPluginHostImpl({ builtinDirs: [builtin], installDir, machineConfig: cfg.get, saveMachineConfig: cfg.save, log: silentLogger, events: createEventBus() })
    await h.discover()
    const lib = fakeLibrary(base, libraryJson({}))
    const lp = await h.forLibrary(lib)
    const json = await initialLibraryJson(h, lib, lp, 'rig')
    expect(Object.keys(json.plugins)).toContain('bowerbird.fmt')
    expect(Object.keys(json.plugins)).not.toContain('bowerbird.gen-opt')
    await h.close()
  })

  it('persists CanvasStore workspaces atomically and blocks path traversal ids', async () => {
    const dir = tmp()
    const store = new CanvasStore(dir)
    expect(await store.get('asset:0195')).toBeNull()
    const saved = await store.put('asset:0195', { id: 'asset:0195', focalAssetId: null, activeVersionId: 'v2', versions: [{ id: 'v2', nodes: [] }] })
    expect(saved.updatedAt).toBeTruthy()
    const loaded = await store.get('asset:0195')
    expect(loaded?.activeVersionId).toBe('v2')
    await Promise.all(['draft:one', 'draft__one', 'draft:one'].map(id => store.put(id, { id, versions: [] })))
    expect((await store.get('draft:one'))?.id).toBe('draft:one')
    expect((await store.get('draft__one'))?.id).toBe('draft__one')
    await expect(store.get('../evil')).rejects.toThrow(/不合法/)
  })
})
