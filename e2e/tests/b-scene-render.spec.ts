import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '../helpers/test'
import { REPO, waitIdle, type Bowerbird } from '../helpers/server'
import { idOf, startBB } from '../helpers/b-server'
import { decodePng } from '../helpers/b-ui'
// @ts-expect-error — the sample generator is plain JS
import { writeStage } from '../../fixtures/scripts/generate-stage.mjs'

/**
 * scenes.md「出图」: `bb render` on the stage sample (fixtures/scripts/lib/stage.mjs), through the real command against
 * a real server, in a headless browser:
 *   - 不给参数就按场景: its look (dusk.lookdev.json), its size (640×360)
 *   - 出序列: range, shots in the order given, frames.json with the shot and camera of every frame
 *   - 一个字节不差: the same command twice, and a frame of a sequence against a single picture of that moment
 *   - the scene's changes reach only that scene; a version 1 scene as before; frames with range is refused
 */
let bb: Bowerbird
let tmp = ''

test.beforeAll(async () => {
  test.setTimeout(180_000)
  bb = await startBB({ library: 'empty' })
  const written: string[] = writeStage(bb.root)
  await bb.api.libraries.rescan(bb.lib)
  const end = Date.now() + 120_000
  for (;;) {
    const r = await bb.api.search(bb.lib, { limit: 1 } as never) as { total: number }
    if (r.total >= written.length) break
    if (Date.now() > end) throw new Error(`the stage sample was not registered (${r.total} of ${written.length})`)
    await new Promise(r => setTimeout(r, 300))
  }
  await waitIdle(bb, 120_000).catch(() => undefined)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-scene-render-'))
})
test.afterAll(async () => {
  await bb?.stop()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

interface Run { code: number; out: string; err: string }

/** `bb render …` (the built command, helpers/b-launch.mjs) against this server, in `cwd`. */
function render(args: string[], cwd = tmp): Promise<Run> {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(REPO, 'e2e/helpers/b-launch.mjs'), 'render', ...args], {
      cwd, env: { ...process.env, BOWERBIRD_URL: bb.url, BOWERBIRD_HOME: bb.home }, maxBuffer: 16 * 1024 * 1024, timeout: 280_000
    }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0
      resolve({ code, out: String(out), err: String(err) })
    })
  })
}

async function ok(args: string[], cwd = tmp): Promise<Run> {
  const r = await render(args, cwd)
  expect(r.err, `bb render ${args.join(' ')}`).toBe('')
  expect(r.code).toBe(0)
  return r
}

