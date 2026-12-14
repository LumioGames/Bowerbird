import { describe, expect, it } from 'vitest'
import type { BuiltMesh, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { checkOutcome, fromFrame } from '../protocol'

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const mesh = (): BuiltMesh => ({
  positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]),
  triFace: new Uint32Array(1), faces: [{ names: ['top'], step: 0 }], edges: new Float32Array(0), edgeNames: []
})

function built(): Extract<RunOutcome, { ok: true }> {
  return {
    ok: true,
    model: {
      name: 'stool', params: { h: 0.4 },
      nodes: [
        { name: 'stool', path: 'stool', parent: null, kind: 'group', matrix: I, mesh: null, material: null, joint: null },
        { name: 'seat', path: 'stool.seat', parent: 0, kind: 'part', matrix: I, mesh: mesh(), material: 0, joint: { kind: 'hinge', axis: [0, 1, 0], range: [0, 1] } }
      ],
      materials: [{ name: 'oak', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: 0, normalImage: null, defined: true }],
      images: [{ path: 'oak.png', mime: 'image/png', data: new Uint8Array(4) }],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] }
    },
    steps: [{ index: 0, op: 'cylinder', label: "cylinder('seat', 0.32, 0.03)", site: { file: 'stool.model.ts', line: 3, column: 5 }, parts: ['stool.seat'] }],
    paramsSpec: { h: { default: 0.4, min: 0.3, max: 0.6 } },
    warnings: [],
    ms: 12
  }
}

describe('checkOutcome: only what has the shape of a RunOutcome comes out of the sandbox', () => {
  it('takes a built model and a failure', () => {
    const ok = built()
    expect(checkOutcome(ok)).toBe(ok)
    const fail: RunOutcome = { ok: false, error: { code: 'NAME-005', message: 'm', site: null, step: 2, names: ['top'], closest: 'top' }, steps: [], ms: 1 }
    expect(checkOutcome(fail)).toBe(fail)
  })

  it.each([
    ['nothing', null],
    ['a string', 'ok'],
    ['no ms', { ...built(), ms: undefined }],
    ['ok not a boolean', { ...built(), ok: 'yes' }],
    ['no nodes', { ...built(), model: { ...built().model, nodes: [] } }],
    ['a mesh of plain arrays', (() => { const o = built(); (o.model.nodes[1] as { mesh: unknown }).mesh = { ...mesh(), positions: [0, 0, 0] }; return o })()],
    ['a matrix of 9', (() => { const o = built(); (o.model.nodes[0] as { matrix: unknown }).matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1]; return o })()],
    ['an unknown kind', (() => { const o = built(); (o.model.nodes[0] as { kind: unknown }).kind = 'light'; return o })()],
    ['image data not bytes', (() => { const o = built(); (o.model.images[0] as { data: unknown }).data = 'AAAA'; return o })()],
    ['a step without its label', { ...built(), steps: [{ index: 0, op: 'box', site: null, parts: [] }] }],
    ['a failure without a message', { ok: false, error: { code: 'x', site: null, step: null }, steps: [], ms: 1 }],
    ['a failure with a bad site', { ok: false, error: { code: 'x', message: 'y', site: { file: 'a', line: '3' }, step: null }, steps: [], ms: 1 }]
  ])('refuses %s', (_what, data) => {
    expect(checkOutcome(data)).toBeNull()
  })
})

describe('fromFrame', () => {
  it('knows ready and result, nothing else', () => {
    expect(fromFrame({ type: 'ready', extra: 1 })).toEqual({ type: 'ready' })
    expect(fromFrame({ type: 'result', id: 3, outcome: 1 })).toEqual({ type: 'result', id: 3, outcome: 1 })
    for (const data of [null, 'ready', { type: 'result' }, { type: 'result', id: '3' }, { type: 'run', id: 1 }, { type: 'init' }]) {
      expect(fromFrame(data)).toBeNull()
    }
  })
})
