import { dirOf, normalizeTag, type FolderDefaults, type Stage } from '@bowerbird/schema'
import type { LocalLibraryFs } from './fs.js'

export interface EffectiveDefaults {
  stage?: Stage
  review?: 'pending' | 'exempt'
  tags?: string[]
  /** Which folder each item comes from ('' = library root). */
  from: Record<string, string>
}

/** Ancestors of a folder, nearest first, ending with the root (''). */
export function ancestors(folder: string): string[] {
  const out: string[] = []
  let f = folder
  for (;;) {
    out.push(f)
    if (f === '') break
    f = dirOf(f)
  }
  return out
}

/**
 * Folder defaults inherited item by item from the nearest ancestor that sets them (library-format.md「文件夹设置」).
 * Applied once, when an asset is claimed in the folder.
 */
export async function effectiveDefaults(fs: LocalLibraryFs, folder: string): Promise<EffectiveDefaults> {
  const out: EffectiveDefaults = { from: {} }
  for (const f of ancestors(folder)) {
    const meta = await fs.readFolderMeta(f)
    const d: FolderDefaults | undefined = meta?.defaults
    if (!d) continue
    if (out.stage === undefined && d.stage) { out.stage = d.stage; out.from.stage = f }
    if (out.review === undefined && d.review) { out.review = d.review; out.from.review = f }
    if (out.tags === undefined && d.tags) { out.tags = d.tags.map(normalizeTag).filter(Boolean); out.from.tags = f }
  }
  return out
}

/**
 * Effective defaults of many folders, reading each `_folder.bmeta` at most once (a batch of writes, a walk over the
 * whole library). `override` stands in for folders whose own defaults are about to change, so a dry run can answer
 * with the defaults as they would be (ADR-091); null = the folder sets none. Same inheritance as effectiveDefaults().
 */
export class DefaultsResolver {
  private readonly own = new Map<string, FolderDefaults | null>()
  private readonly eff = new Map<string, EffectiveDefaults>()

  constructor(private readonly fs: Pick<LocalLibraryFs, 'readFolderMeta'>, private readonly override: ReadonlyMap<string, FolderDefaults | null> = new Map()) {}

  /** What the folder sets itself. */
  async ownOf(folder: string): Promise<FolderDefaults | null> {
    if (this.override.has(folder)) return this.override.get(folder) ?? null
    if (!this.own.has(folder)) this.own.set(folder, (await this.fs.readFolderMeta(folder))?.defaults ?? null)
    return this.own.get(folder) ?? null
  }

  async of(folder: string): Promise<EffectiveDefaults> {
    const known = this.eff.get(folder)
    if (known) return known
    const up: EffectiveDefaults = folder === '' ? { from: {} } : await this.of(dirOf(folder))
    const out: EffectiveDefaults = { ...up, from: { ...up.from } }
    const d = await this.ownOf(folder)
    if (d?.stage) { out.stage = d.stage; out.from.stage = folder }
    if (d?.review) { out.review = d.review; out.from.review = folder }
    if (d?.tags) { out.tags = d.tags.map(normalizeTag).filter(Boolean); out.from.tags = folder }
    this.eff.set(folder, out)
    return out
  }
}
