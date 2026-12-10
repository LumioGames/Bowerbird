/**
 * HDR environments (ADR-075 §4, ADR-078): an equirectangular `.hdr` — one of the bundled CC0 HDRs or a library
 * file — prefiltered for image-based lighting and for the blurred background. Cached per renderer and URL; a
 * changed file gets a new URL (the LookDev adds a version to it).
 */
import * as THREE from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import type { RenderHub } from './hub'

export interface HdrEnvironment { env: THREE.Texture; background: THREE.Texture }

const cache = new WeakMap<RenderHub, Map<string, Promise<HdrEnvironment>>>()

/** An HDR (equirectangular .hdr) as prefiltered environment, and the picture itself. */
export function hdrEnvironment(hub: RenderHub, url: string): Promise<HdrEnvironment> {
  let m = cache.get(hub)
  if (!m) { m = new Map(); cache.set(hub, m) }
  let p = m.get(url)
  if (!p) {
    p = new Promise<HdrEnvironment>((resolve, reject) => {
      new HDRLoader().load(url, tex => {
        tex.mapping = THREE.EquirectangularReflectionMapping
        const pmrem = new THREE.PMREMGenerator(hub.renderer)
        const env = pmrem.fromEquirectangular(tex).texture
        pmrem.dispose()
        resolve({ env, background: tex })
      }, undefined, err => reject(err instanceof Error ? err : new Error(String(err))))
    })
    const mm = m
    p.catch(() => mm.delete(url))
    m.set(url, p)
  }
  return p
}

/** Drop a cached HDR (its file changed on disk). */
export function forgetHdr(hub: RenderHub, url: string): void {
  const m = cache.get(hub)
  const p = m?.get(url)
  if (!p) return
  m!.delete(url)
  void p.then(h => { h.env.dispose(); h.background.dispose() }).catch(() => {})
}
