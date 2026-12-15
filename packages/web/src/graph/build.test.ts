import { describe, expect, it } from 'vitest'
import type { LineageEdge, Provenance } from '@bowerbird/schema'
import {
  buildGraph, chainTypes, cyclePath, DEFAULT_GRAPH_TYPES, fitView, fitZoom, mergeLineage, minZoom, nextReference, readingOrder, GROUP_MEMBERS, GROUP_SIBLINGS,
  ZOOM_FLOOR, ZOOM_MIN, ZOOM_OPEN_MIN, ZOOM_THUMBS, type GraphInput, type GraphTypes
} from './build'
import { gid, lineage, relation, summary } from '../pages/shared/test/fake'

const tr = (k: string, p?: Record<string, string | number>) => (p ? `${k}:${JSON.stringify(p)}` : k)
const src = (from: string, to: string, o: Partial<LineageEdge> = {}): LineageEdge => ({ type: 'source', from, to, broken: false, stale: false, ...o })
const prov = (method = 'manual', batch?: string): Provenance => ({ method, ...(batch ? { batch } : {}), by: 'agent:slicer', at: '2026-11-20T08:00:00.000Z' })

/* the chest chain from the prototype: concept → turnaround → high.blend → chest.glb → icon → icon_small → icon_tiny */
const C = summary({ id: gid(1), name: 'chest_concept.png' })
const T = summary({ id: gid(2), name: 'chest_turnaround.png' })
const B = summary({ id: gid(3), name: 'chest_high.blend', format: 'unknown' })
const G = summary({ id: gid(4), name: 'chest.glb', format: 'model' })
const I1 = summary({ id: gid(5), name: 'chest_icon.png' })
const I2 = summary({ id: gid(6), name: 'chest_icon_small.png' })
const I3 = summary({ id: gid(7), name: 'chest_icon_tiny.png' })

const chain = (): GraphInput => ({
  center: G,
  up: lineage(G.id, [C, T, B], [src(G.id, B.id), src(B.id, T.id), src(T.id, C.id)]),
  down: lineage(G.id, [I1, I2, I3], [src(I1.id, G.id), src(I2.id, I1.id), src(I3.id, I2.id)]),
  relations: { outgoing: [], incoming: [] }
})

