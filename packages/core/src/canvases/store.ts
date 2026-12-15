/**
 * Machine-local creation canvas workspace drafts (ADR-108).
 * Stored in `~/.bowerbird/libraries/<lib>/canvases/<safeId>.json`, never inside the library folder.
 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { CanvasWorkspace } from '@bowerbird/schema'
import { CoreError } from '../contracts.js'
import { msg } from '../messages.en.js'

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

function fileOf(dir: string, workspaceId: string): string {
  if (!SAFE_ID.test(workspaceId) || workspaceId.includes('..')) {
    throw new CoreError('validation_failed', msg`画布标识不合法：${workspaceId}`, { workspaceId })
  }
  const encoded = encodeURIComponent(workspaceId).replaceAll('__', '%5F%5F')
  return path.join(dir, `${encoded}.json`)
}

export class CanvasStore {
  private readonly dir: string

  constructor(libraryDataDir: string) {
    this.dir = path.join(libraryDataDir, 'canvases')
  }

  async get(workspaceId: string): Promise<CanvasWorkspace | null> {
    const file = fileOf(this.dir, workspaceId)
    const legacy = path.join(this.dir, workspaceId.replace(/:/g, '__') + '.json')
    for (const candidate of new Set([file, legacy])) {
      try {
        if ((await fsp.lstat(this.dir)).isSymbolicLink()) throw new CoreError('validation_failed', msg`画布目录无效`)
        const handle = await fsp.open(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
        try {
          const parsed = CanvasWorkspace.parse(JSON.parse(await handle.readFile('utf8')))
          if (parsed.id === workspaceId) return parsed
        } finally { await handle.close() }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
    }
    return null
  }

  async put(workspaceId: string, workspace: CanvasWorkspace): Promise<CanvasWorkspace> {
    const file = fileOf(this.dir, workspaceId)
    fs.mkdirSync(this.dir, { recursive: true })
    if ((await fsp.lstat(this.dir)).isSymbolicLink()) throw new CoreError('validation_failed', msg`画布目录无效`)
    const next: CanvasWorkspace = {
      ...workspace,
      id: workspaceId,
      updatedAt: new Date().toISOString()
    }
    const tmp = `${file}.${randomUUID()}.tmp`
    try {
      await fsp.writeFile(tmp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 })
      await fsp.rename(tmp, file)
    } finally { await fsp.rm(tmp, { force: true }) }
    return next
  }
}
