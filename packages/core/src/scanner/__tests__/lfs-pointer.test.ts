/** Git LFS pointer detection and missing-file cause details (ADR-099). */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupTmp, ctx, makeLib, type TestLib } from '../../service/__tests__/harness.js'
import { parseLfsPointer } from '../../library/lfs.js'

let libs: TestLib[] = []
async function lib(o?: Parameters<typeof makeLib>[0]): Promise<TestLib> { const t = await makeLib(o); libs.push(t); return t }
afterEach(async () => { for (const t of libs) await t.close(); libs = []; cleanupTmp() })

const sha256Of = (buf: Buffer) => 'sha256:' + createHash('sha256').update(buf).digest('hex')
const lfsPointerFor = (buf: Buffer) =>
  `version https://git-lfs.github.com/spec/v1\noid ${sha256Of(buf)}\nsize ${buf.byteLength}\n`

describe('parseLfsPointer', () => {
  it('parses valid Git LFS v1 and legacy hawser pointers', () => {
    const raw = Buffer.from('PNG:real-image-content')
    const oid = sha256Of(raw)
    expect(parseLfsPointer(Buffer.from(lfsPointerFor(raw)))).toEqual({ oid, size: raw.byteLength })
    expect(parseLfsPointer(`version https://hawser.github.com/spec/v1\r\noid ${oid}\r\nsize 12345\r\n`)).toEqual({ oid, size: 12345 })
  })

  it('rejects ordinary text, docs mentioning pointers, binary files and oversized buffers', () => {
    const raw = Buffer.from('PNG:real')
    const oid = sha256Of(raw)
    expect(parseLfsPointer('hello world')).toBeNull()
    expect(parseLfsPointer(`# Note\nversion https://git-lfs.github.com/spec/v1\noid ${oid}\nsize 8\n`)).toBeNull()
    expect(parseLfsPointer(`version https://git-lfs.github.com/spec/v1\noid ${oid}\nsize 8\nThis is extra prose.\n`)).toBeNull()
    expect(parseLfsPointer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d]))).toBeNull()
    expect(parseLfsPointer(Buffer.from(lfsPointerFor(raw) + 'x'.repeat(1100)))).toBeNull()
  })
})

