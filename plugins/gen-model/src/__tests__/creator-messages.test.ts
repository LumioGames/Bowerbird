import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { LocalizedError } from '@bowerbird/plugin-sdk'
import { loadPluginForTest } from '@bowerbird/plugin-sdk/testing'
import { decodeMessage, encodeMessage, localizeMessage, messageOf, messageSource } from '@bowerbird/schema'

async function builtin() {
  const { ctx, plugin } = await loadPluginForTest(path.resolve(import.meta.dirname, '../..'))
  afterAll(() => plugin?.deactivate?.(ctx))
  return ctx
}

it('exposes the original validation error and stores its English translation', async () => {
  const job = { id: 'validation', signal: new AbortController().signal, register: vi.fn(), progress: vi.fn() }
  const creator = (await builtin()).registered.creators[0]!
  const error = await creator.run({ inputs: [], actor: 'user:test', params: { n: 3 } }, job).catch(e => e)
  expect(error).toBeInstanceOf(LocalizedError)
  expect(error.message).toBe('模型候选数量必须为 1 或 2')
  const stored = encodeMessage(messageOf(error))
  expect(messageSource(stored)).toBe('模型候选数量必须为 1 或 2')
  expect(localizeMessage(decodeMessage(stored), 'ja')).toBe('Choose 1 or 2 model candidates.')
})
