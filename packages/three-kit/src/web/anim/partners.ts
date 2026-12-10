/**
 * A model and its animations as one set (ADR-088). An animation asset points at the model it plays on with a `uses`
 * relation; the model finds its animations among the relations that point at it. Here: reading both directions
 * from an asset's relations, and loading what an asset shows — a model as it is, an animation on its model's mesh
 * (or as bones when it has none).
 */
import type { AssetDetail, RelationView } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
import { loadModel, type LoadedModel, type LoadOptions } from '../three/load'
import { FORMAT_ANIMATION, FORMAT_MODEL } from '../../shared/anim'

export function isAnimationAsset(asset: Pick<AssetDetail, 'format'>): boolean { return asset.format === FORMAT_ANIMATION }

/** The relation that says which model an animation asset uses: an unbroken `uses` to a model, the slotted one first. */
export function pairedModel(asset: Pick<AssetDetail, 'relations'>): RelationView | null {
  const fits = asset.relations.outgoing.filter(r => r.type === 'uses' && !r.broken && r.target?.format === FORMAT_MODEL)
  return fits.find(r => r.slot) ?? fits[0] ?? null
}

/** The animation assets that point at this model, by name. */
export function animationsOf(asset: Pick<AssetDetail, 'relations'>): Array<{ id: string; name: string }> {
  const seen = new Set<string>()
  const out: Array<{ id: string; name: string }> = []
  for (const r of asset.relations.incoming) {
    if (r.type !== 'uses' || r.target?.format !== FORMAT_ANIMATION || seen.has(r.from)) continue
    seen.add(r.from)
    out.push({ id: r.from, name: r.target.name })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** What an asset shows: the scene, and for an animation the model whose mesh it borrows. */
export interface Shown {
  model: LoadedModel
  /** The model an animation is played on; null for a model asset and for an animation shown as bones. */
  borrowed: { id: string; name: string } | null
  /** The model an animation is paired with could not be shown (unreadable, or nothing in it to draw): bones instead. */
  failed: { id: string; name: string } | null
}

/** A source for a file reached through a slot of another asset: the file itself, none of its own dependencies. */
function bareSource(url: string): FileSource {
  return {
    url, version: null,
    fetch: async signal => { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer() },
    slotUrl: () => null, fetchSlot: async () => null, bundleUrl: inner => inner
  }
}

/**
 * Load what `asset` shows. A model: the file. An animation: its clips on the paired model's mesh — the model is
 * read through the shell (so its own textures resolve); without a shell, through the animation's slot, and only
 * when the model then needs nothing else. Whenever the model cannot be shown the animation is shown as its bones.
 */
export async function loadShown(asset: AssetDetail, source: FileSource, shell: ShellApi | null, opts: LoadOptions = {}): Promise<Shown> {
  if (!isAnimationAsset(asset)) return { model: await loadModel(source, asset.name, opts), borrowed: null, failed: null }
  const rel = pairedModel(asset)
  if (rel?.target) {
    const partner = await loadPartner(rel, source, shell, opts.signal)
    if (partner) {
      let clips: LoadedModel
      try { clips = await loadModel(source, asset.name, { ...opts, armature: false }) } catch (e) { partner.dispose(); throw e }
      const model: LoadedModel = {
        ...partner, animations: clips.animations, frameRate: clips.frameRate,
        dispose: () => { partner.dispose(); clips.dispose() }
      }
      return { model, borrowed: { id: rel.to, name: rel.target.name }, failed: null }
    }
  }
  return { model: await loadModel(source, asset.name, opts), borrowed: null, failed: rel?.target ? { id: rel.to, name: rel.target.name } : null }
}

async function loadPartner(rel: RelationView, source: FileSource, shell: ShellApi | null, signal?: AbortSignal): Promise<LoadedModel | null> {
  const name = rel.target!.name
  try {
    if (shell) {
      const detail = await shell.api.assets.get(shell.library.id, rel.to)
      const m = await loadModel(shell.fileSource(detail), detail.name, { signal })
      if (m.skeletonOnly) { m.dispose(); return null }
      return m
    }
    const url = rel.slot ? source.slotUrl(rel.slot) : null
    if (!url) return null
    const m = await loadModel(bareSource(url), name, { signal })
    // without the model's own relations its outside textures cannot be found: rather bones than a checkerboard
    if (m.skeletonOnly || m.missing.length) { m.dispose(); return null }
    return m
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    return null
  }
}

/** The clips of an animation asset, to add to a model's list. The file is read without building anything to draw. */
export async function loadClipsOf(shell: ShellApi, id: string, signal?: AbortSignal): Promise<{ detail: AssetDetail; model: LoadedModel }> {
  const detail = await shell.api.assets.get(shell.library.id, id)
  const model = await loadModel(shell.fileSource(detail), detail.name, { signal, armature: false })
  return { detail, model }
}
