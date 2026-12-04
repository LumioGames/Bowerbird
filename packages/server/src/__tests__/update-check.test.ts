/** Server self-update detection reported on GET /api/v1/health (ADR-102). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../index.js'
import { createUpdateChecker } from '../update-check.js'
import { createFakeHub, type FakeHub } from './fake-hub.js'

let tmps: string[] = []
let fake: FakeHub | null = null
let app: Awaited<ReturnType<typeof buildApp>> | null = null

function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-upd-'))
  tmps.push(d)
  return d
}

afterEach(async () => {
  await app?.close()
  fake?.cleanup()
  app = null
  fake = null
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('createUpdateChecker (ADR-102)', () => {
  it('detects package.json version changes and ignores transient missing/broken files mid-upgrade', () => {
    const dir = mkTmp()
    const pkg = path.join(dir, 'package.json')
    const entry = path.join(dir, 'app.js')
    fs.writeFileSync(pkg, JSON.stringify({ name: 'test', version: '0.1.0' }))
    fs.writeFileSync(entry, '// v1')

    let clock = 1000
    const check = createUpdateChecker({ startedVersion: '0.1.0', pkgPath: pkg, watchFiles: [entry], throttleMs: 100, now: () => clock })
    expect(check()).toEqual({ updateAvailable: false })

    // transient disappearance mid-rebuild must not trip falsely
    fs.rmSync(pkg)
    clock += 200
    expect(check()).toEqual({ updateAvailable: false })

    // new version lands on disk
    fs.writeFileSync(pkg, JSON.stringify({ name: 'test', version: '0.2.0' }))
    clock += 200
    expect(check()).toEqual({ updateAvailable: true, latestVersion: '0.2.0' })
  })

  it('detects source rebuilds even when package.json version stays the same', () => {
    const dir = mkTmp()
    const pkg = path.join(dir, 'package.json')
    const webIndex = path.join(dir, 'index.html')
    fs.writeFileSync(pkg, JSON.stringify({ version: '0.1.0' }))
    fs.writeFileSync(webIndex, '<script src="/assets/a.js"></script>')

    let clock = 1000
    const check = createUpdateChecker({ startedVersion: '0.1.0', pkgPath: pkg, watchFiles: [webIndex], throttleMs: 50, now: () => clock })
    expect(check()).toEqual({ updateAvailable: false })

    fs.writeFileSync(webIndex, '<script src="/assets/b-rebuilt.js"></script>')
    const t = new Date(Date.now() + 5000)
    fs.utimesSync(webIndex, t, t)
    clock += 100
    expect(check()).toEqual({ updateAvailable: true })
  })
})

describe('GET /api/v1/health update signal (ADR-102)', () => {
  it('omits updateAvailable when unchanged and reports updateAvailable + latestVersion once files update', async () => {
    const dir = mkTmp()
    const pkg = path.join(dir, 'package.json')
    const webDir = path.join(dir, 'web')
    fs.mkdirSync(webDir, { recursive: true })
    fs.writeFileSync(pkg, JSON.stringify({ version: '0.1.0' }))
    fs.writeFileSync(path.join(webDir, 'index.html'), '<html>v1</html>')

    fake = createFakeHub()
    app = await buildApp({
      hub: fake.hub, host: '127.0.0.1', webDir, version: '0.1.0',
      updatePkgPath: pkg, updateWatchFiles: [path.join(webDir, 'index.html')], updateCheckThrottleMs: 0
    })

    const h1 = await app.inject({ method: 'GET', url: '/api/v1/health' })
    expect(h1.statusCode).toBe(200)
    expect(h1.json().updateAvailable).toBeUndefined()

    fs.writeFileSync(pkg, JSON.stringify({ version: '0.2.0' }))
    const h2 = await app.inject({ method: 'GET', url: '/api/v1/health' })
    expect(h2.statusCode).toBe(200)
    expect(h2.json()).toMatchObject({ status: 'ok', version: '0.1.0', updateAvailable: true, latestVersion: '0.2.0' })
  })
})
