/**
 * The upgrade action `bowerbird.scene:upgrade` (scene-plugin.md「升级动作」): preview lists the changes and the size of
 * each result (the whole file only with `showJson`) and writes nothing; with `confirm` the action still writes
 * nothing itself — it returns the version 3 content as `replace` entries, which the kernel commits as「替换内容」
 * (closeout D2; packages/core action-replace.test.ts); version 3 files are skipped; a shot's change becomes step keys
 * that end in null (nothing is lost).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ActionResult } from '@bowerbird/plugin-sdk'
import { localizeMessage, messageSource } from '@bowerbird/schema'
import { readScene } from '../shared/read'
import { describeUpgrade, type LegacySceneJson } from '../shared/v3/index'
import { placeAction } from '../server/place'
import { indexObjects } from '../shared/v3/paths'
import { modelObject } from '../web/viewer/writer'
import { upgradeAction, planUpgrade } from '../server/upgrade'
import { modelSettings } from '../server/settings'
import { loadScene } from '../server/scene'
import type { SceneHandlerContext } from '../server/scene'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-scene-upgrade-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const lookdev = {
  bowerbird: 'lookdev', version: 1, name: 'day', coordinates: 'gltf',
  lights: [{ id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2, direction: [0, -1, 0] }],
  shading: { default: { shader: 'pbr', params: {} }, rules: [] },
  post: { steps: [] },
  background: { type: 'color', color: '#112233' }
}
const lookFile = path.join(dir, 'day.lookdev.json')
fs.writeFileSync(lookFile, JSON.stringify(lookdev))

const v2 = (set: Record<string, unknown> = { 'background.color': '#FF0000' }): Record<string, unknown> => ({
  bowerbird: 'scene', version: 2, name: 'dock', coordinates: 'gltf',
  lookdev: { base: '../look/day.lookdev.json', lights: [], set: {} },
  items: [{ name: 'boy', file: 'models/boy.glb' }],
  cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] }, side: { position: [4, 2, 0], target: [0, 0, 0] } },
  timeline: {
    duration: 8, fps: 30, tracks: [],
    shots: [
      { name: 'a', camera: 'main', from: 0, to: 2, set },
      { name: 'b', camera: 'main', from: 2, to: 4 },
      { name: 'c', camera: 'side', from: 4, to: 6 }
    ]
  }
})

const lib = {
  getByPath: async (p: string) => (p === 'look/day.lookdev.json' ? { id: 'look' } : null),
  filePath: async (id: string) => (id === 'look' ? lookFile : files.get(id) ?? null)
}
const files = new Map<string, string>()
const ctx: SceneHandlerContext = { library: lib as never, settings: modelSettings({ settingsOf: () => ({}) }), components: () => [] }
const action = upgradeAction(ctx)
const actx = { actor: 'test', log: { debug() {}, info() {}, warn() {}, error() {} }, signal: new AbortController().signal }

/** What the kernel does with the result's `replace` entries (here: write the bytes to the file). */
function commit(r: ActionResult): void {
  for (const e of r.replace ?? []) fs.writeFileSync(files.get(e.id)!, e.data)
}

let n = 0
function sceneFile(content: unknown): { id: string; path: string; name: string; format: string; abs: string; bmeta: string } {
  const id = `id${n++}`
  const name = `${id}.scene.json`
  const abs = path.join(dir, name)
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  const bmeta = `${abs}.bmeta`
  fs.writeFileSync(bmeta, JSON.stringify({ id, note: 'keep' }))
  files.set(id, abs)
  return { id, path: `scenes/${name}`, name, format: 'scene', abs, bmeta }
}

describe('availability', () => {
  it('applies to scene assets only', () => {
    expect(action.id).toBe('upgrade')
    expect(action.appliesTo([{ format: 'scene' }] as never)).toBe(true)
    expect(action.appliesTo([{ format: 'scene' }, { format: 'image' }] as never)).toBe(false)
    expect(action.appliesTo([{ format: 'scene', flags: ['missing'] }] as never)).toBe(false)
    expect(action.appliesTo([])).toBe(false)
  })
})

