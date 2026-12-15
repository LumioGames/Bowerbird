/**
 * Where the library sits in a Lore workspace, what Lore says about that workspace, and the names the managed way
 * creates it under. A library may be the workspace's root or a folder inside a larger one (e.g. an Unreal project).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { eventsOf, lore, NO_REMOTE } from './lore.js'

export interface Workspace {
  /** Absolute path of the workspace's top folder (the one holding `.lore/`). */
  top: string
  /** The library folder inside the workspace, with a trailing slash; empty when the library is the workspace root. */
  prefix: string
}

/** The workspace whose folder holds `root`: the nearest folder upwards with a `.lore/` folder in it. Only reads. */
export function locateWorkspace(root: string): Workspace | null {
  const start = path.resolve(root)
  let dir = start
  for (;;) {
    try { if (fs.statSync(path.join(dir, '.lore')).isDirectory()) break } catch { /* not here */ }
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
  const rel = path.relative(dir, start).split(path.sep).join('/')
  return { top: dir, prefix: rel ? `${rel}/` : '' }
}

export function isWorkspaceRoot(ws: Workspace): boolean { return ws.prefix === '' }

export interface WorkspaceInfo {
  /** The server the workspace pushes to and syncs from; empty for one created offline. */
  remoteUrl: string
  /** The repository's name. */
  name: string
}

/**
 * What `lore repository info` says; it reads the workspace's own data and does not go to the server. An offline
 * workspace only answers「No remote configured」: no server, and no name Lore will tell.
 */
export async function workspaceInfo(ws: Workspace): Promise<WorkspaceInfo> {
  const r = await lore(ws.top, ['repository', 'info'], { global: ['--offline'], accept: [NO_REMOTE] })
  const d = eventsOf(r, 'repositoryData')[0] ?? {}
  return { remoteUrl: typeof d.remoteUrl === 'string' ? d.remoteUrl : '', name: typeof d.name === 'string' ? d.name : '' }
}

/** A repository name Lore takes: letters, digits, `.`, `_`, `-`; not starting with `-` or `.`. */
export function repositoryName(folder: string): string {
  const name = folder.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
  return name || 'bowerbird-library'
}

/**
 * The URL a managed workspace is created at: the server address as written, with the repository name added when the
 * address names none (`lore://host:41337` → `lore://host:41337/<name>`). An address without a scheme is left to Lore,
 * which takes it as `lores://` (certificate checked).
 */
export function repositoryUrl(server: string, name: string): string {
  const s = server.trim().replace(/\/+$/, '')
  const rest = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  return rest.includes('/') ? s : `${s}/${name}`
}

/* ───────────── .loreignore ───────────── */

export const IGNORE_BEGIN = '# >>> bowerbird.version-lore'
export const IGNORE_END = '# <<< bowerbird.version-lore'

/**
 * The managed workspace's block in `.loreignore`: what the library does not take, the workspace does not take either
 * (library-format.md「忽略规则」). The library's `.bbignore` first, then the built-in rules, which hold everywhere;
 * last the files that describe the library and the workspace are put back. Lore lets only the repository's own
 * `.loreignore` put files back with `!`, not the workspace's `.lore/ignore`, so the block lives here (ADR-119).
 */
export function ignoreBlock(bbignore: string): string {
  const own = bbignore.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l && !l.startsWith('#'))
  return [
    IGNORE_BEGIN,
    '# 由 Bowerbird 的 Lore 版本插件写入（托管工作区）：资产库不收的文件，工作区也不收。这一段之外的内容插件不动。',
    ...own,
    '!.bowerbird/', '!.bowerbird/**',
    '.*', 'Thumbs.db', 'desktop.ini', '~$*', '*.tmp', '*.part', '*.crdownload',
    '!.bowerbird/', '!.bbignore', '!.loreignore', '.bowerbird/versions/',
    IGNORE_END,
    ''
  ].join('\n')
}

/**
 * `text` with the plugin's block at the top, in place of the one already there; the rest is kept as it is. The block
 * goes first so that the lines the user writes below it win: Lore, like Git, goes by the last line that matches.
 */
export function withBlock(text: string, block: string): string {
  let kept = text
  const start = text.indexOf(IGNORE_BEGIN)
  if (start >= 0) {
    const end = text.indexOf(IGNORE_END, start)
    const nl = end < 0 ? -1 : text.indexOf('\n', end)
    kept = text.slice(0, start) + (nl < 0 ? '' : text.slice(nl + 1))
  }
  return block + kept
}

/** Put the block in `<root>/.loreignore` as the library's `.bbignore` is now; true when the file changed. */
export async function ensureIgnore(root: string): Promise<boolean> {
  let bbignore = ''
  try { bbignore = await fsp.readFile(path.join(root, '.bbignore'), 'utf8') } catch { /* none */ }
  const file = path.join(root, '.loreignore')
  let text = ''
  try { text = await fsp.readFile(file, 'utf8') } catch { /* none yet */ }
  const next = withBlock(text, ignoreBlock(bbignore))
  if (next === text) return false
  await fsp.writeFile(file, next)
  return true
}
