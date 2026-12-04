/** Safe trash / untrack of missing and parked assets (ADR-100). */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupTmp, ctx, makeLib, type TestLib } from './harness.js'

let libs: TestLib[] = []
async function lib(o?: Parameters<typeof makeLib>[0]): Promise<TestLib> { const t = await makeLib(o); libs.push(t); return t }
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

const PNG = (s: string) => Buffer.from(`PNG:${s}`)

/** Create asset A, delete it + replace its path with a distinct asset B so A becomes parked under `.bowerbird/missing/<A>/`. */
async function makeParkedPair(t: TestLib) {
  t.write('ui/icon.png', PNG('original-A'))
  await t.scan()
  await t.keep('ui/icon.png')
  const idA = t.idOf('ui/icon.png')

  // B lives elsewhere first, then replaces A's file + sidecar at ui/icon.png
  t.write('ui/other.png', PNG('real-B'))
  await t.scan()
  await t.keep('ui/other.png')
  const idB = t.idOf('ui/other.png')
  const metaB = t.sidecar('ui/other.png')

  t.rm('ui/icon.png')
  t.rm('ui/icon.png.bmeta')
  t.rm('ui/other.png')
  t.rm('ui/other.png.bmeta')
  t.write('ui/icon.png', PNG('real-B'))
  t.setSidecar('ui/icon.png', metaB)
  await t.scan()

  expect(t.row(idA)!.missing).toBe(1)
  expect(t.row(idA)!.path).toMatch(/^\.bowerbird\/missing\//)
  expect(t.row(idB)!.missing).toBe(0)
  expect(t.row(idB)!.path).toBe('ui/icon.png')
  return { idA, idB }
}

describe('safe removal & untrack of missing / parked assets (ADR-100)', () => {
  it('untracking a parked missing asset never touches disk outside trash or creates .bowerbird/missing/', async () => {
    const t = await lib()
    const { idA, idB } = await makeParkedPair(t)

    const res = await t.svc.untrack(idA, ctx)
    expect(res.trashId).toBeTruthy()
    expect(t.exists('.bowerbird/missing')).toBe(false)
    // live asset B and its real file + sidecar remain completely intact
    expect(t.exists('ui/icon.png')).toBe(true)
    expect(fs.readFileSync(t.abs('ui/icon.png')).toString()).toBe('PNG:real-B')
    expect(t.sidecar('ui/icon.png').id).toBe(idB)
    // trash record keeps the real original sidecar path, not `.bowerbird/missing/...`
    const trash = await t.svc.trashList()
    const item = trash.items.find(x => x.id === res.trashId)!
    expect(item.originalPath).toBe('ui/icon.png.bmeta')
    expect(item.recordOnly).toBe(true)
  })

  it('trashing a missing asset never deletes a real file or another asset sidecar that appeared at its path before scan', async () => {
    const t = await lib()
    t.write('ui/banner.png', PNG('old-A'))
    await t.scan()
    await t.keep('ui/banner.png')
    const idA = t.idOf('ui/banner.png')

    // A vanishes (missing-file)
    t.rm('ui/banner.png')
    t.rm('ui/banner.png.bmeta')
    await t.scan()
    expect(t.row(idA)!.missing).toBe(1)

    // Before a rescan runs, someone creates a brand-new asset B + its own .bmeta at ui/banner.png
    const foreignMeta = { ...t.svc.store.meta(t.row(idA)!), id: '01936b2a-0000-7000-8000-000000009999' }
    t.write('ui/banner.png', PNG('brand-new-real-file'))
    t.setSidecar('ui/banner.png', foreignMeta)

    // Trashing missing A must NOT move the real file OR the foreign sidecar!
    const { trashId } = await t.svc.trash(idA, { force: true }, ctx)
    expect(trashId).toBeTruthy()
    expect(t.exists('ui/banner.png')).toBe(true)
    expect(fs.readFileSync(t.abs('ui/banner.png')).toString()).toBe('PNG:brand-new-real-file')
    expect(t.exists('ui/banner.png.bmeta')).toBe(true)
    expect(t.sidecar('ui/banner.png').id).toBe('01936b2a-0000-7000-8000-000000009999')
    // trash entry is record-only and holds A's own metadata
    const trash = await t.svc.trashList()
    expect(trash.items.find(x => x.id === trashId)!.recordOnly).toBe(true)
  })

  it('untracking a missing asset whose path now holds a foreign sidecar does not touch the foreign sidecar', async () => {
    const t = await lib()
    t.write('ui/card.png', PNG('old-A'))
    await t.scan()
    await t.keep('ui/card.png')
    const idA = t.idOf('ui/card.png')

    t.rm('ui/card.png')
    t.rm('ui/card.png.bmeta')
    await t.scan()
    expect(t.row(idA)!.missing).toBe(1)

    const foreignMeta = { ...t.svc.store.meta(t.row(idA)!), id: '01936b2a-0000-7000-8000-000000008888' }
    t.write('ui/card.png', PNG('new-B'))
    t.setSidecar('ui/card.png', foreignMeta)

    const res = await t.svc.untrack(idA, ctx)
    expect(res.trashId).toBeTruthy()
    expect(t.exists('ui/card.png')).toBe(true)
    expect(t.exists('ui/card.png.bmeta')).toBe(true)
    expect(t.sidecar('ui/card.png').id).toBe('01936b2a-0000-7000-8000-000000008888')
  })

  it('confirm-deleted on missing-file never moves a real file that reappeared before scan', async () => {
    const t = await lib()
    t.write('ui/prop.png', PNG('old-A'))
    await t.scan()
    await t.keep('ui/prop.png')
    const idA = t.idOf('ui/prop.png')
    t.rm('ui/prop.png')
    await t.scan()
    const iss = t.issues('missing-file').find(i => i.asset_id === idA)!

    // Real file reappears on disk before scan
    t.write('ui/prop.png', PNG('reappeared'))
    await t.svc.resolveIssue(iss.id, { action: 'confirm-deleted' }, ctx)
    expect(t.exists('ui/prop.png')).toBe(true)
    expect(fs.readFileSync(t.abs('ui/prop.png')).toString()).toBe('PNG:reappeared')
  })
})
