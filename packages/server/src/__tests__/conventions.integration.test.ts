/**
 * The library tells agents its conventions (ADR-090, ADR-091, ADR-092) — HTTP API over the REAL kernel:
 * a write says which default a missing stage was taken from; folder defaults can be read, set, tried and applied to
 * the assets already inside; the vocabulary carries the library's conventions; and assets whose stage is not their
 * folder's default are a hint computed when asked, never an integrity issue.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { createApiClient, type ApiClient } from '@bowerbird/schema'
import { startServer, type RunningServer } from '../index.js'

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (ok(v)) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting; last value: ${JSON.stringify(v).slice(0, 400)}`)
    await new Promise(r => setTimeout(r, 50))
  }
}

/** Every file has its own content, so no「内容重复」hint gets in the way. */
let n = 0
const bytes = () => Buffer.from(`file ${++n}`)

describe('conventions: stage notes, folder defaults, vocabulary, stage hint', () => {
  let tmp: string
  let root: string
  let hub: Hub
  let server: RunningServer
  let agent: ApiClient
  let human: ApiClient
  let lib: string

  const idOf = async (p: string) => (await agent.search(lib, { filter: { folder: path.posix.dirname(p), folderExact: true, includeAuxiliary: true, review: ['pending', 'approved', 'rejected', 'exempt'] }, limit: 1000 })).items.find(i => i.path === p)!.id
  const stageOf = async (p: string) => (await agent.assets.get(lib, await idOf(p))).stage
  const folderMeta = (rel: string) => { try { return JSON.parse(fs.readFileSync(path.join(root, rel, '_folder.bmeta'), 'utf8')) } catch { return null } }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-conv-'))
    root = path.join(tmp, 'lib')
    for (const f of ['assets/ui/a.png', 'assets/ui/b.png', 'assets/ui/c.png', 'assets/ui/src/a.psd', 'assets/models/m.glb', 'concept/c.png']) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
      fs.writeFileSync(path.join(root, f), bytes())
    }
    fs.writeFileSync(path.join(root, '.bbignore'), '# 临时文件\n*.bak\n\nscratch/\n')
    // older than the scanner's「still being written」window, so the first scan takes them all
    const old = new Date(Date.now() - 60_000)
    for (const f of ['assets/ui/a.png', 'assets/ui/b.png', 'assets/ui/c.png', 'assets/ui/src/a.psd', 'assets/models/m.glb', 'concept/c.png']) fs.utimesSync(path.join(root, f), old, old)
    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [], watch: false })
    const ref = await hub.addLibrary(root, '规范库')
    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: ref.id, print: () => undefined })
    agent = createApiClient({ baseUrl: server.url, actor: 'agent:tester' })
    human = createApiClient({ baseUrl: server.url, actor: 'user:lin' })
    await agent.libraries.init(ref.id).catch(() => undefined)
    lib = (await until(() => agent.libraries.list(), r => r.libraries.length === 1 && r.libraries[0]!.state === 'ready')).libraries[0]!.id
    await until(() => agent.libraries.get(lib), info => !info.scan.running && info.stats.assets >= 6)
  })

  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('a registration without a stage says which default it was taken from (no folder default: the library\'s)', async () => {
    const up = await agent.assets.register(lib, { folder: 'concept', tags: ['草图'] }, { data: bytes(), name: 'new.png' })
    expect(up.asset!.stage).toBe('production')
    expect(up.stage).toEqual({ value: 'production', given: false, fresh: true, default: { stage: 'production', from: 'library' } })
    // a file the library had only seen: the first information recorded for it
    const seen = await agent.assets.register(lib, { path: 'concept/c.png', tags: ['草图'] })
    expect(seen.stage).toEqual({ value: 'production', given: false, fresh: true, default: { stage: 'production', from: 'library' } })
    // registered already and no stage said: nothing was assumed, nothing is said
    const again = await agent.assets.register(lib, { path: 'concept/c.png', tags: ['草图'], description: '宝箱草图' })
    expect(again.stage).toBeUndefined()
    // a stage that only differs from the library's fallback is not「different」: no folder sets a default here
    const given = await agent.assets.register(lib, { folder: 'concept', stage: 'reference' }, { data: bytes(), name: 'ref.png' })
    expect(given.asset!.stage).toBe('reference')
    expect(given.stage).toBeUndefined()
  })

  it('folder defaults: read, try, set; saying it again writes nothing; other folder settings are kept', async () => {
    const read = await agent.folders.defaults(lib, { path: 'assets' })
    expect(read).toMatchObject({ path: 'assets', dryRun: false, defaults: null, effective: { from: {} }, libraryStage: 'production', changes: [], assets: 5, differing: 0 })
    expect(read.existing).toBeUndefined()

    const dry = await agent.folders.defaults(lib, { path: 'assets', set: { stage: 'runtime' }, dryRun: true })
    expect(dry).toMatchObject({ dryRun: true, defaults: { stage: 'runtime' }, effective: { stage: 'runtime', from: { stage: 'assets' } }, differing: 5 })
    expect(dry.changes).toEqual([{ field: 'stage', before: null, after: 'runtime' }])
    expect(folderMeta('assets')).toBeNull()

    await human.folders.patch(lib, { path: 'assets', label: '成品', description: '游戏里用的成品' })
    const set = await agent.folders.defaults(lib, { path: 'assets', set: { stage: 'runtime' } })
    expect(set.changes).toEqual([{ field: 'stage', before: null, after: 'runtime' }])
    expect(folderMeta('assets')).toMatchObject({ label: '成品', description: '游戏里用的成品', defaults: { stage: 'runtime' } })
    // nothing was applied to what is already inside
    expect(await stageOf('assets/ui/a.png')).toBe('production')

    const mtime = fs.statSync(path.join(root, 'assets', '_folder.bmeta')).mtimeMs
    const same = await agent.folders.defaults(lib, { path: 'assets', set: { stage: 'runtime' } })
    expect(same.changes).toEqual([])
    expect(fs.statSync(path.join(root, 'assets', '_folder.bmeta')).mtimeMs).toBe(mtime)

    // a sub folder with its own stage and tags; then the tags are given up again (inherit)
    const src = await agent.folders.defaults(lib, { path: 'assets/ui/src', set: { stage: 'production', tags: ['源文件', '源文件 '] } })
    expect(src.defaults).toEqual({ stage: 'production', tags: ['源文件'] })
    const cleared = await agent.folders.defaults(lib, { path: 'assets/ui/src', set: { tags: null } })
    expect(cleared.changes).toEqual([{ field: 'tags', before: ['源文件'], after: null }])
    expect(cleared.defaults).toEqual({ stage: 'production' })
    expect(folderMeta('assets/ui/src')).toEqual({ bb: 1, defaults: { stage: 'production' } })
  })

  it('in a folder with a default stage: a missing stage is taken from it and said; a different one is mentioned; the same one is not', async () => {
    const none = await agent.assets.register(lib, { folder: 'assets/ui', tags: ['图标'] }, { data: bytes(), name: 'icon.png' })
    expect(none.asset!.stage).toBe('runtime')
    expect(none.stage).toEqual({ value: 'runtime', given: false, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } })
    const other = await agent.assets.register(lib, { folder: 'assets/ui', stage: 'production' }, { data: bytes(), name: 'sketch.png' })
    expect(other.asset!.stage).toBe('production')
    expect(other.stage).toEqual({ value: 'production', given: true, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } })
    const same = await agent.assets.register(lib, { folder: 'assets/ui', stage: 'runtime' }, { data: bytes(), name: 'icon2.png' })
    expect(same.stage).toBeUndefined()
    // seen before the folder got its default: the stage it was seen with is kept, and the reply says both
    const seen = await agent.assets.register(lib, { path: 'assets/ui/a.png', tags: ['按钮'] })
    expect(seen.asset!.stage).toBe('production')
    expect(seen.stage).toEqual({ value: 'production', given: false, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } })
  })

  it('apply answers item by item: a first write without a stage, a stage that differs, and nothing where nothing was assumed', async () => {
    const a = await idOf('assets/ui/a.png') // registered above
    const items = [
      { path: 'assets/ui/b.png', description: '取消按钮' },      // only seen so far, no stage said
      { path: 'assets/models/m.glb', stage: 'production' as const }, // said, differs from the folder's default
      { id: a, tags: { add: ['界面'] } },                         // registered, no stage said
      { path: 'assets/ui/src/a.psd', stage: 'production' as const }  // said, the same as its folder's default
    ]
    const dry = await agent.assets.apply(lib, { items, dryRun: true })
    expect(dry.results.map(r => r.stage)).toEqual([
      { value: 'production', given: false, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } },
      { value: 'production', given: true, fresh: true, default: { stage: 'runtime', from: 'folder', folder: 'assets' } },
      undefined,
      undefined
    ])
    expect(fs.existsSync(path.join(root, 'assets/ui/b.png.bmeta'))).toBe(false)
    const done = await agent.assets.apply(lib, { items })
    expect(done.results.map(r => r.stage?.value)).toEqual(['production', 'production', undefined, undefined])
    expect(done.results.map(r => r.changed)).toEqual([true, false, true, false])
    // said again: the differing stage is mentioned again (it was said), the first write is not one any more
    const again = await agent.assets.apply(lib, { items })
    expect(again.results.map(r => !!r.stage)).toEqual([false, true, false, false])
  })

  it('assets whose stage is not their folder\'s default are a hint worked out when asked — not an integrity issue', async () => {
    const d = await agent.folders.differing(lib)
    // everything under assets/ that is not runtime, except assets/ui/src (its own default is production)
    expect(d.groups).toHaveLength(1)
    expect(d.groups[0]).toMatchObject({ from: 'assets', stage: 'runtime', stages: { production: 5 }, count: 5 })
    expect(d.groups[0]!.assets.map(x => x.path)).toEqual(['assets/models/m.glb', 'assets/ui/a.png', 'assets/ui/b.png', 'assets/ui/c.png', 'assets/ui/sketch.png'])
    expect(d).toMatchObject({ total: 5, truncated: false })

    const one = await agent.folders.differing(lib, { limit: 1 })
    expect(one).toMatchObject({ total: 5, truncated: true })
    expect(one.groups[0]!.assets).toHaveLength(1)
    expect((await agent.folders.differing(lib, { path: 'assets/models' })).groups[0]!.assets.map(x => x.path)).toEqual(['assets/models/m.glb'])
    expect((await agent.folders.differing(lib, { path: 'assets/ui/src' })).total).toBe(0)
    expect((await agent.folders.differing(lib, { assetId: await idOf('assets/ui/sketch.png') })).total).toBe(1)
    expect((await agent.folders.differing(lib, { assetId: await idOf('assets/ui/icon.png') })).total).toBe(0)

    // the library's fallback stage is not a folder default: nothing to differ from where no folder sets one
    await human.libraries.patch(lib, { settings: { defaultStage: 'runtime' } })
    expect((await agent.folders.differing(lib, { path: 'concept' })).total).toBe(0)
    await human.libraries.patch(lib, { settings: { defaultStage: 'production' } })

    // nothing is stored or marked: no issue, no issue marker on the asset, the issue counts stay where they were
    expect((await agent.issues.list(lib)).issues).toEqual([])
    const hit = (await agent.search(lib, { filter: { ids: [await idOf('assets/ui/a.png')], review: ['pending', 'approved', 'rejected', 'exempt'] } })).items[0]!
    expect(hit).toMatchObject({ stage: 'production', issueLevel: null, issueCount: 0 })
    expect((await agent.libraries.get(lib)).stats).toMatchObject({ issues: 0, issueAssets: 0 })
    // and no write is refused because of it
    await expect(agent.assets.patch(lib, hit.id, { stage: 'reference' })).resolves.toBeTruthy()
    await agent.assets.patch(lib, hit.id, { stage: 'production' })
  })

  it('applyToExisting: tried first, then each asset takes the defaults of its own folder; verdicts of people are kept', async () => {
    await agent.folders.defaults(lib, { path: 'assets/ui', set: { review: 'exempt', tags: ['界面'] } })
    const approved = await idOf('assets/ui/c.png')
    await human.assets.review(lib, approved, { status: 'approved' })

    const dry = await agent.folders.defaults(lib, { path: 'assets', applyToExisting: true, only: ['stage'], dryRun: true })
    expect(dry.existing).toMatchObject({ total: 8, changed: 5, failed: 0 })
    expect(dry.existing!.results.map(r => r.path)).toEqual(['assets/models/m.glb', 'assets/ui/a.png', 'assets/ui/b.png', 'assets/ui/c.png', 'assets/ui/sketch.png'])
    expect(dry.existing!.results[0]!.changes).toEqual([{ field: 'stage', before: 'production', after: 'runtime' }])
    expect(dry.differing).toBe(5)
    expect(await stageOf('assets/models/m.glb')).toBe('production')

    // only the stage
    const staged = await agent.folders.defaults(lib, { path: 'assets', applyToExisting: true, only: ['stage'] })
    expect(staged.existing).toMatchObject({ total: 8, changed: 5, failed: 0 })
    expect(staged.differing).toBe(0)
    expect(await stageOf('assets/models/m.glb')).toBe('runtime')
    expect(await stageOf('assets/ui/src/a.psd')).toBe('production') // its own folder says production
    const c = await agent.assets.get(lib, approved)
    expect(c).toMatchObject({ stage: 'runtime', review: 'approved', modifiedBy: 'agent:tester' })
    expect(c.tags).not.toContain('界面')
    expect((await agent.folders.differing(lib)).total).toBe(0)

    // everything the folders set: default tags are added (none removed), exemption only where nobody gave a verdict
    const all = await agent.folders.defaults(lib, { path: 'assets/ui', applyToExisting: true })
    expect(all.existing!.failed).toBe(0)
    const a = await agent.assets.get(lib, await idOf('assets/ui/a.png'))
    expect(a.tags).toEqual(expect.arrayContaining(['按钮', '界面']))
    expect(a.review).toBe('exempt')
    expect(await agent.assets.get(lib, approved)).toMatchObject({ review: 'approved', tags: ['界面'] })
    expect((await agent.assets.get(lib, await idOf('assets/ui/src/a.psd'))).tags).toEqual(['界面']) // inherited from assets/ui
    expect((await agent.assets.get(lib, await idOf('assets/models/m.glb'))).tags).toEqual([])       // outside assets/ui

    // said again: nothing differs, nothing is written
    const again = await agent.folders.defaults(lib, { path: 'assets', applyToExisting: true })
    expect(again.existing).toMatchObject({ total: 8, changed: 0, failed: 0, results: [] })

    // a default of「pending」drops exemptions, and still leaves the verdict alone
    await agent.folders.defaults(lib, { path: 'assets/ui', set: { review: 'pending' } })
    const back = await agent.folders.defaults(lib, { path: 'assets/ui', applyToExisting: true, only: ['review'] })
    expect(back.existing!.changed).toBeGreaterThan(0)
    expect((await agent.assets.get(lib, await idOf('assets/ui/a.png'))).review).toBe('pending')
    expect((await agent.assets.get(lib, approved)).review).toBe('approved')
  })

  it('the vocabulary carries the library\'s own conventions, and says what the stages and review values mean', async () => {
    await human.folders.patch(lib, { path: 'concept', description: '原画与草图，不进游戏' })
    // the folder walk is done only when asked for: the plain vocabulary (the shell refetches it often) stays cheap
    const plain = await agent.libraries.vocabulary(lib)
    expect(plain.conventions).toBeUndefined()
    expect(plain.stages.find(s => s.id === 'runtime')!.description).toContain('游戏里实际使用的成品')
    const v = await agent.libraries.vocabulary(lib, { conventions: true })
    expect(v.stages.find(s => s.id === 'runtime')!.description).toContain('游戏里实际使用的成品')
    expect(v.reviews.find(s => s.id === 'exempt')!.description).toContain('不需要校验')
    const c = v.conventions!
    expect(c.defaultStage).toBe('production')
    expect(c.folders.map(f => f.path)).toEqual(['assets', 'assets/ui', 'assets/ui/src', 'concept'])
    expect(c.folders[0]).toMatchObject({ path: 'assets', description: '游戏里用的成品', defaults: { stage: 'runtime' }, effective: { stage: 'runtime', from: { stage: 'assets' } }, count: 8 })
    expect(c.folders[1]).toMatchObject({ defaults: { review: 'pending', tags: ['界面'] }, effective: { stage: 'runtime', review: 'pending', tags: ['界面'], from: { stage: 'assets', review: 'assets/ui', tags: 'assets/ui' } } })
    expect(c.folders[2]).toMatchObject({ defaults: { stage: 'production' }, effective: { stage: 'production', tags: ['界面'], from: { stage: 'assets/ui/src', tags: 'assets/ui' } } })
    // a folder that only carries a note is listed too: the note is how a team says what the folder is for
    expect(c.folders[3]).toMatchObject({ path: 'concept', description: '原画与草图，不进游戏', effective: { from: {} } })
    expect(c.folders[3]!.defaults).toBeUndefined()
    expect(c.ignore.rules).toEqual(['*.bak', 'scratch/'])
    expect(c.ignore.builtin).toEqual(expect.arrayContaining(['.bowerbird/', '*.bmeta']))
  })

  it('refuses what is not a folder of the library', async () => {
    await expect(agent.folders.defaults(lib, { path: 'nope' })).rejects.toMatchObject({ status: 404, code: 'not_found' })
    await expect(agent.folders.defaults(lib, { path: '.bowerbird' })).rejects.toMatchObject({ status: 400, code: 'validation_failed' })
    await expect(agent.folders.defaults(lib, { path: 'assets/ui/a.png' })).rejects.toMatchObject({ status: 404, code: 'not_found' })
    await expect(agent.folders.defaults(lib, { path: 'assets', set: { stage: 'final' as never } })).rejects.toMatchObject({ status: 400, code: 'validation_failed' })
    await expect(agent.folders.differing(lib, { path: 'nope' })).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })

  // The two below use folders of their own, after everything that counts what is in the library.

  it('applyToExisting: a verdict given for earlier content is still a verdict — an exempt default leaves it and its note alone', async () => {
    const up = async (name: string) => (await agent.assets.register(lib, { folder: 'queue' }, { data: bytes(), name })).asset!.id
    const rejected = await up('r.png')
    const approved = await up('ok.png')
    const untouched = await up('none.png')
    await human.assets.review(lib, rejected, { status: 'rejected', note: '颜色不对，重画' })
    await human.assets.review(lib, approved, { status: 'approved' })
    // the content changes: both wait for a new review, and the old verdict is the record that review starts from
    await agent.assets.register(lib, { folder: 'queue', onConflict: 'replace' }, { data: bytes(), name: 'r.png' })
    await agent.assets.register(lib, { folder: 'queue', onConflict: 'replace' }, { data: bytes(), name: 'ok.png' })
    expect(await agent.assets.get(lib, rejected)).toMatchObject({ review: 'pending', reviewVerdict: { status: 'rejected', note: '颜色不对，重画' } })
    expect(await agent.assets.get(lib, approved)).toMatchObject({ review: 'pending', reviewVerdict: { status: 'approved' } })

    const dry = await agent.folders.defaults(lib, { path: 'queue', set: { review: 'exempt' }, applyToExisting: true, dryRun: true })
    expect(dry.existing).toMatchObject({ total: 3, changed: 1, failed: 0 })
    expect(dry.existing!.results.map(r => r.path)).toEqual(['queue/none.png'])

    const res = await agent.folders.defaults(lib, { path: 'queue', set: { review: 'exempt' }, applyToExisting: true })
    expect(res.existing).toMatchObject({ total: 3, changed: 1, failed: 0 })
    expect(res.existing!.results).toEqual([{ id: untouched, path: 'queue/none.png', changes: [{ field: 'review', before: 'pending', after: 'exempt' }] }])
    expect((await agent.assets.get(lib, untouched)).review).toBe('exempt')
    // still waiting for the new review, with what the person said — in the answer and in the file on disk
    expect(await agent.assets.get(lib, rejected)).toMatchObject({ review: 'pending', reviewVerdict: { status: 'rejected', by: 'user:lin', note: '颜色不对，重画' } })
    expect(await agent.assets.get(lib, approved)).toMatchObject({ review: 'pending', reviewVerdict: { status: 'approved', by: 'user:lin' } })
    expect(JSON.parse(fs.readFileSync(path.join(root, 'queue/r.png.bmeta'), 'utf8')).review).toMatchObject({ status: 'rejected', by: 'user:lin', note: '颜色不对，重画' })
  })

  it('applyToExisting: a verdict that reached the .bmeta from elsewhere and is not in the index yet is kept too', async () => {
    const id = (await agent.assets.register(lib, { folder: 'synced', tags: ['同步'] }, { data: bytes(), name: 'x.png' })).asset!.id
    // another computer rejected it; the sync wrote the record, and nothing has scanned it (this hub watches no files)
    const sidecar = path.join(root, 'synced/x.png.bmeta')
    const meta = JSON.parse(fs.readFileSync(sidecar, 'utf8'))
    meta.review = { status: 'rejected', by: 'user:far', at: new Date().toISOString(), note: '另一台电脑上打回的', hash: meta.hash }
    fs.writeFileSync(sidecar, JSON.stringify(meta, null, 2) + '\n')
    expect((await agent.assets.get(lib, id)).reviewVerdict).toBeNull() // the index has not seen it

    const res = await agent.folders.defaults(lib, { path: 'synced', set: { review: 'exempt' }, applyToExisting: true })
    expect(res.existing).toMatchObject({ total: 1, changed: 0, failed: 0, results: [] })
    expect(JSON.parse(fs.readFileSync(sidecar, 'utf8')).review).toMatchObject({ status: 'rejected', by: 'user:far', note: '另一台电脑上打回的' })
    expect(await agent.assets.get(lib, id)).toMatchObject({ review: 'rejected', reviewVerdict: { status: 'rejected', by: 'user:far' } })
  })

  it('a folder name beyond the BMP: its sub folders are counted, applied and checked like any other', async () => {
    const folder = '图标😀'
    await agent.assets.register(lib, { folder }, { data: bytes(), name: 'e1.png' })
    await agent.assets.register(lib, { folder: `${folder}/子` }, { data: bytes(), name: 'e2.png' })
    const set = await agent.folders.defaults(lib, { path: folder, set: { stage: 'runtime' } })
    expect(set).toMatchObject({ assets: 2, differing: 2 })
    const hint = await agent.folders.differing(lib, { path: folder })
    expect(hint.total).toBe(2)
    expect(hint.groups[0]!.assets.map(a => a.path)).toEqual([`${folder}/e1.png`, `${folder}/子/e2.png`])
    const res = await agent.folders.defaults(lib, { path: folder, applyToExisting: true, only: ['stage'] })
    expect(res.existing).toMatchObject({ total: 2, changed: 2, failed: 0 })
    expect(res.differing).toBe(0)
    expect(await stageOf(`${folder}/子/e2.png`)).toBe('runtime')
  })
})
