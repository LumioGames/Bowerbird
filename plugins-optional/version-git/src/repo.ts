/**
 * Where the library sits in a Git repository, and what a Git LFS pointer says.
 * A library may be the repository's root or a folder inside a larger repository (e.g. `Art/` of a game project).
 */
import fs from 'node:fs'
import path from 'node:path'
import { git, GitError } from './git.js'

export interface Repo {
  /** Absolute path of the working tree's top folder. */
  top: string
  /** The library folder inside the repository, with a trailing slash; empty when the library is the repository root. */
  prefix: string
  /** Absolute path of the repository's own folder (shared by linked worktrees): LFS objects live under it. */
  commonDir: string
}

/** The repository whose working tree holds `root`; null when `root` is not inside one. Only reads. */
export async function locateRepo(root: string): Promise<Repo | null> {
  let out: string[]
  try {
    const args = ['rev-parse', '--show-toplevel', '--git-common-dir', '--show-prefix']
    const r = await git(root, args, { accept: [128] })
    if (r.code !== 0) {
      // 128 is also what git answers for a repository it refuses to open (safe.directory): that one is reported
      if (/not a git repository/i.test(r.stderr)) return null
      throw new GitError(args, r.code, r.stderr)
    }
    out = r.stdout.toString('utf8').split('\n')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !fs.existsSync(root)) return null
    throw e
  }
  const top = out[0]?.trim()
  const common = out[1]?.trim()
  if (!top || !common) return null
  return { top: path.resolve(top), prefix: (out[2] ?? '').trim(), commonDir: path.resolve(root, common) }
}

export function isRepoRoot(repo: Repo): boolean { return repo.prefix === '' }

export interface LfsPointer { oid: string; size: number }

/** Pointer files are small by specification (under 1024 bytes); anything larger is real content. */
export const LFS_POINTER_MAX = 1024

/** Parse a Git LFS pointer file (https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md); null when it is not one. */
export function parseLfsPointer(data: Uint8Array): LfsPointer | null {
  if (data.byteLength === 0 || data.byteLength >= LFS_POINTER_MAX) return null
  const text = Buffer.from(data).toString('utf8')
  const lines = text.split('\n')
  if (!/^version https:\/\/(git-lfs|hawser)\.github\.com\/spec\/v1$/.test(lines[0] ?? '')) return null
  let oid: string | null = null
  let size: number | null = null
  for (const line of lines.slice(1)) {
    const m = /^oid sha256:([0-9a-f]{64})$/.exec(line)
    if (m) oid = m[1]!
    const s = /^size (\d+)$/.exec(line)
    if (s) size = Number(s[1])
  }
  return oid && size !== null ? { oid, size } : null
}

/** Where git-lfs keeps an object in the local store. */
export function lfsObjectPath(repo: Repo, oid: string): string {
  return path.join(repo.commonDir, 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)
}
