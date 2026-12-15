/**
 * The command line over the REAL kernel and server (ADR-090, ADR-091, ADR-092): `bb add` says which default a
 * missing stage was taken from, `bb vocabulary` prints the library's conventions, `bb folder` reads, sets, tries and
 * applies folder defaults, and `bb health` ends with the stage hint. The MCP tools are the same capabilities.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createHub, type Hub } from '@bowerbird/core'
import { createApiClient, type ApiClient } from '@bowerbird/schema'
import { startServer, type RunningServer } from '@bowerbird/server'
import { createMcpServer } from '@bowerbird/mcp'
import { run, type CliIO } from './program.js'

let tmp: string
let root: string
let out: string
let hub: Hub
let server: RunningServer
let api: ApiClient
let lib: string
let n = 0
const bytes = () => Buffer.from(`file ${++n}`)

async function bb(args: string[], extra: Partial<CliIO> = {}) {
  const o: string[] = []
  const e: string[] = []
  const code = await run(args, {
    out: t => o.push(t), err: t => e.push(t), env: { BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_URL: server.url, BOWERBIRD_ACTOR: 'agent:tester' }, cwd: root,
    createHub: async () => { throw new Error('not used') }, startServer: async () => { throw new Error('not used') },
    runMcpServer: async () => { throw new Error('not used') }, installSignalHandlers: false, ...extra
  })
  const text = o.join('\n')
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { code, out: text, err: e.join('\n'), json }
}

const stageOf = async (p: string) => (await bb(['get', p, '--json'])).json.asset.stage as string

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-cli-conv-'))
  root = path.join(tmp, 'lib')
  out = path.join(tmp, 'out')
  const old = new Date(Date.now() - 60_000)
  for (const f of ['assets/ui/ok.png', 'assets/ui/cancel.png', 'assets/models/chest.glb', 'concept/sketch.png']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), bytes())
    fs.utimesSync(path.join(root, f), old, old)
  }
  fs.mkdirSync(out)
  for (const f of ['coin.png', 'gem.png', 'draft.png', 'ref.png']) fs.writeFileSync(path.join(out, f), bytes())
  fs.writeFileSync(path.join(root, '.bbignore'), '*.bak\n')
  hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [], watch: false })
  lib = (await hub.addLibrary(root, '规范库')).id
  server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: lib, print: () => undefined })
  api = createApiClient({ baseUrl: server.url, actor: 'user:lin' })
  await api.libraries.init(lib).catch(() => undefined)
  for (let i = 0; i < 300; i++) {
    const info = await api.libraries.get(lib)
    if (!info.scan.running && info.stats.assets >= 4) break
    await new Promise(r => setTimeout(r, 50))
  }
})
afterAll(async () => {
  await server?.close()
  await hub?.close()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

describe('bb add says what it assumed about the stage', () => {
  it('no stage, no folder default: recorded with the library\'s default — and the reply says so', async () => {
    const r = await bb(['add', path.join(root, 'concept/sketch.png'), '--tag', '草图', '--prompt', '宝箱草图'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toMatch(/已登记 \S+ concept\/sketch\.png \S+ 阶段=production/)
    expect(r.out).toContain('没有指定阶段，所在文件夹也没有设默认阶段，按资产库的默认值记为 production（生产物料）')
    // registered already, nothing assumed this time: no stage line
    const again = await bb(['add', path.join(root, 'concept/sketch.png'), '--tag', '草图', '--description', '宝箱的草图'])
    expect(again.out).not.toContain('阶段没有')
    expect(again.out).not.toContain('没有指定阶段')
  })
})

describe('bb folder', () => {
  it('reads a folder: nothing set, the library\'s default is what new files get', async () => {
    const r = await bb(['folder', 'assets'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('文件夹 assets/（里面 3 个资产）')
    expect(r.out).toContain('自己设的默认值：没有')
    expect(r.out).toContain('生效的默认值：没有；没有文件夹设默认阶段，新文件按资产库的默认值记为 production（生产物料）')
  })
  it('--dry-run shows what setting a default would change and how many assets would differ, and writes nothing', async () => {
    const r = await bb(['folder', 'assets', '--stage', 'runtime', '--dry-run'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('试运行，没有写入：')
    expect(r.out).toContain('会改文件夹 assets/ 的默认值')
    expect(r.out).toContain('阶段：（空） → runtime')
    expect(r.out).toContain('3 个资产的阶段和所在文件夹的默认值不同')
    expect(fs.existsSync(path.join(root, 'assets/_folder.bmeta'))).toBe(false)
  })
  it('sets defaults (kebab-case flags, --tag repeated or comma separated); existing assets are left alone', async () => {
    const r = await bb(['folder', 'assets', '--stage', 'runtime'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('已改文件夹 assets/ 的默认值')
    expect(JSON.parse(fs.readFileSync(path.join(root, 'assets/_folder.bmeta'), 'utf8'))).toEqual({ bb: 1, defaults: { stage: 'runtime' } })
    expect(await stageOf('assets/ui/ok.png')).toBe('production')
    const ui = await bb(['folder', './assets/ui', '--tag', '界面,按钮', '--review', 'exempt', '--json'])
    expect(ui.json).toMatchObject({
      path: 'assets/ui', defaults: { review: 'exempt', tags: ['界面', '按钮'] },
      effective: { stage: 'runtime', review: 'exempt', tags: ['界面', '按钮'], from: { stage: 'assets', review: 'assets/ui', tags: 'assets/ui' } }
    })
    const cleared = await bb(['folder', 'assets/ui', '--tag', '界面', '--clear', 'review'])
    expect(cleared.out).toContain('校验：exempt → （空）')
    expect(cleared.out).toContain('生效的默认值：阶段=runtime（继承自 assets/） 标签=界面')
  })
  it('new files now take the folder\'s default, and the reply says which folder; a different stage is mentioned', async () => {
    const r = await bb(['add', path.join(out, 'coin.png'), path.join(out, 'gem.png'), '--folder', 'assets/ui', '--prompt', '金币与宝石图标'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('2 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/ui/coin.png、assets/ui/gem.png')
    expect(await stageOf('assets/ui/coin.png')).toBe('runtime')
    const d = await bb(['add', path.join(out, 'draft.png'), '--folder', 'assets/ui', '--stage', 'production'])
    expect(d.code, d.err).toBe(0)
    expect(d.out).toContain('提示：阶段 production 和文件夹 assets/ 的默认值 runtime 不同（默认值不是强制的，有意的就不用管）')
    const same = await bb(['add', path.join(out, 'ref.png'), '--folder', 'assets/ui', '--stage', 'runtime'])
    expect(same.out).not.toContain('提示')
  })
  it('bb health ends with the stage hint; a type filter leaves it out', async () => {
    const r = await bb(['health'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('0 个资产上共 0 条问题')
    expect(r.out).toContain('提示：4 个资产的阶段和所在文件夹的默认值不同（默认值不是强制的，有意的就不用管）')
    expect(r.out).toContain('文件夹 assets/ 默认 runtime：4 个不同（production×4）')
    expect(r.out).toMatch(/\S+ assets\/ui\/draft\.png 阶段=production/)
    expect(r.out).toContain('要把它们全部改成默认值（有意不同的也会被改）：folder assets，加上 applyToExisting、only=stage；先加 dryRun 看会改什么。只改其中几个：用 apply 逐个写阶段')
    expect((await bb(['health', '--type', 'missing-file'])).out).not.toContain('提示')
    const j = await bb(['health', '--json'])
    expect(j.json.stageDifferences).toMatchObject({ total: 4, groups: [{ from: 'assets', stage: 'runtime', count: 4 }] })
  })
  it('--apply-to-existing --dry-run lists what would change; without --dry-run it changes them and says how many', async () => {
    const dry = await bb(['folder', 'assets', '--apply-to-existing', '--only', 'stage', '--dry-run'])
    expect(dry.code, dry.err).toBe(0)
    expect(dry.out).toContain('试运行，没有写入：')
    expect(dry.out).toContain('已有的 7 个资产：会改 4 个，3 个没有差别')
    expect(dry.out).toContain('阶段：production → runtime ×4')
    expect(dry.out).toMatch(/会改 assets\/models\/chest\.glb \S+/)
    expect(await stageOf('assets/models/chest.glb')).toBe('production')

    const done = await bb(['folder', 'assets', '--apply-to-existing', '--only', 'stage'])
    expect(done.code, done.err).toBe(0)
    expect(done.out).toContain('已有的 7 个资产：改了 4 个，3 个没有差别')
    expect(await stageOf('assets/models/chest.glb')).toBe('runtime')
    expect(await stageOf('assets/ui/draft.png')).toBe('runtime')
    expect((await bb(['health'])).out).not.toContain('提示')

    // all three items: the default tag is added where it is missing; again changes nothing
    const all = await bb(['folder', 'assets', '--apply-to-existing', '--json'])
    expect(all.json.existing).toMatchObject({ total: 7, failed: 0 })
    expect((await bb(['get', 'assets/ui/ok.png', '--json'])).json.asset).toMatchObject({ tags: ['界面'], modifiedBy: 'agent:tester' })
    expect((await bb(['folder', 'assets', '--apply-to-existing'])).out).toContain('已有的 7 个资产：改了 0 个，7 个没有差别')
    // what was changed is found by「我这次改了什么」(ADR-072)
    expect((await bb(['changes', '--folder', 'assets', '--json'])).json.files).toEqual(expect.arrayContaining(['assets/models/chest.glb', 'assets/models/chest.glb.bmeta']))
  })
  it('errors: a folder that is not there, flags that contradict each other', async () => {
    const nope = await bb(['folder', 'nope'])
    expect(nope.code).toBe(1)
    expect(nope.err).toContain('not_found: 文件夹不存在：nope')
    expect((await bb(['folder', 'assets', '--only', 'stage'])).err).toContain('only 只和 applyToExisting 一起用')
    expect((await bb(['folder', 'assets', '--stage', 'runtime', '--clear', 'stage'])).err).toContain('stage 不能又设又清除')
    expect((await bb(['folder', 'assets', '--clear', 'label'])).err).toContain('没有这一项：label')
    expect((await bb(['folder', 'assets', '--stage', 'final'])).code).toBe(1)
  })
})

describe('bb vocabulary prints the library\'s conventions', () => {
  it('meanings of the stages, the fallback stage, folder defaults with inheritance, ignore rules', async () => {
    await api.folders.patch(lib, { path: 'concept', description: '原画与草图，不进游戏' })
    const r = await bb(['vocabulary'])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('物料阶段（说的是用途，不是验收结果；通过与否看校验状态，运行时物料可以还没通过）：')
    expect(r.out).toContain('  runtime 运行时物料：游戏里实际使用的成品')
    expect(r.out).toContain('这个资产库的规范：')
    expect(r.out).toContain('  资产库默认阶段：production（生产物料）')
    expect(r.out).toContain('    assets/ 阶段=runtime 资产=7')
    expect(r.out).toContain('    assets/ui/ 阶段=runtime（继承自 assets/） 标签=界面 资产=6')
    expect(r.out).toContain('    concept/ 没有默认值 资产=1 备注="原画与草图，不进游戏"')
    expect(r.out).toContain('  忽略规则（.bbignore）：*.bak；内置：.bowerbird/ *.bmeta')
    expect((await bb(['vocabulary', '--json'])).json.conventions.folders.map((f: { path: string }) => f.path)).toEqual(['assets', 'assets/ui', 'concept'])
  })
})

describe('the same capability as an MCP tool', () => {
  it('bb_folder reads and tries with the same words; bb_health carries the hint', async () => {
    const mcp = createMcpServer({ baseUrl: server.url, actor: 'tester', cwd: root })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ type: string; text?: string }> }
      return { isError: !!r.isError, text: r.content.filter(c => c.type === 'text').map(c => c.text).join('\n') }
    }
    const read = await call('bb_folder', { path: 'assets/ui' })
    expect(read.isError).toBe(false)
    expect(read.text).toBe((await bb(['folder', 'assets/ui'])).out)
    const dry = await call('bb_folder', { path: 'concept', stage: 'reference', applyToExisting: true, dryRun: true })
    expect(dry.text).toContain('会改文件夹 concept/ 的默认值')
    expect(dry.text).toContain('已有的 1 个资产：会改 1 个，0 个没有差别')
    expect(await stageOf('concept/sketch.png')).toBe('production')
    expect((await call('bb_health', {})).text).toBe((await bb(['health'])).out)
    await client.close()
  })
})