describe('Git LFS pointer detection during scan (ADR-099)', () => {
  it('detects unpulled LFS pointers without rewriting .bmeta, cascading stale-upstream, or running pipeline, and recovers on pull', async () => {
    const t = await lib()
    const realImg = Buffer.from('PNG:' + 'pixel-data-'.repeat(200))
    t.write('ui/btn.png', realImg)
    await t.scan()
    await t.keep('ui/btn.png')
    const imgId = t.idOf('ui/btn.png')
    await t.svc.review(imgId, { status: 'approved' }, ctx)

    // downstream asset derived from ui/btn.png
    const derived = await t.svc.register({
      file: { name: 'btn_hover.png', data: Buffer.from('PNG:hover') },
      fields: { folder: 'ui', relations: [{ type: 'source', to: imgId }] }
    }, ctx)
    const beforeMeta = t.sidecar('ui/btn.png')
    const beforeRaw = fs.readFileSync(t.abs('ui/btn.png.bmeta'), 'utf8')
    t.pipeline.calls.length = 0

    // simulate fresh clone without git-lfs: real image replaced on disk by its LFS pointer
    t.write('ui/btn.png', lfsPointerFor(realImg))
    await t.scan()

    // .bmeta must stay byte-for-byte untouched: no bogus R4 version, review still approved
    expect(fs.readFileSync(t.abs('ui/btn.png.bmeta'), 'utf8')).toBe(beforeRaw)
    expect(t.sidecar('ui/btn.png').versions).toHaveLength(beforeMeta.versions!.length)
    expect(t.sidecar('ui/btn.png').review?.status).toBe('approved')

    // raises lfs-pointer instead of missing-file; no stale-upstream cascade; no pipeline work queued
    expect(t.issues('missing-file')).toEqual([])
    expect(t.issues('stale-upstream')).toEqual([])
    const lfsIssues = t.issues('lfs-pointer')
    expect(lfsIssues).toHaveLength(1)
    expect(lfsIssues[0]!.asset_id).toBe(imgId)
    expect(JSON.parse(lfsIssues[0]!.details_json)).toMatchObject({
      name: 'btn.png',
      oid: sha256Of(realImg),
      expectedSize: realImg.byteLength
    })
    expect(t.row(imgId)!.missing).toBe(1)
    expect(t.pipeline.calls.filter(c => c.id === imgId)).toEqual([])
    expect(t.issues('stale-upstream').filter(i => i.asset_id === derived.asset!.id)).toEqual([])

    // rescanning while still a pointer stays idempotent
    await t.scan()
    expect(fs.readFileSync(t.abs('ui/btn.png.bmeta'), 'utf8')).toBe(beforeRaw)
    expect(t.issues('lfs-pointer')).toHaveLength(1)

    // simulate `git lfs pull`: real image arrives on disk
    t.write('ui/btn.png', realImg)
    await t.scan()

    expect(t.issues('lfs-pointer')).toEqual([])
    expect(t.issues('missing-file')).toEqual([])
    expect(t.row(imgId)!.missing).toBe(0)
    expect(fs.readFileSync(t.abs('ui/btn.png.bmeta'), 'utf8')).toBe(beforeRaw)
    expect(t.pipeline.calls.some(c => c.id === imgId && c.stages === 'all')).toBe(true)
  })

  it('detects LFS pointers on fresh index build with existing .bmeta and on seen-only files without .bmeta', async () => {
    const t = await lib()
    const realA = Buffer.from('PNG:asset-with-meta')
    const realB = Buffer.from('PNG:seen-only-asset')
    t.write('a.png', realA)
    await t.scan()
    await t.keep('a.png')
    const idA = t.idOf('a.png')
    const rawA = fs.readFileSync(t.abs('a.png.bmeta'), 'utf8')

    // rebuild index from scratch while both files are LFS pointers
    t.write('a.png', lfsPointerFor(realA))
    t.write('b.png', lfsPointerFor(realB))
    await t.reopen({ dropIndex: true })
    await t.svc.scanner.idle()

    expect(fs.readFileSync(t.abs('a.png.bmeta'), 'utf8')).toBe(rawA)
    expect(t.exists('b.png.bmeta')).toBe(false)
    const lfsIssues = t.issues('lfs-pointer')
    expect(lfsIssues).toHaveLength(2)
    expect(lfsIssues.map(i => i.asset_id).sort()).toEqual([idA, t.idOf('b.png')].sort())

    // deleting seen-only pointer removes it from index; pulling a.png resolves its issue
    t.rm('b.png')
    t.write('a.png', realA)
    await t.scan()
    expect(t.rowByPath('b.png')).toBeUndefined()
    expect(t.issues('lfs-pointer')).toEqual([])
    expect(t.row(idA)!.missing).toBe(0)
  })

  it('transitions from lfs-pointer to missing-file (sidecar-only) if the pointer file itself is deleted, and distinguishes sidecar-only vs both-gone', async () => {
    const t = await lib()
    const realA = Buffer.from('PNG:sidecar-only')
    const realB = Buffer.from('PNG:both-gone')
    t.write('a.png', realA)
    t.write('b.png', realB)
    await t.scan()
    await t.keep('a.png', 'b.png')
    const idA = t.idOf('a.png')
    const idB = t.idOf('b.png')

    t.write('a.png', lfsPointerFor(realA))
    await t.scan()
    expect(t.issues('lfs-pointer').map(i => i.asset_id)).toEqual([idA])

    // delete a.png (leaving a.png.bmeta) and delete both b.png + b.png.bmeta
    t.rm('a.png')
    t.rm('b.png')
    t.rm('b.png.bmeta')
    await t.scan()

    expect(t.issues('lfs-pointer')).toEqual([])
    const mfA = t.issues('missing-file').find(i => i.asset_id === idA)!
    const mfB = t.issues('missing-file').find(i => i.asset_id === idB)!
    expect(JSON.parse(mfA.details_json)).toMatchObject({ reason: 'sidecar-only' })
    expect(JSON.parse(mfB.details_json)).toMatchObject({ reason: 'both-gone' })
  })
})
