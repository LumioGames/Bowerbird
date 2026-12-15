import { makeLib, cleanupTmp, ctx as user } from '../../service/__tests__/harness.js'
import { createTestContext } from '@bowerbird/plugin-sdk/testing'
import imagePlugin from '../../../../../plugins/gen-image/src/server.js'
import { hashBytes } from '../../library/hash.js'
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
  it('returns the image creator’s validation messages and rejects incompatible targets before launch', async () => {
    const t = await makeLib({ realEngines: true })
    const pluginId = 'bowerbird.gen-image'
    const context = createTestContext({ pluginId })
    try {
      await imagePlugin.activate(context)
      const creator = context.registered.creators[0]!
      t.plugins.creators = () => [{ pluginId, pluginVersion: '1', pluginName: 'Image', creator }]
      const key = pluginId + ':' + creator.id
      for (const params of [{}, { prompt: 'oak', n: 9 }, { prompt: 'oak', size: '100x100' }]) {
        const request = { params, inputs: [], dryRun: true }
        const failure = await creator.run({ ...request, actor: user.actor }, {
          id: 'check', signal: new AbortController().signal, progress() {}, async register() { throw new Error() }
        }).catch(error => error)
        for (const locale of ['zh-CN', 'en'] as const) {
          await expect(t.svc.startCreate(key, request, { ...user, locale })).rejects.toMatchObject({
            code: 'validation_failed', message: locale === 'en' ? failure.errorI18n.translations.en : failure.message
          })
        }
      }
      const target = (await t.svc.register({ fields: { folder: '' }, file: { name: 'target.glb', data: Buffer.from('model') } }, user)).asset!
      await expect(t.svc.startCreate(key, { inputs: [], params: { prompt: 'oak' }, replaceAssetId: target.id }, user))
        .rejects.toMatchObject({ code: 'validation_failed', details: { reason: 'candidate-format' } })
      for (const name of ['art.blend', 'art.jpg']) {
        const asset = (await t.svc.register({ fields: { folder: '' }, file: { name, data: Buffer.from('old') } }, user)).asset!
        await t.real!.idle()
        await expect(t.svc.startCreate(key, { inputs: [], params: { prompt: 'oak', outputFormat: 'png' }, replaceAssetId: asset.id }, user))
          .rejects.toMatchObject({ code: 'validation_failed', details: { reason: 'candidate-format' } })
      }
      const jpeg = t.idOf('art.jpg')
      await expect(t.svc.startCreate(key, { inputs: [], params: { prompt: 'oak', outputFormat: 'jpeg' }, replaceAssetId: jpeg, dryRun: true }, user))
        .resolves.toMatchObject({ status: 'done' })
      creator.run = async () => { throw new TypeError('unexpected failure') }
      await expect(t.svc.startCreate(key, { inputs: [], params: {}, dryRun: true }, user)).rejects.toThrow('unexpected failure')
      expect((await t.svc.jobs()).creates).toEqual([])
    } finally { await imagePlugin.deactivate?.(); await t.close(); cleanupTmp() }
  })

  it('allows matching unknown extensions but rejects a different extension or format', async () => {
    const t = await makeLib({ realEngines: true })
    try {
      const target = (await t.svc.register({ fields: { folder: '' }, file: { name: 'art.blend', data: Buffer.from('original') } }, user)).asset!
      await t.real!.idle()
      const replace = (name: string) => t.svc.replaceAssetFromPlugin(target.id,
        { file: { kind: 'bytes', name, data: Buffer.from('next') } },
        { actor: user.actor, pluginId: 'test', pluginVersion: '1' })
      await expect(replace('new.xyz')).rejects.toThrow('不会覆盖')
      await expect(replace('new.png')).rejects.toThrow('不会覆盖')
      const identify = t.plugins.identify.bind(t.plugins)
      t.plugins.identify = async file => file.name === 'known.blend' ? { format: 'model', pluginId: 'test.model', pluginVersion: '1', thumbnail: 'none' as const } : identify(file)
      await expect(replace('known.blend')).rejects.toThrow('不会覆盖')
      await replace('new.blend')
      expect(t.read(target.path)).toBe('next')
    } finally { await t.close(); cleanupTmp() }
  })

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
      const seen: string[] = []
      const creator: Creator = {
        id: 'make', displayName: 'Paint', params: {}, inputs: [], acceptsCandidates: true,
        async run(req, job) {
          for (const input of req.sourceInputs ?? []) if ('candidate' in input) seen.push(fs.readFileSync(input.candidate.path, 'utf8'))
          await job.stageCandidates!([{ cid: 'one', label: 'one', mime: 'image/png', kind: 'image', tempPath,
            registerDefaults: { stage: 'runtime', provenance: { method: 'test.image/make', prompt: 'new scene' } } }])
        }
      }
      t.plugins.creators = () => [{ pluginId, pluginVersion: '1', pluginName: 'Image', creator }]
      t.plugins.manifestText = (_, source) => ({ source, translations: { en: 'Painting' } })
      const asset = (await t.svc.register({ fields: { folder: '', provenance: { method: 'old' } },
        file: { name: 'art.png', data: Buffer.from('old') } }, user)).asset!
      await t.real!.idle()
      const before = t.sidecar('art.png').versions!.length
      const job = await t.svc.startCreate('test.image:make', { inputs: [], params: { prompt: 'new scene' }, delivery: 'pick' }, user)
      await t.real!.idle()
      const candidateRef = { jobId: job.id, cid: 'one' }
      const edit = await t.svc.startCreate('test.image:make', { inputs: [{ role: 'base', candidateRef: { ...candidateRef, fileOnly: true } }], params: {}, delivery: 'pick' }, user)
      await t.real!.idle()
      await t.svc.pickJobCandidates(edit.id, { name: 'edit.png', cids: ['one'], discardOthers: false }, user)
      expect(t.sidecar('edit.png').provenance?.params?.inputVersions).toEqual([{ role: 'base', candidateRef }])
      expect(seen.splice(0)).toEqual(['new'])
      for (const name of ['model.glb', 'photo.jpg']) {
        const target = (await t.svc.register({ fields: { folder: '', provenance: { method: 'original' } }, file: { name, data: Buffer.from('original') } }, user)).asset!
        await t.real!.idle()
        const before = t.sidecar(name)
        await expect(t.svc.pickJobCandidates(job.id, { cids: ['one'], replaceAssetId: target.id, discardOthers: false }, user))
          .rejects.toThrow('不会覆盖')
        expect(t.read(name)).toBe('original')
        expect(t.sidecar(name)).toEqual(before)
      }
      const result = await t.svc.pickJobCandidates(job.id, { cids: ['one'], replaceAssetId: asset.id, discardOthers: false }, user)
      expect(result.assets[0]).toMatchObject({ id: asset.id, stage: asset.stage, format: 'image' })
      const meta = t.sidecar('art.png')
      expect(meta.versions).toHaveLength(before + 1)
      expect(meta.versions!.at(-1)?.note).toBe('Paint · new scene')
      const noteI18n = { source: 'Paint · new scene', translations: { en: 'Painting · new scene' } }
      expect(meta.versions!.at(-1)?.noteI18n).toEqual(noteI18n)
      expect(meta.provenance?.noteI18n).toEqual(noteI18n)
      expect(meta.provenance).toMatchObject({ method: 'test.image/make', prompt: 'new scene' })
      const legacy = () => t.svc.store.prep('UPDATE jobs SET candidates_json = ? WHERE id = ?')
        .run(JSON.stringify([{ cid: 'one', tempPath, pickedAssetId: asset.id, kind: 'image', label: 'one', mime: 'image/png' }]), job.id)
      const stored = () => JSON.parse(t.svc.store.prep('SELECT candidates_json FROM jobs WHERE id = ?').pluck().get(job.id) as string)[0]
      legacy()
      expect((await t.svc.jobCandidates(job.id)).candidates[0]).toMatchObject({ current: true, pickedVersion: before + 1 })
      expect(stored().pickedHash).toBe(hashBytes('new'))
      legacy()
      await t.svc.pickJobCandidates(job.id, { cids: ['one'], replaceAssetId: asset.id, discardOthers: false }, user)
      expect(stored()).toMatchObject({ pickedHash: hashBytes('new'), pickedVersion: before + 1 })
      expect(t.sidecar('art.png').versions).toHaveLength(before + 1)
      legacy()
      const advance = () => t.svc.replaceContent(asset.id, { name: 'art.png', data: Buffer.from('next') }, undefined, user)
      await advance()
      const useOld = () => t.svc.startCreate('test.image:make', { inputs: [{ role: 'base', candidateRef: { jobId: job.id, cid: 'one' } }], params: {}, delivery: 'pick' }, user)
      const child = await useOld()
      await t.real!.idle()
      expect(seen).toEqual(['new'])
      expect(t.read('art.png')).toBe('next')
      const derived = await t.svc.pickJobCandidates(child.id, { name: 'derived.png', cids: ['one'], discardOthers: false }, user)
      expect(derived.assets[0]!.format).toBe('image')
      expect(t.sidecar(derived.assets[0]!.path).provenance?.params?.inputVersions).toEqual([{ role: 'base', id: asset.id, version: before + 1 }])
      await t.svc.pickJobCandidates(job.id, { cids: ['one'], replaceAssetId: asset.id, discardOthers: false }, user)
      expect(t.read('art.png')).toBe('new')
      expect(t.sidecar('art.png').versions).toHaveLength(before + 3)
      await advance()
      fs.unlinkSync(tempPath)
      await expect(useOld()).rejects.toThrow('候选文件已清理')
      legacy()
      const reused = await useOld()
      expect(stored()).toMatchObject({ pickedHash: hashBytes('next'), pickedVersion: before + 4 })
      expect((await t.svc.jobCandidates(job.id)).candidates[0]!.current).toBe(true)
      expect(JSON.parse(t.svc.store.prep('SELECT params_json FROM jobs WHERE id = ?').pluck().get(reused.id) as string).inputs)
        .toEqual([{ role: 'base', id: asset.id }])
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
    expect(preview).not.toHaveProperty('id')
    await expect(pipe.startCreate(pluginId + ':make', { params: {}, inputs: ['second', 'missing'].map(cid =>
      ({ role: 'base', candidateRef: { jobId: parent.id, cid } })) }, ctx)).rejects.toThrow('候选不存在')
    creator.inputs = [{ role: 'required', required: true }]
    await expect(run('first')).rejects.toThrow('缺少输入')
    creator.inputs = []
    expect(deps.registered).toHaveLength(0)
    await expect(run('missing')).rejects.toThrow('候选不存在：missing')
    expect(outputs).toEqual([])
    const child = await run('second')
    await pipe.idle()
    const sourceId = pipe.candidates!(parent.id).candidates[1]!.pickedAssetId!
    expect(child.message).toContain(sourceId)
    db.prepare('UPDATE assets SET hash = ? WHERE id = ?').run(hashBytes(Buffer.from('second')), sourceId)
    expect(outputs).toEqual([sourceId])
    await run('second')
    await pipe.idle()
    expect(outputs).toEqual([sourceId, sourceId])
    expect(deps.registered).toHaveLength(1)
    expect(deps.registered[0]!.req).toMatchObject({ folder: 'concepts', provenance: { method: pluginId + '/make' } })
    // A legacy job may still name another candidate. Upgrade it once before registering the output.
    db.prepare("UPDATE jobs SET params_json = json_insert(params_json, '$.inputs[#]', json(?)) WHERE id = ?")
      .run(JSON.stringify({ role: 'other', candidateRef: { jobId: parent.id, cid: 'first' } }), child.id)
    const pick = () => pipe.pickCandidates!(child.id, { cids: ['first'], discardOthers: false }, ctx)
    const [first, again] = await Promise.all([pick(), pick()])
    expect(again.assets[0]!.id).toBe(first.assets[0]!.id)
    expect(deps.registered).toHaveLength(3)
    const ancestors = pipe.candidates!(parent.id).candidates
    expect(ancestors[0]!.pickedAssetId).toBeTruthy()
    expect(deps.registered[2]!.ctx.inputs).toEqual([{ role: 'base', id: ancestors[1]!.pickedAssetId }, { role: 'other', id: ancestors[0]!.pickedAssetId }])
    fs.unlinkSync(pipe.candidateFile!(parent.id, 'first').absPath)
    await expect(run('first')).rejects.toThrow('候选文件已清理')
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
      displayName: 'Model', acceptsCandidates: true,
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

    const dir = path.join(base, 'tmp', pluginId)
    fs.mkdirSync(dir, { recursive: true })
    const tempPath = path.join(dir, 'legacy.png')
    fs.writeFileSync(tempPath, 'legacy')
    db.prepare(`INSERT INTO jobs (id, kind, creator, plugin, status, priority, attempts, progress, params_json, delivery, candidates_json, created_at, updated_at, run_after)
      VALUES ('legacy','create',?,?,'waiting-pick',1,0,1,?,'pick',?,'2020-01-01','2020-01-01',0)`)
      .run(pluginId + ':model', pluginId, JSON.stringify({ inputs: [] }), JSON.stringify([{ cid: 'old', tempPath, kind: 'image', mime: 'image/png', label: 'old' }]))
    db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({ inputs: [{ role: 'base', candidateRef: { jobId: 'legacy', cid: 'old' } }] }), started.id)
    // Run 2: restarts pipeline on the same DB — should auto-resume from checkpoint
    const pipe2 = createPipelineImpl({ db, library: fakeHandle(base), plugins, query, deps, events, log: silentLogger, cleanIntervalMs: 0 })
    pipes.push(pipe2)
    pipe2.start()
    await pipe2.idle()

    expect(submitCount).toBe(1)
    expect(resumeCount).toBe(1)
    expect(pipe2.candidates!('legacy').candidates[0]?.pickedAssetId).toBeTruthy()
    expect(deps.registered).toHaveLength(1)
    expect(pipe2.job(started.id)?.status).toBe('done')
    expect(pipe2.job(started.id)?.message).toContain('tripo_task_42')
    db.prepare("UPDATE jobs SET status = 'failed', checkpoint_json = ?, params_json = ? WHERE id = ?")
      .run(JSON.stringify({ remoteTaskId: 'retry' }), JSON.stringify({ inputs: [{ role: 'base', candidateRef: { jobId: 'legacy', cid: 'old' } }] }), started.id)
    pipe2.retry({ jobIds: [started.id] })
    await pipe2.idle()
    expect(pipe2.job(started.id)?.message).toContain('retry')
    expect(deps.registered).toHaveLength(1)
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
