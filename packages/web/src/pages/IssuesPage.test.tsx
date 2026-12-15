import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ConfirmOptions } from '@bowerbird/plugin-sdk/web'

vi.mock('../lib/api', async original => ({ ...await original<typeof import('../lib/api')>(), api: (await import('./shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))
vi.mock('../components/PageFrame', async () => await import('./shared/test/components'))
vi.mock('../components/AssetThumb', async () => await import('./shared/test/components'))

import { IssuesPage, relinkPath } from './IssuesPage'
import { setLocale } from '../lib/i18n'
import { setConfirmImpl } from '../overlays/dialogs'
import { toast } from '../overlays/toast'
import { renderRoutes } from './shared/test/harness'
import { fakeApi, gid, issue, libraryInfo, resetFakeApi, summary } from './shared/test/fake'
import { assetCount, groupIssues, issueText, levelCounts } from './issues/model'

const potion = summary({ id: gid(1), name: 'potion.glb', path: 'props/potion/potion.glb', issueLevel: 'error' })
const icon = summary({ id: gid(2), name: 'chest_icon.png', issueLevel: 'warning' })
const iconB = summary({ id: gid(3), name: 'chest_icon_small.png', issueLevel: 'warning' })
const issues = [
  issue({ id: 'i1', type: 'broken-reference', level: 'error', assetId: potion.id, relation: { type: 'uses', to: gid(9), slot: 'potion_basecolor.png' }, details: { toName: 'potion_basecolor.png', inTrash: true } }),
  issue({ id: 'i2', type: 'stale-upstream', level: 'warning', assetId: icon.id, relation: { type: 'source', to: gid(4) }, details: { toName: 'chest.glb', fromVersion: 1, toVersion: 2 } }),
  issue({ id: 'i3', type: 'stale-upstream', level: 'warning', assetId: iconB.id, relation: { type: 'source', to: gid(4) }, details: { toName: 'chest.glb', fromVersion: 1, toVersion: 2 } }),
  issue({ id: 'i4', type: 'orphan-sidecar', level: 'warning', path: 'props/weapon/axe_old.png.bmeta' }),
  issue({ id: 'i5', type: 'thumbnail-stale', level: 'info', assetId: icon.id, details: { thumbAt: '2026-11-21T08:00:00Z', contentAt: '2026-11-22T08:00:00Z' } })
]
const assets = { [potion.id]: potion, [icon.id]: icon, [iconB.id]: iconB }
const page = [{ path: '/libraries/:lib/issues', element: <IssuesPage /> }]

beforeEach(() => {
  fakeApi.issues.list.mockResolvedValue({ issues, assets, assetCount: 4, total: issues.length })
  fakeApi.trash.list.mockResolvedValue({ items: [], trashDays: 7 })
  fakeApi.libraries.get.mockResolvedValue(libraryInfo())
})
afterEach(() => { cleanup(); resetFakeApi(); vi.mocked(toast).mockReset(); setLocale('zh-CN') })

describe('integrity model', () => {
  it('groups by 错误 → 警告 → 提示, then by type; counts levels and assets the same way as the side bar', () => {
    const g = groupIssues(issues)
    expect(g.map(x => x.level)).toEqual(['error', 'warning', 'info'])
    expect(g[1]!.types.map(x => [x.type, x.issues.length])).toEqual([['stale-upstream', 2], ['orphan-sidecar', 1]])
    expect(groupIssues(issues, 'warning').map(x => x.level)).toEqual(['warning'])
    expect(levelCounts(issues)).toEqual({ error: 1, warning: 3, info: 1 })
    expect(assetCount(issues)).toBe(4)
  })
  it('writes each row in plain words', () => {
    expect(issueText(issues[0]!, assets, true)).toBe('引用 potion_basecolor.png，但它已不在资产库（在回收站里）')
    expect(issueText(issues[1]!, assets, false)).toBe('上游 chest.glb 从 v1 更新到了 v2，这张图还是按 v1 做的')
    expect(issueText(issues[3]!, assets, false)).toBe('只有元数据文件，找不到 axe_old.png 本身')
    // the conflicting copy by file name (copy.md「冲突副本：{文件}」); the server reports its library path
    const conflict = issue({ id: 'i6', type: 'metadata-conflict', level: 'error', path: 'ui/shop/shop_prototype.html', details: { conflictPath: "ui/shop/shop_prototype.html (lin's conflicted copy 2026-11-24).bmeta" } })
    // same-named duplicates name the other by its path
    const bg = summary({ id: gid(7), name: 'panel_bg.png', path: 'ui/hud/panel_bg.png' })
    const dup = issue({ id: 'i7', type: 'duplicate-content', level: 'info', assetId: bg.id, details: { otherId: gid(8), otherName: 'panel_bg.png', otherPath: 'ui/shop/panel_bg.png' } })
    expect(issueText(dup, { ...assets, [bg.id]: bg }, false)).toBe('和 ui/shop/panel_bg.png 的内容完全相同')
    expect(issueText(issue({ id: 'i8', type: 'duplicate-content', level: 'info', assetId: bg.id, details: { otherName: 'btn_buy.png', otherPath: 'ui/shop/btn_buy.png' } }), { [bg.id]: bg }, false)).toBe('和 btn_buy.png 的内容完全相同')
    expect(issueText(conflict, assets, false)).toBe("云盘同步留下了冲突副本：shop_prototype.html (lin's conflicted copy 2026-11-24).bmeta，两份的标签不一样")
    // ADR-099: Git LFS pointer and missing-file cause details
    const lfs = issue({ id: 'i9', type: 'lfs-pointer', level: 'error', assetId: bg.id, path: 'ui/hud/panel_bg.png', details: { name: 'panel_bg.png', oid: 'sha256:' + 'a'.repeat(64), expectedSize: 2048 } })
    expect(issueText(lfs, { [bg.id]: bg }, false)).toContain('git-lfs')
    expect(issueText(lfs, { [bg.id]: bg }, false)).toContain('git lfs pull')
    expect(groupIssues([lfs])[0]!.types.map(x => x.type)).toEqual(['lfs-pointer'])
    const mfSidecar = issue({ id: 'i10', type: 'missing-file', level: 'error', assetId: bg.id, path: 'ui/hud/panel_bg.png', details: { name: 'panel_bg.png', reason: 'sidecar-only' } })
    const mfBoth = issue({ id: 'i11', type: 'missing-file', level: 'error', assetId: bg.id, path: 'ui/hud/panel_bg.png', details: { name: 'panel_bg.png', reason: 'both-gone' } })
    expect(issueText(mfSidecar, { [bg.id]: bg }, false)).toContain('.bmeta')
    expect(issueText(mfBoth, { [bg.id]: bg }, false)).toContain('都已不在磁盘')
  })
})

describe('integrity page', () => {
  it('localizes the pipeline log, version failure and version plugin conflict from cached details', async () => {
    const errorI18n = { source: '预览失败', translations: { en: 'Preview failed' } }
    const list = [
      issue({ id: 'pipeline', type: 'pipeline-failed', level: 'warning', assetId: potion.id, details: { stage: 'thumbnail', error: errorI18n.source, errorI18n } }),
      issue({ id: 'commit', type: 'version-commit-failed', level: 'warning', details: { store: '快照', storeI18n: { source: '快照', translations: { en: 'Snapshots' } },
        error: '提交失败', errorI18n: { source: '提交失败', translations: { en: 'Commit failed' } } } }),
      issue({ id: 'conflict', type: 'plugin-missing', level: 'warning', details: { kind: 'version-store-conflict', plugin: 'test.store', message: '插件冲突',
        messageI18n: { source: '插件冲突', translations: { en: 'Multiple stores enabled' } } } })
    ]
    fakeApi.issues.list.mockResolvedValue({ issues: list, assets, total: list.length })
    renderRoutes(page, ['/libraries/lib1/issues?issue=pipeline'])
    await screen.findByText(/预览失败/, { selector: 'pre' })
    act(() => setLocale('ja'))
    expect(screen.getByText(/Preview failed/, { selector: 'pre' })).toBeTruthy()
    expect(screen.getByText(/Preview failed/, { selector: 'span' })).toBeTruthy()
    expect(screen.getByText('Snapshots', { selector: 'b' })).toBeTruthy()
    expect(screen.getByText(/Commit failed/)).toBeTruthy()
    expect(screen.getByText('Multiple stores enabled')).toBeTruthy()
    expect(fakeApi.issues.list).toHaveBeenCalledOnce()
  })
  it('shows「N 个资产 · M 条问题」, the levels, and filters by level', async () => {
    renderRoutes(page, ['/libraries/lib1/issues'])
    await screen.findByText('4 个资产 · 5 条问题')
    expect(document.querySelectorAll('[data-level]')).toHaveLength(3)
    fireEvent.click(screen.getByRole('radio', { name: '提示 1' }))
    await waitFor(() => expect(document.querySelectorAll('[data-level]')).toHaveLength(1))
    expect(screen.getByText('手动缩略图过时')).toBeTruthy()
  })

  it('handles all problems of one type at once after a confirm', async () => {
    let asked: ConfirmOptions | null = null
    setConfirmImpl(async o => { asked = o; return true })
    fakeApi.issues.resolveMany.mockResolvedValue({ resolved: ['i2', 'i3'], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    const group = (await screen.findByText('上游已更新', { selector: 'b' })).closest('[data-type]') as HTMLElement
    fireEvent.click(within(group).getByRole('button', { name: '全部确认已复核' }))
    await waitFor(() => expect(fakeApi.issues.resolveMany).toHaveBeenCalledWith('lib1', { action: 'acknowledge', type: 'stale-upstream', ids: ['i2', 'i3'] }))
    expect(asked!.title).toBe('对 2 条「上游已更新」执行“全部确认已复核”？')
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已处理 2 条' }))
  })

  it('row buttons resolve one problem; 重新指定… opens that relation in the graph', async () => {
    fakeApi.issues.resolve.mockResolvedValue({ resolved: ['i1'], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    const row = (await screen.findByText('potion.glb')).closest('[data-issue]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '从回收站恢复 potion_basecolor.png' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', 'i1', { action: 'restore-target', params: undefined }))
    fireEvent.click(within(row).getByRole('button', { name: '重新指定…' }))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(relinkPath('lib1', potion.id, { type: 'uses', to: gid(9), slot: 'potion_basecolor.png' })))
    expect(screen.getByTestId('loc').textContent).toContain('?tab=rel&relType=uses&relTo=')
  })

  it('?issue=<id> (from the inspector) marks that row and opens its dialog', async () => {
    fakeApi.issues.candidates.mockResolvedValue({ candidates: [{ path: 'props/weapon/axe.png', size: 1, sameContent: false, similarity: 0.6, reason: '名字相近' }] })
    renderRoutes(page, ['/libraries/lib1/issues?issue=i4'])
    const dlg = await screen.findByRole('dialog')
    expect(dlg.textContent).toContain('重新定位 axe_old.png')
    const row = document.querySelector('[data-issue="i4"]') as HTMLElement
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(row.className).toContain('w2-it__row--focus')
    expect(document.querySelector('[data-issue="i2"]')!.getAttribute('aria-current')).toBeNull()
  })

  it('a version commit that failed: one library-wide row named by the store; 重试 commits again and says so', async () => {
    const failed = issue({ id: 'version-commit-failed', type: 'version-commit-failed', level: 'warning', details: { plugin: 'bowerbird.version-lore', store: 'Lore', error: 'lore commit 失败（80）：Address not found', paths: 3, at: '2026-12-10T22:52:28.000Z' } })
    expect(issueText(failed, {}, false)).toBe('Lore 没能把改动存成版本：lore commit 失败（80）：Address not found（3 个文件等着）')
    fakeApi.issues.list.mockResolvedValue({ issues: [failed], assets: {}, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: ['version-commit-failed'], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    const row = (await screen.findByText('Lore', { selector: 'b' })).closest('[data-issue]') as HTMLElement
    expect(screen.getByText('改动没存成版本', { selector: 'b' })).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', 'version-commit-failed', { action: 'retry', params: undefined }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', title: '改动已存成版本' })))
  })

  it('a retry that fails again says why, and the problem stays', async () => {
    const failed = issue({ id: 'version-commit-failed', type: 'version-commit-failed', level: 'warning', details: { store: 'Lore', error: 'x', paths: 1 } })
    fakeApi.issues.list.mockResolvedValue({ issues: [failed], assets: {}, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [], failed: [{ id: 'version-commit-failed', message: '还是没能存成版本：assets/junk/boot.png.bmeta 在 Lore 里还有冲突' }] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    const row = (await screen.findByText('Lore', { selector: 'b' })).closest('[data-issue]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', title: '还是没能存成版本：assets/junk/boot.png.bmeta 在 Lore 里还有冲突' })))
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }))
  })

  it('a record both sides of a merge changed: its own sentence; keep either side or merge the two', async () => {
    const boot = summary({ id: gid(5), name: 'boot.png', path: 'assets/junk/boot.png', issueLevel: 'error' })
    const merge = issue({ id: 'metadata-conflict:assets/junk/boot.png.bmeta', type: 'metadata-conflict', level: 'error', assetId: boot.id, path: 'assets/junk/boot.png',
      details: { kind: 'merge', conflictPath: 'assets/junk/boot.png.bmeta', localTags: ['定稿', 'B又改'], conflictTags: ['定稿', '第二个人改过'], fields: ['tags', 'modified'], hasBase: true } })
    expect(issueText(merge, { [boot.id]: boot }, false)).toBe('合并时两边都改了 boot.png 的记录')
    fakeApi.issues.list.mockResolvedValue({ issues: [merge], assets: { [boot.id]: boot }, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [merge.id], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    fireEvent.click(await screen.findByRole('button', { name: '选择保留哪一份…' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg.textContent).toContain('合并时两边都改了 boot.png 的记录')
    expect(dlg.textContent).toContain('两边不一样的地方：tags, modified。')
    expect(within(dlg).getByText('B又改')).toBeTruthy()
    expect(within(dlg).getByText('第二个人改过')).toBeTruthy()
    expect(within(dlg).getByRole('button', { name: '留本机这份' })).toBeTruthy()
    expect(within(dlg).getByRole('button', { name: '留另一边那份' })).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '合并两份' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', merge.id, { action: 'merge', params: undefined }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已合并两份记录' })))
  })

  it('a record that cannot be read: one choice, the library\'s own copy written back', async () => {
    const broken = issue({ id: 'metadata-conflict:a.png.bmeta', type: 'metadata-conflict', level: 'error', path: 'a.png', details: { kind: 'broken', conflictPath: 'a.png.bmeta', error: 'Unexpected token' } })
    expect(issueText(broken, {}, false)).toBe('a.png 的记录文件读不出来')
    fakeApi.issues.list.mockResolvedValue({ issues: [broken], assets: {}, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [broken.id], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    fireEvent.click(await screen.findByRole('button', { name: '选择保留哪一份…' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(within(dlg).queryByRole('button', { name: '合并两份' })).toBeNull()
    fireEvent.click(within(dlg).getByRole('button', { name: '用资产库记着的那份重写' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', broken.id, { action: 'keep-local', params: undefined }))
  })

  it('a cloud conflict copy: keep either record, or merge the two', async () => {
    const boot = summary({ id: gid(6), name: 'boot.png', path: 'assets/boot.png', issueLevel: 'error' })
    const copy = issue({ id: 'metadata-conflict:assets/boot (conflicted copy).png.bmeta', type: 'metadata-conflict', level: 'error', assetId: boot.id, path: 'assets/boot.png',
      details: { kind: 'copy', conflictPath: 'assets/boot (conflicted copy).png.bmeta', localTags: ['定稿'], conflictTags: ['草稿'] } })
    fakeApi.issues.list.mockResolvedValue({ issues: [copy], assets: { [boot.id]: boot }, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [copy.id], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    fireEvent.click(await screen.findByRole('button', { name: '选择保留哪一份…' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(within(dlg).getByRole('button', { name: '保留冲突副本' })).toBeTruthy()
    expect(within(dlg).getByRole('button', { name: '保留本机这份' })).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '合并两份' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', copy.id, { action: 'merge', params: undefined }))
  })

  it('slot names that are not relative paths: their own sentence, one choice, no merge', async () => {
    const m = summary({ id: gid(7), name: 'chest.gltf', path: 'models/chest.gltf', issueLevel: 'error' })
    const slot = issue({ id: `metadata-conflict:slot:${m.id}`, type: 'metadata-conflict', level: 'error', assetId: m.id, path: 'models/chest.gltf', details: { kind: 'slot', slots: ['../tex/a.png', '/abs.png'] } })
    expect(issueText(slot, { [m.id]: m }, false)).toBe('chest.gltf 的关系里有不合法的位置名：../tex/a.png, /abs.png')
    fakeApi.issues.list.mockResolvedValue({ issues: [slot], assets: { [m.id]: m }, assetCount: 1, total: 1 })
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [slot.id], failed: [] })
    renderRoutes(page, ['/libraries/lib1/issues'])
    fireEvent.click(await screen.findByRole('button', { name: '选择保留哪一份…' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(within(dlg).queryByRole('button', { name: '合并两份' })).toBeNull()
    fireEvent.click(within(dlg).getByRole('button', { name: '去掉这些位置名' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', slot.id, { action: 'keep-local', params: undefined }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已去掉不合法的位置名' })))
  })

  it('empty: 资产库没有问题', async () => {
    fakeApi.issues.list.mockResolvedValue({ issues: [], assets: {}, assetCount: 0, total: 0 })
    renderRoutes(page, ['/libraries/lib1/issues'])
    await screen.findByText('资产库没有问题')
  })
})

it('can reveal and hide discarded issues even when the default list is empty', async () => {
  fakeApi.issues.list.mockImplementation(async (_lib, query) => query?.includeDiscarded
    ? { issues, assets, hiddenDiscarded: 0 } : { issues: [], assets: {}, hiddenDiscarded: 5 })
  renderRoutes(page, ['/libraries/lib1/issues'])
  fireEvent.click(await screen.findByRole('button', { name: '隐藏了 5 条废弃资产的问题' }))
  await screen.findByText('手动缩略图过时')
  expect(fakeApi.issues.list).toHaveBeenLastCalledWith('lib1', { includeDiscarded: true })
  fireEvent.click(screen.getByRole('button', { name: '收起废弃资产的问题' }))
  await screen.findByText('隐藏了 5 条废弃资产的问题')
  expect(screen.queryByText('手动缩略图过时')).toBeNull()
})
