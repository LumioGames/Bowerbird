/** Exercise the built-in 3D creators through the SDK, including the message format used for saved jobs. */
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { LocalizedError, type JobContext } from '@bowerbird/plugin-sdk'
import { loadPluginForTest, sampleDir } from '@bowerbird/plugin-sdk/testing'
import { normalizeImagePng } from '@bowerbird/pipeline-kit'
import { decodeMessage, encodeMessage, localizeMessage, messageOf, messageSource, type AssetDetail } from '@bowerbird/schema'

const files = sampleDir('bb-creator-messages-')
afterAll(() => files.cleanup())

const assets = new Map<string, AssetDetail>()
const paths = new Map<string, string>()
function asset(file: string, format: string, extra: Partial<AssetDetail> = {}): AssetDetail {
  const entry = { id: file, path: file, name: path.basename(file), format, relations: { outgoing: [], incoming: [] }, ...extra } as AssetDetail
  assets.set(entry.id, entry)
  return entry
}

async function builtin(name: string) {
  const { ctx, plugin } = await loadPluginForTest(path.resolve(import.meta.dirname, '../../..', name), {
    library: { get: async id => assets.get(id) ?? null, filePath: async id => paths.get(id) ?? null }
  })
  afterAll(() => plugin?.deactivate?.())
  return ctx
}

it('exposes Chinese strings to existing job readers and English failures to other locales', async () => {
  const job = { id: 'validation', signal: new AbortController().signal, register: vi.fn(), progress: vi.fn() }
  for (const [name, source, english] of [
    ['gen-model', '模型候选数量必须为 1 或 2', 'Choose 1 or 2 model candidates.'],
    ['modeling', '没有给 ID 图', 'Provide an ID map.'],
    ['scene', '场景名字不能包含斜杠或反斜杠', 'Scene names cannot contain slashes or backslashes.']
  ] as const) {
    const creator = (await builtin(name)).registered.creators[0]!
    const error = await creator.run({ inputs: [], actor: 'user:test', params: { n: 3, name: 'a/b' } }, job).catch(e => e)
    expect(error).toBeInstanceOf(LocalizedError)
    expect(error.message).toBe(source)
    const stored = encodeMessage(messageOf(error))
    expect(messageSource(stored)).toBe(source)
    expect(localizeMessage(decodeMessage(stored), 'ja')).toBe(english)
  }
})

it('carries bilingual progress through all five blockout messages, including the library root', async () => {
  const color = '#E53935'
  const map = asset('箱{0}.png', 'image', {
    views: { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] },
    targetSize: { w: 1, h: 1, d: 1, from: 'design' }, fields: { 'bowerbird-modeling': { parts: [{ name: 'body', color }] } }
  })
  const target = asset('work/old.model.ts', 'model-source')
  // The same part in the front and side cells gives all three measurements.
  const png = await normalizeImagePng(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
    <path fill="${color}" d="M16 16h32v32H16z M80 16h32v32H80z"/></svg>`))
  paths.set(map.id, files.write('box.png', png))
  const creator = (await builtin('modeling')).registered.creators.find(c => c.id === 'blockout')!
  const messages = new Map<string, string>()
  for (const replace of [false, true]) for (const dryRun of [false, true]) {
    const job: JobContext = {
      id: 'block', signal: new AbortController().signal, register: vi.fn(), replaceAsset: vi.fn(),
      ...(replace ? { replaceAssetId: target.id } : {}),
      progress(_v, message) {
        const stored = encodeMessage(message!)
        messages.set(messageSource(stored), localizeMessage(decodeMessage(stored), 'ko'))
      }
    }
    await creator.run({ inputs: [{ role: 'id-map', asset: map }], params: { name: 'box' }, folder: '', dryRun, actor: 'user:test' }, job)
  }
  expect(Object.fromEntries(messages)).toEqual({
    '正在量 箱{0}.png': 'Measuring 箱{0}.png',
    '试运行：会在 根目录 生成 box.model.ts，1 个部件': 'Dry run. Would create box.model.ts in the library root with 1 part.',
    '已生成 box.model.ts：1 个部件': 'Created box.model.ts with 1 part.',
    '试运行：会替换 work/old.model.ts，1 个部件': 'Dry run. Would replace work/old.model.ts with 1 part.',
    '已替换 work/old.model.ts：1 个部件': 'Replaced work/old.model.ts with 1 part.'
  })
})

it('explains invalid parts and duplicate colors without translating the input values', async () => {
  const map = asset('bad.png', 'image', {
    targetSize: { w: 1, h: 1, d: 1, from: 'design' },
    fields: { 'bowerbird-modeling': { parts: [
      { name: 'lid.band', color: '#ABCDEF' }, { name: 'handle', color: '#abcdef' },
      { name: 'base.band', color: '#112233' }, { name: 'lid', color: '#223344' }, { name: 'base', color: 'bad{0}' }
    ] } }
  })
  const creator = (await builtin('modeling')).registered.creators[0]!
  const error = await creator.run({ inputs: [{ role: 'id-map', asset: map }], params: {}, actor: 'user:test' },
    { id: 'parts', signal: new AbortController().signal, progress: vi.fn(), register: vi.fn() }).catch(e => e)
  expect(error).toBeInstanceOf(LocalizedError)
  expect(error.message).toContain('颜色 #abcdef 和第 1 项重复')
  const en = error.errorI18n.translations.en
  expect(en).toContain('repeats color #abcdef from entry 1')
  expect(en).toContain('reuses “band” from lid.band')
  expect(en).toContain('lid) is already a group')
  expect(en).toContain('invalid color “bad{0}”')
})

it('retains the scene report, JSON and individual error details in previews and failures', async () => {
  const good = asset('chest.scene.json', 'scene')
  const bad = asset('bad.scene.json', 'scene')
  paths.set(good.id, files.write(good.path, JSON.stringify({ bowerbird: 'scene', version: 1, items: [{ name: 'Box{0}', file: 'box.glb' }] })))
  paths.set(bad.id, files.write(bad.path, '{oops'))
  const ctx = await builtin('scene')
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
  const old = asset('dock.scene.json', 'scene')
  const current = asset('done.scene.json', 'scene')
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
  const ctx = await builtin('scene')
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
