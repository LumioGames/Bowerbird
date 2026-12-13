import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '../helpers/test'
import { REPO, type Bowerbird } from '../helpers/server'
import { idOf } from '../helpers/b-server'
import { browseFolder, decodePng } from '../helpers/b-ui'
import { startModeling } from '../helpers/m-modeling'

/**
 * modeling-plugin.md「给 Agent 的」(ADR-123) and the grid thumbnail of a model source (ADR-114), on the modeling sample
 * (helpers/m-modeling.ts), through the real command against a real server, in a headless browser:
 *   - bb render: the sheet at 1536 × 1024 in the preview look, the four orthographic views on one ground, the report's
 *     parts, nothing in the library written; one view with a pick (pick=512,512 on the command line) says which part
 *     is under the pixel; p.* are the run's values; shading=id is flat colours; step replays; a parameter it does not
 *     know is refused;
 *   - escape.model.ts: the run's sentence with its line, all three ways out stopped; pointed at a server of the test's
 *     own, nothing reaches it from the command's browser either (ADR-127), for render and build;
 *   - thumbnails: the stool gets one; runaway and escape end failed, are not tried again, and nothing stays processing;
 *   - bb build with a parameter is refused (ADR-129); three times without: registered with its source relation (role
 *     model-source), unchanged, replaced.
 */
const STOOL = 'modeling/stool.model.ts'
const ESCAPE = 'modeling/escape.model.ts'
const RUNAWAY = 'modeling/runaway.model.ts'
const ESCAPE_CLI = 'modeling/escape-cli.model.ts'
const GLB = 'modeling/stool.glb'

let bb: Bowerbird
let tmp = ''

test.beforeAll(async () => {
  test.setTimeout(240_000)
  bb = await startModeling()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-modeling-render-'))
})
test.afterAll(async () => {
  await bb?.stop()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

interface Run { code: number; out: string; err: string }

/** `bb <command> …` (the built command, helpers/b-launch.mjs) against this server, in the temp folder. */
function bbRun(command: 'render' | 'build', args: string[]): Promise<Run> {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(REPO, 'e2e/helpers/b-launch.mjs'), command, ...args], {
      cwd: tmp, env: { ...process.env, BOWERBIRD_URL: bb.url, BOWERBIRD_HOME: bb.home }, maxBuffer: 16 * 1024 * 1024, timeout: 280_000
    }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0
      resolve({ code, out: String(out), err: String(err) })
    })
  })
}

async function ok(command: 'render' | 'build', args: string[]): Promise<Run> {
  const r = await bbRun(command, args)
  expect(r.err, `bb ${command} ${args.join(' ')}`).toBe('')
  expect(r.code).toBe(0)
  return r
}

interface RenderJson {
  width: number
  height: number
  summary: { lines: string[]; data: Record<string, any>; warnings: string[] }
}

/** `bb render <args> --json --out <file>`: the printed JSON, and the picture's file. */
async function renderJson(args: string[], file: string): Promise<{ json: RenderJson; file: string }> {
  const out = path.join(tmp, file)
  const r = await ok('render', [...args, '--json', '--out', out])
  return { json: JSON.parse(r.out) as RenderJson, file: out }
}

function size(file: string): { width: number; height: number } {
  const b = fs.readFileSync(file)
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

/** Every file under the library folder (but the library's own `.bowerbird/` data) with its modification time. */
function listing(): Array<[string, number]> {
  const out: Array<[string, number]> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      const rel = path.relative(bb.root, full).split(path.sep).join('/')
      if (rel === '.bowerbird') continue
      if (e.isDirectory()) walk(full)
      else out.push([rel, fs.statSync(full).mtimeMs])
    }
  }
  walk(bb.root)
  return out.sort((a, b) => a[0].localeCompare(b[0]))
}

