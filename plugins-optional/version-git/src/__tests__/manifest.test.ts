/**
 * The manifest and what `activate()` registers agree, and every string the manifest hands to the shell is
 * translated (ADR-061) — the same checks the shared contract tests run over the built-in plugins.
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadPluginForTest, manifestStrings, manifestTextProblems } from '@bowerbird/plugin-sdk/testing'
import { cleanup, tmp } from './repos.js'

const DIR = path.resolve(import.meta.dirname, '../..')
afterEach(() => cleanup())

describe('bowerbird.version-git manifest', () => {
  it('declares one version store and registers exactly that, plus its two routes', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    expect(p.manifest.id).toBe('bowerbird.version-git')
    expect(p.packageName).toBe('@bowerbird/plugin-version-git')
    expect(p.manifest.contributes.versionStore).toEqual({ id: 'git', displayName: 'Git LFS' })
    expect(p.manifest.requires.tools).toEqual(['git'])
    expect(p.ctx.registered.versionStores.map(s => s.id)).toEqual(['git'])
    expect(p.ctx.registered.routes.map(r => `${r.method} ${r.path}`)).toEqual(['GET status', 'POST sync'])
    expect(Object.keys(p.ctx.registered).filter(k => k !== 'versionStores' && k !== 'routes').every(k => (p.ctx.registered as unknown as Record<string, unknown[]>)[k]!.length === 0)).toBe(true)
    await p.plugin?.deactivate?.()
  })

  it('is read-only unless the library says otherwise, and never fetches unless this machine says so', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    const props = (p.manifest.contributes.settings as { properties: Record<string, { default: unknown; scope: string; enum?: string[] }> }).properties
    expect(props.mode).toMatchObject({ default: 'readonly', scope: 'library', enum: ['readonly', 'managed'] })
    expect(props.fetchLfs).toMatchObject({ default: false, scope: 'machine' })
    const res = await p.ctx.registered.routes[0]!.handler({ method: 'GET', path: 'status', params: {}, query: {}, headers: {}, body: null, actor: 'user:test', isLocal: true, library: null })
    expect(res.body).toMatchObject({ mode: 'readonly', wanted: 'readonly', state: 'no-repository', ready: false, dirty: false, fetchLfs: false })
    const sync = await p.ctx.registered.routes[1]!.handler({ method: 'POST', path: 'sync', params: {}, query: {}, headers: {}, body: null, actor: 'user:test', isLocal: true, library: null })
    expect(sync).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    await p.plugin?.deactivate?.()
  })

  it('every manifest string is translated', async () => {
    const p = await loadPluginForTest(DIR, { library: { root: tmp('lib') }, dataDir: tmp('data') })
    expect(manifestStrings(p.manifest)).toEqual(expect.arrayContaining(['Git LFS', '方式', '只读已有仓库', '托管仓库', '取回本机没有的 LFS 对象']))
    expect(manifestTextProblems(p.manifest)).toEqual([])
  })
})
