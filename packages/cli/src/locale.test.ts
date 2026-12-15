import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CoreError, createHub, type Hub } from '@bowerbird/core'
import { lanWarning, type RunningServer } from '@bowerbird/server'
import { LOCALE_IDS } from '@bowerbird/schema'
import { LIB, detail, summary } from '../../server/src/__tests__/fake-hub.js'
import { buildProgram, run, type CliIO } from './program.js'

let cwd: string
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-locale-')) })
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

function io(env: NodeJS.ProcessEnv = {}): CliIO {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected server start') }
  return {
    cwd, env: { BOWERBIRD_HOME: path.join(cwd, 'home'), LANG: 'zh_CN.UTF-8', ...env },
    createHub, startServer: unexpected, runMcpServer: unexpected, defaultUrl: null,
    locate: () => ({ pluginsDir: null, webDir: null }), out: () => {}, err: () => {}
  }
}

async function bb(args: string[], options = io()) {
  const out: string[] = [], err: string[] = []
  const code = await run(args, { ...options, out: s => out.push(s), err: s => err.push(s) })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

it('shows --lang in the Chinese help tree and uses the system locale by default', async () => {
  const program = buildProgram(io())
  const hash = createHash('sha256')
  function visit(cmd: typeof program) {
    cmd.configureOutput({ getOutHelpWidth: () => 80 })
    hash.update(cmd.helpInformation() + '\n')
    cmd.commands.forEach(visit)
  }
  visit(program)
  expect(hash.digest('hex')).toBe('00a1ce386f50e7749fc391f2ee1b5500ced9b93cb2355fd49eada7d3d17592cf')
  const help = (await bb(['--help'])).out
  expect(help).toContain('游戏资产管理器')
  expect(help).toContain('--lang <语言>')
  expect(help).toContain(`帮助与输出语言（${LOCALE_IDS.join('/')}），优先于 BOWERBIRD_LANG 和系统语言`)
  expect((await bb(['--help'], io({ LANG: 'en_US.UTF-8' }))).out).toContain('--lang')
  expect((await bb(['--help'], io({ BOWERBIRD_LANG: 'en' }))).out).toContain('--lang')
})

it('accepts either global spelling before or after commands and overrides the environment', async () => {
  for (const args of [['--lang=en'], ['--lang', 'en', 'serve'], ['search', '--lang=en'], ['plugin', 'add', '--lang', 'en'], ['render', '--help', '--lang=en']]) {
    const r = await bb(args.includes('--help') ? args : [...args, '--help'], io({ BOWERBIRD_LANG: 'zh-CN' }))
    expect(r.code).toBe(0)
    expect(r.out).toContain('Usage: bb')
    expect(r.out).not.toMatch(/\p{Script=Han}/u)
  }
})

it('reports unsupported languages and argument errors before opening a library', async () => {
  for (const args of [['--lang=fr', '--help'], ['search']]) {
    const r = await bb(args, io({ BOWERBIRD_LANG: 'fr' }))
    expect(r.code).toBe(1)
    expect(r.err).toContain(LOCALE_IDS.join(', '))
  }
  expect((await bb(['get', '--lang=en'])).err).toContain('missing required argument')
  const invalid = await bb(['--json', '--lang=fr'])
  expect(JSON.parse(invalid.out)).toEqual({ error: { code: 'validation_failed', message: expect.stringContaining(LOCALE_IDS.join(', ')), details: { reason: 'commander.invalidArgument' } } })
  const r = await bb(['serve', '--port', 'bad', '--lang=en', '--json'])
  expect(r.err).toBe('')
  expect(JSON.parse(r.out)).toEqual({ error: { code: 'validation_failed', message: expect.stringContaining('Invalid port: bad'), details: { reason: 'commander.invalidArgument' } } })
})

it('labels experimental plugins in both list spellings', async () => {
  const opts = io()
  opts.locate = () => ({ pluginsDir: path.resolve(import.meta.dirname, '../../../plugins'), webDir: null })
  const list = (await bb(['plugins', '--lang', 'en'], opts)).out
  expect(list).toContain('Modeling (Experimental)')
  expect(list).not.toMatch(/\p{Script=Han}/u)
  expect(list.match(/ \(Experimental\)/g)).toHaveLength(3)
  expect((await bb(['plugin', 'list'], opts)).out.match(/（试验）/g)).toHaveLength(3)
})

it('localizes local success and kernel errors while keeping JSON fields and user data', async () => {
  const opts = io({ BOWERBIRD_LANG: 'en' })
  expect((await bb(['plugin', 'list'], opts)).out).toBe('No plugins installed.')
  opts.createHub = async options => {
    const hub = await createHub(options)
    try { await hub.library('空') } finally { await hub.close() }
    throw new Error('Expected a missing library')
  }
  expect((await bb(['plugin', 'list'], opts)).err).toBe('Error: Library not found: 空.')
  const result = await bb(['plugin', 'list', '--json'], opts)
  expect(JSON.parse(result.out)).toEqual({ error: { code: 'internal', message: 'Library not found: 空.' } })
})

it('localizes capability output while preserving the JSON request and user tags', async () => {
  const opts = io({ BOWERBIRD_URL: 'http://local' })
  const asset = summary({ tags: ['宝箱'] })
  let request: Request | undefined
  opts.fetch = async (input, init) => {
    request = new Request(input, init)
    return Response.json({ items: [asset], total: 1, cursor: null })
  }
  const r = await bb(['search', '--library', LIB, '--lang=en'], opts)
  expect(r.code, r.err).toBe(0)
  expect(request?.headers.get('Accept-Language')).toBe('en')
  expect(request?.headers.get('Content-Type')).toBe('application/json')
  expect(r.out).toContain('Stage=production Review=pending Tags=宝箱')
  expect(r.out.replace('宝箱', '')).not.toMatch(/\p{Script=Han}/u)
})

it('uses translated provenance and relation notes in English get output', async () => {
  const opts = io({ BOWERBIRD_URL: 'http://local' })
  const note = { note: '新版本', noteI18n: { source: '新版本', translations: { en: 'New version' } } }
  const asset = detail({ provenance: { method: 'manual', by: 'user:test', at: '2026-01-01T00:00:00Z', ...note } })
  opts.fetch = async url => Response.json(String(url).endsWith('/summary') ? { text: 'Image' } : {
    ...asset, relations: { incoming: [], outgoing: [
      { type: 'source', target: summary(), to: LIB, note: '经由已清理的 B', noteI18n: { source: '经由已清理的 B', translations: { en: 'Via B' } } },
      { type: 'source', target: summary(), to: LIB, note: 'Legacy note' }
    ] }
  })
  const result = await bb(['get', asset.id, '--library', LIB, '--lang', 'en'], opts)
  expect(result.code, result.err).toBe(0)
  expect(result.out).toContain('New version')
  expect(result.out).toContain('Via B')
  expect(result.out).toContain('Legacy note')
  expect(result.out).not.toMatch(/新版本|经由已清理/)
})

it('passes the resolved locale to the MCP server', async () => {
  let locale
  const r = await bb(['mcp', '--lang', 'en'], { ...io(), runMcpServer: async opts => { locale = opts.locale } })
  expect(r.code).toBe(0)
  expect(locale).toBe('en')
})

it.each(['zh-CN', 'en'])('retries only library_locked and localizes the temporary server and HTTP calls (%s)', async locale => {
  let attempts = 0
  const opts = io({ BOWERBIRD_LANG: locale })
  const headers: Array<string | null> = []
  const data = { items: [], total: 0 }
  opts.createHub = async () => ({
    libraries: () => [{ id: 'lib' }], defaultLibraryId: () => 'lib', close: async () => {},
    library: async () => {
      if (++attempts === 1) throw new CoreError('conflict', 'busy', { reason: 'library_locked' })
      return {}
    }
  } as unknown as Hub)
  let started
  opts.startServer = async o => {
    started = o.locale
    return { url: 'http://local', close: async () => {} } as Awaited<ReturnType<CliIO['startServer']>>
  }
  opts.fetch = async (url, init) => {
    headers.push(new Headers(init?.headers).get('Accept-Language'))
    return Response.json(String(url).endsWith('/libraries') ? { libraries: [{ id: 'lib' }], defaultLibrary: 'lib' } : data)
  }
  const result = await bb(['search', '--json'], opts)
  expect(attempts).toBe(2)
  expect(started).toBe(locale)
  expect(new Set(headers)).toEqual(new Set([locale]))
  expect(JSON.parse(result.out)).toEqual(data)
  attempts = 0
  opts.createHub = async () => ({
    libraries: () => { attempts++; throw new CoreError('conflict', '另一个 Bowerbird 进程') }, close: async () => {}
  } as unknown as Hub)
  expect((await bb(['search'], opts)).code).toBe(1)
  expect(attempts).toBe(1)
})

it('passes the locale to serve startup notices', async () => {
  const opts = io()
  opts.installSignalHandlers = false
  const url = 'http://127.0.0.1:7420'
  let closed: Promise<void> | undefined
  opts.startServer = async o => {
    o.print?.(lanWarning(url, o.locale))
    return { url, port: 7420 } as RunningServer
  }
  opts.onServe = ({ hub, forget }) => { forget(); closed = hub.close() }
  const result = await bb(['serve', '--lang=en'], opts)
  await closed
  expect(result.err).toBe(lanWarning(url, 'en'))
  expect(result.out).toContain('Bowerbird started at ' + url)
})

it.each(['', '  \t'])('ignores blank BOWERBIRD_LANG %j', async BOWERBIRD_LANG => {
  expect(await bb(['--help'], io({ BOWERBIRD_LANG }))).toEqual(await bb(['--help']))
})
