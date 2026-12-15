import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ConfirmOptions } from '@bowerbird/plugin-sdk/web'
import type { PluginInfo } from '@bowerbird/schema'

vi.mock('../lib/api', async () => ({ api: (await import('./shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))
vi.mock('../components/PageFrame', async () => await import('./shared/test/components'))
vi.mock('../components/Banner', async () => await import('./shared/test/components'))

import * as React from 'react'
import { SettingsPage } from './SettingsPage'
import { PluginRegistryContext, type PluginRegistry } from '../plugins/registry'
import { setConfirmImpl } from '../overlays/dialogs'
import { renderRoutes } from './shared/test/harness'
import { fakeApi, libraryInfo, resetFakeApi } from './shared/test/fake'
import { toast } from '../overlays/toast'
import { schemaProps, validateProp } from './settings/plugins'

const config = { host: '127.0.0.1', port: 7420, libraries: [], cacheDirs: {}, scanIntervalMinutes: 10, allowedOrigins: [], plugins: {}, installed: [] }
const plugin = (o: Partial<PluginInfo>): PluginInfo => ({
  id: 'bowerbird.image', packageName: '@bowerbird/plugin-image', version: '1.0.0', displayName: '图片', builtin: true, status: 'enabled', contributes: ['formats'],
  formats: [{ id: 'image', displayName: '图片', extensions: ['.png'] }], hasWeb: true, settings: null, missingTools: [], consecutiveFailures: null, update: null, source: 'builtin', ...o
})
const page = [{ path: '/libraries/:lib/settings/:section', element: <SettingsPage /> }]

beforeEach(() => {
  fakeApi.libraries.get.mockResolvedValue(libraryInfo({ requiredPlugins: [{ id: 'community.spine', range: '^1.4', installed: false, enabled: false }] }))
  fakeApi.config.get.mockResolvedValue({ config, dataDir: '/data', restartRequired: false })
  fakeApi.config.patch.mockResolvedValue({ config: { ...config, host: '0.0.0.0' }, dataDir: '/data', restartRequired: true })
  fakeApi.plugins.machineSettings.mockResolvedValue({ values: {}, schema: null })
  fakeApi.plugins.librarySettings.mockResolvedValue({ values: {}, schema: null })
  fakeApi.libraries.cache.mockResolvedValue({ bytes: 1.8e9, files: 10, dir: '/lib/.bowerbird/cache', inLibrary: true })
  fakeApi.plugins.list.mockResolvedValue({ plugins: [
    plugin({}),
    plugin({ id: 'community.forge', packageName: '@community/forge', displayName: 'Forge', builtin: false, source: 'npm', contributes: ['creators'], formats: [], missingTools: ['forge-cli'],
      consecutiveFailures: { count: 3, reason: '服务没有响应（503）' }, settings: { type: 'object', required: ['quota'], properties: { quota: { type: 'integer', title: '本月额度', minimum: 1, scope: 'library' }, apiKey: { type: 'string', title: 'API Key', format: 'password', scope: 'library' } } } }),
    plugin({ id: 'community.psd', packageName: '@community/psd', displayName: 'PSD 分层', builtin: false, status: 'failed', reason: '这个插件需要更新版本的 Bowerbird（2.x），现在是 1.4', source: 'npm' })
  ] })
})
afterEach(() => { cleanup(); resetFakeApi(); vi.mocked(toast).mockReset() })

describe('settings · this machine', () => {
  it('opening to the local network asks first and is a danger action; cancelling changes nothing', async () => {
    let asked: ConfirmOptions | null = null
    setConfirmImpl(async o => { asked = o; return false })
    renderRoutes(page, ['/libraries/lib1/settings/machine'])
    fireEvent.click(await screen.findByRole('radio', { name: '允许局域网' }))
    await waitFor(() => expect(asked).not.toBeNull())
    expect(asked).toMatchObject({ title: '允许局域网里的其他电脑访问？', confirmLabel: '允许局域网访问', danger: true })
    expect(fakeApi.config.patch).not.toHaveBeenCalled()
  })

  it('confirmed: only the host is sent, then the standing warning shows the address', async () => {
    setConfirmImpl(async () => true)
    renderRoutes(page, ['/libraries/lib1/settings/machine'])
    fireEvent.click(await screen.findByRole('radio', { name: '允许局域网' }))
    await waitFor(() => expect(fakeApi.config.patch).toHaveBeenCalledWith({ host: '0.0.0.0' }))
    fakeApi.config.get.mockResolvedValue({ config: { ...config, host: '0.0.0.0' }, dataDir: '/data', restartRequired: false })
    await screen.findByText('任何能访问这个地址的人，都能读写整个资产库')
  })

  it('the port is validated before saving', async () => {
    renderRoutes(page, ['/libraries/lib1/settings/machine'])
    const port = await screen.findByRole('textbox', { name: '端口' })
    fireEvent.change(port, { target: { value: '99999' } })
    fireEvent.blur(port)
    await screen.findByText('填 1 到 65535 之间的整数')
    expect(fakeApi.config.patch).not.toHaveBeenCalled()
  })
})

describe('settings · library', () => {
  it('saves only the changed field and shows a save failure under the row', async () => {
    fakeApi.libraries.patch.mockRejectedValueOnce(new Error('磁盘只读'))
    renderRoutes(page, ['/libraries/lib1/settings/library'])
    const days = await screen.findByRole('textbox', { name: '回收站保留天数' })
    fireEvent.change(days, { target: { value: '0' } })
    fireEvent.blur(days)
    await screen.findByText('填 1 到 3650 之间的整数')
    fireEvent.change(days, { target: { value: '14' } })
    fireEvent.blur(days)
    await waitFor(() => expect(fakeApi.libraries.patch).toHaveBeenCalledWith('lib1', { settings: { trashDays: 14 } }))
    await screen.findByText('没有保存：磁盘只读')
    expect(screen.getByRole('button', { name: /Spine|community\.spine/ }).className).toContain('warn')
  })
})

describe('settings · plugins', () => {
  it('shows the extension points a plugin defines, what it adds to others, and whose settings it reads', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [
      plugin({ id: 'bowerbird.scene', displayName: '场景', extensionPoints: [{ id: 'components' }], readsSettings: ['bowerbird.model'] }),
      plugin({ id: 'bowerbird.model', displayName: '模型' }),
      plugin({ id: 'studio.rig', displayName: 'Rig', builtin: false, source: 'npm', pluginContributions: [{ key: 'bowerbird.scene:components', items: [{ id: 'a' }, { id: 'b' }] }] })
    ] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    await screen.findByText('定义的扩展点：bowerbird.scene:components')
    expect(screen.getByText('读取：模型 的设置')).toBeTruthy()
    expect(screen.getByText('→ bowerbird.scene:components · 2 项')).toBeTruthy()
  })

  it('lists states, reasons and warnings; built-ins have no switch; the plugin id opens its settings', async () => {
    renderRoutes(page, ['/libraries/lib1/settings/plugins?focus=community.spine'])
    await screen.findByText('插件在本机以完全信任的方式运行，能读写资产库里的所有文件。只安装来源可信的插件。')
    expect(screen.getByText('这个插件需要更新版本的 Bowerbird（2.x），现在是 1.4')).toBeTruthy()
    expect(screen.getByText('需要外部工具 forge-cli，这台电脑上没找到')).toBeTruthy()
    expect(screen.getByText('最近 3 次创建都失败了：服务没有响应（503）')).toBeTruthy()
    expect(screen.getByText('资产库需要，本机未安装')).toBeTruthy()
    expect(document.querySelector('[data-plugin="community.spine"]')!.className).toContain('w2-pl--focus')
    expect(screen.queryByRole('switch', { name: '启用 图片' })).toBeNull()
    expect(screen.getByRole('switch', { name: '启用 Forge' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Forge' }))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/libraries/lib1/settings/community.forge'))
  })

  it('a plugin section is the plugin id; items say where they are kept, credentials only on this machine', async () => {
    fakeApi.plugins.machineSettings.mockResolvedValue({ values: {}, schema: null })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: { quota: 200 }, schema: null })
    renderRoutes(page, ['/libraries/lib1/settings/community.forge'])
    await screen.findByText('本月额度')
    const props = schemaProps(plugin({}).settings ?? { properties: { apiKey: { type: 'string', format: 'password', scope: 'library' } } })
    expect(props[0]).toMatchObject({ key: 'apiKey', scope: 'machine', secret: true })
    expect(screen.getByText('随资产库')).toBeTruthy()
    expect(screen.getByText('只在本机')).toBeTruthy()
    expect(validateProp({ key: 'q', title: 'q', type: 'integer', scope: 'library', secret: false, required: true, minimum: 1 }, '0')).toBe('不能小于 1')
    expect(validateProp({ key: 'q', title: 'q', type: 'integer', scope: 'library', secret: false, required: true }, '')).toBe('必填')
  })

  it('an array of objects with plain-string fields is a table: add a row, edit its cells, remove a row, save the whole list', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [plugin({
      id: 'community.looks', displayName: 'Looks', builtin: false, source: 'npm', formats: [],
      settings: { type: 'object', properties: { byFolder: { type: 'array', title: '按文件夹', description: '每个文件夹一行', scope: 'library', items: { type: 'object', properties: { folder: { type: 'string', title: '文件夹' }, look: { type: 'string', title: '画面' } } } } } }
    })] })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: { other: 1, byFolder: [{ folder: 'props', look: 'builtin:night' }, { folder: 'ui', look: 'builtin:studio' }] }, schema: null })
    fakeApi.plugins.putLibrarySettings.mockResolvedValue(undefined as never)
    renderRoutes(page, ['/libraries/lib1/settings/community.looks'])
    await screen.findByText('按文件夹')
    expect(screen.getByText('每个文件夹一行')).toBeTruthy()
    expect(screen.getByText('随资产库')).toBeTruthy()
    // the rows as cells, one textbox per field, named by the field's title
    await waitFor(() => expect(screen.getAllByRole('textbox', { name: '文件夹' }).map(x => (x as HTMLInputElement).value)).toEqual(['props', 'ui']))
    expect(screen.queryByText(/网关/)).toBeNull()
    const save = screen.getByRole('button', { name: '保存' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '添加一行' }))
    const folders = screen.getAllByRole('textbox', { name: '文件夹' })
    fireEvent.change(folders[2]!, { target: { value: 'rig' } })
    fireEvent.change(screen.getAllByRole('textbox', { name: '画面' })[2]!, { target: { value: 'builtin:sunset' } })
    fireEvent.change(folders[0]!, { target: { value: 'props/big' } })
    fireEvent.click(screen.getAllByRole('button', { name: '删除这一行' })[1]!)
    expect((save as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(save)
    // the whole list, the other library settings kept
    await waitFor(() => expect(fakeApi.plugins.putLibrarySettings).toHaveBeenCalledWith('lib1', 'community.looks', {
      other: 1, byFolder: [{ folder: 'props/big', look: 'builtin:night' }, { folder: 'rig', look: 'builtin:sunset' }]
    }))
  })

  it('a choice setting with no saved value and no default shows「未设置」, and picking its first choice saves (P2-11)', async () => {
    // the model plugin's `thumbnails` in a library that still has only the old `thumbnailLookdev: true`
    fakeApi.plugins.list.mockResolvedValue({ plugins: [plugin({
      id: 'community.thumbs', displayName: 'Thumbs', builtin: false, source: 'npm', formats: [],
      settings: { type: 'object', properties: {
        thumbnails: { type: 'string', title: '缩略图', enum: ['studio', 'preview', 'full'], enumNames: ['内置工作室', '预览设定', '和查看器一样'], scope: 'library' },
        old: { type: 'boolean', title: '旧开关', scope: 'library', default: false }
      } }
    })] })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: { old: true }, schema: null })
    fakeApi.plugins.putLibrarySettings.mockResolvedValue(undefined as never)
    renderRoutes(page, ['/libraries/lib1/settings/community.thumbs'])
    const select = await screen.findByRole('combobox', { name: '缩略图' }) as HTMLSelectElement
    await waitFor(() => expect(select.selectedOptions[0]!.textContent).toBe('未设置'))
    expect(select.selectedOptions[0]!.disabled).toBe(true)
    expect([...select.options].map(o => o.textContent)).toEqual(['未设置', '内置工作室', '预览设定', '和查看器一样'])
    fireEvent.change(select, { target: { value: 'studio' } })
    await waitFor(() => expect(fakeApi.plugins.putLibrarySettings).toHaveBeenCalledWith('lib1', 'community.thumbs', { old: true, thumbnails: 'studio' }))
  })

  it('a choice setting shows the saved choice, without「未设置」', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [plugin({
      id: 'community.thumbs', displayName: 'Thumbs', builtin: false, source: 'npm', formats: [],
      settings: { type: 'object', properties: { thumbnails: { type: 'string', title: '缩略图', enum: ['studio', 'preview'], enumNames: ['内置工作室', '预览设定'], scope: 'library' } } }
    })] })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: { thumbnails: 'preview' }, schema: null })
    renderRoutes(page, ['/libraries/lib1/settings/community.thumbs'])
    const select = await screen.findByRole('combobox', { name: '缩略图' }) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('preview'))
    expect([...select.options].map(o => o.textContent)).toEqual(['内置工作室', '预览设定'])
  })

  it('任务 says how many assets wait for a browser to render (waitingRender)', async () => {
    fakeApi.jobs.overview.mockResolvedValue({ stages: [], waitingRender: 5, busy: 0, scan: { running: false, phase: 'idle', done: 0, total: 0, finishedAt: '2026-11-25T04:00:00Z' }, failed: [], creates: [], processing: [] })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    const row = await screen.findByText('等浏览器渲染')
    expect(row.closest('[data-stage]')!.textContent).toContain('5 个')
  })

  it('a plugin settings page that throws stays inside its card (PluginSlot); the form and navigation keep working (P1-1)', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const Boom = (): React.ReactElement => { throw new Error('设置页崩了') }
    const reg: PluginRegistry = {
      plugins: [], ready: true, formatView: () => null,
      ui: { inspectorSections: [], detailTabs: [], toolbarItems: [], sidebarSections: [], pages: [], settingsPages: [{ pluginId: 'community.forge', id: 'forge', title: 'Forge 账户', Component: Boom }] as never }
    }
    renderRoutes([{ path: '/libraries/:lib/settings/:section', element: <PluginRegistryContext.Provider value={reg}><SettingsPage /></PluginRegistryContext.Provider> }], ['/libraries/lib1/settings/community.forge'])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('community.forge · 设置页崩了')
    expect(screen.getByText('本月额度')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '本机' }))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/libraries/lib1/settings/machine'))
    quiet.mockRestore()
  })
})

