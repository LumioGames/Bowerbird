import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatMessage, messageOf } from '@bowerbird/schema'
import { CoreError } from '../../contracts.js'
import { cleanupTmp, ctx, makeLib, remote, type TestLib } from './harness.js'

let t: TestLib
beforeEach(async () => { t = await makeLib() })
afterEach(async () => { vi.restoreAllMocks(); await t.close(); cleanupTmp() })

async function upload(name: string) {
  const result = await t.svc.register({ fields: {}, file: { name, data: Buffer.from(name) } }, ctx)
  return result.asset!.id
}

async function checkError(request: Promise<unknown>, code: CoreError['code'], english: string) {
  const error = await request.catch((e: unknown) => e)
  expect(error).toBeInstanceOf(CoreError)
  expect(error).toMatchObject({ code })
  expect(formatMessage(messageOf(error), 'en')).toBe(english)
  return error as CoreError
}

it('reorders the file and folder, translating only the root fallback', async () => {
  const name = '原图{0}.png'
  await upload(name)
  const error = await checkError(upload(name), 'conflict', '原图{0}.png already exists in the root folder.')
  expect(error.message).toBe('根目录 里已经有 原图{0}.png')
  expect(error.details?.path).toBe(name)
})

it('renders service failures in English while keeping the original error codes', async () => {
  await checkError(t.svc.get('missing', ctx), 'not_found', 'Asset not found: missing.')
  await checkError(t.svc.open('missing', remote), 'not_local', 'Source files can only be opened on the computer running the server.')
  await checkError(t.svc.syncVersionStore(ctx), 'unsupported', 'Sync requires a version plugin.')
  await checkError(t.svc.createFolder('.bowerbird', ctx), 'validation_failed', 'Invalid folder path: .bowerbird.')
  vi.spyOn(t.svc.fs, 'contentStat').mockResolvedValueOnce(null)
  await checkError(upload('lost.png'), 'internal', 'Could not write to lost.png.')
})

it('reports a library from a newer version as read-only', async () => {
  const path = '.bowerbird/library.json'
  t.write(path, JSON.stringify({ ...JSON.parse(t.read(path)), bb: 999 }))
  await t.reopen()
  await checkError(t.svc.initialize(ctx), 'read_only', 'The library can only be opened in read-only mode.')
})

it('translates relation checks and both layers of a rolled-back retarget', async () => {
  const a = await upload('a.png')
  const b = await upload('b.png')
  const c = await upload('c.png')
  await t.svc.addRelation(b, { type: 'source', to: a }, ctx)
  await checkError(t.svc.addRelation(a, { type: 'source', to: b }, ctx), 'cycle', 'This source relation would create a loop.')
  await checkError(t.svc.trash(a, { force: false }, ctx), 'referenced', 'This asset is referenced by other assets (total: 1).')
  const inner = await checkError(t.svc.get('gone', ctx), 'not_found', 'Asset not found: gone.')
  vi.spyOn(t.svc.core, 'writeMeta').mockRejectedValueOnce(inner)
  const error = await checkError(t.svc.retarget({ from: a, to: c, dryRun: false }, ctx), 'not_found',
    'Asset not found: gone. The operation was rolled back. No relations were changed.')
  expect(error.message).toBe('资产不存在：gone（已撤回，没有改动任何关系）')
  expect(error.details).toEqual({ id: 'gone', applied: 0 })
  expect(t.sidecar('b.png').relations?.[0]?.to).toBe(a)
})

it.each([undefined, 'zh-CN', 'en'] as const)('returns per-item strings for locale %s', async locale => {
  const call = locale ? { ...ctx, locale } : ctx
  const id = 'missing'
  const message = locale === 'en' ? 'Asset not found: missing.' : '资产不存在：missing'
  const { failed } = await t.svc.batch({ ids: [id], patch: { trash: true } }, call)
  expect(failed).toEqual([{ id, code: 'not_found', message }])
  const real = await upload('a.png')
  const { results } = await t.svc.apply({ dryRun: true, items: [
    { id }, { id: real, fields: { bowerbird: {}, 'bowerbird.a': {} } }
  ] }, call)
  expect(results[0]?.error).toEqual({ code: 'not_found', message, details: { id } })
  expect(results[1]?.error?.message).toBe(locale === 'en'
    ? 'The kernel reserves the following field namespaces for its own use and does not allow direct edits: bowerbird, bowerbird.a.'
    : '字段命名空间 bowerbird、bowerbird.a 由内核使用，不能直接改')
  const issues = [{ id, message: locale === 'en' ? 'Issue not found: missing.' : '问题不存在：missing' }]
  expect((await t.svc.resolveIssues({ ids: [id], action: 'retry' }, call)).failed).toEqual(issues)
  await t.svc.deps.pipelineIssue(real, 'thumbnail', 'external error')
  const issue = t.issues('pipeline-failed')[0]!.id
  expect((await t.svc.resolveIssue(issue, { action: 'merge' }, call)).failed).toEqual([{
    id: issue, message: locale === 'en' ? 'Cannot use “merge” to resolve “pipeline-failed”.' : '「pipeline-failed」不能用「merge」处理'
  }])
  const inner = await t.svc.get(id, ctx).catch((e: unknown) => e)
  vi.spyOn(t.svc.core, 'writeMeta').mockRejectedValueOnce(inner)
  const defaults = await t.svc.folderDefaults({ path: '', set: { tags: ['test'] }, applyToExisting: true }, call)
  expect(defaults.existing?.results[0]?.error).toEqual({ code: 'not_found', message })
})

it('preserves render failure details through both pipeline boundaries', async () => {
  const id = await upload('a.png')
  const details = { errorI18n: { source: '失败', translations: { en: 'Failed.' } }, failureReason: 'codec' }
  const submit = vi.spyOn(t.pipeline, 'renderSubmit')
  const fields = { error: '失败', ...details }
  await t.svc.renderSubmit('job', {}, fields)
  expect(submit).toHaveBeenCalledWith('job', {}, fields)
  await t.svc.deps.pipelineIssue(id, 'thumbnail', fields.error, details)
  expect(JSON.parse(t.issues('pipeline-failed')[0]!.details_json)).toEqual({ stage: 'thumbnail', ...fields })
  await t.svc.deps.pipelineIssue(id, 'thumbnail', null)
  expect(t.issues('pipeline-failed')).toHaveLength(0)
})

it('localizes built-in vocabulary per call', async () => {
  const english = await t.svc.vocabulary({ locale: 'en' })
  expect(english.stages.map(s => s.name)).toEqual(['Reference', 'Production', 'Runtime'])
  expect(english.reviews.map(r => r.name)).toEqual(['To review', 'Approved', 'Sent back', 'No review'])
  expect(english.relationTypes[0]).toMatchObject({ name: 'Source', inverseName: 'Output' })
  expect((await t.svc.vocabulary()).stages[0]?.name).toBe('参考素材')
})
