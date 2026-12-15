import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { PluginManifest } from '@bowerbird/schema'
import { createTestContext, manifestTextProblems } from '@bowerbird/plugin-sdk/testing'
import plugin from '../server.js'

function chinese(value: unknown): string[] {
  if (typeof value === 'string' && /\p{Script=Han}/u.test(value)) return [value]
  return value && typeof value === 'object' ? Object.values(value).flatMap(chinese) : []
}

it('translates the manifest, creator inputs, static and dynamic forms, routes and diagnostics into English', async () => {
  const manifest = PluginManifest.parse(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).bowerbird)
  const { l10n, ...declarations } = manifest
  const ctx = createTestContext({ pluginId: manifest.id, settings: { transport: 'mcp-stdio', command: 'missing-tripo-fixture' } })
  await plugin.activate(ctx)
  const [creator] = ctx.registered.creators
  const strings = chinese([declarations, ctx.registered.creators, await plugin.diagnose!(ctx)])
  for (const input of creator!.inputs) {
    expect(input.displayName).toBeTruthy()
    expect(l10n?.en?.[input.displayName!]).toBeTruthy()
  }
  strings.push(...chinese(await creator!.getParams!({ inputCount: 1, inputKinds: ['model'] })))
  expect(strings).toEqual(expect.arrayContaining(['模型版本', '模型处理', '人形绑骨', '2. 本机运行环境']))
  expect(manifestTextProblems(manifest, strings, ['en'])).toEqual([])
  await plugin.deactivate?.(ctx)
})
