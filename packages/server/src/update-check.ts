/**
 * Self-update detection for a running server (ADR-102).
 *
 * Snapshots the installed package version and the mtime/size of key server/web artifacts at startup, then checks
 * them lazily (throttled) on `/api/v1/health` so long-running servers notice both version upgrades (`npm i -g`)
 * and source rebuilds (`git pull && pnpm build`). Transient ENOENT or unreadable JSON mid-install is ignored.
 */
import fs from 'node:fs'

export interface UpdateStatus {
  updateAvailable: boolean
  latestVersion?: string
}

export interface UpdateCheckOptions {
  startedVersion: string
  pkgPath: string
  watchFiles: string[]
  /** Minimum milliseconds between disk checks (default 5000). */
  throttleMs?: number
  now?: () => number
}

interface StatSnap { mtimeMs: number; size: number }

function statOf(file: string): StatSnap | null {
  try {
    const st = fs.statSync(file)
    return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null
  } catch { return null }
}

function readPkgVersion(pkgPath: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    return typeof raw.version === 'string' && raw.version.length > 0 ? raw.version : null
  } catch { return null }
}

export function createUpdateChecker(opts: UpdateCheckOptions): () => UpdateStatus {
  const throttleMs = opts.throttleMs ?? 5_000
  const now = opts.now ?? Date.now
  const snapshots = new Map<string, StatSnap>()
  for (const file of [opts.pkgPath, ...opts.watchFiles]) {
    const st = statOf(file)
    if (st) snapshots.set(file, st)
  }
  let lastChecked = -Infinity
  let cached: UpdateStatus = { updateAvailable: false }

  return () => {
    const t = now()
    if (t - lastChecked < throttleMs) return cached
    lastChecked = t

    const diskVersion = readPkgVersion(opts.pkgPath)
    const versionChanged = !!diskVersion && diskVersion !== opts.startedVersion
    let fileChanged = cached.updateAvailable
    if (!fileChanged) {
      for (const [file, snap] of snapshots) {
        const cur = statOf(file)
        if (!cur) continue // transient disappearance mid-rebuild / mid-upgrade
        if (cur.mtimeMs !== snap.mtimeMs || cur.size !== snap.size) {
          fileChanged = true
          break
        }
      }
    }
    if (versionChanged || fileChanged) {
      cached = {
        updateAvailable: true,
        ...(versionChanged ? { latestVersion: diskVersion! } : cached.latestVersion ? { latestVersion: cached.latestVersion } : {})
      }
    }
    return cached
  }
}
