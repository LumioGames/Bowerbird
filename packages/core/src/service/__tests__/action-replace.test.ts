/**
 * ActionResult.replace (closeout D2): an action hands the kernel new content for assets of its selection, and the
 * kernel commits each as「替换内容」— write lock, the action's actor, a version record, the `asset.updated` event
 * (`fields: ['content']`), the pipeline again; GUID and .bmeta kept. An id outside the selection is refused for that
 * entry only, and so is an entry whose `ifHash` (the file as the action read it) no longer matches the file on disk.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { Action, ActionResult } from '@bowerbird/plugin-sdk'
import type { JobInfo } from '@bowerbird/schema'
import { agent, cleanupTmp, ctx, makeLib, type TestLib } from './harness.js'

let libs: TestLib[] = []
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

const bytes = (s: string) => new Uint8Array(Buffer.from(s))
async function up(t: TestLib, p: string, content: string) {
  const id = (await t.svc.register({ fields: { folder: '' }, file: { name: p, data: bytes(content) } }, ctx)).asset!.id
  await t.keep(p)
  return id
}

const sha = (s: string) => 'sha256:' + createHash('sha256').update(s).digest('hex')

/** A library on the real pipeline with one action whose result is `result(selection ids)`. */
async function rig(result: (ids: string[], target?: string) => ActionResult | Promise<ActionResult>, target?: Action['target']) {
  const action: Action = { id: 'rewrite', title: '改写', appliesTo: () => true, ...(target ? { target } : {}), run: async (sel, _, c) => result(sel.map(a => a.id), c.target?.id) }
  const t = await makeLib({ realEngines: true, plugins: { actions: [{ pluginId: 'test.tools', action }] } })
  libs.push(t)
  return t
}
async function finished(t: TestLib, job: JobInfo): Promise<JobInfo> {
  for (let i = 0; i < 400; i++) {
    const j = await t.svc.job(job.id)
    if (j.status === 'done' || j.status === 'failed') return j
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('the action job did not finish')
}

describe('ActionResult.replace', () => {
  it('commits each entry as a content replacement by the action\'s actor: version record, event, GUID kept', async () => {
    const t = await rig(ids => ({ message: '改了 2 个', replace: [{ id: ids[0]!, data: 'A2', note: '升级' }, { id: ids[1]!, data: bytes('B2') }] }))
    const a = await up(t, 'a.txt', 'A1')
    const b = await up(t, 'b.txt', 'B1')
    const seen: Array<{ type: string; data: unknown }> = []
    const off = t.hub.events.on(t.id, (type, data) => { seen.push({ type, data }) })
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a, b] }, agent))
    off()
    expect(job.status).toBe('done')
    expect(job.message).toBe('改了 2 个\n已写回 a.txt\n已写回 b.txt')
    expect(job.outputs).toEqual([a, b])
    expect(t.read('a.txt')).toBe('A2')
    expect(t.read('b.txt')).toBe('B2')
    // same GUID, a version record by the action's actor, the note given (else the action's title)
    expect(t.sidecar('a.txt').id).toBe(a)
    const va = t.sidecar('a.txt').versions!
    expect(va.at(-1)).toMatchObject({ by: 'agent:bot', note: '升级' })
    expect(t.sidecar('b.txt').versions!.at(-1)).toMatchObject({ by: 'agent:bot', note: '改写' })
    expect(t.sidecar('a.txt').modified).toMatchObject({ by: 'agent:bot' })
    // the write went through the library's write path (logged as asset.content by that actor)
    expect(t.logs.filter(l => l.msg === 'write' && l.data?.op === 'asset.content').map(l => l.data?.actor)).toEqual(['agent:bot', 'agent:bot'])
    expect(seen.filter(e => e.type === 'asset.updated' && (e.data as { fields: string[] }).fields.includes('content')).map(e => (e.data as { id: string; by: string }))).toEqual([
      expect.objectContaining({ id: a, by: 'agent:bot' }), expect.objectContaining({ id: b, by: 'agent:bot' })
    ])
  })

  it('refuses an id outside the selection for that entry; the others still commit, the job says which', async () => {
    let other = ''
    const t = await rig(ids => ({ replace: [{ id: other, data: 'X' }, { id: ids[0]!, data: 'A2' }] }))
    const a = await up(t, 'a.txt', 'A1')
    other = await up(t, 'other.txt', 'O1')
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a] }, ctx))
    expect(job.status).toBe('failed')
    expect(job.error).toBe(`没有写回 ${other}：不是这次选中的资产，也不是这次的目标资产`)
    expect(job.message).toBe(`没有写回 ${other}：不是这次选中的资产，也不是这次的目标资产\n已写回 a.txt`)
    expect(t.read('other.txt')).toBe('O1')
    expect(t.read('a.txt')).toBe('A2')
    expect(t.sidecar('a.txt').versions!.at(-1)).toMatchObject({ by: 'user:tester' })
  })

  it('the same content again is no new version', async () => {
    const t = await rig(ids => ({ replace: [{ id: ids[0]!, data: 'A1' }] }))
    const a = await up(t, 'a.txt', 'A1')
    const before = t.sidecar('a.txt').versions?.length ?? 0
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a] }, ctx))
    expect(job.status).toBe('done')
    expect(t.sidecar('a.txt').versions?.length ?? 0).toBe(before)
  })

  it('ifHash: an entry whose file changed after the action read it is refused and the file is left as it is; the others commit', async () => {
    let t!: TestLib
    t = await rig(async ids => {
      // the action read both files (their hashes), then someone saved a.txt before the kernel committed
      const read = { a: sha(t.read('a.txt')), b: sha(t.read('b.txt')) }
      t.write('a.txt', 'A-saved-meanwhile')
      return { replace: [{ id: ids[0]!, data: 'A2', ifHash: read.a }, { id: ids[1]!, data: 'B2', ifHash: read.b }] }
    })
    const a = await up(t, 'a.txt', 'A1')
    const b = await up(t, 'b.txt', 'B1')
    const before = t.sidecar('a.txt').versions?.length ?? 0
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a, b] }, ctx))
    expect(job.status).toBe('failed')
    expect(job.retryable).toBe(true)
    expect(job.error).toBe('a.txt 在动作读取以后改过了，没有写；重新运行这个动作')
    expect(job.message).toBe('a.txt 在动作读取以后改过了，没有写；重新运行这个动作\n已写回 b.txt')
    // untouched: what was saved meanwhile stays, no version record of the action
    expect(t.read('a.txt')).toBe('A-saved-meanwhile')
    expect((t.sidecar('a.txt').versions ?? []).filter(v => v.by === 'user:tester' && v.note === '改写')).toEqual([])
    expect(t.sidecar('a.txt').versions?.length ?? 0).toBe(before)
    expect(t.read('b.txt')).toBe('B2')
    expect(job.outputs).toEqual([b])
  })

  it('ifHash: any other refusal of such an entry — its sidecar unreadable, or now another asset\'s — says it was not written, with its own reason', async () => {
    let t!: TestLib
    let other = ''
    t = await rig(async ids => {
      const read = { a: sha(t.read('a.txt')), b: sha(t.read('b.txt')) }
      t.write('a.txt.bmeta', '{ not json')
      t.write('b.txt.bmeta', t.read('c.txt.bmeta'))
      return { replace: [{ id: ids[0]!, data: 'A2', ifHash: read.a }, { id: ids[1]!, data: 'B2', ifHash: read.b }] }
    })
    const a = await up(t, 'a.txt', 'A1')
    const b = await up(t, 'b.txt', 'B1')
    other = await up(t, 'c.txt', 'C1')
    expect(other).not.toBe(b)
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a, b] }, ctx))
    expect(job.status).toBe('failed')
    expect(job.message).toBe('没有写回 a.txt：a.txt 的记录文件读不出来，先在完整性里选择保留哪一份\n没有写回 b.txt：b.txt 的记录文件换成了另一个资产的')
    expect(t.read('a.txt')).toBe('A1')
    expect(t.read('b.txt')).toBe('B1')
  })

  it('ifHash: a matching hash commits; a malformed one is refused for that entry', async () => {
    let t!: TestLib
    t = await rig(ids => ({ replace: [{ id: ids[0]!, data: 'A2', ifHash: sha(t.read('a.txt')) }, { id: ids[1]!, data: 'B2', ifHash: 'md5:nope' }] }))
    const a = await up(t, 'a.txt', 'A1')
    const b = await up(t, 'b.txt', 'B1')
    const job = await finished(t, await t.svc.runAction!('test.tools:rewrite', { ids: [a, b] }, ctx))
    expect(t.read('a.txt')).toBe('A2')
    expect(t.sidecar('a.txt').versions!.at(-1)).toMatchObject({ by: 'user:tester', note: '改写' })
    expect(job.message).toBe('已写回 a.txt\n没有写回 b.txt：ifHash 要写成 sha256:<64 位小写十六进制>（动作读到的文件内容的哈希）')
    expect(t.read('b.txt')).toBe('B1')
  })
})