/** The distinct colours of the pixels that are not the background (the first pixel). */
function colours(file: string): Set<string> {
  const px = decodePng(fs.readFileSync(file))
  const key = (i: number) => Array.from(px.data.subarray(i, i + px.channels)).join(',')
  const background = key(0)
  const seen = new Set<string>()
  for (let i = 0; i < px.data.length; i += px.channels) {
    const k = key(i)
    if (k !== background) seen.add(k)
  }
  return seen
}

/** The colour (r, g, b) of the pixel at (x, y). */
function pixelAt(px: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number] {
  const i = (y * px.width + x) * px.channels
  return [px.data[i]!, px.data[i + 1]!, px.data[i + 2]!]
}

const near = (a: readonly number[], b: readonly number[], tolerance = 2) => a.every((v, k) => Math.abs(v - b[k]!) <= tolerance)

/** Some pixel with the warm colour of the oak material (red well above blue): the preview look drew the stool. */
function oakSeen(file: string): boolean {
  const px = decodePng(fs.readFileSync(file))
  for (let i = 0; i < px.data.length; i += px.channels) {
    const [r, g, b] = [px.data[i]!, px.data[i + 1]!, px.data[i + 2]!]
    if (r - b > 60 && r > g && g > b) return true
  }
  return false
}

/** A server on 127.0.0.1 that answers every request with 204 (CORS open) and counts them (as tests/m-modeling-sandbox.spec.ts). */
async function countingServer(): Promise<{ url: string; count: () => number; close: () => Promise<void> }> {
  let n = 0
  const server = http.createServer((_req, res) => {
    n++
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*' })
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    count: () => n,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  }
}

function expectAllStopped(sentence: string): void {
  expect(sentence).toContain('XMLHttpRequest 拦住了')
  expect(sentence).toContain('importScripts 拦住了')
  expect(sentence).toContain('读 self.parent.document 拦住了')
  expect(sentence).not.toContain('没拦住')
  expect(sentence).not.toContain('断网没有生效')
}

test('render, no parameters: the sheet at 1536 × 1024 in the preview look; the report lists seat and leg; nothing in the library is written', async () => {
  test.setTimeout(300_000)
  const before = listing()
  const { json, file } = await renderJson([STOOL], 'stool-sheet.png')
  expect([json.width, json.height]).toEqual([1536, 1024])
  expect(size(file)).toEqual({ width: 1536, height: 1024 })
  expect(oakSeen(file), 'the oak seat and leg in the preview look').toBe(true)
  const parts = (json.summary.data.parts as Array<{ path: string }>).map(p => p.path)
  expect(parts).toEqual(expect.arrayContaining(['seat', 'leg']))
  expect(json.summary.lines[0]).toBe('总尺寸：宽 0.3200 × 高 0.4500 × 深 0.3200 米')
  expect(json.summary.data.checks).toEqual({ floating: [], intersecting: [] })
  expect(listing()).toEqual(before)

  // the orthographic views draw the look without its background, all on the same ground: at (470, 100) inside each
  // 512 × 512 cell there is no stool, ruler or title; the perspective view keeps the look's background there
  const px = decodePng(fs.readFileSync(file))
  const cells = { front: [0, 0], side: [512, 0], back: [0, 512], top: [512, 512], persp: [1024, 0] } as const
  const at = Object.fromEntries(Object.entries(cells).map(([k, [x, y]]) => [k, pixelAt(px, x + 470, y + 100)])) as Record<keyof typeof cells, [number, number, number]>
  for (const k of ['side', 'back', 'top'] as const) expect(near(at[k], at.front), `${k} ${at[k]} against front ${at.front}`).toBe(true)
  expect(near(at.persp, at.front), `persp ${at.persp} against front ${at.front}`).toBe(false)
})

test('render view=front with a pick: one view at 1024 × 1024, and the report says which part is under the pixel and where in the source', async () => {
  test.setTimeout(300_000)
  const { json, file } = await renderJson([STOOL, '--param', 'view=front', '--param', 'pick=512,512'], 'stool-front-pick.png')
  expect(size(file)).toEqual({ width: 1024, height: 1024 })
  const pick = json.summary.data.pick as { part: string; site: { file: string; line: number } | null }
  expect(pick.part).toBeTruthy()
  expect(pick.site?.file).toBe(STOOL)
  expect(json.summary.lines.at(-1)).toMatch(new RegExp(`^\\(512, 512\\) 是 ${pick.part} 的 .+，${STOOL.replace(/\./g, '\\.')}:\\d+$`))
})

test('render p.height=0.5: the run takes the value, the report\'s height is 0.5', async () => {
  test.setTimeout(300_000)
  const { json } = await renderJson([STOOL, '--param', 'p.height=0.5'], 'stool-h05.png')
  expect(json.summary.data.size.h).toBe(0.5)
})

test('render shading=id view=front: two flat colours besides the background, one for each part', async () => {
  test.setTimeout(300_000)
  const { file } = await renderJson([STOOL, '--param', 'shading=id', '--param', 'view=front'], 'stool-id.png')
  expect(colours(file).size).toBe(2)
})

test('render step=2: replayed up to step=2 (step 3 in the editor), only the seat so far, no checks', async () => {
  test.setTimeout(300_000)
  const { json } = await renderJson([STOOL, '--param', 'step=2', '--param', 'view=persp'], 'stool-step2.png')
  expect((json.summary.data.parts as Array<{ path: string }>).map(p => p.path)).toEqual(['seat'])
  expect(json.summary.data.checks).toBeNull()
  expect(json.summary.lines.at(-1)).toBe('回放到 step=2（界面上的第 3 步），没有做悬空和穿插检查')
})

test('render refuses a parameter or value it does not know, saying what it may be', async () => {
  test.setTimeout(300_000)
  const view = await bbRun('render', [STOOL, '--param', 'view=iso'])
  expect(view.code).toBe(1)
  expect(view.err).toContain('参数 view 只能是 sheet、front、side、back、top、persp，实际是 iso')
  const step = await bbRun('render', [STOOL, '--param', 'step=7'])
  expect(step.code).toBe(1)
  expect(step.err).toContain('这份源一共 7 步，step 只能是 0 到 6')
})

test('render escape.model.ts: exit 1, the sentence with its line, all three ways out stopped', async () => {
  test.setTimeout(300_000)
  const r = await bbRun('render', [ESCAPE])
  expect(r.code).toBe(1)
  expect(r.err).toMatch(/modeling\/escape\.model\.ts:\d+:\d+ /)
  expectAllStopped(r.err)
})

test('the command\'s own browser is offline too: escape pointed at a counting server, render and build reach nothing', async () => {
  test.setTimeout(300_000)
  const probe = await countingServer()
  try {
    const text = fs.readFileSync(path.join(REPO, 'packages/modeling-kernel/fixtures/escape.model.ts'), 'utf8')
    expect(text).toContain('http://bowerbird.invalid')
    fs.writeFileSync(path.join(bb.root, ESCAPE_CLI), text.split('http://bowerbird.invalid').join(probe.url))
    await bb.api.libraries.rescan(bb.lib)
    await expect.poll(async () => idOf(bb, ESCAPE_CLI).catch(() => null), { timeout: 60_000, intervals: [300] }).not.toBeNull()

    const render = await bbRun('render', [ESCAPE_CLI])
    expect(render.code).toBe(1)
    expectAllStopped(render.err)
    await new Promise(r => setTimeout(r, 1000))
    expect(probe.count(), 'requests from the command\'s sandbox that reached the counting server').toBe(0)

    const build = await bbRun('build', [ESCAPE_CLI])
    expect(build.code).toBe(1)
    expectAllStopped(build.err)
    await new Promise(r => setTimeout(r, 1000))
    expect(probe.count(), 'requests from the build that reached the counting server').toBe(0)

    const own = await fetch(probe.url + '/escape-probe?from-the-test')
    expect(own.status).toBe(204)
    expect(probe.count(), 'the counting server counts').toBe(1)
  } finally {
    await probe.close()
  }
})

test('thumbnails: the stool gets one with its size and parts; runaway and escape end failed, are not tried again, nothing stays processing', async ({ page }) => {
  test.setTimeout(360_000)
  // the page's render worker draws thumbnails: keep a page open on the folder
  await browseFolder(page, bb, 'modeling')
  const stool = await idOf(bb, STOOL)
  await expect.poll(async () => {
    const a = await bb.api.assets.get(bb.lib, stool)
    return a.thumbState === 'ready' && a.thumbnail ? 'ready' : `${STOOL}: ${a.thumbState}`
  }, { timeout: 150_000, intervals: [500, 1000, 2000] }).toBe('ready')
  const tech = (await bb.api.assets.get(bb.lib, stool)).tech ?? {}
  expect(tech).toMatchObject({ sizeX: 0.32, sizeY: 0.45, sizeZ: 0.32, parts: 2, hasModel: true })

  // runaway stops at the 20-second run limit, for the thumbnail and again for the summary
  const failing = [await idOf(bb, RUNAWAY), await idOf(bb, ESCAPE)]
  await expect.poll(async () => {
    const states = await Promise.all(failing.map(async id => (await bb.api.assets.get(bb.lib, id)).thumbState))
    return states.join(' ')
  }, { timeout: 240_000, intervals: [1000, 2000] }).toBe('failed failed')

  const jobs = await bb.api.jobs.overview(bb.lib)
  for (const id of failing) {
    const failed = jobs.failed.filter(j => j.assetId === id && j.stage === 'thumbnail')
    expect(failed, `the failed thumbnail task of ${id}`).toHaveLength(1)
    expect(failed[0]!.retryable).toBe(false)
    expect(failed[0]!.attempts).toBe(1)
    expect(jobs.processing.filter(j => j.assetId === id), `tasks of ${id} still processing`).toEqual([])
  }
  const escape = await bb.api.assets.get(bb.lib, failing[1]!)
  expect(escape.stages.find(s => s.stage === 'thumbnail')?.error ?? '').toMatch(/^modeling\/escape\.model\.ts:\d+:\d+ XMLHttpRequest 拦住了/)
})

test('build with a parameter: refused (ADR-129), exit 1, the sentence names it, no GLB in the library', async () => {
  test.setTimeout(300_000)
  const r = await bbRun('build', [STOOL, '--param', 'p.height=0.5'])
  expect(r.code).toBe(1)
  expect(r.err).toContain('bb build 不接受参数（给了 p.height）')
  expect(fs.existsSync(path.join(bb.root, GLB)), `${GLB} in the library`).toBe(false)
})

test('build three times: registered with its source relation (role model-source); unchanged; after an edit, replaced with one more version', async () => {
  test.setTimeout(300_000)
  const first = await ok('build', [STOOL])
  expect(first.out).toContain(`已登记 ${GLB}`)
  const glbId = await idOf(bb, GLB)
  const glb = await bb.api.assets.get(bb.lib, glbId)
  const source = glb.relations.outgoing.find(r => r.type === 'source')
  expect(source?.role).toBe('model-source')
  expect(source?.to).toBe(await idOf(bb, STOOL))
  const versions = glb.versions.length

  const second = await ok('build', [STOOL])
  expect(second.out).toContain(`没变 ${GLB}`)

  const file = path.join(bb.root, STOOL)
  const text = fs.readFileSync(file, 'utf8')
  expect(text).toContain('0.45')
  const stoolId = await idOf(bb, STOOL)
  const hash = (await bb.api.assets.get(bb.lib, stoolId)).hash
  fs.writeFileSync(file, text.replace('0.45', '0.5'))
  await bb.api.libraries.rescan(bb.lib)
  await expect.poll(async () => (await bb.api.assets.get(bb.lib, stoolId)).hash, { timeout: 60_000, intervals: [300] }).not.toBe(hash)

  const third = await ok('build', [STOOL])
  expect(third.out).toContain(`已替换 ${GLB}`)
  expect(third.out).toContain('高 0.5000')
  expect((await bb.api.assets.get(bb.lib, glbId)).versions.length).toBe(versions + 1)
})
