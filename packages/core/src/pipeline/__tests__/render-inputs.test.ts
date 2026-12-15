/**
 * Render inputs of browser-rendered thumbnails (ADR-075 §11): one more cache-key line for formats whose server part
 * reports them; nothing changes for formats that do not; a change of an input file or of the plugin's library
 * settings re-queues the render.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LibraryJson } from '@bowerbird/schema'
import type { RenderInput } from '@bowerbird/plugin-sdk'
import { openMemoryIndexDb } from '../../index/db.js'
import { createQueryEngine } from '../../index/query.js'
import { createEventBus } from '../../events.js'
import { silentLogger } from '../../log.js'
import type { IndexDb } from '../../contracts.js'
import { createPipelineImpl, type PipelineImpl } from '../pipeline.js'
import { cacheKey, renderInputsLine, STAGE_PARAM_VERSION } from '../cache.js'
import { FakeDeps, fakeHandle, pluginsWith, seedAsset, tmp, type FormatDef } from './fakes.js'

const webp = (s: string): Uint8Array => new TextEncoder().encode(`WEBP:${s}`)

const pipes: PipelineImpl[] = []
afterEach(async () => { for (const p of pipes.splice(0)) await p.stop() })

function jobsOf(db: IndexDb, assetId: string): Record<string, string> {
  const rows = db.prepare("SELECT stage, status FROM jobs WHERE kind = 'process' AND asset_id = ?").all(assetId) as Array<{ stage: string; status: string }>
  return Object.fromEntries(rows.map(r => [r.stage, r.status]))
}

/** A rig whose library settings can be changed (the model plugin's `thumbnailLookdev` / `lookdev`). */
function rig(defs: FormatDef[], o: { db?: IndexDb; base?: string; settings?: Record<string, Record<string, unknown>> } = {}) {
  const db = o.db ?? openMemoryIndexDb()
  const base = o.base ?? tmp()
  const deps = new FakeDeps(db)
  const plugins = pluginsWith(defs)
  const events = createEventBus()
  const settings = o.settings ?? {}
  const handle = { ...fakeHandle(base), libraryJson: () => ({ settings: { plugins: settings } }) as unknown as LibraryJson }
  const query = createQueryEngine({ db, plugins, thumbnailUrl: () => null, log: silentLogger })
  const pipe = createPipelineImpl({ db, library: handle, plugins, query, deps, events, log: silentLogger, concurrency: 2, retryDelays: [5, 10, 20], cleanIntervalMs: 0 })
  pipes.push(pipe)
  return { db, base, deps, pipe, events, settings, plugins }
}

/** Render every waiting task as a page would. */
async function renderAll(pipe: PipelineImpl): Promise<string[]> {
  const done: string[] = []
  for (let task = await pipe.renderNext([]); task; task = await pipe.renderNext([])) {
    await pipe.renderSubmit(task.job, task.kind === 'thumbnail' ? { thumb: webp(task.assetId), turnaround: webp('turn') } : { turnaround: webp('turn') }, {})
    done.push(`${task.kind}:${task.assetId}`)
  }
  return done
}

describe('cache key render-input line', () => {
  it('without inputs the key is exactly the one before render inputs existed', () => {
    const before = (i: { hash: string; refs: string[]; plugin: string; version: string; stage: 'thumbnail'; variant: string }) =>
      createHash('sha256').update([i.hash, [...i.refs].sort().join(','), `${i.plugin}@${i.version}`, `${i.stage}:${i.variant}@${STAGE_PARAM_VERSION[i.stage]}`].join('\n')).digest('hex')
    const k = { hash: 'sha256:aa', refs: ['sha256:02', 'sha256:01'], plugin: 'bowerbird.model', version: '1.2.0', stage: 'thumbnail' as const, variant: 'thumb' }
    expect(cacheKey(k)).toBe(before(k))
    expect(cacheKey({ ...k, inputs: undefined })).toBe(before(k))
    expect(cacheKey({ ...k, inputs: '' })).toBe(before(k))
    expect(cacheKey({ ...k, inputs: renderInputsLine([]) })).toBe(before(k))
    expect(cacheKey({ ...k, inputs: renderInputsLine([{ value: 'on' }]) })).not.toBe(before(k))
  })

  it('the line is sorted; files by fingerprint (`missing` when absent), values as given', () => {
    const line = renderInputsLine([{ value: 'builtin:studio' }, { path: 'looks/a.lookdev.json', fingerprint: 'sha256:11' }, { path: 'looks/gone.glsl', fingerprint: null }])
    expect(line).toBe('inputs:' + JSON.stringify(['path:looks/a.lookdev.json=sha256:11', 'path:looks/gone.glsl=missing', 'value:builtin:studio']))
    expect(renderInputsLine([{ path: 'looks/gone.glsl', fingerprint: null }, { path: 'looks/a.lookdev.json', fingerprint: 'sha256:11' }, { value: 'builtin:studio' }])).toBe(line)
    expect(renderInputsLine([{ path: 'looks/a.lookdev.json', fingerprint: 'sha256:12' }])).not.toBe(renderInputsLine([{ path: 'looks/a.lookdev.json', fingerprint: 'sha256:11' }]))
  })
})

