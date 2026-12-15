import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ConfirmOptions } from '@bowerbird/plugin-sdk/web'
import type { PluginInfo } from '@bowerbird/schema'

vi.mock('../lib/api', async original => ({ ...await original<typeof import('../lib/api')>(), api: (await import('./shared/test/fake')).fakeApi }))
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
import { setLocale } from '../lib/i18n'
import { BowerbirdApiError, setApiFetch } from '../lib/api'
import { setPluginTexts } from '../plugins/text'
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
afterEach(() => { cleanup(); resetFakeApi(); setApiFetch(null); vi.mocked(toast).mockReset(); setPluginTexts([]); setLocale('zh-CN') })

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
  it.each([
    ['zh-CN', '<名字>', '将 <名字> 换成这个 Agent 自己的名字。'],
    ['en', '<name>', 'Replace <name> with this agent’s name.']
  ] as const)('MCP config pairs --name with the placeholder in the %s hint', async (locale, name, hint) => {
    setLocale(locale)
    renderRoutes(page, ['/libraries/lib1/settings/agent'])
    const config = JSON.parse((await screen.findByLabelText('MCP')).textContent!)
    expect(config.mcpServers.bowerbird.args).toEqual(['mcp', '--name', name, '--server', 'http://127.0.0.1:7420', '--library', 'lib1'])
    expect(screen.getByText(hint)).toBeTruthy()
  })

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
  it('reads the original settings save error again when the interface language changes', async () => {
    fakeApi.plugins.putLibrarySettings.mockRejectedValueOnce(new BowerbirdApiError(409, 'conflict', '上限は変更できません', undefined, 'ja'))
    setLocale('ja')
    renderRoutes(page, ['/libraries/lib1/settings/community.forge'])
    const quota = await screen.findByLabelText('本月额度')
    fireEvent.change(quota, { target: { value: '5' } })
    fireEvent.blur(quota)
    await screen.findByText('保存できませんでした：上限は変更できません')
    act(() => setLocale('zh-CN'))
    expect(screen.getByText('没有保存：和现有的内容冲突')).toBeTruthy()
    expect(fakeApi.plugins.putLibrarySettings).toHaveBeenCalledOnce()
  })

  it('shows API envelope errors and plugin messages from the gateway controls in the UI language', async () => {
    const p = plugin({ id: 'test.gateway', settings: { type: 'object', properties: {
      profiles: { type: 'array', scope: 'machine', items: { type: 'object', properties: {} } }
    } } })
    fakeApi.plugins.list.mockResolvedValue({ plugins: [p] })
    fakeApi.plugins.machineSettings.mockResolvedValue({ values: { profiles: [
      { id: 'test', name: 'Test', protocol: 'openai-images', models: [], baseUrl: '' }
    ] } })
    setApiFetch(async input => String(input).endsWith('/test-profile')
      ? Response.json({ error: { code: 'conflict', message: 'Gateway is disabled' } }, { status: 409, headers: { 'Content-Language': 'en' } })
      : Response.json({ ok: false, message: '网关拒绝访问', messageI18n: { source: '网关拒绝访问', translations: { en: 'Access denied' } } }))
    renderRoutes(page, ['/libraries/lib1/settings/test.gateway'])
    const testButton = await screen.findByRole('button', { name: '测试连通' })
    act(() => setLocale('ja'))
    fireEvent.click(testButton)
    await screen.findByText('✕ Gateway is disabled')
    act(() => setLocale('zh-CN'))
    fireEvent.click(screen.getByRole('button', { name: '拉取模型清单' }))
    await screen.findByText('✕ 网关拒绝访问')
    act(() => setLocale('ko'))
    expect(screen.getByText('✕ Access denied')).toBeTruthy()
  })
  it('labels extension points and lists each shared file extension once', async () => {
    const extensions = ['.glb', '.gltf', '.fbx']
    fakeApi.plugins.list.mockResolvedValue({ plugins: [
      plugin({ id: 'models', formats: ['model', 'animation'].map(id => ({ id, displayName: id, extensions })) }),
      plugin({ id: 'forge', formats: [], contributes: ['creators', 'searchProviders'] })
    ] })
    renderRoutes(page, ['/libraries/lib1/settings/plugins'])
    await screen.findByText('创建方式')
    expect(screen.getByText('搜索服务')).toBeTruthy()
    for (const label of ['GLB', 'GLTF', 'FBX']) expect(screen.getAllByText(label)).toHaveLength(1)
  })

  it('translates default gateway names without changing the configuration on save', async () => {
    setLocale('en')
    const profile = { id: 'team', name: '团队聚合网关', protocol: 'openai-compatible', baseUrl: 'https://gateway.example', models: ['demo'] }
    const p = plugin({
      id: 'bowerbird.gen-image', displayName: 'Image Generation', l10n: { en: { 团队聚合网关: 'Team gateway', 生图网关配置: 'Image generation gateways' } },
      settings: { type: 'object', properties: { profiles: { type: 'array', title: '生图网关配置', scope: 'machine',
        items: { type: 'object', properties: { models: { type: 'array' } } }, default: [profile] } } }
    })
    setPluginTexts([p])
    fakeApi.plugins.list.mockResolvedValue({ plugins: [p] })
    fakeApi.plugins.machineSettings.mockResolvedValue({ values: { profiles: [profile] } })
    fakeApi.plugins.putMachineSettings.mockResolvedValue({})
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.gen-image'])
    await screen.findByText('Image generation gateways')
    expect((screen.getByLabelText('Gateway name 1') as HTMLInputElement).value).toBe('Team gateway')
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://new.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save gateway settings' }))
    await waitFor(() => expect(fakeApi.plugins.putMachineSettings).toHaveBeenCalledWith(p.id, {
      profiles: [expect.objectContaining({ ...profile, baseUrl: 'https://new.example' })]
    }))
  })

  it('uses shell and plugin translations for diagnostics, including details and discovered tools', async () => {
    setLocale('en')
    const p = plugin({ id: 'community.forge', displayName: 'Forge', hasDiagnose: true,
      l10n: { en: { 配置: 'Configuration', 已就绪: 'Ready to use', '发现 {n} 个工具': 'Tools found: {n}', 自动绑骨: 'Automatic rigging' } } })
    setPluginTexts([p])
    fakeApi.plugins.list.mockResolvedValue({ plugins: [p] })
    fakeApi.plugins.diagnose.mockResolvedValue({ state: 'ready', summary: '已就绪',
      steps: [{ id: 'config', status: 'pass', label: '配置', detail: '发现 1 个工具' }], discoveredTools: [{ name: 'rig', role: '自动绑骨' }] })
    renderRoutes(page, ['/libraries/lib1/settings/community.forge'])
    fireEvent.click(await screen.findByRole('button', { name: 'Run checks' }))
    await screen.findByText('Ready to use')
    expect(screen.getByText('Configuration')).toBeTruthy()
    expect(screen.getByText('Tools found: 1')).toBeTruthy()
    expect(screen.getByText('rig · Automatic rigging')).toBeTruthy()
  })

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

  it('renders cached job messages and plugin names in the current language, with legacy plugin text as fallback', async () => {
    const pluginId = 'test.paint'
    const plugins = [plugin({ id: pluginId, displayName: '画笔', l10n: { en: { 画笔: 'Paint', 绘制中: 'Legacy progress', 已保存: 'Saved' } } })]
    setPluginTexts(plugins)
    fakeApi.plugins.list.mockResolvedValue({ plugins })
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false },
      creates: [
        { id: 'one', pluginId, status: 'running', creatorName: '绘制', creatorNameI18n: { source: '绘制', translations: { en: 'Draw' } },
          message: '绘制中', messageI18n: { source: '绘制中', translations: { en: 'Drawing' } } },
        { id: 'two', pluginId, status: 'done', message: '已保存' }
      ],
      failed: [{ id: 'bad', pluginId, error: '失败原因', errorI18n: { source: '失败原因', translations: { en: 'Failed to draw', ko: '그리기 실패' } } }]
    })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    await screen.findByText('画笔 · 绘制中')
    act(() => setLocale('ja'))
    expect(screen.getByText('Draw')).toBeTruthy()
    expect(screen.getByText('Paint · Drawing')).toBeTruthy()
    expect(screen.getByText('Paint · Saved')).toBeTruthy()
    expect(screen.getByText('Failed to draw')).toBeTruthy()
    act(() => setLocale('ko'))
    expect(screen.getByText('그리기 실패')).toBeTruthy()
    expect(fakeApi.jobs.overview).toHaveBeenCalledOnce()
  })

  it('only infers a missing plugin from the installed list for jobs without a failure reason', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [] })
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, creates: [],
      failed: [
        { id: 'missing', pluginId: 'a', failureReason: 'plugin-missing', error: 'Unavailable' },
        { id: 'other', pluginId: 'b', failureReason: 'timeout', error: '创建插件已不可用', retryable: true }
      ]
    })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    expect((await screen.findByRole('button', { name: '去安装' })).closest('[data-failed]')?.getAttribute('data-failed')).toBe('missing')
    expect(screen.getByRole('button', { name: '重试' }).closest('[data-failed]')?.getAttribute('data-failed')).toBe('other')
  })

  it('任务 counts unpicked candidates even when several picks replaced the same asset', async () => {
    const job = { kind: 'create', status: 'waiting-pick', delivery: 'pick', outputs: ['a'], candidateCount: 1, message: '已生成 1 张候选，待画布挑选' }
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, failed: [],
      creates: [
        { ...job, id: 'single' }, { ...job, id: 'cleared', status: 'done', candidateCount: undefined },
        { ...job, id: 'all', candidateCount: 2 }, { ...job, id: 'some', candidateCount: 2 },
        { ...job, id: 'none', candidateCount: 3, outputs: [] }
      ]
    })
    fakeApi.jobs.candidates.mockImplementation((_lib: string, id: string) => Promise.resolve({
      candidates: id === 'single' ? [{ pickedAssetId: 'a' }] : [{ pickedAssetId: 'a' }, id === 'all' ? { pickedAssetId: 'a' } : {}]
    }))
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    await screen.findByText(/还有 1 个候选待画布挑选/)
    expect(document.querySelector('[data-job="some"]')!.textContent).toContain('还有 1 个候选')
    expect(document.querySelector('[data-job="none"]')!.textContent).toContain('还有 3 个候选')
    for (const id of ['single', 'cleared', 'all']) {
      expect(document.querySelector(`[data-job="${id}"]`)!.textContent).toContain('完成')
    }
    expect(screen.queryByText(/已生成 1 张候选/)).toBeNull()
  })

  it('任务 still counts an unpicked candidate when another was used to replace two assets', async () => {
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, failed: [],
      creates: [{ id: 'twice', kind: 'create', status: 'waiting-pick', delivery: 'pick', outputs: ['a', 'b'], candidateCount: 2 }]
    })
    fakeApi.jobs.candidates.mockResolvedValue({ candidates: [{ pickedAssetId: 'b' }, {}] })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    await screen.findByText(/还有 1 个候选待画布挑选/)
    expect(fakeApi.jobs.candidates).toHaveBeenCalledWith('lib1', 'twice')
  })

  it('任务 offers neither retry nor installation for a non-retryable failure from an installed plugin', async () => {
    const error = '这台电脑的浏览器放不了这种视频（ProRes 4444）'
    fakeApi.plugins.list.mockResolvedValue({ plugins: [plugin({ id: 'bowerbird.video' })] })
    fakeApi.issues.list.mockResolvedValue({ issues: [] })
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, creates: [],
      failed: [{ id: 'codec', kind: 'render', status: 'failed', assetId: 'a', pluginId: 'bowerbird.video', error, retryable: false }]
    })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    const row = within((await screen.findByText(error)).closest<HTMLElement>('[data-failed]')!)
    expect(row.queryByRole('button', { name: '重试' })).toBeNull()
    expect(row.queryByRole('button', { name: '去安装' })).toBeNull()
    expect(screen.queryByRole('button', { name: '全部重试' })).toBeNull()
  })

  it.each([['zh-CN', '去安装'], ['en', 'Install…']] as const)('任务 (%s) waits for the plugin list before offering installation for an uninstalled creator with no asset', async (locale, install) => {
    setLocale(locale)
    let loaded!: (list: { plugins: PluginInfo[] }) => void
    fakeApi.plugins.list.mockReturnValue(new Promise(resolve => { loaded = resolve }))
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, creates: [],
      failed: [{ id: 'removed', kind: 'create', status: 'failed', pluginId: 'community.removed', error: '无法创建', retryable: false }]
    })
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    await screen.findByText('无法创建')
    expect(screen.queryByRole('button', { name: install })).toBeNull()
    loaded({ plugins: [] })
    fireEvent.click(await screen.findByRole('button', { name: install }))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/libraries/lib1/settings/plugins?focus=community.removed'))
  })

  it('任务 offers retry for a retryable failure and installation only for a missing plugin', async () => {
    const error = '已启用建模插件，但沙箱页面没有加载出来。请检查浏览器扩展或网络策略是否拦截了该页面，然后重试。'
    fakeApi.plugins.list.mockResolvedValue({ plugins: [plugin({ id: 'bowerbird.modeling' })] })
    fakeApi.issues.list.mockResolvedValue({ issues: [
      // A stale issue for a now installed plugin must not offer another installation.
      { type: 'plugin-missing', assetId: 'a', details: { plugin: 'bowerbird.modeling' } },
      { type: 'plugin-missing', assetId: 'b', details: { plugin: 'community.spine' } }
    ] })
    fakeApi.jobs.overview.mockResolvedValue({
      stages: [], waitingRender: 0, scan: { running: false }, creates: [],
      failed: [
        { id: 'model', assetId: 'a', pluginId: 'bowerbird.modeling', error, retryable: true },
        { id: 'missing', assetId: 'b', error: '无法处理', retryable: false },
        { id: 'unrelated', assetId: 'c', error: 'plugin', retryable: false }
      ]
    })
    fakeApi.jobs.retry.mockResolvedValue(undefined)
    renderRoutes(page, ['/libraries/lib1/settings/tasks'])
    const install = await screen.findByRole('button', { name: '去安装' })
    expect(install.closest('[data-failed]')!.getAttribute('data-failed')).toBe('missing')
    const model = within(screen.getByText(error).closest<HTMLElement>('[data-failed]')!)
    fireEvent.click(model.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(fakeApi.jobs.retry).toHaveBeenCalledWith('lib1', { jobIds: ['model'] }))
    fireEvent.click(install)
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/libraries/lib1/settings/plugins?focus=community.spine'))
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

  it('reads the store name, status and failure from the same cached record after a locale change', async () => {
    fakeApi.plugins.list.mockResolvedValue({ plugins: [lore] })
    fakeApi.json.mockResolvedValue({
      ...info, store: { ...info.store, displayNameI18n: { source: 'Lore', translations: { en: 'Local history' } } },
      status: { ...info.status, messageI18n: { source: info.status.message, translations: { en: 'Managed workspace' } } },
      failed: { ...info.failed, errorI18n: { source: info.failed.error, translations: { en: 'No remote address' } } }
    })
    renderRoutes(page, ['/libraries/lib1/settings/bowerbird.version-lore'])
    await screen.findByText('在用：Lore')
    act(() => setLocale('en'))
    expect(screen.getByText(/Local history/)).toBeTruthy()
    expect(screen.getByText('Managed workspace')).toBeTruthy()
    expect(screen.getByText(/No remote address/)).toBeTruthy()
    expect(fakeApi.json).toHaveBeenCalledOnce()
  })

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
