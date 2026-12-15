import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ShellContext, type ShellApi } from '@bowerbird/plugin-sdk/web'
import plugin from './index'

it('shows library usage, confirms cleanup and refreshes the figures without touching a different library', async () => {
  const json = vi.fn()
    .mockResolvedValueOnce({ bytes: 2560, objects: 3, old: 1, skipped: 2 })
    .mockResolvedValueOnce({ bytes: 512, objects: 2, old: 0 })
    .mockRejectedValueOnce(new Error('read failed'))
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const shell = { api: { json }, confirm, library: { id: 'lib' }, locale: 'zh-CN' } as unknown as ShellApi
  const Storage = plugin.ui!.settingsPages![0]!.Component
  const el = document.createElement('div')
  const root = createRoot(el)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await React.act(async () => root.render(<ShellContext.Provider value={shell}><Storage /></ShellContext.Provider>))
    const [refresh, clean] = el.querySelectorAll('button')
    expect(json).toHaveBeenCalledWith('GET', '/plugins/bowerbird.version-snapshot/usage', expect.objectContaining({ query: { library: 'lib' } }))
    expect(el.textContent).toContain('占用 2.5 KiB，共 3 份不同的文件内容')
    expect(el.textContent).toContain('已跳过 2 项无法读取的回收站记录')
    expect(clean!.textContent).toBe('清理旧版本…')
    await React.act(async () => clean!.click())
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, body: expect.stringContaining('只保留最新的快照') }))
    expect(json).toHaveBeenCalledTimes(1)
    await React.act(async () => clean!.click())
    expect(json).toHaveBeenLastCalledWith('POST', '/plugins/bowerbird.version-snapshot/cleanup', expect.objectContaining({ query: { library: 'lib' } }))
    expect(el.textContent).toContain('占用 512 B，共 2 份不同的文件内容')
    expect(clean!.disabled).toBe(true)
    await React.act(async () => refresh!.click())
    expect(el.querySelector('[role=alert]')?.textContent).toContain('请重试')
    expect(refresh!.disabled).toBe(false)
  } finally {
    await React.act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
