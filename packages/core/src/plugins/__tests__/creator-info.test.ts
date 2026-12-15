import path from 'node:path'
import { expect, it } from 'vitest'
import { createEventBus } from '../../events.js'
import { silentLogger } from '../../log.js'
import { createPluginHost } from '../index.js'
import { fakeLibrary, libraryJson, machine, tmpDir, writePlugin } from './helpers.js'

it('creatorInfo preserves third-party input display names and omits the key when absent', async ({ onTestFinished }) => {
  const base = tmpDir()
  const id = 'community.forge'
  const inputs = [
    { role: 'reference', displayName: '参考图', required: true, formats: ['image'] },
    { role: 'mask', required: false }
  ]
  const spec = writePlugin(base, 'forge', {
    id, manifest: { contributes: { creators: [{ id: 'paint' }] } },
    server: `export default { activate(ctx) {
      ctx.register.creator({ id: 'paint', displayName: '绘制', inputs: ${JSON.stringify(inputs)}, run: async () => {} })
    } }`
  })
  const cfg = machine({ installed: [{ id, spec, source: 'path' }] })
  const host = createPluginHost({
    builtinDirs: [], installDir: path.join(base, 'plugins'), machineConfig: cfg.get, saveMachineConfig: cfg.save,
    log: silentLogger, events: createEventBus()
  })
  onTestFinished(() => host.close())
  await host.discover()
  const plugins = await host.forLibrary(fakeLibrary(base, libraryJson({ [id]: '^1.0' })))
  expect(plugins.creatorInfo()[0]?.inputs).toStrictEqual(inputs)
})
