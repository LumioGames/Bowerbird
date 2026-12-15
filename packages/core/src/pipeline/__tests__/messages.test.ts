import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { jobMessage, LocalizedError, type Action, type Creator } from '@bowerbird/plugin-sdk'
import { encodeMessage, formatMessage, messageOf, type JobInfo } from '@bowerbird/schema'
import { CoreError, type LibraryPlugins, type PipelineDeps } from '../../contracts.js'
import { createEventBus } from '../../events.js'
import { openIndexDb } from '../../index/db.js'
import { createQueryEngine } from '../../index/query.js'
import { IndexStore } from '../../index/store.js'
import { LocalLibraryFs } from '../../library/fs.js'
import { silentLogger } from '../../log.js'
import { buildDetail } from '../../service/views.js'
import { cacheKey, relPathFor } from '../cache.js'
import { createPipelineImpl } from '../pipeline.js'
import { FakeDeps, fakeHandle, pluginsWith, seedAsset, tmp } from './fakes.js'

const ctx = { actor: 'user:lin', isLocal: true }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })

function open(plugins: LibraryPlugins, base = tmp()) {
  const library = fakeHandle(base)
  const { db } = openIndexDb(path.join(base, 'index.sqlite'))
  const deps = new FakeDeps(db)
  const events = createEventBus()
  const query = createQueryEngine({ db, plugins, thumbnailUrl: () => null, log: silentLogger })
  const pipe = createPipelineImpl({ db, library, plugins, query, deps, events, log: silentLogger, retryDelays: [0], cleanIntervalMs: 0 })
  const close = async () => {
    if (!db.open) return
    await pipe.stop()
    db.close()
  }
  cleanups.push(async () => { await close(); fs.rmSync(base, { recursive: true, force: true }) })
  const updates = () => events.history.filter(e => e.type === 'job.updated').map(e => e.data as JobInfo)
  return { base, db, deps, pipe, updates, close }
}

function creator(run: Creator['run']) {
  return pluginsWith([], { creatorsList: [{ pluginId: 'test.gen', pluginName: 'Gen', pluginVersion: '1',
    creator: { id: 'paint', displayName: 'Paint', params: {}, inputs: [], run } }] })
}

