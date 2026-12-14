/**
 * loadReference: the source's source relations with the roles `turnaround` and `id-map`, each picture fetched,
 * decoded (stood in for here: the canvas is the browser's) and measured on its grid; the ID map with its parts list;
 * the target size the source's design object gives, else the sheets'.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail, RelationView } from '@bowerbird/schema'
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import { paintSheet, hex } from '../../../shared/__tests__/paint.js'
import { decodeImage, pixelsOf } from '../pixels'
import { listColors, loadReference } from '../load'

vi.mock('../pixels', async orig => ({ ...(await orig<typeof import('../pixels')>()), decodeImage: vi.fn() }))

const GRID = { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] as Array<'front' | 'side' | 'back' | 'top'> }
const LIST = [{ color: '#D9482B', name: 'base' }, { color: '#2B6FD9', name: 'lid.board' }]
const DESIGN = { w: 0.6, h: 0.5, d: 0.4, from: '0190a000-0000-7000-8000-00000000000d' }

const rel = (to: string, role: string, type = 'source'): RelationView =>
  ({ type, from: 'src', to, target: null, targetName: null, targetInTrash: false, role, broken: false, stale: false }) as RelationView

const PICTURE = paintSheet({ grid: GRID, cell: 100, ppm: 100, bg: [236, 236, 236], boxes: [
  { color: hex('#D9482B'), min: [-0.3, 0, -0.2], max: [0.3, 0.3, 0.2] },
  { color: hex('#2B6FD9'), min: [-0.3, 0.3, -0.2], max: [0.3, 0.45, 0.2] }
] })

const details: Record<string, Partial<AssetDetail>> = {
  turn: { id: 'turn', path: 'sheet/chest_turnaround.png', views: GRID, fields: {}, targetSize: DESIGN },
  idmap: { id: 'idmap', path: 'sheet/chest_idmap.png', views: GRID, fields: { 'bowerbird-modeling': { parts: [...LIST, { color: 'red', name: 'bad' }] } }, targetSize: DESIGN },
  plain: { id: 'plain', path: 'sheet/photo.png', views: null, fields: {}, targetSize: null }
}

const get = vi.fn(async (_lib: string, id: string) => {
  const d = details[id]
  if (!d) throw new Error(`no asset ${id}`)
  return d as AssetDetail
})
const fetched: string[] = []
const shell = {
  library: { id: 'lib-1' },
  api: { assets: { get } },
  fileSource: (a: AssetDetail) => ({ url: a.path, version: null, fetch: async () => { fetched.push(a.path); return new Uint8Array([1, 2, 3]).buffer }, slotUrl: () => null, fetchSlot: async () => null, bundleUrl: () => '' })
} as unknown as ShellApi

const source = (outgoing: RelationView[], over: Partial<AssetDetail> = {}) =>
  ({ id: 'src', path: 'sheet/chest.model.ts', relations: { outgoing, incoming: [] }, targetSize: null, ...over }) as AssetDetail

beforeEach(() => {
  // a sheet that cannot be read is said on the console
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  get.mockClear()
  fetched.length = 0
  vi.mocked(decodeImage).mockReset().mockImplementation(async () => ({ image: { width: PICTURE.width, height: PICTURE.height } as ImageBitmap, picture: PICTURE }))
})

describe('loadReference', () => {
  it('no source relation with either role: null, nothing fetched', async () => {
    expect(await loadReference(shell, source([rel('turn', 'reference'), rel('idmap', 'id-map', 'reference')]))).toBeNull()
    expect(await loadReference(shell, { id: 'src', path: 'x.model.ts' } as AssetDetail)).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('both: each picture fetched, decoded, measured on its grid; the ID map with its list and what is wrong with it', async () => {
    const ref = (await loadReference(shell, source([rel('turn', 'turnaround'), rel('idmap', 'id-map')])))!
    expect(get).toHaveBeenCalledWith('lib-1', 'turn')
    expect(fetched.sort()).toEqual(['sheet/chest_idmap.png', 'sheet/chest_turnaround.png'])
    expect(ref.turnaround!.asset.id).toBe('turn')
    expect(ref.turnaround!.grid).toEqual(GRID)
    expect(ref.turnaround!.measure.views.front!.figure).toEqual({ x: 20, y: 45, w: 60, h: 45 })
    expect(ref.turnaround!.measure.views.front!.parts).toEqual({})
    expect(ref.idMap!.parts).toEqual(LIST)
    expect(ref.idMap!.problems).toHaveLength(1)
    expect(ref.idMap!.measure.views.front!.parts).toEqual({ base: { x: 20, y: 60, w: 60, h: 30 }, 'lid.board': { x: 20, y: 45, w: 60, h: 15 } })
    // the decoded pixels stay with the picture, for the comparison and the overlay
    expect(pixelsOf(ref.idMap!.image)).toBe(PICTURE)
    // the source belongs to no design object here: the sheets' target size
    expect(ref.target).toEqual({ w: 0.6, h: 0.5, d: 0.4 })
    expect(listColors(ref)).toEqual({ base: '#D9482B', 'lid.board': '#2B6FD9' })
  })

  it('the source\'s own target size comes first', async () => {
    const ref = (await loadReference(shell, source([rel('idmap', 'id-map')], { targetSize: { w: 1, h: 2, d: 3, from: 'x' } })))!
    expect(ref.target).toEqual({ w: 1, h: 2, d: 3 })
    expect(ref.turnaround).toBeNull()
  })

  it('a relation whose picture cannot be had, has no grid or cannot be decoded: that sheet is null, the other one stands', async () => {
    expect(await loadReference(shell, source([rel('gone', 'turnaround'), rel('idmap', 'id-map')]))).toMatchObject({ turnaround: null, idMap: { asset: { id: 'idmap' } } })
    const plain = (await loadReference(shell, source([rel('plain', 'turnaround')])))!
    expect(plain).toEqual({ target: null, turnaround: null, idMap: null })
    expect(fetched).not.toContain('sheet/photo.png')
    vi.mocked(decodeImage).mockRejectedValueOnce(new Error('not a picture'))
    const broken = (await loadReference(shell, source([rel('turn', 'turnaround')])))!
    expect(broken.turnaround).toBeNull()
    expect(listColors(broken)).toBeNull()
  })
})
