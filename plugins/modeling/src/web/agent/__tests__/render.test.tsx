/**
 * renderStream / render / build of a model source (R1 items 2 and 5): the source run in the sandbox (faked), one
 * picture drawn by the 3D view (faked) — the sheet or one view — handed to the sink, and the report; the build's GLB.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileSource, RenderSink, ShellApi } from '@bowerbird/plugin-sdk/web'
import { writeGlb } from '@bowerbird/modeling-kernel/glb/write'
import { runSource } from '../../sandbox/run'
import { renderSheet, renderView } from '../../scene'
import { buildSource, renderSource, renderSourceStream } from '../render'
import { asset, bytesOf, furniture, ok, SOURCE } from './fixtures'

vi.mock('../../sandbox/run', () => ({ runSource: vi.fn() }))
vi.mock('../../scene', () => ({ renderSheet: vi.fn(), renderView: vi.fn() }))

const TEXT = "import { defineModel } from 'bowerbird:modeling'\n"
const shell = { library: { id: 'lib-1' }, locale: 'zh-CN' } as unknown as ShellApi
const source: FileSource = {
  url: '/file', version: null,
  fetch: async () => new TextEncoder().encode(TEXT).buffer as ArrayBuffer,
  slotUrl: () => null, fetchSlot: async () => null, bundleUrl: () => ''
}
const PNG = new Blob(['png'], { type: 'image/png' })

const run = vi.mocked(runSource)
const sheet = vi.mocked(renderSheet)
const view = vi.mocked(renderView)
const pick = vi.fn()
const pickEdge = vi.fn()

function sink() {
  const calls: unknown[] = []
  const s: RenderSink = { plan: vi.fn(async p => { calls.push(['plan', p]) }), frame: vi.fn(async (png, info) => { calls.push(['frame', png, info]) }) }
  return { s, calls }
}

beforeEach(() => {
  run.mockReset().mockResolvedValue(ok())
  sheet.mockReset().mockResolvedValue(PNG)
  pick.mockReset().mockReturnValue({ part: 'seat', face: 4, faceNames: ['top'], step: 0, point: [0, 0.47, 0] })
  pickEdge.mockReset().mockReturnValue(null)
  view.mockReset().mockResolvedValue({ png: PNG, pick, pickEdge })
})

const opts = (params: Record<string, unknown> = {}, more: Partial<{ width: number; height: number; sizeGiven: boolean }> = {}) =>
  ({ width: 1024, height: 1024, params, shell, sizeGiven: false, ...more })

describe('renderStream', () => {
  it('no parameters, no size: the sheet at 1536 × 1024 in the preview look of the source\'s folder, one frame, the report', async () => {
    const { s, calls } = sink()
    const report = await renderSourceStream(asset(), source, opts(), s)
    expect(run).toHaveBeenCalledWith(shell, asset(), TEXT, { params: {} })
    expect(sheet).toHaveBeenCalledWith(furniture(), { shell, libraryId: 'lib-1', path: SOURCE, shading: 'preview', width: 1536, height: 1024 })
    expect(view).not.toHaveBeenCalled()
    expect(calls).toEqual([['plan', { frames: 1, width: 1536, height: 1024, fps: null }], ['frame', PNG, { time: 0 }]])
    expect(report.lines[0]).toBe('总尺寸：宽 1.2500 × 高 1.0500 × 深 0.4000 米')
    expect((report.data.parts as Array<{ path: string }>).map(p => p.path)).toEqual(['lamp', 'leg', 'peg', 'seat'])
  })

  it('one view without a size: 1024 × 1024, with rulers; pick draws the cross and the report says what is under it', async () => {
    pickEdge.mockReturnValue({ part: 'seat', edge: 0, names: ['front|top'] })
    const { s, calls } = sink()
    const report = await renderSourceStream(asset(), source, opts({ view: 'front', pick: '512,300', shading: 'solid' }), s)
    expect(view).toHaveBeenCalledWith(furniture(), { shell, libraryId: 'lib-1', path: SOURCE, view: 'front', shading: 'solid', width: 1024, height: 1024, ruler: true, cross: { x: 512, y: 300 } })
    expect(pick).toHaveBeenCalledWith(512, 300)
    expect(pickEdge).toHaveBeenCalledWith(512, 300)
    expect(calls[0]).toEqual(['plan', { frames: 1, width: 1024, height: 1024, fps: null }])
    expect(report.data.pick).toEqual({ part: 'seat', face: ['top'], edges: ['front|top'], site: { file: SOURCE, line: 8, column: 14 }, step: 0 })
    expect(report.lines.slice(-2)).toEqual([`(512, 300) 是 seat 的 top，${SOURCE}:8`, '旁边的边：front|top'])
  })

  it('a pick on nothing: data.pick is null and a line says so, before the replay line', async () => {
    pick.mockReturnValue(null)
    pickEdge.mockReturnValue({ part: 'seat', edge: 0, names: ['front|top'] })
    const report = await renderSourceStream(asset(), source, opts({ view: 'top', pick: [3, 4] }), sink().s)
    expect(report.data.pick).toBeNull()
    expect(report.lines.at(-1)).toBe('(3, 4) 上没有部件')
    expect(Object.keys(report.data)).toEqual(['model', 'size', 'parts', 'steps', 'checks', 'pick', 'ms'])
    const replayed = await renderSourceStream(asset(), source, opts({ view: 'top', pick: [3, 4], step: 1 }), sink().s)
    expect(replayed.lines.slice(-2)).toEqual(['(3, 4) 上没有部件', '回放到 step=1（界面上的第 2 步），没有做悬空和穿插检查'])
  })

  it('no pick asked: no pick in data, nothing picked', async () => {
    const report = await renderSourceStream(asset(), source, opts({ view: 'front' }), sink().s)
    expect('pick' in report.data).toBe(false)
    expect(pick).not.toHaveBeenCalled()
  })

  it('part: only that part; alone, a perspective close-up without rulers', async () => {
    await renderSourceStream(asset(), source, opts({ part: 'seat' }), sink().s)
    expect(view).toHaveBeenCalledWith(furniture(), expect.objectContaining({ view: 'persp', only: 'seat', ruler: false }))
  })

  it('a given size is the size; p.* are the run\'s values, step its last step and the report\'s replay', async () => {
    run.mockResolvedValue({ ...ok(), steps: ok().steps.slice(0, 3) })
    const { s, calls } = sink()
    const report = await renderSourceStream(asset(), source, opts({ 'p.height': 0.5, step: 2, shading: 'id' }, { width: 800, height: 600, sizeGiven: true }), s)
    expect(run).toHaveBeenCalledWith(shell, asset(), TEXT, { params: { height: 0.5 }, untilStep: 2 })
    expect(sheet).toHaveBeenCalledWith(furniture(), expect.objectContaining({ shading: 'id', width: 800, height: 600 }))
    expect(calls[0]).toEqual(['plan', { frames: 1, width: 800, height: 600, fps: null }])
    expect(report.data.checks).toBeNull()
    expect(report.lines.at(-1)).toBe('回放到 step=2（界面上的第 3 步），没有做悬空和穿插检查')
  })

  it('a run that fails: <file>:<line>:<column> <sentence>, nothing planned or drawn', async () => {
    run.mockResolvedValue({ ok: false, error: { code: 'NAME-005', message: '没有叫 tip 的面', site: { file: SOURCE, line: 12, column: 7 }, step: 3 }, steps: [], ms: 3 })
    const { s, calls } = sink()
    await expect(renderSourceStream(asset(), source, opts(), s)).rejects.toThrow(`${SOURCE}:12:7 没有叫 tip 的面`)
    run.mockResolvedValue({ ok: false, error: { code: 'timeout', message: '运行超时', site: null, step: null }, steps: [], ms: 3 })
    await expect(renderSourceStream(asset(), source, opts(), s)).rejects.toThrow(/^运行超时$/)
    expect(calls).toEqual([])
    expect(sheet).not.toHaveBeenCalled()
  })

  it('wrong parameters are refused before anything runs', async () => {
    await expect(renderSourceStream(asset(), source, opts({ view: 'iso' }), sink().s)).rejects.toThrow('参数 view 只能是')
    expect(run).not.toHaveBeenCalled()
  })

  it('a step past the last one, and a pick outside the picture, say the range', async () => {
    await expect(renderSourceStream(asset(), source, opts({ step: 9 }), sink().s)).rejects.toThrow('这份源一共 4 步，step 只能是 0 到 3')
    await expect(renderSourceStream(asset(), source, opts({ view: 'front', pick: '1024,10' }), sink().s)).rejects.toThrow('参数 pick 在图外：图是 1024×1024')
    expect(view).not.toHaveBeenCalled()
  })

  it('what the 3D view throws (a part that is not there) goes up as it is', async () => {
    const e = new Error('模型 stool 里没有部件 tip')
    view.mockRejectedValue(e)
    await expect(renderSourceStream(asset(), source, opts({ part: 'tip', view: 'front' }), sink().s)).rejects.toBe(e)
  })
})

describe('render', () => {
  it('the same way, the picture', async () => {
    await expect(renderSource(asset(), source, opts({ view: 'side' }))).resolves.toBe(PNG)
    expect(view).toHaveBeenCalledWith(furniture(), expect.objectContaining({ view: 'side', width: 1024, height: 1024 }))
  })
})

describe('build', () => {
  afterEach(() => { document.documentElement.lang = '' })

  it('runs with the source\'s own values, writes the GLB as <name>.glb with the role model-source, and the report', async () => {
    const got = await buildSource(asset(), source, { params: {}, shell })
    expect(run).toHaveBeenCalledWith(shell, asset(), TEXT, { params: {} })
    expect(got.outputs).toHaveLength(1)
    const out = got.outputs[0]!
    expect(out.name).toBe('stool.glb')
    expect(out.role).toBe('model-source')
    expect(out.data.type).toBe('model/gltf-binary')
    expect(await bytesOf(out.data)).toEqual(writeGlb(furniture()))
    expect(got.summary.lines[0]).toBe('总尺寸：宽 1.2500 × 高 1.0500 × 深 0.4000 米')
    expect(got.summary.data.checks).toEqual({ floating: ['lamp'], intersecting: [['peg', 'seat']] })
  })

  it('a run that fails says where; what writeGlb throws goes up as it is', async () => {
    run.mockResolvedValue({ ok: false, error: { code: 'thrown', message: 'boom', site: { file: SOURCE, line: 2, column: 1 }, step: null }, steps: [], ms: 1 })
    await expect(buildSource(asset(), source, { params: {}, shell })).rejects.toThrow(`${SOURCE}:2:1 boom`)
    const broken = furniture()
    run.mockResolvedValue(ok({ ...broken, nodes: broken.nodes.map((n, i) => (i === 1 ? { ...n, material: 7 } : n)) }))
    await expect(buildSource(asset(), source, { params: {}, shell })).rejects.toThrow('模型 stool 的部件 seat 用的材质是第 7 个，可模型只有 1 个材质')
  })

  it('any parameter, p.* too, is refused before anything runs, naming the ones given (ADR-129); in the page\'s language', async () => {
    const zh = (names: string) => `bb build 不接受参数（给了 ${names}）：成品按源里写的默认值生成。要换数值，改源里 params 的 default 再生成；只想看一眼效果，用 bb render --param p.<参数名>=<值>`
    await expect(buildSource(asset(), source, { params: { 'p.height': 0.5 }, shell })).rejects.toThrow(new Error(zh('p.height')))
    await expect(buildSource(asset(), source, { params: { view: 'front' }, shell })).rejects.toThrow(new Error(zh('view')))
    await expect(buildSource(asset(), source, { params: { 'p.height': 0.5, view: 'front' }, shell })).rejects.toThrow(new Error(zh('p.height、view')))
    document.documentElement.lang = 'en'
    await expect(buildSource(asset(), source, { params: { 'p.height': 0.5, view: 'front' }, shell })).rejects.toThrow(new Error(
      'bb build takes no parameters (got p.height, view): the product is built with the defaults written in the source. To change a value, change its default in the source\'s params and build again; to only look at it, use bb render --param p.<parameter name>=<value>'
    ))
    expect(run).not.toHaveBeenCalled()
  })

  it('names the GLB after the source', async () => {
    const got = await buildSource(asset({ name: 'big chair.model.ts', path: 'a/big chair.model.ts' }), source, { params: {}, shell })
    expect(got.outputs[0]!.name).toBe('big chair.glb')
  })
})
