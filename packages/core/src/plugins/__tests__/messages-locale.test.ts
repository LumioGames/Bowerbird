import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { formatMessage, messageOf, PluginPackageJson } from '@bowerbird/schema'
import { CanvasStore } from '../../canvases/store.js'
import { CoreError } from '../../contracts.js'
import { createEventBus } from '../../events.js'
import { checkName, normRel } from '../../library/paths.js'
import { silentLogger } from '../../log.js'
import { cleanupTmp, ctx, makeLib, tmpDir, type MakeLibOptions, type TestLib } from '../../service/__tests__/harness.js'
import { createPluginHostImpl } from '../host.js'
import { apiVersionProblem, KERNEL_VERSION, readManifest } from '../manifest.js'
import { machine, writePlugin } from './helpers.js'

let lib: TestLib | undefined
afterEach(async () => { await lib?.close(); lib = undefined; cleanupTmp() })

async function openLibrary(options?: MakeLibOptions) {
  lib = await makeLib(options)
  return lib
}

async function checkError(run: () => unknown, code: CoreError['code'], source: string, english: string) {
  const error = await Promise.resolve().then(run).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(CoreError)
  expect(error).toMatchObject({ code, message: source })
  expect(formatMessage(messageOf(error))).toBe(source)
  expect(formatMessage(messageOf(error), 'en')).toBe(english)
  return error as CoreError
}

it('identifies a live writer by its reason in either language', async () => {
  const t = await openLibrary()
  await checkError(() => t.hub.library('gone'), 'not_found', '资产库不存在：gone', 'Library not found: gone.')
  await t.hub.close()
  const pid = process.ppid
  fs.writeFileSync(path.join(t.home, 'libraries', t.id, 'writer.lock'), JSON.stringify({ pid }))
  const error = await checkError(() => t.reopen(), 'conflict',
    `资产库正被另一个 Bowerbird 进程使用（进程 ${pid}）：${t.root}`,
    `Another Bowerbird process (PID ${pid}) is using the library at ${t.root}.`)
  expect(error.details).toEqual({ reason: 'library_locked', pid, root: t.root })
})

it('keeps record conflicts distinct from a writer lock', async () => {
  const t = await openLibrary()
  const file = '图{0}.png'
  t.write(file, 'original')
  await t.scan()
  await t.keep(file)
  const meta = t.sidecar(file)
  t.write(file + '.bmeta', '{')
  const broken = await checkError(() => t.svc.core.writeMeta(file, meta), 'conflict',
    `${file} 的记录文件读不出来，没有覆盖它`, `Bowerbird could not read the record file for ${file} and left it unchanged.`)
  expect(broken.details).toEqual({ path: file + '.bmeta' })
  expect(t.read(file + '.bmeta')).toBe('{')
  t.setSidecar(file, { ...meta, description: 'changed elsewhere' })
  const changed = await checkError(() => t.svc.core.writeMeta(file, meta), 'conflict',
    `${file} 的记录刚被别处改过，请再试一次`, `The record for ${file} just changed elsewhere. Try again.`)
  expect(changed.details).toEqual({ path: file })
})

it('preserves invalid paths, names and canvas IDs verbatim', async () => {
  const value = '../原图$&{0}'
  const error = await checkError(() => normRel(value), 'validation_failed', `路径不合法：${value}`, `Invalid path: ${value}.`)
  expect(error.details).toEqual({ path: value })
  await checkError(() => normRel('C:/x'), 'validation_failed', '路径不合法：C:/x', 'Invalid path: C:/x.')
  await checkError(() => checkName(value), 'validation_failed', `名称不合法：${value}`, `Invalid name: ${value}.`)
  const store = new CanvasStore(tmpDir('canvas'))
  await checkError(() => store.get(value), 'validation_failed', `画布标识不合法：${value}`, `Invalid canvas ID: ${value}.`)
})

it('reports invalid canvas folders on both reads and writes', async () => {
  const base = tmpDir('canvas')
  fs.symlinkSync(tmpDir('target'), path.join(base, 'canvases'), 'junction')
  const store = new CanvasStore(base)
  await checkError(() => store.get('draft'), 'validation_failed', '画布目录无效', 'The canvas folder is invalid.')
  await checkError(() => store.put('draft', { id: 'draft', versions: [] }), 'validation_failed', '画布目录无效', 'The canvas folder is invalid.')
})

it('reports unsupported image searches and malformed query cursors', async () => {
  const t = await openLibrary({ realEngines: true })
  const error = await checkError(() => t.svc.search({ filter: { similarTo: 'image' } }, ctx), 'unsupported',
    '以图搜图需要语义搜索插件，现在没有安装', 'Search by image requires a semantic search plugin. None is installed.')
  expect(error.details).toEqual({ feature: 'similarTo' })
  await checkError(() => t.svc.search({ cursor: 'invalid' }, ctx), 'validation_failed', 'cursor is not valid', 'cursor is not valid')
})

it('retains the installation failure template alongside the original version warning', async () => {
  const base = tmpDir('install')
  const cfg = machine()
  const host = createPluginHostImpl({ builtinDirs: [], installDir: path.join(base, 'plugins'), machineConfig: cfg.get,
    saveMachineConfig: cfg.save, log: silentLogger, events: createEventBus() })
  const dir = writePlugin(base, 'future', { id: 'test.future', apiVersion: 2 })
  const current = KERNEL_VERSION.split('.').slice(0, 2).join('.')
  const problem = readManifest(dir)
  expect(problem.error).toBe(`这个插件需要更新版本的 Bowerbird（2.x），现在是 ${current}`)
  expect(apiVersionProblem(2)).toBe(problem.error)
  await expect(host.install(dir)).rejects.toMatchObject({ code: 'validation_failed', message: problem.error, details: { id: 'test.future' } })
  expect(formatMessage(messageOf(problem), 'en')).toBe(`This plugin requires a newer version of Bowerbird (2.x). You are running ${current}.`)
  const old = readManifest(writePlugin(base, 'old', { id: 'test.old', apiVersion: 0 }))
  expect(old.error).toBe(`这个插件是给旧版本 Bowerbird（0.x）写的，现在是 ${current}，需要插件更新`)
  expect(formatMessage(messageOf(old), 'en')).toBe(`This plugin was written for an older version of Bowerbird (0.x). You are running ${current}. Update the plugin.`)
  expect(apiVersionProblem(1)).toBeNull()
})

it('localizes missing and malformed plugin packages and separates manifest issues by language', () => {
  const dir = tmpDir('plugin-{0}')
  const missing = readManifest(dir)
  expect(missing.error).toBe(`找不到插件：${dir}`)
  expect(formatMessage(messageOf(missing), 'en')).toBe(`Plugin not found: ${dir}.`)
  const file = path.join(dir, 'package.json')
  fs.writeFileSync(file, '{')
  const malformed = readManifest(dir)
  expect(malformed.error).toBe('插件的 package.json 不是合法的 JSON')
  expect(formatMessage(messageOf(malformed), 'en')).toBe('The plugin’s package.json file contains invalid JSON.')
  fs.writeFileSync(file, '{}')
  const invalid = readManifest(dir)
  const issues = PluginPackageJson.safeParse({}).error!.issues.map(i => `${i.path.join('.')}: ${i.message}`)
  expect(invalid.error).toBe(`清单不合法：${issues.join('；')}`)
  expect(formatMessage(messageOf(invalid))).toBe(invalid.error)
  expect(formatMessage(messageOf(invalid), 'en')).toBe(`The plugin manifest is invalid. ${issues.join('. ')}.`)
})
