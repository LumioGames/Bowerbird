/**
 * The parts that do not need Lore: reading its events, the names a workspace is created under, the `.loreignore`
 * block, and which paths are safe to hand to Lore.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHistory } from '../history.js'
import { commandLabel, firstError, lore, LoreError, olderThan, parseEvents, pathArg, TIMED_OUT } from '../lore.js'
import { safeRelative } from '../store.js'
import { IGNORE_BEGIN, IGNORE_END, ignoreBlock, repositoryName, repositoryUrl, withBlock } from '../workspace.js'

const ev = (tagName: string, data: Record<string, unknown>) => JSON.stringify({ tagName, data })
const meta = (key: string, tag: string, data: unknown) => ev('metadata', { key, value: { tagName: tag, data } })
const A1 = `${'a'.repeat(64)}-${'1'.repeat(32)}`
const A2 = `${'b'.repeat(64)}-${'1'.repeat(32)}`
const R1 = 'c'.repeat(64)
const R2 = 'd'.repeat(64)
const R3 = 'e'.repeat(64)
const ZERO_ADDRESS = `${'0'.repeat(64)}-${'0'.repeat(32)}`

describe('Lore events', () => {
  it('reads one event per line and skips what is not one', () => {
    const out = ['Fragmenting files', ev('fileHash', { path: 'a', hash: 'x' }), '{broken', ev('complete', { status: 0 }), ''].join('\n')
    expect(parseEvents(out).map(e => e.tagName)).toEqual(['fileHash', 'complete'])
  })

  it('takes the first failing complete event as the error, not the success before it', () => {
    const events = parseEvents([
      ev('complete', { status: 0, error: { errorCode: 0, message: '' } }),
      ev('complete', { status: 111, error: { errorCode: 111, message: 'No remote configured' } })
    ].join('\n'))
    expect(firstError(events)).toBe('No remote configured')
    expect(firstError(parseEvents(ev('log', { level: 'error', message: 'invalid path\n  at x.rs' })))).toBe('invalid path')
    expect(firstError(parseEvents(ev('complete', { status: 0 })))).toBeNull()
  })

  it('reads a file history: newest first, with its metadata; deletions are left out', () => {
    const events = parseEvents([
      ev('fileHistory', { path: 'ui/b.md', revision: R3, revisionNumber: 3, address: ZERO_ADDRESS, size: 0, action: 'delete' }),
      meta('timestamp', 'numeric', 1_796_953_424_990), meta('message', 'string', 'del'), meta('created-by', 'string', 'user:a'),
      ev('fileHistory', { path: 'ui/b.md', revision: R2, revisionNumber: 2, address: A2, size: 8, action: 'keep' }),
      meta('timestamp', 'numeric', 1_796_953_424_986), meta('message', 'string', '改文本（执行者：agent:claude）'),
      meta('created-by', 'string', 'agent:claude'), meta('committed-by', 'string', 'agent:claude'),
      ev('fileHistory', { path: 'ui/a.md', revision: R1, revisionNumber: 1, address: A1, size: 8, action: 'add' }),
      meta('message', 'string', 'first'), meta('committed-by', 'string', 'user:alice'),
      ev('complete', { status: 0 })
    ].join('\n'))
    expect(parseHistory(events)).toEqual([
      { revision: R2, number: 2, at: new Date(1_796_953_424_986).toISOString(), actor: 'agent:claude', message: '改文本（执行者：agent:claude）', address: A2, size: 8 },
      { revision: R1, number: 1, at: '', actor: 'user:alice', message: 'first', address: A1, size: 8 }
    ])
  })

  it('names a failed command by its subcommand only: no path, message or identity', () => {
    expect(commandLabel(['commit', '改文本（执行者：agent:claude）'])).toBe('lore commit')
    expect(commandLabel(['file', 'history', 'ui/a.md', '10000'])).toBe('lore file history')
    expect(commandLabel(['stage', '--case', 'rename', 'ui/a.md'])).toBe('lore stage')
    expect(commandLabel(['stage', 'ui/a.md'])).toBe('lore stage')
    expect(commandLabel(['stage', 'move', 'a', 'b'])).toBe('lore stage move')
    expect(commandLabel(['repository', 'create', 'lore://h:41337/art'])).toBe('lore repository create')
    expect(new LoreError(['commit', 'x'], 40, 'nothing').message).toBe('lore commit 失败（40）：nothing')
  })

  it.skipIf(process.platform === 'win32')('a command that takes too long is stopped and reported at once', async () => {
    // a stand-in for lore that never answers
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-vlore-fake-'))
    fs.writeFileSync(path.join(dir, 'lore'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
    const before = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${before ?? ''}`
    try {
      const started = Date.now()
      const err = await lore(dir, ['sync'], { timeoutMs: 300 }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(LoreError)
      expect(err).toMatchObject({ code: TIMED_OUT })
      expect((err as Error).message).toMatch(/^lore sync 失败（-2）：0 秒内没有完成/)
      // the shell's own sleep still holds the output open: the answer does not wait for it
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      process.env.PATH = before
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compares versions', () => {
    expect(olderThan('0.14.2', '0.15.0')).toBe(true)
    expect(olderThan('0.15.0', '0.15.0')).toBe(false)
    expect(olderThan('1.0.0', '0.15.0')).toBe(false)
  })
})

describe('names', () => {
  it('a repository is named after the library folder, in the letters Lore takes', () => {
    expect(repositoryName('art-lib_1.0')).toBe('art-lib_1.0')
    expect(repositoryName('Art Library')).toBe('Art-Library')
    expect(repositoryName('角色 素材')).toBe('bowerbird-library')
    expect(repositoryName('-x.')).toBe('x')
  })

  it('the server address gets the repository name unless it already names one', () => {
    expect(repositoryUrl('lore://192.168.1.50:41337', 'art')).toBe('lore://192.168.1.50:41337/art')
    expect(repositoryUrl(' lore://192.168.1.50:41337/ ', 'art')).toBe('lore://192.168.1.50:41337/art')
    expect(repositoryUrl('lores://lore.example.com/team-art', 'art')).toBe('lores://lore.example.com/team-art')
    expect(repositoryUrl('192.168.1.50:41337', 'art')).toBe('192.168.1.50:41337/art')
  })

  it('only paths inside the library, and never Lore\'s own folder, are handed to Lore', () => {
    for (const ok of ['ui/boat.md', '.bowerbird', '角色 素材/hero.png', '-concept.png', '--force']) expect(safeRelative(ok)).toBe(true)
    for (const bad of ['', '.', '../x', '/etc/passwd', 'C:/x', '.lore/config.toml', 'a/../../b', 'a\0b']) expect(safeRelative(bad)).toBe(false)
  })

  it('a path starting with - is handed to Lore as ./-name, never as an option', () => {
    expect(pathArg('-concept.png')).toBe('./-concept.png')
    expect(pathArg('--force')).toBe('./--force')
    expect(pathArg('ui/-a.png')).toBe('ui/-a.png')
  })
})

describe('.loreignore block', () => {
  it('the library\'s .bbignore first, then the built-in rules, then the library\'s own files put back', () => {
    const block = ignoreBlock('# 备份\n*.blend1\r\n\nwork/\n')
    const lines = block.split('\n')
    expect(lines[0]).toBe(IGNORE_BEGIN)
    expect(lines.at(-2)).toBe(IGNORE_END)
    expect(lines.indexOf('*.blend1')).toBeLessThan(lines.indexOf('.*'))
    expect(lines.indexOf('work/')).toBeLessThan(lines.indexOf('.*'))
    expect(lines).not.toContain('# 备份')
    expect(lines.slice(lines.indexOf('.*'))).toEqual(expect.arrayContaining(['Thumbs.db', 'desktop.ini', '~$*', '*.tmp', '*.part', '*.crdownload', '!.bowerbird/', '!.bbignore', '!.loreignore']))
    expect(lines.indexOf('.bowerbird/versions/')).toBeGreaterThan(lines.lastIndexOf('!.bowerbird/'))
    expect(lines.lastIndexOf('!.bowerbird/')).toBeGreaterThan(lines.indexOf('.*'))
  })

  it('goes first, so the lines the user writes below it win; replaces its own block and keeps everything else', () => {
    const own = 'Saved/\nIntermediate/\n!keep.tmp'
    const once = withBlock(own, ignoreBlock(''))
    expect(once.startsWith(IGNORE_BEGIN)).toBe(true)
    expect(once.endsWith(IGNORE_END + '\n' + own)).toBe(true)
    const twice = withBlock(once + '\nBinaries/\n', ignoreBlock('*.blend1'))
    expect(twice.split(IGNORE_BEGIN)).toHaveLength(2)
    expect(twice.startsWith(IGNORE_BEGIN)).toBe(true)
    expect(twice.endsWith(own + '\nBinaries/\n')).toBe(true)
    expect(twice).toContain('*.blend1')
    expect(withBlock(twice, ignoreBlock('*.blend1'))).toBe(twice)
    // a block someone moved further down comes back to the top
    const moved = 'Saved/\n' + ignoreBlock('') + 'Binaries/\n'
    expect(withBlock(moved, ignoreBlock(''))).toBe(ignoreBlock('') + 'Saved/\nBinaries/\n')
  })
})
