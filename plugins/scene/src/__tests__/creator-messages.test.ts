import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { LocalizedError } from '@bowerbird/plugin-sdk'
import { loadPluginForTest, sampleDir } from '@bowerbird/plugin-sdk/testing'
import { decodeMessage, encodeMessage, localizeMessage, messageOf, messageSource, type AssetDetail } from '@bowerbird/schema'

const files = sampleDir('bb-creator-messages-')
afterAll(() => files.cleanup())

const paths = new Map<string, string>()
function asset(file: string): AssetDetail {
  return { id: file, path: file, name: path.basename(file), format: 'scene', relations: { outgoing: [], incoming: [] } } as AssetDetail
}

async function builtin() {
  const { ctx, plugin } = await loadPluginForTest(path.resolve(import.meta.dirname, '../..'), {
    library: { filePath: async id => paths.get(id) ?? null }
  })
  afterAll(() => plugin?.deactivate?.(ctx))
  return ctx
}

it('exposes the original validation error and stores its English translation', async () => {
  const job = { id: 'validation', signal: new AbortController().signal, register: vi.fn(), progress: vi.fn() }
  const creator = (await builtin()).registered.creators[0]!
  const error = await creator.run({ inputs: [], actor: 'user:test', params: { name: 'a/b' } }, job).catch(e => e)
  expect(error).toBeInstanceOf(LocalizedError)
  expect(error.message).toBe('场景名字不能包含斜杠或反斜杠')
  const stored = encodeMessage(messageOf(error))
  expect(messageSource(stored)).toBe('场景名字不能包含斜杠或反斜杠')
  expect(localizeMessage(decodeMessage(stored), 'ja')).toBe('Scene names cannot contain slashes or backslashes.')
})

it('retains the scene report, JSON and individual error details in previews and failures', async () => {
  const good = asset('chest.scene.json')
  const bad = asset('bad.scene.json')
  paths.set(good.id, files.write(good.path, JSON.stringify({ bowerbird: 'scene', version: 1, items: [{ name: 'Box{0}', file: 'box.glb' }] })))
  paths.set(bad.id, files.write(bad.path, '{oops'))
  const ctx = await builtin()
  const action = ctx.registered.actions.find(a => a.id === 'upgrade')!
  const actx = { actor: 'user:test', log: ctx.log, signal: new AbortController().signal }
  const result = await action.run([good, bad], { showJson: true }, actx)
  const stored = encodeMessage(result.message!)
  expect(messageSource(stored)).toContain('预览，没有写任何文件')
  expect(messageSource(stored)).toContain('升级后的完整内容：')
  const en = localizeMessage(decodeMessage(stored), 'en')
  expect(en).toContain('No files were written')
  expect(en).toContain('Box{0}')
  expect(en).toContain('"version": 3')
  expect(en).toContain('bad.scene.json')
  expect(en).not.toMatch(/\p{Script=Han}/u)
  const failed = await action.run([bad], { confirm: true }, actx).catch(e => e)
  expect(failed).toBeInstanceOf(LocalizedError)
  expect(failed.message).toContain('不是合法的 JSON')
  expect(failed.errorI18n.translations.en).toContain('invalid JSON')
})

it('describes camera and track changes, confirmed writes and skipped scenes in both languages', async () => {
  const old = asset('dock.scene.json')
  const current = asset('done.scene.json')
  paths.set(old.id, files.write(old.path, JSON.stringify({
    bowerbird: 'scene', version: 2, name: 'dock', coordinates: 'gltf',
    items: [{ name: 'box', file: 'box.glb' }],
    cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } }, defaults: { camera: 'main' },
    timeline: { duration: 2, fps: 30, tracks: [{ item: 'box', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] }],
      shots: [{ name: 'intro', camera: 'main', from: 0, to: 2, set: { 'background.color': '#FF0000' } }] }
  })))
  paths.set(current.id, files.write(current.path, JSON.stringify({
    bowerbird: 'scene', version: 3, name: 'done', coordinates: 'gltf', objects: []
  })))
  const ctx = await builtin()
  const action = ctx.registered.actions.find(a => a.id === 'upgrade')!
  const result = await action.run([old, current], { confirm: true }, { actor: 'test', log: ctx.log, signal: new AbortController().signal })
  expect(messageSource(result.message!)).toContain('写回 dock.scene.json（version 2 → 3）')
  expect(messageSource(result.message!)).toContain('跳过 done.scene.json')
  const en = localizeMessage(result.message!, 'en')
  expect(en).toContain('Write dock.scene.json (version 2 → 3)')
  expect(en).toContain('Camera “main”')
  expect(en).toContain('step keyframes')
  expect(en).toContain('position on “box”')
  expect(en).toContain('Skipped done.scene.json')
  expect(result.replace?.map(r => r.id)).toEqual([old.id])
})
