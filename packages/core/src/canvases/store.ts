/**
 * Machine-local creation canvas workspace drafts (ADR-108, ADR-133).
 * Stored in `~/.bowerbird/libraries/<lib>/canvases/<safeId>.json`, never inside the library folder.
 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { CanvasWorkspace, type CanvasSummary } from '@bowerbird/schema'
import { CoreError } from '../contracts.js'
import { msg } from '../messages.en.js'

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

const validId = (id: string) => SAFE_ID.test(id) && !id.includes('..')

function filesOf(dir: string, workspaceId: string): string[] {
  if (!validId(workspaceId)) {
    throw new CoreError('validation_failed', msg`画布标识不合法：${workspaceId}`, { workspaceId })
  }
  const encoded = encodeURIComponent(workspaceId).replaceAll('__', '%5F%5F')
  const legacy = workspaceId.replaceAll(':', '__')
  return [...new Set([encoded, legacy])].map(name => path.join(dir, `${name}.json`))
}

async function checkDir(dir: string) {
  const stat = await fsp.lstat(dir).catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (stat && !stat.isDirectory()) throw new CoreError('validation_failed', msg`画布目录无效`)
  return !!stat
}

// List and delete inspect files whose identity is not known yet, including potentially unrelated
// legacy paths. Leave invalid files alone. A direct GET still surfaces malformed drafts for recovery.
async function readDraft(file: string, inspect = false) {
  try {
    const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) return null
      const parsed = CanvasWorkspace.safeParse(JSON.parse(await handle.readFile('utf8')))
      if (parsed.success) return { draft: parsed.data, mtime: stat.mtime }
      if (!inspect) throw parsed.error
      return null
    } finally { await handle.close() }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || (inspect && (code === 'ELOOP' || e instanceof SyntaxError))) return null
    throw e
  }
}

export class CanvasStore {
  private readonly dir: string

  constructor(libraryDataDir: string) {
    this.dir = path.join(libraryDataDir, 'canvases')
  }

  async get(workspaceId: string): Promise<CanvasWorkspace | null> {
    const files = filesOf(this.dir, workspaceId)
    if (!await checkDir(this.dir)) return null
    for (const file of files) {
      const draft = (await readDraft(file))?.draft
      if (draft?.id === workspaceId) return draft
    }
    return null
  }

  async list(): Promise<CanvasSummary[]> {
    if (!await checkDir(this.dir)) return []
    const rows = new Map<string, CanvasSummary>()
    let permissionError: NodeJS.ErrnoException | undefined
    // A draft may include large inline masks. Read one at a time and retain only the sidebar fields.
    for (const entry of await fsp.readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const file = path.join(this.dir, entry.name)
      const found = await readDraft(file, true).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EACCES' || error.code === 'EPERM') {
          permissionError ??= error
          return null
        }
        throw error
      })
      if (!found || !validId(found.draft.id)) continue
      const { id, title, updatedAt } = found.draft
      const files = filesOf(this.dir, id)
      if (!files.includes(file) || (rows.has(id) && file !== files[0])) continue
      rows.set(id, {
        id, title: typeof title === 'string' && title.trim() ? title : id,
        updatedAt: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? updatedAt : found.mtime.toISOString()
      })
    }
    if (!rows.size && permissionError) throw permissionError
    return [...rows.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id))
  }

  async delete(workspaceId: string): Promise<void> {
    const files = filesOf(this.dir, workspaceId)
    let deleted = false
    if (await checkDir(this.dir)) {
      // Remove the legacy copy first so it cannot resurface. "a:b" and "a__b" shared a legacy path.
      for (const file of files.reverse()) {
        if ((await readDraft(file, true))?.draft.id !== workspaceId) continue
        await fsp.unlink(file)
        deleted = true
      }
    }
    if (!deleted) throw new CoreError('not_found', msg`找不到画布 ${workspaceId}`, { workspaceId })
  }

  async put(workspaceId: string, workspace: CanvasWorkspace): Promise<CanvasWorkspace> {
    const file = filesOf(this.dir, workspaceId)[0]!
    fs.mkdirSync(this.dir, { recursive: true })
    await checkDir(this.dir)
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