describe('render inputs in the pipeline (ADR-075 §11)', () => {
  const look = 'looks/project.lookdev.json'
  const model = (inputs: (() => RenderInput[]) | null, calls: string[] = []): FormatDef => ({
    id: 'model', ext: ['.glb'], thumbnail: 'browser',
    handler: inputs ? { renderInputs: async f => { calls.push(f.path); return inputs() } } : {}
  })

  it('a format without renderInputs keeps today’s keys', async () => {
    const { db, pipe } = rig([model(null)])
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    await pipe.idle()
    await renderAll(pipe)
    const row = db.prepare("SELECT key FROM cache_files WHERE asset_id = ? AND stage = 'thumbnail' AND variant = 'thumb'").pluck().get(a)
    expect(row).toBe(cacheKey({ hash: 'sha256:c1', refs: [], plugin: 'bowerbird.model', version: '1.0.0', stage: 'thumbnail', variant: 'thumb' }))
    expect(db.prepare('SELECT COUNT(*) FROM render_inputs').pluck().get()).toBe(0)
  })

  it('the key takes the input file’s fingerprint; a change of that file re-queues the render, nothing else does', async () => {
    const calls: string[] = []
    const { db, pipe, events } = rig([model(() => [{ path: look }, { value: 'off' }], calls)])
    const lookId = seedAsset(db, { path: look, hash: 'sha256:l1' })
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    const other = seedAsset(db, { path: 'other.glb', hash: 'sha256:o1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    pipe.enqueue(other, 'all')
    await pipe.idle()
    expect(calls).toContain('chest.glb')
    expect(await renderAll(pipe)).toHaveLength(2)
    const line = renderInputsLine([{ path: look, fingerprint: 'sha256:l1' }, { value: 'off' }])
    const keyNow = db.prepare("SELECT key FROM cache_files WHERE asset_id = ? AND stage = 'thumbnail' AND variant = 'thumb'").pluck().get(a)
    expect(keyNow).toBe(cacheKey({ hash: 'sha256:c1', refs: [], plugin: 'bowerbird.model', version: '1.0.0', stage: 'thumbnail', variant: 'thumb', inputs: line }))
    expect(db.prepare('SELECT path, fp FROM render_input_paths WHERE asset_id = ?').all(a)).toEqual([{ path: look, fp: 'sha256:l1' }])

    // an unrelated file changes: nothing to render
    const unrelated = seedAsset(db, { path: 'notes.txt', hash: 'sha256:n1' })
    events.emit('lib1', 'asset.created', { id: unrelated, path: 'notes.txt' })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('done')

    // the LookDev file is edited on disk: both models render again, under a new key
    db.prepare('UPDATE assets SET hash = ? WHERE id = ?').run('sha256:l2', lookId)
    events.emit('lib1', 'asset.updated', { id: lookId, fields: ['content'] })
    await pipe.idle()
    expect(jobsOf(db, a)).toMatchObject({ thumbnail: 'waiting-renderer' })
    expect(jobsOf(db, other)).toMatchObject({ thumbnail: 'waiting-renderer' })
    expect(await renderAll(pipe)).toEqual(expect.arrayContaining([`thumbnail:${a}`, `thumbnail:${other}`]))
    const keyAfter = db.prepare("SELECT key FROM cache_files WHERE asset_id = ? AND stage = 'thumbnail' AND variant = 'thumb'").pluck().get(a)
    expect(keyAfter).toBe(cacheKey({ hash: 'sha256:c1', refs: [], plugin: 'bowerbird.model', version: '1.0.0', stage: 'thumbnail', variant: 'thumb', inputs: renderInputsLine([{ path: look, fingerprint: 'sha256:l2' }, { value: 'off' }]) }))

    // the file goes away: the key says `missing`, render again
    db.prepare('DELETE FROM assets WHERE id = ?').run(lookId)
    events.emit('lib1', 'asset.removed', { id: lookId, reason: 'gone' })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
    expect(db.prepare('SELECT fp FROM render_input_paths WHERE asset_id = ?').pluck().get(a)).toBe('missing')
  })

  it('a render handed out before an input changed is not stored under the new key', async () => {
    const { db, pipe, events } = rig([model(() => [{ path: look }])])
    const lookId = seedAsset(db, { path: look, hash: 'sha256:l1' })
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    await pipe.idle()
    const task = (await pipe.renderNext([]))!
    db.prepare('UPDATE assets SET hash = ? WHERE id = ?').run('sha256:l2', lookId)
    events.emit('lib1', 'asset.updated', { id: lookId, fields: ['content'] })
    await pipe.renderSubmit(task.job, { thumb: webp('old') }, {})
    await pipe.idle()
    expect(db.prepare("SELECT COUNT(*) FROM cache_files WHERE asset_id = ? AND stage = 'thumbnail'").pluck().get(a)).toBe(0)
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
  })

  it('a change of the plugin’s library settings re-queues its renders when the line changed', async () => {
    const settings: Record<string, Record<string, unknown>> = { 'bowerbird.model': { thumbnailLookdev: false } }
    const inputs = () => [{ value: settings['bowerbird.model']!.thumbnailLookdev ? 'lookdev:on' : 'lookdev:off' }]
    const { db, pipe, events } = rig([model(inputs)], { settings })
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    await pipe.idle()
    await renderAll(pipe)
    expect(jobsOf(db, a).thumbnail).toBe('done')

    // a setting the inputs do not depend on: the key stays, nothing to render
    settings['bowerbird.model'] = { thumbnailLookdev: false, maxSomething: 3 }
    events.emit('lib1', 'library.updated', { fields: ['settings.plugins'] })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('done')

    settings['bowerbird.model'] = { thumbnailLookdev: true }
    events.emit('lib1', 'library.updated', { fields: ['settings.plugins'] })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
  })

  it('remembered across restarts: an input file or a setting changed while nobody watched re-queues at start', async () => {
    const db = openMemoryIndexDb()
    const base = tmp()
    const settings: Record<string, Record<string, unknown>> = { 'bowerbird.model': { lookdev: 'builtin:studio' } }
    const def = model(() => [{ path: look }, { value: String(settings['bowerbird.model']!.lookdev) }])
    const first = rig([def], { db, base, settings })
    const lookId = seedAsset(db, { path: look, hash: 'sha256:l1' })
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    first.pipe.start()
    first.pipe.enqueue(a, 'all')
    await first.pipe.idle()
    await renderAll(first.pipe)
    await first.pipe.stop()

    db.prepare('UPDATE assets SET hash = ? WHERE id = ?').run('sha256:l2', lookId)
    const second = rig([def], { db, base, settings })
    second.pipe.start()
    await second.pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
    await renderAll(second.pipe)
    await second.pipe.stop()

    settings['bowerbird.model'] = { lookdev: 'looks/other.lookdev.json' }
    const third = rig([def], { db, base, settings })
    third.pipe.start()
    await third.pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
  })

  it('what counts is the key of the stored render, also when the line was worked out again in between', async () => {
    const { db, pipe, events } = rig([model(() => [{ path: look }])])
    const lookId = seedAsset(db, { path: look, hash: 'sha256:l1' })
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    await pipe.idle()
    await renderAll(pipe)
    db.prepare('UPDATE assets SET hash = ? WHERE id = ?').run('sha256:l2', lookId)
    // another stage of the asset runs first and works out the new line; what is remembered stays what the render read
    pipe.enqueue(a, ['summary'])
    await pipe.idle()
    expect(db.prepare('SELECT fp FROM render_input_paths WHERE asset_id = ?').pluck().get(a)).toBe('sha256:l1')
    events.emit('lib1', 'asset.updated', { id: lookId, fields: ['content'] })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
  })

  it('a file outside the index is fingerprinted from disk', async () => {
    const { db, base, pipe, events } = rig([model(() => [{ path: '.looks/hidden.glsl' }])])
    const file = path.join(base, 'library', '.looks', 'hidden.glsl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'vec3 f() { return vec3(1.0); }')
    const a = seedAsset(db, { path: 'chest.glb', hash: 'sha256:c1' })
    pipe.start()
    pipe.enqueue(a, 'all')
    await pipe.idle()
    await renderAll(pipe)
    expect(db.prepare('SELECT fp FROM render_input_paths WHERE asset_id = ?').pluck().get(a)).toMatch(/^sha256:[0-9a-f]{64}$/)
    fs.writeFileSync(file, 'vec3 f() { return vec3(0.5); }')
    const t = Date.now() / 1000 + 5
    fs.utimesSync(file, t, t)
    events.emit('lib1', 'asset.updated', { id: a, fields: ['content'] })
    await pipe.idle()
    expect(jobsOf(db, a).thumbnail).toBe('waiting-renderer')
  })
})