describe('relation graph model', () => {
  it('traces upstream to the top and places it to the left, in production order', () => {
    const g = buildGraph(chain(), { down: 2, open: {} }, tr)
    expect(g.nodes.get(C.id)!.col).toBe(-3)
    expect(g.nodes.get(T.id)!.col).toBe(-2)
    expect(g.nodes.get(B.id)!.col).toBe(-1)
    expect(g.nodes.get(G.id)!.center).toBe(true)
    const xs = [C, T, B, G].map(a => g.nodes.get(a.id)!.x)
    expect([...xs].sort((a, b) => a - b)).toEqual(xs)
    /* the whole spine sits on one line */
    expect(new Set([C, T, B, G].map(a => g.nodes.get(a.id)!.y)).size).toBe(1)
  })

  it('opens two downstream levels by default and counts what waits behind「+N」', () => {
    const g = buildGraph(chain(), { down: 2, open: {} }, tr)
    expect(g.nodes.get(I1.id)!.col).toBe(1)
    expect(g.nodes.get(I2.id)!.col).toBe(2)
    expect(g.nodes.has(I3.id)).toBe(false)
    expect(g.nodes.get(I2.id)!.more).toBe(1)
    const more = buildGraph(chain(), { down: 3, open: {} }, tr)
    expect(more.nodes.get(I3.id)!.col).toBe(3)
    expect(more.nodes.get(I2.id)!.more).toBeUndefined()
  })

  it('folds more than 4 siblings made in one run (same provenance batch) into a group, and opens it as a frame', () => {
    const kids = (k: number) => Array.from({ length: k }, (_, i) => summary({ id: gid(100 + i), name: `btn_${i}.png` }))
    const input = (k: number): GraphInput => ({
      center: G, up: lineage(G.id, [], []),
      down: lineage(G.id, kids(k), kids(k).map(a => src(a.id, G.id)), { provenance: Object.fromEntries(kids(k).map(a => [a.id, prov('slice', 'bat_slice')])) }),
      relations: { outgoing: [], incoming: [] }
    })
    const four = buildGraph(input(GROUP_SIBLINGS), { down: 2, open: {} }, tr)
    expect([...four.nodes.values()].filter(n => n.kind === 'asset').length).toBe(GROUP_SIBLINGS + 1)
    const five = buildGraph(input(GROUP_SIBLINGS + 1), { down: 2, open: {} }, tr)
    const grp = five.nodes.get(`g:${G.id}:bat_slice`)!
    expect(grp.kind).toBe('group')
    expect(grp.items).toHaveLength(5)
    expect(grp.rec?.method).toBe('slice')
    expect(grp.recOf).toBe(gid(100))
    const open = buildGraph(input(5), { down: 2, open: { [`g:${G.id}:bat_slice`]: true } }, tr)
    expect(open.nodes.get(`g:${G.id}:bat_slice`)!.kind).toBe('frame')
    /* without a batch every sibling stands on its own */
    const lone = buildGraph({ ...input(5), down: lineage(G.id, kids(5), kids(5).map(a => src(a.id, G.id))) }, { down: 2, open: {} }, tr)
    expect([...lone.nodes.values()].filter(n => n.kind === 'group')).toHaveLength(0)
  })

  it('lays a reference out like a source (upstream, left) but as its own type, never stale', () => {
    const shot = summary({ id: gid(60), name: 'shop_mockup.png' })
    const input: GraphInput = {
      center: T,
      up: lineage(T.id, [C, shot], [src(T.id, C.id), src(T.id, shot.id, { type: 'reference', stale: true, role: '参考图' })], { provenance: { [T.id]: prov('ai-generate') } }),
      down: lineage(T.id, [], []),
      relations: { outgoing: [], incoming: [] }
    }
    const g = buildGraph(input, { down: 2, open: {} }, tr)
    expect(g.nodes.get(shot.id)!.col).toBe(-1)
    expect(g.nodes.get(shot.id)!.lane).toBe('main')
    const e = g.edges.find(x => x.from === shot.id)!
    expect(e.type).toBe('reference')
    expect(e.stale).toBe(false)
    expect(e.rel?.role).toBe('参考图')
    /* the second line under an input says how the downstream asset was made */
    expect(g.nodes.get(shot.id)!.sub).toBe('w2.method.ai-generate · agent:slicer')
  })

  it('groups more than 6 members of a design object', () => {
    const doc = summary({ id: gid(50), name: 'chest.md', format: 'doc', memberCount: 7 })
    const members = (k: number) => Array.from({ length: k }, (_, i) => summary({ id: gid(200 + i), name: `m${i}.png` }))
    const input = (k: number): GraphInput => ({
      center: doc, up: lineage(doc.id, [], []), down: lineage(doc.id, [], []),
      relations: { outgoing: [], incoming: members(k).map(m => relation({ type: 'belongs', from: m.id, to: doc.id, target: m })) }
    })
    expect(buildGraph(input(GROUP_MEMBERS), { down: 2, open: {} }, tr).nodes.has(`m:${doc.id}`)).toBe(false)
    const g = buildGraph(input(GROUP_MEMBERS + 1), { down: 2, open: {} }, tr)
    expect(g.nodes.get(`m:${doc.id}`)!.members).toBe(true)
    expect(g.nodes.get(`m:${doc.id}`)!.items).toHaveLength(7)
  })

  it('draws uses on the left, users on the right, the design object above; slots and broken links are kept', () => {
    const tex = summary({ id: gid(10), name: 'chest_basecolor.png' })
    const doc = summary({ id: gid(11), name: 'chest.md', format: 'doc' })
    const user = summary({ id: gid(12), name: 'shop.html', format: 'doc' })
    const input: GraphInput = {
      ...chain(),
      relations: {
        outgoing: [
          relation({ type: 'uses', from: G.id, to: tex.id, target: tex, slot: 'chest_basecolor.png', note: '基础色' }),
          relation({ type: 'uses', from: G.id, to: gid(13), targetName: 'chest_orm.png', broken: true, slot: 'chest_orm.png' }),
          relation({ type: 'belongs', from: G.id, to: doc.id, target: doc })
        ],
        incoming: [relation({ type: 'uses', from: user.id, to: G.id, target: user })]
      }
    }
    const g = buildGraph(input, { down: 2, open: {} }, tr)
    expect(g.nodes.get(tex.id)!.col).toBe(-1)
    expect(g.nodes.get(tex.id)!.sub).toBe('基础色') // the note, as graph.js; the full position name is in the panel
    expect(g.nodes.get(doc.id)!.lane).toBe('top')
    expect(g.nodes.get(user.id)!.col).toBe(1)
    const miss = [...g.nodes.values()].find(n => n.kind === 'missing')!
    expect(miss.name).toBe('chest_orm.png')
    expect(g.edges.find(e => e.from === miss.key)!.broken).toBe(true)
    expect(g.edges.find(e => e.to === doc.id)!.vertical).toBe(true)
  })

  it('draws a broken belongs relation as a missing target, even without a focused link', () => {
    const rel = relation({ type: 'belongs', from: G.id, to: gid(99), targetName: 'chest.md', targetInTrash: true, broken: true })
    const input = { center: G, relations: { outgoing: [rel], incoming: [] } }
    const graph = buildGraph(input, { down: 2, open: {} }, tr)
    expect(graph.edges).toHaveLength(1)
    const edge = graph.edges[0]!
    expect(edge).toMatchObject({ type: 'belongs', to: G.id, broken: true, rel: { from: G.id, to: rel.to } })
    expect(graph.nodes.get(edge.from)).toMatchObject({ kind: 'missing', name: 'chest.md', inTrash: true })
    const hidden = buildGraph(input, { down: 2, open: {}, types: { ...DEFAULT_GRAPH_TYPES, belongs: false } }, tr)
    expect(hidden.order).toEqual([G.id])
    expect(hidden.edges).toEqual([])
  })

  it('puts a missing upstream on a placeholder and the provenance of an asset made from nothing before the top', () => {
    const input: GraphInput = {
      center: T,
      up: lineage(T.id, [C], [src(T.id, C.id), src(T.id, gid(99), { broken: true })], { missing: [{ id: gid(99), name: 'old_concept.png', inTrash: true }], provenance: { [C.id]: prov('ai-generate'), [T.id]: prov('manual') } }),
      down: lineage(T.id, [], []),
      relations: { outgoing: [], incoming: [] }
    }
    const g = buildGraph(input, { down: 2, open: {} }, tr)
    const miss = g.nodes.get(`miss:${T.id}:${gid(99)}`)!
    expect(miss.kind).toBe('missing')
    expect(miss.inTrash).toBe(true)
    const r = g.nodes.get(`rec:${C.id}`)!
    expect(r.col).toBe(-2)
    expect(r.rec?.method).toBe('ai-generate')
    expect(r.recOf).toBe(C.id)
    /* an asset with inputs shows no provenance node of its own */
    expect(g.nodes.has(`rec:${T.id}`)).toBe(false)
  })

  it('lists asset nodes left to right for quick look', () => {
    const g = buildGraph(chain(), { down: 2, open: {} }, tr)
    expect(readingOrder(g)).toEqual([C.id, T.id, B.id, G.id, I1.id, I2.id])
  })
})