function size(file: string): { width: number; height: number } {
  const b = fs.readFileSync(file)
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

/** How many pixels two PNGs of one size differ in (for the message when their bytes do not match). */
function pixelsApart(a: string, b: string): number {
  const x = decodePng(fs.readFileSync(a)), y = decodePng(fs.readFileSync(b))
  if (x.width !== y.width || x.height !== y.height) return -1
  let n = 0
  for (let i = 0; i < x.data.length; i += x.channels) {
    for (let c = 0; c < x.channels; c++) if (x.data[i + c] !== y.data[i + c]) { n++; break }
  }
  return n
}

function sameBytes(a: string, b: string): void {
  const equal = fs.readFileSync(a).equals(fs.readFileSync(b))
  expect(equal, `${path.basename(a)} and ${path.basename(b)} differ in ${equal ? 0 : pixelsApart(a, b)} pixels`).toBe(true)
}

/** Some colour beyond the flat background: the scene was drawn. */
function drawn(file: string): boolean {
  const px = decodePng(fs.readFileSync(file))
  const first = px.data.subarray(0, 3)
  for (let i = 0; i < px.data.length; i += px.channels) {
    if (Math.abs(px.data[i]! - first[0]!) + Math.abs(px.data[i + 1]! - first[1]!) + Math.abs(px.data[i + 2]! - first[2]!) > 24) return true
  }
  return false
}

const frameFiles = (dir: string, stem: string) => fs.readdirSync(dir).filter(f => new RegExp(`^${stem}-\\d{3}\\.png$`).test(f)).sort()

test('no parameters: one picture as the scene says — its size and its look', async () => {
  test.setTimeout(300_000)
  const dir = fs.mkdtempSync(path.join(tmp, 'plain-'))
  const r = await ok(['stage/route.scene.json'], dir)
  const file = path.join(fs.realpathSync(dir), 'route-render.png')
  expect(fs.existsSync(file)).toBe(true)
  expect(size(file)).toEqual({ width: 640, height: 360 })
  expect(drawn(file)).toBe(true)
  // the corner is the look's colour background (#B7C4E0), not the clear colour: its shader compiled
  const px = decodePng(fs.readFileSync(file))
  const corner = [...px.data.subarray(0, px.channels)]
  if (px.channels === 4) expect(corner[3], 'corner alpha').toBe(255)
  expect(corner[2]!, `corner ${corner.join(',')}`).toBeGreaterThan(100)
  expect(r.out).toContain('dusk.lookdev.json')
  expect(r.out).toContain(file)
})

test('range=all: 72 frames with their shots and cameras; frame 30 is the single picture at 2.5 s; twice the same bytes', async () => {
  test.setTimeout(600_000)
  const a = fs.mkdtempSync(path.join(tmp, 'seq-a-'))
  const r = await ok(['stage/route.scene.json', '--param', 'range=all', '--out', path.join(a, 'route.png')])
  const files = frameFiles(a, 'route')
  expect(files).toHaveLength(72)
  expect(files[0]).toBe('route-000.png')
  expect(files[71]).toBe('route-071.png')
  expect(size(path.join(a, 'route-030.png'))).toEqual({ width: 640, height: 360 })
  expect(r.out).toContain('72')
  const list = JSON.parse(fs.readFileSync(path.join(a, 'route.frames.json'), 'utf8')) as {
    width: number; height: number; fps: number; frames: Array<{ file: string; index: number; time: number; shot?: string; camera?: string }>
    summary: { lines: string[]; data: Record<string, unknown> } | null
  }
  expect(list).toMatchObject({ width: 640, height: 360, fps: 12 })
  expect(list.frames).toHaveLength(72)
  expect(list.frames[30]).toEqual({ file: 'route-030.png', index: 30, time: 2.5, shot: '跟拍', camera: 'follow' })
  expect(list.frames[0]).toMatchObject({ time: 0, shot: '开场', camera: 'wide' })
  expect(list.frames[71]).toMatchObject({ shot: '码头', camera: 'dock' })
  expect(list.summary?.lines.join('\n')).toContain('dusk.lookdev.json')
  expect((list.summary?.data.shots as unknown[]).length).toBe(3)

  // a moment of the sequence alone
  await ok(['stage/route.scene.json', '--param', 'time=2.5', '--out', path.join(a, 'single.png')])
  sameBytes(path.join(a, 'route-030.png'), path.join(a, 'single.png'))

  // the same command again: every frame the same bytes
  const b = fs.mkdtempSync(path.join(tmp, 'seq-b-'))
  await ok(['stage/route.scene.json', '--param', 'range=all', '--out', path.join(b, 'route.png')])
  expect(frameFiles(b, 'route')).toEqual(files)
  for (const f of files) sameBytes(path.join(a, f), path.join(b, f))
  // the frames move: the walker walks, the shots cut
  expect(fs.readFileSync(path.join(a, 'route-000.png')).equals(fs.readFileSync(path.join(a, 'route-023.png')))).toBe(false)
})

test('shots in the order given: 码头 then 开场, 18 + 24 frames', async () => {
  test.setTimeout(300_000)
  const dir = fs.mkdtempSync(path.join(tmp, 'shots-'))
  await ok(['stage/route.scene.json', '--params', JSON.stringify({ shot: ['码头', '开场'] }), '--out', path.join(dir, 'route.png')])
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'route.frames.json'), 'utf8')) as { frames: Array<{ time: number; shot?: string; camera?: string }> }
  expect(frameFiles(dir, 'route')).toHaveLength(18 + 24)
  expect(list.frames).toHaveLength(18 + 24)
  expect(list.frames.slice(0, 18).every(f => f.shot === '码头' && f.camera === 'dock')).toBe(true)
  expect(list.frames.slice(18).every(f => f.shot === '开场' && f.camera === 'wide')).toBe(true)
  expect(list.frames[0]!.time).toBe(4.5)
  expect(list.frames[18]!.time).toBe(0)
})

test('a scene\'s look changes only that scene: twin-a differs from twin-b until its lights go', async () => {
  test.setTimeout(300_000)
  const dir = fs.mkdtempSync(path.join(tmp, 'twins-'))
  const a = path.join(dir, 'a.png'), b = path.join(dir, 'b.png'), a2 = path.join(dir, 'a2.png')
  await ok(['stage/twin-a.scene.json', '--param', 'camera=main', '--size', '400x300', '--out', a])
  await ok(['stage/twin-b.scene.json', '--param', 'camera=main', '--size', '400x300', '--out', b])
  expect(fs.readFileSync(a).equals(fs.readFileSync(b))).toBe(false)

  // twin-a without its lights: the base as twin-b has it
  const file = path.join(bb.root, 'stage/twin-a.scene.json')
  const id = await idOf(bb, 'stage/twin-a.scene.json')
  const before = (await bb.api.assets.get(bb.lib, id)).hash
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { lookdev: Record<string, unknown> }
  delete doc.lookdev.lights
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
  await bb.api.libraries.rescan(bb.lib)
  await expect.poll(async () => (await bb.api.assets.get(bb.lib, id)).hash, { timeout: 60_000 }).not.toBe(before)
  await ok(['stage/twin-a.scene.json', '--param', 'camera=main', '--size', '400x300', '--out', a2])
  sameBytes(a2, b)
})

test('a version 1 scene renders as before', async () => {
  test.setTimeout(300_000)
  const dir = fs.mkdtempSync(path.join(tmp, 'still-'))
  await ok(['stage/still.scene.json', '--param', 'camera=main'], dir)
  const file = path.join(dir, 'still-main.png')
  expect(size(file)).toEqual({ width: 1024, height: 1024 })
  expect(drawn(file)).toBe(true)
})

test('frames with range is refused, exit 1', async () => {
  const r = await render(['stage/route.scene.json', '--param', 'frames=3', '--param', 'range=all'])
  expect(r.code).toBe(1)
  expect(r.err).toContain('frames 不能和 range、shot 同时给')
})
