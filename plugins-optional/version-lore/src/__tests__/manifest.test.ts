/**
 * The manifest and what `activate()` registers agree, and every string the manifest hands to the shell is
 * translated (ADR-061) — the same checks the shared contract tests run over the built-in plugins.
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadPluginForTest, manifestStrings, manifestTextProblems } from '@bowerbird/plugin-sdk/testing'
import { cleanup, hasLore, tmp } from './workspaces.js'

const DIR = path.resolve(import.meta.dirname, '../..')
afterEach(() => cleanup())

const call = (method: string, p: string) => ({ method, path: p, params: {}, query: {}, headers: {}, body: null, actor: 'user:test', isLocal: true, library: null })

describe('bowerbird.version-lore manifest', () => {
  it('declares one version store and registers exactly that, plus its two routes', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    expect(p.manifest.id).toBe('bowerbird.version-lore')
    expect(p.packageName).toBe('@bowerbird/plugin-version-lore')
    // Lore's leftovers of a merge it could not finish are not assets: the kernel never takes them in
    expect(p.manifest.contributes.versionStore).toEqual({ id: 'lore', displayName: 'Lore', ignore: ['*~base', '*~mine', '*~theirs'] })
    expect(p.manifest.requires.tools).toEqual(['lore'])
    expect(p.ctx.registered.versionStores.map(s => s.id)).toEqual(['lore'])
    expect(p.ctx.registered.routes.map(r => `${r.method} ${r.path}`)).toEqual(['GET status', 'POST sync'])
    expect(Object.keys(p.ctx.registered).filter(k => k !== 'versionStores' && k !== 'routes').every(k => (p.ctx.registered as unknown as Record<string, unknown[]>)[k]!.length === 0)).toBe(true)
    await p.plugin?.deactivate?.()
  })

  it('is read-only unless the library says otherwise, and creates offline unless a server is named', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    const props = (p.manifest.contributes.settings as { properties: Record<string, { default: unknown; scope: string; enum?: string[] }> }).properties
    expect(props.mode).toMatchObject({ default: 'readonly', scope: 'library', enum: ['readonly', 'managed'] })
    expect(props.server).toMatchObject({ default: '', scope: 'library' })
    const res = await p.ctx.registered.routes[0]!.handler(call('GET', 'status'))
    // a library folder that is in no workspace; without lore on this machine the plugin says that first
    expect(res.body).toMatchObject({ mode: 'readonly', wanted: 'readonly', state: hasLore() ? 'no-workspace' : 'needs-lore', ready: false, dirty: false, workspace: null })
    const sync = await p.ctx.registered.routes[1]!.handler(call('POST', 'sync'))
    expect(sync).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    await p.plugin?.deactivate?.()
  })

  it('every manifest string is translated', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    expect(manifestStrings(p.manifest)).toEqual(expect.arrayContaining(['Lore', '方式', '只读已有工作区', '托管工作区', '服务器']))
    expect(manifestTextProblems(p.manifest)).toEqual([])
  })
})