describe('action target', () => {
  const key = 'test.tools:rewrite'
  it.each([{}, { formats: 'document' }, { formats: [] }, { formats: [''] }, { formats: [42] }, { formats: ['doc'], title: 1 }])('rejects malformed target %j', async target => {
    const t = await rig(() => ({}), target as never)
    const req = { ids: [await up(t, 'source.txt', 'S')], target: await up(t, 'target.txt', 'A') }
    await t.svc.applyIdentify(req.target, { format: 'doc', pluginId: 'test.doc', pluginVersion: '1.0.0', thumbnail: 'server' })
    expect(await t.svc.actions!(req.ids)).toEqual([])
    expect(await t.svc.actions!(req.ids)).toEqual([])
    expect(t.logs.filter(l => l.msg === 'invalid action target')).toEqual([
      expect.objectContaining({ level: 'warn', data: { plugin: 'test.tools', action: 'rewrite' } })
    ])
    await expect(t.svc.runAction!(key, req, ctx)).rejects.toThrow('插件 test.tools 的动作 rewrite 声明的目标不合要求')
  })

  async function changeFormat(t: TestLib, id: string) {
    await t.svc.move(id, { name: 'changed.png' }, ctx)
    await t.svc.applyIdentify(id, { format: 'image', pluginId: 'test.image', pluginVersion: '1.0.0', thumbnail: 'server' })
  }

  it.each(['changed.png', 'moved.txt', 'trash'])('checks the current target under the write lock: %s', async name => {
    let trashId = ''
    const t = await rig(async (_, id): Promise<ActionResult> => {
      if (name === 'trash') trashId = (await t.svc.trash(id!, { force: true }, ctx)).trashId
      else if (name === 'changed.png') await changeFormat(t, id!)
      else await t.svc.move(id!, { name }, ctx)
      return { replace: [{ id: id!, data: 'B' }] }
    }, { formats: ['unknown'] })
    const req = { ids: [await up(t, 'source.txt', 'S')], target: await up(t, 'target.txt', 'A') }
    const j = await finished(t, await t.svc.runAction!(key, req, ctx))
    if (name === 'moved.txt') {
      expect(j.message).toBe('已写回 moved.txt')
      expect(t.read(name)).toBe('B')
    } else {
      expect(j.status).toBe('failed')
      if (trashId) await t.svc.restore(trashId, false, ctx)
      else expect(j.error).toContain('目标的格式变了，没有写')
      expect(t.read(trashId ? 'target.txt' : name)).toBe('A')
    }
  })

  it.each(['不存在', '回收站', '格式'])('revalidates the target on retry: %s', async reason => {
    let runs = 0
    const t = await rig(() => { runs++; throw new Error('retry') }, { formats: ['unknown'] })
    const req = { ids: [await up(t, 'source.txt', 'S')], target: await up(t, 'target.txt', 'A') }
    const j = await finished(t, await t.svc.runAction!(key, req, ctx))
    if (reason === '格式') await changeFormat(t, req.target)
    else {
      const { trashId } = await t.svc.trash(req.target, { force: true }, ctx)
      if (reason === '不存在') await t.svc.purge(trashId, ctx)
    }
    await t.svc.retryJobs({ jobIds: [j.id] }, ctx)
    expect((await finished(t, j)).error).toContain(reason)
    expect(runs).toBe(1)
  })

  it('validates a required target before starting and exposes the declaration', async () => {
    const target = { formats: ['scene'], title: 'Pick' }
    const t = await rig(() => ({}), target)
    const ids = [await up(t, 'a.txt', 'A')]
    const other = await up(t, 'b.txt', 'B')
    expect(await t.svc.actions!(ids)).toMatchObject([{ target }])
    const run = (target?: string) => t.svc.runAction!(key, { ids, ...(target ? { target } : {}) }, ctx)
    await expect(run()).rejects.toThrow('需要一个目标资产')
    await expect(run(other)).rejects.toThrow('格式')
    await expect(run('00000000-0000-7000-8000-000000000001')).rejects.toThrow('不存在')
    await t.svc.trash(other, { force: true }, ctx)
    await expect(run(other)).rejects.toThrow('回收站')
  })

  it('writes only the selected assets and declared target, with actor, event and hash guard', async () => {
    let third = ''
    let stale = false
    const t = await rig((ids, target) => {
      expect(ids).toHaveLength(1)
      return { replace: [{ id: target!, data: stale ? 'C' : 'B', ifHash: sha('A') }, ...(third ? [{ id: third, data: 'X' }] : [])] }
    }, { formats: ['unknown'] })
    const req = { ids: [await up(t, 'source.txt', 'S')], target: await up(t, 'target.txt', 'A') }
    const events: unknown[] = []
    const off = t.hub.events.on(t.id, (type, data) => { if (type === 'asset.updated') events.push(data) })
    const run = async () => finished(t, await t.svc.runAction!(key, req, agent))
    expect((await run()).status).toBe('done')
    off()
    expect(t.sidecar('target.txt').versions!.at(-1)).toMatchObject({ by: 'agent:bot', note: '改写' })
    expect(events).toContainEqual(expect.objectContaining({ id: req.target, by: 'agent:bot', fields: ['content'] }))
    stale = true
    third = await up(t, 'third.txt', 'T')
    const job = await run()
    expect(job.status).toBe('failed')
    expect(job.message).toContain('在动作读取以后改过了')
    expect(job.message).toContain('也不是这次的目标资产')
    expect(t.read('third.txt')).toBe('T')
    expect(t.read('target.txt')).toBe('B')
  })

  it('ignores an unsolicited target and grants no write access', async () => {
    let other = ''
    const t = await rig((_, target) => {
      expect(target).toBeUndefined()
      return { replace: [{ id: other, data: 'X' }] }
    })
    other = await up(t, 'other.txt', 'O')
    const req = { ids: [await up(t, 'a.txt', 'A')], target: other }
    expect((await finished(t, await t.svc.runAction!(key, req, ctx))).error).toContain('也不是这次的目标资产')
    expect(t.read('other.txt')).toBe('O')
  })
})
