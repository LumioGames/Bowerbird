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

async function builtin() {
  const { ctx, plugin } = await loadPluginForTest(path.resolve(import.meta.dirname, '../../..'), {
    library: { get: async id => assets.get(id) ?? null, filePath: async id => paths.get(id) ?? null }
  })
  afterAll(() => plugin?.deactivate?.(ctx))
  return ctx
}

it('exposes the original validation error and stores its English translation', async () => {
  const job = { id: 'validation', signal: new AbortController().signal, register: vi.fn(), progress: vi.fn() }
  const creator = (await builtin()).registered.creators[0]!
  const error = await creator.run({ inputs: [], actor: 'user:test', params: {} }, job).catch(e => e)
  expect(error).toBeInstanceOf(LocalizedError)
  expect(error.message).toBe('没有给 ID 图')
  const stored = encodeMessage(messageOf(error))
  expect(messageSource(stored)).toBe('没有给 ID 图')
  expect(localizeMessage(decodeMessage(stored), 'ja')).toBe('Provide an ID map.')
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
  const creator = (await builtin()).registered.creators.find(c => c.id === 'blockout')!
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
  const creator = (await builtin()).registered.creators[0]!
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