describe('preview (no confirm)', () => {
  it('lists the changes and the size of the result, writes nothing and hands nothing to write', async () => {
    const f = sceneFile(v2())
    const before = fs.readFileSync(f.abs, 'utf8')
    const r = await action.run([f] as never, undefined, actx)
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
    expect(r.replace).toBeUndefined()
    const message = messageSource(r.message!)
    expect(message).toContain('预览，没有写任何文件')
    expect(localizeMessage(r.message!, 'en')).toContain('Upgrade to version 3 (preview). No files were written.')
    expect(message).toContain(`${f.path}（version 2 → 3）`)
    // the heading once per file, not again as the first change line (C4)
    expect(message.split('version 2 → 3').length - 1).toBe(1)
    expect(message).toMatch(/升级后 \d+(\.\d)? (字节|KB)，\d+ 行/)
    expect(message).toContain('分镜')
    // the whole file only when asked for (finding 16)
    expect(message).not.toContain('升级后的完整内容')
    expect(message).not.toContain('"version": 3')
    // `{ confirm: false }` is the same
    const again = await action.run([f] as never, { confirm: false }, actx)
    expect(messageSource(again.message!)).toBe(message)
  })

  it('showJson: the whole upgraded file too, still nothing written', async () => {
    const f = sceneFile(v2())
    const before = fs.readFileSync(f.abs, 'utf8')
    const r = await action.run([f] as never, { showJson: true }, actx)
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
    expect(r.replace).toBeUndefined()
    const message = messageSource(r.message!)
    expect(message).toContain('升级后的完整内容')
    expect(message).toContain('"version": 3')
    expect(Object.keys((action.params as { properties: object }).properties)).toEqual(['confirm', 'showJson'])
  })

  it('the lines are the ones describeUpgrade gives; a shot set becomes step keys ending in null', async () => {
    const f = sceneFile(v2())
    const s = await loadScene(ctx, { path: f.path, name: f.name, absPath: f.abs, read: async () => fs.readFileSync(f.abs) })
    const plan = planUpgrade(f.path, s, ctx)
    expect(plan.status).toBe('preview')
    expect(plan.fromVersion).toBe(2)
    expect(plan.lines).toEqual(describeUpgrade(v2() as LegacySceneJson, 2).slice(1))
    expect(plan.lines).not.toContain('version 2 → 3')
    // the shot's change holds while the shot plays (version 2), then null hands the value back to the look
    const doc = JSON.parse(plan.json!)
    const volume = doc.objects.find((o: { name: string }) => o.name === '画面')
    expect(volume.components.volume.lookdev).toBe('../look/day.lookdev.json')
    expect(doc.timeline.tracks).toContainEqual({
      object: '画面', component: 'volume', property: 'background.color', interp: 'step',
      keys: [{ t: 0, value: '#FF0000' }, { t: 2, value: null }]
    })
  })
})

describe('confirm', () => {
  it('hands the version 3 content to the kernel and writes nothing itself; committed, it reads back as the same scene', async () => {
    const f = sceneFile(v2())
    const before = fs.readFileSync(f.abs, 'utf8')
    const meta = fs.readFileSync(f.bmeta, 'utf8')
    const r = await action.run([f] as never, { confirm: true }, actx)
    // the action did not touch the folder
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
    expect(r.replace).toHaveLength(1)
    expect(r.replace![0]).toMatchObject({ id: f.id, note: { source: '升级到 version 3（原来是 version 2）', translations: { en: 'Upgraded from version 2 to version 3' } } })
    // the hash of the bytes the action read: the kernel writes only while the file is still those (C5)
    expect(r.replace![0]!.ifHash).toBe('sha256:' + createHash('sha256').update(fs.readFileSync(f.abs)).digest('hex'))
    const message = messageSource(r.message!)
    expect(message).toContain(`写回 ${f.path}（version 2 → 3）`)
    expect(message).not.toContain('升级后的完整内容')
    commit(r)
    const text = fs.readFileSync(f.abs, 'utf8')
    const written = JSON.parse(text)
    expect(written.version).toBe(3)
    expect(fs.readFileSync(f.bmeta, 'utf8')).toBe(meta)
    expect(text.endsWith('\n')).toBe(true)
    // the same picture as the version 2 file reads as
    const old = readScene(v2(), f.path)
    expect(readScene(written, f.path).doc).toEqual(old.doc)
  })

  it('upgrades a version 1 file', async () => {
    const f = sceneFile({ bowerbird: 'scene', version: 1, items: [{ file: 'models/boy.glb' }], cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } } })
    commit(await action.run([f] as never, { confirm: true }, actx))
    const written = JSON.parse(fs.readFileSync(f.abs, 'utf8'))
    expect(written.version).toBe(3)
    expect(written.objects.map((o: { name: string }) => o.name)).toEqual(['boy', '镜头'])
  })

  it('a version 3 file is skipped with a line saying so, and is not handed over', async () => {
    const f = sceneFile({ bowerbird: 'scene', version: 3, objects: [{ name: 'a', components: { model: { file: 'a.glb' } } }] })
    const r = await action.run([f] as never, { confirm: true }, actx)
    const message = messageSource(r.message!)
    expect(message).toContain(`跳过 ${f.path}`)
    expect(message).toContain('已经是 version 3')
    expect(r.replace).toBeUndefined()
  })

  it('several files: each is handled on its own, a broken one is reported and does not stop the rest', async () => {
    const good = sceneFile(v2())
    const bad = sceneFile('{ not json')
    const v3 = sceneFile({ bowerbird: 'scene', version: 3, objects: [] })
    const r = await action.run([good, bad, v3] as never, { confirm: true }, actx)
    const message = messageSource(r.message!)
    expect(message).toContain(`写回 ${good.path}`)
    expect(message).toContain(`失败 ${bad.path}`)
    expect(message).toContain(`跳过 ${v3.path}`)
    expect(r.replace!.map(e => e.id)).toEqual([good.id])
    commit(r)
    expect(JSON.parse(fs.readFileSync(good.abs, 'utf8')).version).toBe(3)
    expect(fs.readFileSync(bad.abs, 'utf8')).toBe('{ not json')
  })

  it('fails when every file fails, with the reasons', async () => {
    const bad = sceneFile('{ not json')
    await expect(action.run([bad] as never, { confirm: true }, actx)).rejects.toThrow(/失败[\s\S]*不是合法的 JSON/)
  })

  it('the action\'s source does not write files (the kernel does)', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../server/upgrade.ts'), 'utf8')
    expect(src).not.toMatch(/writeFile|appendFile|createWriteStream|\.rename\(/)
  })
})

