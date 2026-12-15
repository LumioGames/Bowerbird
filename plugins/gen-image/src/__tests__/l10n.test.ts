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
  const ctx = createTestContext({ pluginId: manifest.id })
  await plugin.activate(ctx)
  const [creator] = ctx.registered.creators
  const strings = chinese([declarations, ctx.registered.creators, await plugin.diagnose!(ctx)])
  for (const input of creator!.inputs) {
    expect(input.displayName).toBeTruthy()
    expect(l10n?.en?.[input.displayName!]).toBeTruthy()
  }
  const models = (creator!.params.properties as { model: { enum: string[] } }).model.enum
  for (const modelId of [...models, 'gemini-nano-banana-3', 'flux-1.1-pro']) {
    for (const inputCount of [0, 1]) {
      strings.push(...chinese(await creator!.getParams!({ modelId, inputCount, inputKinds: inputCount ? ['image'] : [] })))
    }
  }
  expect(strings).toEqual(expect.arrayContaining(['输入保真 (1.5)', '思考深度 (thinking_level)', '负向提示词']))
  expect(manifestTextProblems(manifest, strings, ['en'])).toEqual([])
  await plugin.deactivate?.(ctx)
})
