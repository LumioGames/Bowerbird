/**
 * The upgrade action `bowerbird.scene:upgrade` (scene-plugin.md「升级动作」): preview lists the changes and writes
 * nothing; with `confirm` the file is rewritten as version 3 and nothing else (the `.bmeta` and the id stay);
 * version 3 files are skipped; a file that would lose a shot's change is not written unless that is accepted.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readScene } from '../shared/read'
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
  it('lists the changes and the whole upgraded file, and writes nothing', async () => {
    const f = sceneFile(v2())
    const before = fs.readFileSync(f.abs, 'utf8')
    const r = await action.run([f] as never, undefined, actx)
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
    expect(r.message).toContain('预览，没有写任何文件')
    expect(r.message).toContain(`${f.path}（version 2 → 3）`)
    expect(r.message).toContain('version 2 → 3')
    expect(r.message).toContain('升级后的完整内容')
    expect(r.message).toContain('"version": 3')
    expect(r.message).toContain('分镜')
    // `{ confirm: false }` is the same
    const again = await action.run([f] as never, { confirm: false }, actx)
    expect(again.message).toBe(r.message)
  })

  it('the lines are the ones describeUpgrade gives, with the base value looked up from the library', async () => {
    const f = sceneFile(v2())
    const s = await loadScene(ctx, { path: f.path, name: f.name, absPath: f.abs, read: async () => fs.readFileSync(f.abs) })
    const plan = planUpgrade(f.path, s, ctx)
    expect(plan.status).toBe('preview')
    expect(plan.fromVersion).toBe(2)
    expect(plan.lines[0]).toBe('version 2 → 3')
    expect(plan.unresolved).toBeUndefined()
    // main appears in shots with different changes, so they became step keys on the global volume, going back to the base's own value
    const doc = JSON.parse(plan.json!)
    const volume = doc.objects.find((o: { name: string }) => o.name === '画面')
    expect(volume.components.volume.lookdev).toBe('../look/day.lookdev.json')
    expect(doc.timeline.tracks).toContainEqual({
      object: '画面', component: 'volume', property: 'background.color', interp: 'step',
      keys: [{ t: 0, value: '#FF0000' }, { t: 2, value: '#112233' }]
    })
  })
})

describe('confirm', () => {
  it('writes version 3, reads back as the same scene, and leaves the .bmeta alone', async () => {
    const f = sceneFile(v2())
    const meta = fs.readFileSync(f.bmeta, 'utf8')
    const r = await action.run([f] as never, { confirm: true }, actx)
    expect(r.message).toContain(`已升级 ${f.path}（version 2 → 3）`)
    expect(r.message).not.toContain('升级后的完整内容')
    const written = JSON.parse(fs.readFileSync(f.abs, 'utf8'))
    expect(written.version).toBe(3)
    expect(fs.readFileSync(f.bmeta, 'utf8')).toBe(meta)
    expect(fs.readFileSync(f.abs, 'utf8').endsWith('\n')).toBe(true)
    // the same picture as the version 2 file reads as
    const before = readScene(v2(), f.path, { baseValue: (_l, p) => (p === 'background.color' ? '#112233' : undefined) })
    expect(readScene(written, f.path).doc).toEqual(before.doc)
  })

  it('upgrades a version 1 file', async () => {
    const f = sceneFile({ bowerbird: 'scene', version: 1, items: [{ file: 'models/boy.glb' }], cameras: { main: { position: [0, 2, 5], target: [0, 0, 0] } } })
    await action.run([f] as never, { confirm: true }, actx)
    const written = JSON.parse(fs.readFileSync(f.abs, 'utf8'))
    expect(written.version).toBe(3)
    expect(written.objects.map((o: { name: string }) => o.name)).toEqual(['boy', '镜头'])
  })

  it('a version 3 file is skipped with a line saying so, and is not touched', async () => {
    const f = sceneFile({ bowerbird: 'scene', version: 3, objects: [{ name: 'a', components: { model: { file: 'a.glb' } } }] })
    const before = fs.readFileSync(f.abs, 'utf8')
    const r = await action.run([f] as never, { confirm: true }, actx)
    expect(r.message).toContain(`跳过 ${f.path}`)
    expect(r.message).toContain('已经是 version 3')
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
  })

  it('several files: each is handled on its own, a broken one is reported and does not stop the rest', async () => {
    const good = sceneFile(v2())
    const bad = sceneFile('{ not json')
    const v3 = sceneFile({ bowerbird: 'scene', version: 3, objects: [] })
    const r = await action.run([good, bad, v3] as never, { confirm: true }, actx)
    expect(r.message).toContain(`已升级 ${good.path}`)
    expect(r.message).toContain(`失败 ${bad.path}`)
    expect(r.message).toContain(`跳过 ${v3.path}`)
    expect(JSON.parse(fs.readFileSync(good.abs, 'utf8')).version).toBe(3)
    expect(fs.readFileSync(bad.abs, 'utf8')).toBe('{ not json')
  })

  it('fails when every file fails, with the reasons', async () => {
    const bad = sceneFile('{ not json')
    await expect(action.run([bad] as never, { confirm: true }, actx)).rejects.toThrow(/失败[\s\S]*不是合法的 JSON/)
  })
})

describe('a change that cannot be carried over', () => {
  // the base has no `bloom.threshold`, so the value to go back to after the shot is unknown
  const lossy = () => v2({ 'bloom.threshold': 0.5 })

  it('the preview says so, and confirm leaves the file alone unless the loss is accepted', async () => {
    const f = sceneFile(lossy())
    const before = fs.readFileSync(f.abs, 'utf8')
    const preview = await action.run([f] as never, {}, actx)
    expect(preview.message).toContain('这一项没有带过去')
    const refused = await action.run([f] as never, { confirm: true }, actx)
    expect(refused.message).toContain(`跳过 ${f.path}`)
    expect(refused.message).toContain('没有写')
    expect(fs.readFileSync(f.abs, 'utf8')).toBe(before)
    const accepted = await action.run([f] as never, { confirm: true, acceptLoss: true }, actx)
    expect(accepted.message).toContain(`已升级 ${f.path}`)
    expect(JSON.parse(fs.readFileSync(f.abs, 'utf8')).version).toBe(3)
  })
})
