import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { PluginContext } from '@bowerbird/plugin-sdk'
import { createEventBus } from '../../events.js'
import { silentLogger } from '../../log.js'
import { createPluginHostImpl, type PluginHostImpl } from '../host.js'
import { fakeLibrary, libraryJson, machine, tmpDir, writePlugin } from './helpers.js'

const capture = (id: string): string => `export default { activate(ctx) { (globalThis.__bbEp ??= {})[${JSON.stringify(id)}] = ctx } }`
const ctxOf = (id: string): PluginContext => (globalThis as unknown as { __bbEp: Record<string, PluginContext> }).__bbEp[id]!

describe('plugin-defined extension points and declared settings reads', () => {
  let base: string
  let builtin: string
  let h: PluginHostImpl
  beforeEach(() => {
    base = tmpDir()
    builtin = path.join(base, 'builtin')
    const cfg = machine()
    h = createPluginHostImpl({ builtinDirs: [builtin], installDir: path.join(base, 'home', 'plugins'), machineConfig: cfg.get, saveMachineConfig: cfg.save, log: silentLogger, events: createEventBus() })
    ;(globalThis as Record<string, unknown>).__bbEp = {}
  })

  const definer = (extra: Record<string, unknown> = {}) => writePlugin(builtin, 'scene', {
    id: 'x.scene',
    manifest: {
      extensionPoints: [{ id: 'components', description: 'panels' }],
      reads: { settings: ['x.look'] },
      contributes: { 'x.scene:components': [{ id: 'own' }] },
      ...extra
    },
    server: capture('x.scene')
  })
  const lookdev = () => writePlugin(builtin, 'look', {
    id: 'x.look',
    manifest: {
      contributes: { settings: { type: 'object', properties: { env: { type: 'string', scope: 'library', default: 'studio' }, mode: { type: 'string', scope: 'library' }, key: { type: 'string', default: 'm' }, rows: { type: 'array', scope: 'library' } } } }
    },
    server: capture('x.look')
  })

  it('collects contributions of enabled plugins, own included, sorted by plugin id', async () => {
    definer()
    writePlugin(builtin, 'b', { id: 'x.b', manifest: { contributes: { 'x.scene:components': [{ id: 'b1' }, { id: 'b2' }] } } })
    writePlugin(builtin, 'a', { id: 'x.a', manifest: { contributes: { 'x.scene:components': [{ id: 'a1' }] } } })
    writePlugin(builtin, 'n', { id: 'x.n' })
    await h.discover()
    await h.forLibrary(fakeLibrary(base, libraryJson()))
    const list = ctxOf('x.scene').contributions('x.scene:components')
    expect(list.map(({ plugin, items }) => ({ plugin, items }))).toEqual([
      { plugin: 'x.a', items: [{ id: 'a1' }] },
      { plugin: 'x.b', items: [{ id: 'b1' }, { id: 'b2' }] },
      { plugin: 'x.scene', items: [{ id: 'own' }] }
    ])
    // each with the contributing plugin's own folder, where a relative path in its items is read from
    expect(list.map(c => path.relative(builtin, c.root))).toEqual(['a', 'b', 'scene'])
    for (const c of list) expect(path.isAbsolute(c.root)).toBe(true)
    const info = Object.fromEntries(h.list().map(p => [p.id, p]))
    expect(info['x.scene']).toMatchObject({ extensionPoints: [{ id: 'components', description: 'panels' }], readsSettings: ['x.look'], pluginContributions: [{ key: 'x.scene:components', items: [{ id: 'own' }] }] })
    expect(info['x.b']!.pluginContributions).toEqual([{ key: 'x.scene:components', items: [{ id: 'b1' }, { id: 'b2' }] }])
  })

  it('refuses a point the plugin did not declare', async () => {
    definer()
    writePlugin(builtin, 'a', { id: 'x.a', manifest: { contributes: { 'x.scene:components': [{ id: 'a1' }] } }, server: capture('x.a') })
    await h.discover()
    await h.forLibrary(fakeLibrary(base, libraryJson()))
    expect(() => ctxOf('x.a').contributions('x.scene:components')).toThrow(/没有声明扩展点/)
    expect(() => ctxOf('x.scene').contributions('x.scene:nope')).toThrow(/没有声明扩展点/)
    expect(() => ctxOf('x.scene').contributions('x.a:components')).toThrow(/没有声明扩展点/)
  })

  it('ignores contributions when the definer is not enabled or does not declare the point', async () => {
    definer({ optionalBuiltin: true })
    writePlugin(builtin, 'a', { id: 'x.a', manifest: { contributes: { 'x.scene:components': [{ id: 'a1' }], 'x.look:other': [{ id: 'z' }] } } })
    lookdev()
    await h.discover()
    const lp = await h.forLibrary(fakeLibrary(base, libraryJson()))
    expect(lp.contributions('x.scene:components')).toEqual([])
    expect(lp.contributions('x.look:other')).toEqual([])
    // Enabled definer: the contribution shows up.
    const lp2 = await h.forLibrary(fakeLibrary(base, libraryJson({ 'x.scene': '*' }), 'lib2'))
    expect(lp2.contributions('x.scene:components').map(c => c.plugin)).toEqual(['x.a', 'x.scene'])
    // Declared by nobody: still ignored.
    expect(lp2.contributions('x.look:other')).toEqual([])
  })

  it('settingsOf: only declared plugins, library scope only, defaults filled in, frozen', async () => {
    definer()
    lookdev()
    writePlugin(builtin, 'a', { id: 'x.a', server: capture('x.a') })
    await h.discover()
    const lib = fakeLibrary(base, libraryJson({}, { settings: { defaultStage: 'production', agentSearchScope: 'all', trashDays: 7, plugins: { 'x.look': { env: 'night' } } } }))
    await h.forLibrary(lib)
    const got = ctxOf('x.scene').settingsOf('x.look')
    expect(got).toEqual({ env: 'night' })
    expect(Object.isFrozen(got)).toBe(true)
    expect(() => ctxOf('x.scene').settingsOf('x.a')).toThrow(/reads\.settings/)
    expect(() => ctxOf('x.a').settingsOf('x.look')).toThrow(/reads\.settings/)
    lib.json.settings.plugins!['x.look'] = { env: 123 }
    expect(ctxOf('x.scene').settingsOf('x.look')).toEqual({ env: 'studio' })
    expect(ctxOf('x.look').settings.get('env')).toBe('studio')
    // Defaults when nothing is stored.
    await h.forLibrary(fakeLibrary(base, libraryJson(), 'lib2'))
    expect(ctxOf('x.scene').settingsOf('x.look')).toEqual({ env: 'studio' })
  })

  it('settingsOf is frozen all the way down: a nested row cannot be changed, here or in what the library holds', async () => {
    definer()
    lookdev()
    await h.discover()
    const json = libraryJson({}, { settings: { defaultStage: 'production', agentSearchScope: 'all', trashDays: 7, plugins: { 'x.look': { rows: [{ name: 'a', tags: ['x'] }] } } } })
    await h.forLibrary(fakeLibrary(base, json))
    const got = ctxOf('x.scene').settingsOf('x.look') as { rows: Array<{ name: string; tags: string[] }> }
    expect(Object.isFrozen(got.rows)).toBe(true)
    expect(Object.isFrozen(got.rows[0])).toBe(true)
    expect(Object.isFrozen(got.rows[0]!.tags)).toBe(true)
    expect(() => { got.rows[0]!.name = 'b' }).toThrow(TypeError)
    expect(() => { got.rows.push({ name: 'c', tags: [] }) }).toThrow(TypeError)
    expect(() => { got.rows[0]!.tags[0] = 'y' }).toThrow(TypeError)
    // the next read, and the owner's own, are unchanged and not frozen for the owner
    expect(ctxOf('x.scene').settingsOf('x.look')).toEqual({ env: 'studio', rows: [{ name: 'a', tags: ['x'] }] })
    expect(Object.isFrozen(ctxOf('x.look').settings.get('rows'))).toBe(false)
  })
})