describe('loops of source relations (循环关系阻止)', () => {
  const edges = [{ from: G.id, to: B.id }, { from: B.id, to: T.id }, { from: T.id, to: C.id }]
  it('stops「turnaround 由 chest.glb 产出」because chest.glb already comes from the turnaround', () => {
    expect(cyclePath(edges, T.id, G.id)).toEqual([T.id, B.id, G.id])
  })
  it('lets a relation through when there is no loop, and stops relating an asset to itself', () => {
    expect(cyclePath(edges, G.id, C.id)).toBeNull()
    expect(cyclePath(edges, G.id, G.id)).toEqual([G.id])
  })
})

describe('the legend’s type switches (ADR-083)', () => {
  const ref = (from: string, to: string, o: Partial<LineageEdge> = {}): LineageEdge => src(from, to, { type: 'reference', ...o })
  /* chest.glb ← made from chest_high.blend ← made from the turnaround; the glb looked at a mood board, which itself
     looked at a photo; the blend looked at a sketch; a banner looked at the glb, and a poster looked at the banner */
  const mood = summary({ id: gid(301), name: 'mood.png' })
  const photo = summary({ id: gid(302), name: 'photo.jpg' })
  const sketch = summary({ id: gid(303), name: 'sketch.png' })
  const banner = summary({ id: gid(304), name: 'banner.png' })
  const poster = summary({ id: gid(305), name: 'poster.png' })
  const tex = summary({ id: gid(306), name: 'chest_basecolor.png' })
  const doc = summary({ id: gid(307), name: 'chest.md', format: 'doc' })
  const upEdges = [src(G.id, B.id), src(B.id, T.id), ref(G.id, mood.id), ref(mood.id, photo.id), ref(B.id, sketch.id)]
  const downEdges = [src(I1.id, G.id), ref(banner.id, G.id), ref(poster.id, banner.id)]
  const rels = {
    outgoing: [relation({ type: 'uses', from: G.id, to: tex.id, target: tex, slot: 'basecolor.png' }), relation({ type: 'belongs', from: G.id, to: doc.id, target: doc })],
    incoming: []
  }
  const input = (): GraphInput => ({
    center: G,
    up: lineage(G.id, [B, T, mood, photo, sketch], upEdges),
    down: lineage(G.id, [I1, banner, poster], downEdges),
    relations: rels
  })
  const shown = (g: ReturnType<typeof buildGraph>) => [...g.nodes.values()].filter(n => n.kind === 'asset').map(n => n.asset!.name).sort()
  const build = (types: Partial<GraphTypes> = {}) => buildGraph(input(), { down: 2, open: {}, types: { ...DEFAULT_GRAPH_TYPES, ...types } }, tr)

  it('by default follows sources to the top and draws only the centre’s own references, one level, both ways', () => {
    const g = buildGraph(input(), { down: 2, open: {} }, tr)
    expect(shown(g)).toEqual(['banner.png', 'chest.glb', 'chest.md', 'chest_basecolor.png', 'chest_high.blend', 'chest_icon.png', 'chest_turnaround.png', 'mood.png'])
    // not the references of anything else: what the mood board looked at, what the blend looked at, who looked at the banner
    for (const a of [photo, sketch, poster]) expect(g.nodes.has(a.id)).toBe(false)
    expect(g.nodes.get(mood.id)!.col).toBe(-1)
    expect(g.nodes.get(banner.id)!.col).toBe(1)
    expect(g.edges.filter(e => e.type === 'reference').map(e => `${e.from}>${e.to}`).sort()).toEqual([`${G.id}>${banner.id}`, `${mood.id}>${G.id}`].sort())
    // nothing waits behind「+N」on a reference that is not followed
    expect(g.nodes.get(banner.id)!.more).toBeUndefined()
  })

  it('switched on, references are followed like sources, up and down', () => {
    const g = build({ reference: 'all' })
    for (const a of [mood, photo, sketch, banner, poster]) expect(g.nodes.has(a.id), a.name).toBe(true)
    expect(g.nodes.get(photo.id)!.col).toBe(-2)
    expect(g.nodes.get(sketch.id)!.col).toBe(-2)
    expect(g.nodes.get(poster.id)!.col).toBe(2)
  })

  it('switched off, no reference is drawn; the source chain stays', () => {
    const g = build({ reference: 'off' })
    expect(shown(g)).toEqual(['chest.glb', 'chest.md', 'chest_basecolor.png', 'chest_high.blend', 'chest_icon.png', 'chest_turnaround.png'])
    expect(g.edges.some(e => e.type === 'reference')).toBe(false)
  })

  it('来源 off: only the centre’s references and what is around it; with 参考 followed, reference chains only', () => {
    expect(shown(build({ source: false }))).toEqual(['banner.png', 'chest.glb', 'chest.md', 'chest_basecolor.png', 'mood.png'])
    const g = build({ source: false, reference: 'all' })
    expect(shown(g)).toEqual(['banner.png', 'chest.glb', 'chest.md', 'chest_basecolor.png', 'mood.png', 'photo.jpg', 'poster.png'])
    expect(g.edges.some(e => e.type === 'source' && e.rel)).toBe(false)
  })

  it('引用 and 归属 each hide their lines and the nodes only they hold', () => {
    const noUses = build({ uses: false })
    expect(noUses.nodes.has(tex.id)).toBe(false)
    expect(noUses.nodes.has(doc.id)).toBe(true)
    const noBelongs = build({ belongs: false })
    expect(noBelongs.nodes.has(doc.id)).toBe(false)
    expect(noBelongs.nodes.has(tex.id)).toBe(true)
    const bare = build({ source: false, reference: 'off', uses: false, belongs: false })
    expect([...bare.nodes.keys()]).toEqual([G.id])
    expect(bare.edges).toEqual([])
  })

  it('how an asset without a drawn upstream was made still sits before it; not when neither chain type is drawn', () => {
    const made: GraphInput = { center: G, up: lineage(G.id, [], [], { provenance: { [G.id]: prov('ai-generate') } }), down: lineage(G.id, [], []), relations: { outgoing: [], incoming: [] } }
    expect(buildGraph(made, { down: 2, open: {} }, tr).nodes.has(`rec:${G.id}`)).toBe(true)
    expect(buildGraph(made, { down: 2, open: {}, types: { ...DEFAULT_GRAPH_TYPES, source: false, reference: 'off' } }, tr).nodes.has(`rec:${G.id}`)).toBe(false)
  })

  it('a reference drawn for one level is where the graph stops: nothing above it, not its provenance either', () => {
    /* the centre looked at mood.png, which was itself made by a run (it has a provenance) from assets this graph did
       not ask about: drawing that provenance as its origin would read as「made from nothing」 */
    const one: GraphInput = {
      center: G,
      up: lineage(G.id, [B, mood], [src(G.id, B.id), ref(G.id, mood.id)], { provenance: { [mood.id]: prov('ai-generate'), [B.id]: prov('manual') } }),
      down: lineage(G.id, [], []),
      relations: { outgoing: [], incoming: [] }
    }
    const near = buildGraph(one, { down: 2, open: {} }, tr)
    expect(near.nodes.has(mood.id)).toBe(true)
    expect(near.nodes.has(`rec:${mood.id}`)).toBe(false)
    // the top of the source chain still says how it was made
    expect(near.nodes.has(`rec:${B.id}`)).toBe(true)
    // followed, the reference's own upstream is known: no input above it → its provenance is its origin
    const all = buildGraph(one, { down: 2, open: {}, types: { ...DEFAULT_GRAPH_TYPES, reference: 'all' } }, tr)
    expect(all.nodes.has(`rec:${mood.id}`)).toBe(true)
  })

  it('the 参考 switch goes round one level → followed → off; the lineage requests follow the chain types', () => {
    expect(nextReference('near')).toBe('all')
    expect(nextReference('all')).toBe('off')
    expect(nextReference('off')).toBe('near')
    expect(chainTypes(DEFAULT_GRAPH_TYPES)).toEqual(['source'])
    expect(chainTypes({ ...DEFAULT_GRAPH_TYPES, reference: 'all' })).toEqual(['source', 'reference'])
    expect(chainTypes({ ...DEFAULT_GRAPH_TYPES, source: false })).toEqual([])
  })

  it('the centre’s own references, asked for apart, merge into the chains without doubles', () => {
    const chains = lineage(G.id, [B, T], [src(G.id, B.id), src(B.id, T.id)], { provenance: { [B.id]: prov('manual') } })
    const near = lineage(G.id, [mood, B], [ref(G.id, mood.id), src(G.id, B.id)], { provenance: { [mood.id]: prov('ai-generate') } })
    const m = mergeLineage(chains, near)
    expect(m.nodes.map(n => n.id).sort()).toEqual([B.id, T.id, mood.id].sort())
    expect(m.edges).toHaveLength(3)
    expect(Object.keys(m.provenance).sort()).toEqual([B.id, mood.id].sort())
    expect(mergeLineage(null, null)).toEqual({ nodes: [], edges: [], missing: [], provenance: {} })
  })
})

