/**
 * ActionResult.replace (closeout D2): an action hands the kernel new content for assets of its selection, and the
 * kernel commits each as「替换内容」— write lock, the action's actor, a version record, the `asset.content` event,
 * the pipeline again; GUID and .bmeta kept. An id outside the selection is refused for that entry only.
 */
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

/** A library on the real pipeline with one action whose result is `result(selection ids)`. */
async function rig(result: (ids: string[]) => ActionResult) {
  const action: Action = { id: 'rewrite', title: '改写', appliesTo: () => true, run: async sel => result(sel.map(a => a.id)) }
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
    expect(job.error).toBe(`没有写回 ${other}：不是这次选中的资产，动作只能替换所选资产的内容`)
    expect(job.message).toBe(`没有写回 ${other}：不是这次选中的资产，动作只能替换所选资产的内容\n已写回 a.txt`)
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
})