describe('settings · version plugins', () => {
  const lore = plugin({ id: 'bowerbird.version-lore', packageName: '@bowerbird/plugin-version-lore', displayName: 'Lore', builtin: false, source: 'path', contributes: ['versionStore'], formats: [],
    settings: { type: 'object', properties: { mode: { type: 'string', title: '方式', enum: ['readonly', 'managed'], scope: 'library' } } } })
  const git = plugin({ id: 'bowerbird.version-git', packageName: '@bowerbird/plugin-version-git', displayName: 'Git LFS', builtin: false, source: 'path', contributes: ['versionStore'], formats: [], status: 'disabled' })
  const info = {
    store: { id: 'bowerbird.version-lore', displayName: 'Lore' }, unused: ['Git LFS'],
    status: { ready: true, dirty: true, remoteReachable: false, message: '托管工作区：每次改动提交一次，不自动推送。' },
    failed: { at: '2026-12-10T22:52:28.000Z', error: 'lore commit 失败（80）：Address not found', paths: 3 }, canSync: true
  }

  it('a version plugin\'s page shows the store: in use, changes not saved, the last failed commit with 再试一次, 同步 and its result', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore] })
    fakeApi.json.mockImplementation(async (method: string) => (method === 'GET' ? info : { pushed: 0, pulled: 2, conflicts: [] }))
    fakeApi.issues.resolve.mockResolvedValue({ resolved: ['version-commit-failed'], failed: [] })
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.version-lore'])
    await screen.findByText('在用：Lore')
    expect(fakeApi.json).toHaveBeenCalledWith('GET', '/libraries/lib1/version-store')
    expect(screen.getByText('托管工作区：每次改动提交一次，不自动推送。')).toBeTruthy()
    expect(screen.getByText('有改动还没存成版本')).toBeTruthy()
    expect(screen.getByText('连不上服务器')).toBeTruthy()
    expect(screen.getByText('同时启用了 Git LFS，没有生效。')).toBeTruthy()
    expect(screen.getByText(/的改动没存成版本：lore commit 失败（80）：Address not found（3 个文件等着）/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '再试一次' }))
    await waitFor(() => expect(fakeApi.issues.resolve).toHaveBeenCalledWith('lib1', 'version-commit-failed', { action: 'retry' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', title: '改动已存成版本' })))
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    await waitFor(() => expect(fakeApi.json).toHaveBeenCalledWith('POST', '/libraries/lib1/version-store/sync', { body: {} }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', title: '已同步：拉下 2 个版本，推上 0 个' })))
  })

  it('再试一次 that fails again shows the reason and keeps the failure on the card', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore] })
    fakeApi.json.mockResolvedValue(info)
    fakeApi.issues.resolve.mockResolvedValue({ resolved: [], failed: [{ id: 'version-commit-failed', message: '还是没能存成版本：Address not found' }] })
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.version-lore'])
    fireEvent.click(await screen.findByRole('button', { name: '再试一次' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', title: '还是没能存成版本：Address not found' })))
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }))
    expect(screen.getByRole('button', { name: '再试一次' })).toBeTruthy()
  })

  it('a sync that changes nothing on purpose says why (conflicts); a refused one shows the reason', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore] })
    fakeApi.json.mockImplementation(async (method: string) => (method === 'GET' ? { ...info, failed: null } : { pushed: 0, pulled: 0, conflicts: ['这台电脑和服务器各有对方没有的版本'] }))
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.version-lore'])
    fireEvent.click(await screen.findByRole('button', { name: '同步' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warning', title: '没有同步', description: '这台电脑和服务器各有对方没有的版本' })))
    fakeApi.json.mockImplementation(async (method: string) => { if (method === 'GET') return { ...info, failed: null }; throw new Error('这个工作区是在这台电脑上离线建的，没有服务器，不能同步。') })
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', title: '这个工作区是在这台电脑上离线建的，没有服务器，不能同步。' })))
  })

  it('a version plugin that is not the one in use says which one took its place; no 同步', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [{ ...git, status: 'enabled' }, lore] })
    fakeApi.json.mockResolvedValue({ ...info, store: { id: 'bowerbird.version-git', displayName: 'Git LFS' }, unused: ['Lore'] })
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.version-lore'])
    await screen.findByText('这个插件没有生效：同时启用了 Git LFS，资产库只用一个版本插件。停用 Git LFS 之后才会用这个。')
    expect(screen.queryByRole('button', { name: '同步' })).toBeNull()
  })

  it('offers a switch to re-enable the disabled default store', async () => {
    const fallback = plugin({ id: 'test.fallback', defaultVersionStore: true, displayName: '版本快照', builtin: true,
      optionalBuiltin: true, contributes: ['versionStore'], formats: [], status: 'disabled' })
    fakeApi.plugins.list.mockResolvedValue({ plugins: [fallback] })
    fakeApi.plugins.enable.mockResolvedValue({ plugins: [] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    fireEvent.click(await screen.findByRole('switch', { name: '启用 版本快照' }))
    await waitFor(() => expect(fakeApi.plugins.enable).toHaveBeenCalledWith(fallback.id, 'lib1'))
  })

  it('enabling Git when only snapshots are active needs no confirmation or explicit disable', async () => {
    const ask = vi.fn(async () => false)
    setConfirmImpl(ask)
    const snapshots = plugin({ id: 'test.fallback', defaultVersionStore: true, displayName: '版本快照', builtin: true, optionalBuiltin: true, contributes: ['versionStore'], formats: [] })
    fakeApi.plugins.list.mockResolvedValue({ plugins: [snapshots, git] })
    fakeApi.plugins.enable.mockResolvedValue({ plugins: [] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    fireEvent.click(await screen.findByRole('switch', { name: '启用 Git LFS' }))
    await waitFor(() => expect(fakeApi.plugins.enable).toHaveBeenCalledWith(git.id, 'lib1'))
    expect(ask).not.toHaveBeenCalled()
    expect(fakeApi.plugins.disable).not.toHaveBeenCalled()
  })

  it('turning on a second version plugin asks to switch; yes disables the other first, no changes nothing', async () => {
    let asked: ConfirmOptions | null = null
    let answer = false
    setConfirmImpl(async o => { asked = o; return answer })
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore, git] })
    fakeApi.plugins.disable.mockResolvedValue({ plugins: [] })
    fakeApi.plugins.enable.mockResolvedValue({ plugins: [] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    fireEvent.click(await screen.findByRole('switch', { name: '启用 Git LFS' }))
    await waitFor(() => expect(asked).not.toBeNull())
    expect(asked!.title).toBe('改用 Git LFS 保存版本？')
    expect(asked!.confirmLabel).toBe('停用 Lore，改用 Git LFS')
    expect(fakeApi.plugins.disable).not.toHaveBeenCalled()
    expect(fakeApi.plugins.enable).not.toHaveBeenCalled()
    answer = true
    fireEvent.click(screen.getByRole('switch', { name: '启用 Git LFS' }))
    await waitFor(() => expect(fakeApi.plugins.enable).toHaveBeenCalledWith('bowerbird.version-git', 'lib1'))
    expect(fakeApi.plugins.disable).toHaveBeenCalledWith('bowerbird.version-lore', 'lib1')
    expect(fakeApi.plugins.disable.mock.invocationCallOrder[0]).toBeLessThan(fakeApi.plugins.enable.mock.invocationCallOrder[0]!)
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', title: '已改用 Git LFS，Lore 已停用' }))
  })

  it('turning a version plugin off says the old content waits, not that formats lose their views', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore] })
    fakeApi.plugins.disable.mockResolvedValue({ plugins: [] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    fireEvent.click(await screen.findByRole('switch', { name: '启用 Lore' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Lore 已停用：它存的旧版本内容暂时看不了，版本记录还在' })))
  })
})