describe('fitting the graph into the view (ADR-083)', () => {
  const small = { x0: -200, y0: -100, x1: 200, y1: 100 }
  /* 40 columns of nodes: 9 000 px wide */
  const huge = { x0: -6000, y0: -900, x1: 3000, y1: 900 }
  const W = 900, H = 600
  const inside = (b: typeof small, v: { z: number; tx: number; ty: number }) =>
    b.x0 * v.z + v.tx >= 0 && b.x1 * v.z + v.tx <= W && b.y0 * v.z + v.ty >= 0 && b.y1 * v.z + v.ty <= H

  it('a graph that fits opens centred at 100 %', () => {
    const v = fitView(small, W, H, 0, false)
    expect(v.z).toBe(1)
    expect(inside(small, v)).toBe(true)
    expect(fitView(small, W, H, 0, true)).toEqual(v)
  })

  it('a large graph opens readable — 55 %, the centre asset at 62 % of the width — and is panned', () => {
    const v = fitView(huge, W, H, 0, false)
    expect(v.z).toBe(ZOOM_OPEN_MIN)
    expect(v.tx).toBeCloseTo(W * 0.62)
    expect(inside(huge, v)).toBe(false)
  })

  it('「适应」shrinks until the whole graph is inside, however large', () => {
    const v = fitView(huge, W, H, 0, true)
    expect(v.z).toBeLessThan(0.1)
    expect(v.z).toBeCloseTo(W / (9000 + 80))
    expect(inside(huge, v)).toBe(true)
    // taller than wide: the height decides
    const tall = { x0: -100, y0: -4000, x1: 100, y1: 4000 }
    expect(inside(tall, fitView(tall, W, H, 0, true))).toBe(true)
  })

  it('the zoom controls reach 35 %, or as far out as the whole graph needs', () => {
    expect(minZoom(small, W, H)).toBe(ZOOM_MIN)
    expect(minZoom(huge, W, H)).toBeCloseTo(fitZoom(huge, W, H))
    expect(minZoom(huge, W, H)).toBeLessThan(ZOOM_MIN)
    // never to nothing, and a view without a size yet does not divide by zero
    expect(fitZoom({ x0: -1e7, y0: 0, x1: 1e7, y1: 0 }, W, H)).toBe(ZOOM_FLOOR)
    expect(fitZoom(huge, 0, 0)).toBe(1)
    expect(ZOOM_THUMBS).toBeLessThan(ZOOM_OPEN_MIN)
  })
})

