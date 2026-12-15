import { expect, it } from 'vitest'
import type { AssetDetail, JobInfo, StageNote } from '@bowerbird/schema'
import { CoreError } from '../../core/src/contracts.js'
import { applyText, detailText, issuesText, jobText, registerText, searchText, stageNotesText } from './format.js'
import { msg } from './messages.en.js'

const asset = {
  id: 'abc', name: '标签', path: '阶段/标签 {0}.png', format: 'image', stage: 'runtime', review: 'pending',
  tags: ['来源', 'Two Words'], flags: [], autoTags: [], badge: '生产物料', issues: [], checks: [], tech: {},
  unresolvedRefs: [], relations: { outgoing: [{ type: 'uses', to: 'xyz', targetName: '来源', targetInTrash: true }], incoming: [] }
} as unknown as AssetDetail

it('preserves paths, tags, plugin text and the original Chinese search output', () => {
  const results = { items: [asset], total: 3, cursor: 'abc' }
  expect(searchText(results)).toBe('1 个，共约 3 个\nabc "阶段/标签 {0}.png" image 阶段=runtime 校验=pending 标签=来源,"Two Words" 角标=生产物料\n下一页：--cursor abc')
  expect(searchText(results, 'en')).toBe('Showing 1 of about 3\nabc "阶段/标签 {0}.png" image Stage=runtime Review=pending Tags=来源,"Two Words" Badge=生产物料\nNext page: --cursor abc')
  expect(detailText(asset)).toContain('→ 引用 xyz 来源 [断链，在回收站]')
  expect(detailText(asset, null, 'en')).toContain('→ Uses xyz 来源 [Broken, in Trash]')
})

it('renders registration and similar tags in the caller’s language', () => {
  const response = { asset, skipped: false, newTags: [{ tag: '来源', similar: ['参考', '阶段'] }] }
  expect(registerText(response)).toContain('新标签 "来源"，已有相近的：参考、阶段')
  expect(registerText(response, undefined, 'en')).toMatch(/^Registered abc .*\nNew tag "来源". Similar existing tags: 参考, 阶段$/)
})

it('localizes grouped stage notes, dry runs and path separators', () => {
  const note: StageNote = { given: false, fresh: true, value: 'runtime', default: { from: 'folder', folder: '角色', stage: 'runtime' } }
  const entries = ['角色/a', '角色/b'].map(path => ({ path, note }))
  expect(stageNotesText(entries)).toEqual(['2 项没有指定阶段，按文件夹 角色/ 的默认值记为 runtime（运行时物料）：角色/a、角色/b'])
  expect(stageNotesText(entries, 2, true, 'en')).toEqual(['Items: 2. No stage specified. Would record runtime (Runtime) using the default for Folder 角色/: 角色/a, 角色/b'])
})

it('renders changes and nested kernel failures without changing the error source', () => {
  const inner = new CoreError('not_found', msg`找不到文件 ${'阶段.png'}`)
  const error = new CoreError('internal', msg`连不上 Bowerbird 服务：${inner}`)
  const result = { dryRun: true, newTags: [], results: [
    { index: 0, path: null, id: null, changed: true, changes: [{ field: 'description', before: null, after: '标签' }] },
    { index: 1, path: null, id: null, changed: false, changes: [], error }
  ] }
  expect(applyText(result, 'en')).toBe('Dry run, nothing written: Items: 2. Would change 1, unchanged: 0, failed: 1\nWould change Item 1\n  Description: (empty) → 标签\n× Item 2: Could not connect to the Bowerbird server: File not found: 阶段.png')
  expect(applyText(result)).toBe('试运行，没有写入：2 项，会改 1 项，0 项没有差别，1 项失败\n会改 第 1 项\n  描述：（空） → 标签\n× 第 2 项：连不上 Bowerbird 服务：找不到文件 阶段.png')
  expect(error.message).toBe('连不上 Bowerbird 服务：找不到文件 阶段.png')
})

it('uses job translations and leaves legacy plugin messages intact', () => {
  const job: JobInfo = {
    id: 'x', kind: 'create', status: 'failed', attempts: 1, outputs: [], createdAt: '', updatedAt: '',
    message: '读取', messageI18n: { source: '读取', translations: { en: 'Reading' } },
    error: '缺少文件', errorI18n: { source: '缺少文件', translations: { en: 'Missing file' } }, retryable: false
  }
  expect(jobText(job)).toBe('任务 x 类别=create 状态=failed 说明="读取" 错误="缺少文件"（重试也没用）')
  expect(jobText(job, 'en')).toBe('Job x Kind=create Status=failed Message="Reading" Error="Missing file" (retrying will not help)')
  expect(jobText({ ...job, errorI18n: undefined, error: '第三方 {0}' }, 'en')).toContain('Error="第三方 {0}"')
})

it('uses the selected language for issue relations and stored failures', () => {
  const response = {
    assetCount: 1, total: 1, assets: {}, issues: [{
      type: 'processing-failed', id: 'i', level: 'warning', relation: { type: 'source', to: 'a' },
      details: { error: '失败', errorI18n: { source: '失败', translations: { en: 'Failed' } } }
    }]
  } as unknown as Parameters<typeof issuesText>[0]
  expect(issuesText(response, 'en')).toContain('  Relation: Source → a\n  Details: {"error":"Failed"}')
  expect(issuesText(response)).toContain('  关系：来源 → a\n  详情：{"error":"失败"}')
})
