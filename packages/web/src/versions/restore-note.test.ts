import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfirmOptions } from '@bowerbird/plugin-sdk/web'

vi.mock('../lib/api', async () => ({ api: (await import('../pages/shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))

import { confirm, confirmWithNote, setConfirmImpl } from '../overlays/dialogs'
import { detail, fakeApi, gid, resetFakeApi, version } from '../pages/shared/test/fake'
import { restoreAsking, unsavedCurrent } from './restore-note'

const glb = detail({ id: gid(4), name: 'chest.glb', review: 'exempt' })
const asked: ConfirmOptions[] = []
const answer = (ok: boolean) => setConfirmImpl(async o => { asked.push(o); return ok })

afterEach(() => { resetFakeApi(); asked.length = 0 })

describe('恢复为当前版本…: the content being replaced may be saved nowhere', () => {
  it('knows when the current version has no saved content', () => {
    expect(unsavedCurrent([version(1), version(2, { current: true })])).toBe(false)
    expect(unsavedCurrent([version(1), version(2, { current: true, hasContent: false })])).toBe(true)
    // an old record without content does not matter: it is not what restoring replaces
    expect(unsavedCurrent([version(1, { hasContent: false }), version(2, { current: true })])).toBe(false)
    // no record marked current: the last one is
    expect(unsavedCurrent([version(1), version(2, { hasContent: false })])).toBe(true)
    expect(unsavedCurrent([])).toBe(false)
  })

  it('the confirmation says one sentence more when the current content cannot be brought back', async () => {
    answer(false)
    const versions = [version(1), version(2), version(3, { current: true, hasContent: false })]
    await expect(restoreAsking('lib1', glb, versions, 1)).resolves.toBeNull()
    expect(asked).toHaveLength(1)
    expect(asked[0]!.title).toBe('把 v1 恢复为当前版本？')
    expect(asked[0]!.body).toBe('会新增一条记录 v4，内容与 v1 相同；v3 仍保留在历史里。当前内容没有保存在版本历史里，恢复后找不回来。')
    expect(fakeApi.assets.restoreVersion).not.toHaveBeenCalled()
  })

  it('says nothing more when the current content is saved, and still restores', async () => {
    answer(true)
    fakeApi.assets.restoreVersion.mockResolvedValue({ version: 4 })
    const versions = [version(1), version(2), version(3, { current: true })]
    await expect(restoreAsking('lib1', glb, versions, 1)).resolves.toBe(4)
    expect(asked[0]!.body).toBe('会新增一条记录 v4，内容与 v1 相同；v3 仍保留在历史里。')
    expect(fakeApi.assets.restoreVersion).toHaveBeenCalledWith('lib1', glb.id, versions[0]!.hash)
  })

  it('the sentence goes to that confirmation only: not to the next one, not when none was opened', async () => {
    answer(true)
    await confirmWithNote('多说一句。', () => confirm({ title: 'a', body: '第一句。', confirmLabel: 'ok' }))
    await confirm({ title: 'b', body: '另一件事。', confirmLabel: 'ok' })
    await confirmWithNote('没人问。', async () => 1)
    await confirm({ title: 'c', body: '再一件事。', confirmLabel: 'ok' })
    // a confirmation opened after the asking function has waited for something still gets it
    await confirmWithNote('等过之后。', async () => { await Promise.resolve(); return confirm({ title: 'd', body: '等了一下。', confirmLabel: 'ok' }) })
    // a body that ends in a space (the English sentences do) and a note that starts with one: one space
    await confirmWithNote(' Then this.', () => confirm({ title: 'e', body: 'First. ', confirmLabel: 'ok' }))
    expect(asked.map(o => o.body)).toEqual(['第一句。多说一句。', '另一件事。', '再一件事。', '等了一下。等过之后。', 'First. Then this.'])
  })
})