describe('discarded lineage', () => {
  const asset = (id: string, discarded = true) => summary({ id, name: id, discarded })
  const A = asset('A', false), B = asset('B'), C = asset('C', false), D = asset('D'), E = asset('E')
  const graph = (edges: LineageEdge[], open: Record<string, boolean> = {}, discarded = false) =>
    buildGraph({ center: A, down: lineage(A.id, [B, C, D, E], edges), relations: { outgoing: [], incoming: [] } },
      { down: 2, open, types: { ...DEFAULT_GRAPH_TYPES, discarded } }, tr)
  const abc = [src('B', 'A'), src('C', 'B')]
  it('connects A to C without creating an editable A–C relation', () => {
    const g = graph(abc)
    expect(g.order).toEqual(['A', 'C'])
    expect(g.edges).toMatchObject([{ from: 'A', to: 'C', via: ['B'], rel: undefined }])
    expect(g.nodes.get('C')!.col).toBe(1)
    expect(graph(abc, { B: true }).order).toEqual(['A', 'B', 'C'])
  })
  it('stacks D and E beside A independently of the folded segment', () => {
    const edges = [...abc, src('D', 'A'), src('E', 'A')]
    const g = graph(edges)
    expect(g.nodes.get('discard:A')?.items).toEqual([D, E])
    expect(graph(edges, { D: true, E: true }).order).toEqual(['A', 'C', 'D', 'E'])
    expect(graph(edges, {}, true).order).toEqual(['A', 'B', 'C', 'D', 'E'])
  })
  it('looks through two consecutive drafts in either direction', () => {
    const edges = [src('B', 'A'), src('D', 'B'), src('C', 'D')]
    const up = buildGraph({ center: C, up: lineage(C.id, [A, B, D], edges), relations: { outgoing: [], incoming: [] } }, { down: 2, open: {} }, tr)
    for (const g of [graph(edges), up]) expect(g.edges).toMatchObject([{ from: 'A', to: 'C', via: ['B', 'D'] }])
  })
  it('keeps a discarded centre', () => {
    const g = buildGraph({ center: B, up: lineage(B.id, [A], [abc[0]]), down: lineage(B.id, [C], [abc[1]]), relations: { outgoing: [], incoming: [] } }, { down: 2, open: {} }, tr)
    expect(g.nodes.get('B')).toMatchObject({ center: true, asset: B })
    expect(g.edges).toHaveLength(2)
  })
  it('keeps the terminal branch of a hidden intermediate node reachable', () => {
    const edges = [...abc, src('D', 'B'), src('E', 'D')]
    const g = graph(edges)
    expect(g.nodes.get('discard:B')?.items).toEqual([D, E])
    expect(g.edges.map(e => e.to)).toEqual(['C', 'discard:B'])
    expect(graph(edges, { B: true }).edges.find(e => e.to === 'discard:B')?.from).toBe('B')
  })
})