describe('a shot change on a path the base does not name', () => {
  // no base value is needed any more: the shot's end is a null key, whatever the base holds
  it('is carried over like any other, with no parameter to accept a loss', async () => {
    const f = sceneFile(v2({ 'bloom.threshold': 0.5 }))
    const r = await action.run([f] as never, { confirm: true }, actx)
    expect(messageSource(r.message!)).toContain(`写回 ${f.path}`)
    commit(r)
    const written = JSON.parse(fs.readFileSync(f.abs, 'utf8'))
    expect(written.timeline.tracks).toContainEqual({ object: '画面', component: 'volume', property: 'bloom.threshold', interp: 'step', keys: [{ t: 0, value: 0.5 }, { t: 2, value: null }] })
    expect(Object.keys((action.params as { properties: object }).properties)).not.toContain('acceptLoss')
  })
})

describe('place models', () => {
  const place = placeAction(ctx)
  const models = ['props/tree.glb', 'scenes/tree.fbx'].map(path => ({ path, format: 'model' }))
  it.each([1, 2])('adds %i models exactly as the outline does and guards the original bytes', async count => {
    const doc = { bowerbird: 'scene', version: 3, coordinates: 'gltf', objects: [{ name: 'tree' }] }
    const target = sceneFile(doc)
    expect(place.appliesTo(models as never)).toBe(true)
    expect(place.appliesTo([...models, target] as never)).toBe(false)
    const selection = models.slice(0, count)
    const result = await place.run(selection as never, null, { ...actx, target: target as never })
    for (const model of selection) doc.objects.push(modelObject(indexObjects(doc), target.path, model.path))
    const write = result.replace![0]!
    expect(localizeMessage(write.note!, 'en')).toBe(count === 1 ? 'Added to scene: tree 2' : 'Added to scene: tree 2, tree 3')
    expect(messageSource(write.note!)).toBe(count === 1 ? '放进场景：tree 2' : '放进场景：tree 2、tree 3')
    expect(write.id).toBe(target.id)
    expect(JSON.parse(String(write.data))).toEqual(doc)
    expect(doc.objects.at(-1)!.name).toBe('tree ' + (count + 1))
    expect(messageSource(result.message!)).toContain(target.name)
    const fingerprint = () => 'sha256:' + createHash('sha256').update(fs.readFileSync(target.abs)).digest('hex')
    expect(write.ifHash).toBe(fingerprint())
    fs.writeFileSync(target.abs, 'changed')
    expect(write.ifHash).not.toBe(fingerprint())
  })
  it('keeps both languages for large selections', async () => {
    const target = sceneFile({ bowerbird: 'scene', version: 3, objects: [] })
    const run = (locale: 'en' | 'zh-CN') => place.run([...models, ...models] as never, null, { ...actx, locale, target: target as never })
    const note = (await run('en')).replace![0]!.note!
    expect(messageSource(note)).toBe('放进场景：tree 等 4 个模型')
    expect(localizeMessage(note, 'en')).toBe('Added 4 models to the scene, including tree')
  })
  it('rejects an oversized scene before parsing', async () => {
    const target = sceneFile('{}')
    fs.truncateSync(target.abs, 4 * 1024 * 1024 + 1)
    await expect(place.run(models as never, null, { ...actx, target: target as never })).rejects.toThrow('超过大小上限')
  })
  it.each([1, 2])('rejects version %i without replacing the scene', async version => {
    const target = sceneFile(version === 2 ? v2() : {
      bowerbird: 'scene', version, items: [{ file: 'models/boy.glb' }], cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } }
    })
    await expect(place.run(models as never, null, { ...actx, target: target as never }))
      .rejects.toMatchObject({ retryable: false, message: expect.stringContaining('升级') })
  })
})