describe('stored task messages (ADR-136)', () => {
  it('reopens progress and failures alongside legacy rows, emits both forms and clears them on retry', async () => {
    const messageI18n = jobMessage('正在上色', { en: 'Painting', ja: '着色中' })
    const errorI18n = jobMessage('读取超时', { en: 'Reading timed out.' })
    let runs = 0
    const plugins = creator(async (_req, job) => {
      if (runs++ > 0) return
      job.progress(0.4, messageI18n)
      job.progress(0.5)
      throw new LocalizedError(errorI18n)
    })
    const first = open(plugins)
    first.pipe.start()
    const { id } = await first.pipe.startCreate('paint', { params: {}, inputs: [] }, ctx)
    await first.pipe.idle()
    const progress = { message: '正在上色', messageI18n }
    const failed = { id, status: 'failed', ...progress, error: '读取超时', errorI18n }
    expect(first.updates()).toContainEqual(expect.objectContaining({ id, progress: 0.4, ...progress }))
    expect(first.updates().at(-1)).toMatchObject(failed)
    expect(first.db.prepare('SELECT message, error FROM jobs WHERE id = ?').get(id)).toEqual({
      message: encodeMessage(messageI18n), error: encodeMessage(errorI18n)
    })
    first.db.prepare(`INSERT INTO jobs (id, kind, status, message, error, created_at, updated_at)
      VALUES ('legacy', 'create', 'failed', 'working', 'old failure', 'x', 'x')`).run()
    await first.close()

    const { pipe } = open(plugins, first.base)
    pipe.start()
    expect(pipe.job(id)).toMatchObject(failed)
    expect(pipe.overview().failed).toContainEqual(expect.objectContaining(failed))
    const legacy = pipe.overview().creates.find(j => j.id === 'legacy')!
    expect(legacy).toMatchObject({ message: 'working', error: 'old failure' })
    expect(legacy).not.toHaveProperty('messageI18n')
    expect(legacy).not.toHaveProperty('errorI18n')
    pipe.retry({ jobIds: [id] })
    await pipe.idle()
    expect(pipe.job(id)).toMatchObject({ status: 'done', attempts: 1 })
    for (const key of ['message', 'messageI18n', 'error', 'errorI18n']) expect(pipe.job(id)).not.toHaveProperty(key)
  })

  it.each(['旧插件进度', '{ "dryRun": true, "preview": {"source":"原样","translations":{"en":"unchanged"}} }'])(
    'keeps plain progress and dry-run JSON byte for byte (%s)', async message => {
      const { pipe, db, updates } = open(creator(async (_req, job) => { job.progress(1, message) }))
      pipe.start()
      const result = await pipe.startCreate('paint', { params: {}, inputs: [], dryRun: message.startsWith('{') }, ctx)
      if (message.startsWith('{')) {
        expect(result.message).toBe(message)
        expect(result).not.toHaveProperty('id')
        expect(db.prepare("SELECT id FROM jobs WHERE kind = 'create'").all()).toHaveLength(0)
        return
      }
      const { id } = result
      await pipe.idle()
      expect(db.prepare('SELECT message FROM jobs WHERE id = ?').pluck().get(id)).toBe(message)
      expect(pipe.job(id)?.message).toBe(message)
      expect(updates().at(-1)).not.toHaveProperty('messageI18n')
    })

  it.each([false, true])('omits empty progress and errors (localized: %s)', async localized => {
    const empty = jobMessage('', { en: 'Translated' })
    const { pipe, updates } = open(creator(async (_req, job) => {
      job.progress(0.5, localized ? empty : '')
      throw localized ? new LocalizedError(empty) : new Error()
    }))
    pipe.start()
    const { id } = await pipe.startCreate('paint', { params: {}, inputs: [] }, ctx)
    await pipe.idle()
    for (const info of [pipe.job(id), updates().at(-1)]) {
      expect(info).toMatchObject({ status: 'failed', progress: 0.5 })
      for (const key of ['message', 'messageI18n', 'error', 'errorI18n']) expect(info).not.toHaveProperty(key)
    }
  })

  it('stringifies untyped plugin output and clears progress on explicit null', async () => {
    const { pipe, db, updates } = open(creator(async (_req, job) => {
      job.progress(0.2, 42 as never)
      job.progress(0.4, {} as never)
      job.progress(0.5, null as never)
    }))
    pipe.start()
    const { id } = await pipe.startCreate('paint', { params: {}, inputs: [] }, ctx)
    await pipe.idle()
    expect(updates()).toContainEqual(expect.objectContaining({ progress: 0.2, message: '42' }))
    expect(updates()).toContainEqual(expect.objectContaining({ progress: 0.4, message: '[object Object]' }))
    expect(pipe.job(id)?.status).toBe('done')
    expect(db.prepare('SELECT message FROM jobs WHERE id = ?').pluck().get(id)).toBeNull()
  })

  it('keeps zero as a plain action message from an untyped plugin', async () => {
    const action: Action = { id: 'count', title: 'Count', appliesTo: () => true, run: async () => ({ message: 0 as never }) }
    const { pipe, db } = open(pluginsWith([], { actions: () => [{ pluginId: 'test', action }] }))
    const asset = seedAsset(db, { path: 'a.txt' })
    pipe.start()
    const { id } = await pipe.startAction('count', { ids: [asset] }, ctx)
    await pipe.idle()
    expect(pipe.job(id)).toMatchObject({ status: 'done', message: '0' })
  })

  it('falls back to the complete source for oversized progress and errors', async () => {
    const long = '原'.repeat(16_385)
    const { pipe } = open(creator(async (_req, job) => {
      job.progress(0.5, jobMessage(long, { en: 'Large' }))
      throw new LocalizedError(jobMessage('原文', { en: long }))
    }))
    pipe.start()
    const { id } = await pipe.startCreate('paint', { params: {}, inputs: [] }, ctx)
    await pipe.idle()
    expect(pipe.job(id)).toMatchObject({ message: long, error: '原文' })
    expect(pipe.job(id)).not.toHaveProperty('messageI18n')
    expect(pipe.job(id)).not.toHaveProperty('errorI18n')
  })

  it('translates pipeline errors at the boundary and stores errors thrown inside a creator', async () => {
    const { pipe } = open(creator(async (_req, job) => { await job.stageCandidates!([]) }))
    pipe.start()
    const err = await pipe.startCreate('absent-{0}', { params: {}, inputs: [] }, ctx).catch(e => e)
    expect(err).toBeInstanceOf(CoreError)
    expect(err).toMatchObject({ code: 'not_found', message: '没有这个创建方式：absent-{0}' })
    expect(formatMessage(messageOf(err), 'en')).toBe('Creator absent-{0} was not found.')
    const { id } = await pipe.startCreate('paint', { params: {}, inputs: [] }, ctx)
    await pipe.idle()
    expect(pipe.job(id)).toMatchObject({ status: 'failed', error: '候选列表必须非空，标识不能重复',
      errorI18n: { translations: { en: 'Provide at least one candidate and use a unique ID for each one.' } } })
  })

  it('encodes the SQL restart failure for interrupted create and action jobs, keeping their progress', () => {
    const { pipe, db } = open(pluginsWith([]))
    const progress = jobMessage('正在运行', { en: 'Running' })
    for (const kind of ['create', 'action']) {
      db.prepare("INSERT INTO jobs (id, kind, status, message, created_at, updated_at) VALUES (?, ?, 'running', ?, 'x', 'x')")
        .run(kind, kind, encodeMessage(progress))
    }
    pipe.start()
    for (const id of ['create', 'action']) {
      const errorI18n = jobMessage('服务重启，任务中断', { en: 'The service restarted and interrupted the task.' })
      expect(db.prepare('SELECT error FROM jobs WHERE id = ?').pluck().get(id)).toBe(encodeMessage(errorI18n))
      expect(pipe.job(id)).toMatchObject({ status: 'failed', retryable: true, error: errorI18n.source, errorI18n, messageI18n: progress })
    }
  })

  it('identifies a missing creator on retry without changing the original inputs or a later error', async () => {
    const params = { failureReason: 'user data', prompt: 'test' }
    const restored = creator(async req => {
      expect(req.params).toEqual(params)
      throw new Error('EIO')
    })
    let enabled = false
    const { pipe, db } = open(pluginsWith([], { creators: () => enabled ? restored.creators() : [] }))
    db.prepare(`INSERT INTO jobs (id, kind, creator, status, params_json, created_at, updated_at)
      VALUES ('run', 'create', 'test.gen:paint', 'failed', ?, 'x', 'x')`).run(JSON.stringify({ params, inputs: [] }))
    pipe.start()
    pipe.retry({ jobIds: ['run'] })
    expect(pipe.job('run')).toMatchObject({ error: '创建插件已不可用', retryable: false, failureReason: 'plugin-missing',
      errorI18n: { translations: { en: 'The creator plugin is no longer available.' } } })
    enabled = true
    pipe.retry({ jobIds: ['run'] })
    await pipe.idle()
    expect(pipe.job('run')).toMatchObject({ error: 'EIO', attempts: 1 })
    expect(pipe.job('run')).not.toHaveProperty('failureReason')
  })

  it('joins localized action output and replacement lines per language, with only failures in error', async () => {
    const action: Action = { id: 'rewrite', title: 'Rewrite', appliesTo: () => true, run: async assets => ({
      message: jobMessage('检查完成', { en: 'Check complete.' }), replace: assets.map(a => ({ id: a.id, data: 'new' }))
    }) }
    const { pipe, db, deps } = open(pluginsWith([], { actions: () => [{ pluginId: 'test', action }] }))
    const ids = ['ok.txt', '源{0}.txt', 'other.txt'].map(path => seedAsset(db, { path }))
    const replaceContent: NonNullable<PipelineDeps['replaceContent']> = async id => {
      if (id === ids[1]) throw new LocalizedError(jobMessage('拒绝访问', { en: 'Access denied.' }))
      if (id === ids[2]) throw new Error('EIO')
      return (await deps.assetDetail(id))!
    }
    Object.assign(deps, { replaceContent })
    pipe.start()
    const { id } = await pipe.startAction('rewrite', { ids }, ctx)
    await pipe.idle()
    const error = '没有写回 源{0}.txt：拒绝访问\n没有写回 other.txt：EIO'
    const en = 'Could not write back 源{0}.txt. Access denied.\nCould not write back other.txt. EIO'
    expect(pipe.job(id)).toMatchObject({ status: 'failed', message: '检查完成\n已写回 ok.txt\n' + error, error,
      messageI18n: { translations: { en: 'Check complete.\nWrote back ok.txt.\n' + en } }, errorI18n: { translations: { en } } })
  })

  it('counts automatic retries across old and localized stage errors, then clears the recovered failure', async () => {
    let attempts = 0
    const errorI18n = jobMessage('读取超时', { en: 'Reading timed out.' })
    const { pipe, db, deps } = open(pluginsWith([{ id: 'doc', ext: ['.txt'], handler: { probe: async () => {
      attempts++
      if (attempts === 1) throw new Error(errorI18n.source)
      if (attempts <= 4) throw new LocalizedError(errorI18n)
      return { tech: {} }
    } } }]))
    const id = seedAsset(db, { path: 'a.txt' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'probe'])
    await pipe.idle()
    expect(pipe.overview().failed[0]).toMatchObject({ attempts: 4, error: errorI18n.source, errorI18n })
    expect(deps.issues).toEqual([{ id, stage: 'probe', error: errorI18n.source, errorI18n }])
    expect(deps.processing.at(-1)?.error).toBe(errorI18n.source)
    pipe.retry({ failed: true })
    await pipe.idle()
    expect(attempts).toBe(5)
    expect(deps.issues.at(-1)).toEqual({ id, stage: 'probe', error: null })
  })

  it('folds legacy English against a translation and restores the localized failure on recovery', async () => {
    const { pipe, db, deps } = open(pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }]))
    const id = seedAsset(db, { path: 'clip.mov' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'thumbnail', 'summary'])
    await pipe.idle()
    const thumb = (await pipe.renderNext([id]))!
    await pipe.renderSubmit(thumb.job, {}, { error: 'Cannot play.', retryable: false })
    const summary = (await pipe.renderNext([id]))!
    const errorI18n = jobMessage('不能播放', { en: 'Cannot play.' })
    await pipe.renderSubmit(summary.job, {}, { errorI18n, retryable: false })
    for (const task of [thumb, summary]) {
      expect(pipe.job(task.job)).toMatchObject({ status: 'failed', retryable: false, attempts: 1 })
    }
    expect(pipe.overview().processing).toEqual([])
    expect(await pipe.renderNext([id])).toBeNull()
    expect(deps.issues).toEqual([{ id, stage: 'thumbnail', error: 'Cannot play.' }])
    pipe.retry({ jobIds: [thumb.job] })
    await pipe.idle()
    await pipe.renderSubmit((await pipe.renderNext([id]))!.job, { thumb: new Uint8Array([1]) }, {})
    expect(deps.issues.at(-1)).toEqual({ id, stage: 'summary', error: '不能播放', errorI18n })
  })

  it('folds legacy and encoded failures, then reports the surviving stage with its own translations', async () => {
    const { pipe, db, deps, updates, base } = open(pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }]))
    const id = seedAsset(db, { path: 'clip.mov' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'thumbnail', 'summary'])
    await pipe.idle()
    const thumb = (await pipe.renderNext([id]))!
    await pipe.renderSubmit(thumb.job, {}, { error: '不能播放', retryable: false })
    const summary = (await pipe.renderNext([id]))!
    const errorI18n = { source: 'Cannot play.', sourceLocale: 'en', translations: { 'zh-CN': '不能播放', ja: '再生できません' } } as const
    const failure = { error: '不能播放', errorI18n, failureReason: 'codec' }
    await pipe.renderSubmit(summary.job, {}, { ...failure, error: 'Cannot play.', retryable: false })
    expect(deps.issues).toEqual([{ id, stage: 'thumbnail', error: '不能播放' }])
    expect(updates().at(-1)).toMatchObject({ id: summary.job, status: 'failed', attempts: 1, ...failure })
    const store = new IndexStore(db)
    const insert = db.prepare(`INSERT INTO issues (id, type, level, asset_id, details_json, found_at)
      VALUES (?, 'pipeline-failed', 'error', ?, ?, 'x')`)
    insert.run('old', id, JSON.stringify({ stage: 'thumbnail', error: '不能播放' }))
    insert.run('new', id, JSON.stringify({ stage: 'summary', ...failure }))
    insert.run('encoded', id, JSON.stringify({ stage: 'probe', error: encodeMessage(errorI18n) }))
    const detail = await buildDetail({ store, fs: new LocalLibraryFs(base), query: () => null, thumbnailUrl: () => null }, store.row(id)!)
    expect(detail.issues.find(i => i.id === 'old')?.details).toEqual({ stage: 'thumbnail', error: '不能播放' })
    expect(detail.issues.find(i => i.id === 'new')?.details).toEqual({ stage: 'summary', ...failure })
    expect(detail.issues.find(i => i.id === 'encoded')?.details).toEqual({ stage: 'probe', error: '不能播放', errorI18n })
    expect(detail.stages).toContainEqual({ stage: 'thumbnail', status: 'failed', error: '不能播放' })
    expect(detail.stages).toContainEqual({ stage: 'summary', status: 'failed', ...failure })
    pipe.retry({ jobIds: [thumb.job] })
    await pipe.idle()
    await pipe.renderSubmit((await pipe.renderNext([id]))!.job, { thumb: new Uint8Array([1]) }, {})
    expect(deps.issues.slice(1)).toEqual([{ id, stage: 'thumbnail', error: null }, { id, stage: 'summary', ...failure }])
  })

  it.each([
    { reasons: [undefined, undefined], issues: 1 },
    { reasons: ['codec', 'network'], issues: 2 }
  ])('ignores changes to translations and respects distinct reasons ($issues issues)', async ({ reasons, issues }) => {
    const { pipe, db, deps } = open(pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }]))
    const id = seedAsset(db, { path: 'clip.mov' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'thumbnail', 'summary'])
    await pipe.idle()
    for (const [i, en] of ['Cannot play.', 'Playback failed.'].entries()) {
      const task = (await pipe.renderNext([id]))!
      await pipe.renderSubmit(task.job, {}, { errorI18n: jobMessage('不能播放', { en }), failureReason: reasons[i], retryable: false })
    }
    expect(deps.issues).toHaveLength(issues)
  })

  it('removes a previous failure when a synced thumbnail completes the retry', async () => {
    const { pipe, db, deps, base } = open(pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }]))
    const id = seedAsset(db, { path: 'clip.mov', hash: 'sha256:ab' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'thumbnail'])
    await pipe.idle()
    const thumb = (await pipe.renderNext([id]))!
    await pipe.renderSubmit(thumb.job, {}, { errorI18n: jobMessage('超时', { en: 'Timed out.' }), retryable: false })
    pipe.retry({ jobIds: [thumb.job] })
    await pipe.idle()
    const key = cacheKey({ hash: 'sha256:ab', refs: [], plugin: 'bowerbird.video', version: '1.0.0', stage: 'thumbnail', variant: 'thumb' })
    const file = path.join(base, 'library', '.bowerbird', 'cache', relPathFor('thumbnail', key, 'webp'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'synced')
    expect((await pipe.renderNext([id]))?.kind).not.toBe('thumbnail')
    expect(pipe.job(thumb.job)?.status).toBe('skipped')
    expect(pipe.job(thumb.job)).not.toHaveProperty('errorI18n')
    expect(deps.issues.at(-1)).toEqual({ id, stage: 'thumbnail', error: null })
  })

  it('clears a retried summary when the thumbnail delivers its turnaround too', async () => {
    const { pipe, db, deps } = open(pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }]))
    const id = seedAsset(db, { path: 'clip.mov' })
    pipe.start()
    pipe.enqueue(id, ['identify', 'thumbnail', 'summary'])
    await pipe.idle()
    const thumb = (await pipe.renderNext([id]))!
    const summary = (await pipe.renderNext([id]))!
    await pipe.renderSubmit(summary.job, {}, { error: '超时', errorI18n: jobMessage('超时', { en: 'Timed out.' }), failureReason: 'timeout', retryable: false })
    pipe.retry({ jobIds: [summary.job] })
    await pipe.idle()
    await pipe.renderSubmit(thumb.job, { thumb: new Uint8Array([1]), turnaround: new Uint8Array([2]) }, {})
    expect(pipe.job(summary.job)?.status).toBe('done')
    expect(pipe.job(summary.job)).not.toHaveProperty('error')
    expect(deps.issues.at(-1)).toEqual({ id, stage: 'summary', error: null })
  })

  it('preserves a render reason across leases and restart, folds by reason and clears it after success', async () => {
    const plugins = pluginsWith([{ id: 'video', ext: ['.mov'], thumbnail: 'browser' }])
    const first = open(plugins)
    const id = seedAsset(first.db, { path: 'clip.mov' })
    first.pipe.start()
    first.pipe.enqueue(id, ['identify', 'thumbnail', 'summary'])
    await first.pipe.idle()
    const thumb = (await first.pipe.renderNext([id]))!
    const errorI18n = jobMessage('缩略图超时', { en: 'Thumbnail timed out.' })
    const failure = { errorI18n, failureReason: 'timeout' }
    await first.pipe.renderSubmit(thumb.job, {}, failure)
    expect(first.pipe.job(thumb.job)).toMatchObject({ status: 'waiting-renderer', attempts: 1, ...failure })
    await first.close()

    const { pipe, deps } = open(plugins, first.base)
    pipe.start()
    await pipe.idle()
    for (let i = 2; i <= 4; i++) {
      expect((await pipe.renderNext([id]))?.job).toBe(thumb.job)
      expect(pipe.job(thumb.job)).toMatchObject({ attempts: i - 1, ...failure })
      await pipe.renderSubmit(thumb.job, {}, failure)
    }
    expect(pipe.job(thumb.job)).toMatchObject({ status: 'failed', attempts: 4, ...failure })
    const summary = (await pipe.renderNext([id]))!
    await pipe.renderSubmit(summary.job, {}, { error: '摘要超时', failureReason: 'timeout', retryable: false })
    expect(deps.issues).toEqual([{ id, stage: 'thumbnail', error: '缩略图超时', ...failure }])
    pipe.retry({ jobIds: [thumb.job] })
    await pipe.idle()
    await pipe.renderNext([id])
    await pipe.renderSubmit(thumb.job, { thumb: new Uint8Array([1]) }, {})
    expect(deps.issues.at(-1)).toEqual({ id, stage: 'summary', error: '摘要超时', failureReason: 'timeout' })
    expect(pipe.job(thumb.job)).not.toHaveProperty('failureReason')
    expect(pipe.job(thumb.job)).not.toHaveProperty('errorI18n')
  })
})
