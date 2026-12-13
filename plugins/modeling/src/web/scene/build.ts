/**
 * A `BuiltModel` as three.js objects (V1). Every node becomes a holder with the node's own matrix, nested as the nodes
 * are; a part's holder carries its mesh (layer 0) and its wireframe (layer 1). The same holders are built a second
 * time without wireframes for three-kit's stage (the preview look rebuilds its materials on those meshes), sharing the
 * geometry and the materials. Images become textures (decoded off the main path; `textures` says when they are on).
 */
import * as THREE from 'three'
import type { BuiltImage, BuiltMaterial, BuiltMesh, BuiltModel, BuiltNode } from '@bowerbird/modeling-kernel/contract'
import { posedBounds, type Framed } from '@bowerbird/three-kit/web/three/bounds'
import { edgesGeometry, toGeometry } from './geometry'
import { frameOf } from './framing'
import { hexColor } from './palette'

/** Layers: the parts' surfaces, their wireframes, and what is drawn over them (highlights). */
export const LAYER_SURFACE = 0
export const LAYER_WIRE = 1
export const LAYER_OVERLAY = 2

/** The grey of `solid` and the lines of `wire`. */
export const SOLID_COLOR = '#b9bcc2'
export const WIRE_COLOR = '#c9d1dc'

export interface PartEntry {
  /** The node's index in `model.nodes`. */
  readonly index: number
  /** The part's full name (`lid.band`). */
  readonly path: string
  readonly node: BuiltNode
  readonly mesh: BuiltMesh
  readonly geometry: THREE.BufferGeometry
  /** The node's transform (model space through its parents); the mesh, wireframe and highlights hang under it. */
  readonly holder: THREE.Object3D
  /** The surface drawn by `solid` and `id`, and what rays hit (double-sided). */
  readonly object: THREE.Mesh
  /** The wireframe: the mesh's edges, or its triangles' when it has none. */
  readonly lines: THREE.LineSegments
  /** The same surface in the preview root, with the part's own material. */
  readonly kitObject: THREE.Mesh
  /** Paths of the non-part nodes above it (a group in `setVisible` shows every part under it). */
  readonly groups: readonly string[]
}

export interface BuiltScene {
  readonly model: BuiltModel
  /** Holders and parts for `solid`, `wire`, `id`, picking and highlights. */
  readonly root: THREE.Object3D
  /** Holders and parts for three-kit's stage (the preview look). */
  readonly kitRoot: THREE.Object3D
  readonly parts: readonly PartEntry[]
  readonly byPath: ReadonlyMap<string, PartEntry>
  /** The model's box (`model.bounds`; what is drawn when that is empty), its centre and radius. */
  readonly frame: Framed
  /** The materials of the preview root, one a `BuiltMaterial` (and the default for parts without one, last). */
  readonly materials: readonly THREE.MeshStandardMaterial[]
  readonly surface: THREE.MeshLambertMaterial
  readonly wire: THREE.LineBasicMaterial
  /** Settles once every image is on its material (or could not be decoded). */
  readonly textures: Promise<void>
  dispose(): void
}

/* ───────────── textures ───────────── */

function fnv(data: Uint8Array): number {
  let h = 0x811c9dc5
  for (let i = 0; i < data.length; i++) { h ^= data[i]!; h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

/**
 * Decoded images, kept across models (a run of the same source hands back the same bytes): keyed by what the texture
 * is for and the bytes, so a changed image is decoded again. `sweep` frees the ones the current model does not use.
 */
export class TextureCache {
  private map = new Map<string, Promise<THREE.Texture | null>>()

  static key(image: BuiltImage, kind: 'color' | 'normal'): string { return `${kind}|${image.mime}|${image.data.length}|${fnv(image.data)}` }

  get(image: BuiltImage, kind: 'color' | 'normal'): { key: string; texture: Promise<THREE.Texture | null> } {
    const key = TextureCache.key(image, kind)
    let t = this.map.get(key)
    if (!t) {
      t = decode(image, kind)
      this.map.set(key, t)
    }
    return { key, texture: t }
  }

  /** Free every texture whose key is not in `keep`. */
  sweep(keep: ReadonlySet<string>): void {
    for (const [k, t] of this.map) if (!keep.has(k)) { this.map.delete(k); void t.then(x => x?.dispose()) }
  }

  dispose(): void { this.sweep(new Set()) }
}

async function decode(image: BuiltImage, kind: 'color' | 'normal'): Promise<THREE.Texture | null> {
  if (typeof createImageBitmap !== 'function' || typeof Blob === 'undefined') return null
  try {
    const bitmap = await createImageBitmap(new Blob([image.data as BlobPart], { type: image.mime }))
    const t = new THREE.Texture(bitmap as unknown as HTMLImageElement)
    t.name = image.path
    // the kernel's uvs follow glTF (origin top-left), as the GLB written from the same model does
    t.flipY = false
    t.colorSpace = kind === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 4
    t.needsUpdate = true
    return t
  } catch {
    return null
  }
}

/* ───────────── the model ───────────── */

const clamp01 = (v: number, d: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d)

function previewMaterial(m: BuiltMaterial | null): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    name: m?.name ?? '',
    color: new THREE.Color(hexColor(m?.color) ?? '#8c8c8c'),
    roughness: clamp01(m?.roughness ?? 0.8, 0.8),
    metalness: clamp01(m?.metallic ?? 0, 0)
  })
}

function holderFor(node: BuiltNode): THREE.Object3D {
  const o = new THREE.Object3D()
  o.name = node.name
  if (node.matrix.length === 16 && node.matrix.every(Number.isFinite)) {
    o.matrix.fromArray(node.matrix as number[])
    o.matrix.decompose(o.position, o.quaternion, o.scale)
  }
  // the node's own matrix, exactly (a mirror or a shear survives); position etc. are only for readers
  o.matrixAutoUpdate = false
  return o
}

/** Every holder nested as the nodes are, under a new root. */
function holders(model: BuiltModel): { root: THREE.Group; list: THREE.Object3D[] } {
  const root = new THREE.Group()
  root.name = model.name
  const list = model.nodes.map(holderFor)
  model.nodes.forEach((n, i) => {
    const parent = n.parent !== null && n.parent >= 0 && n.parent < i ? list[n.parent]! : root
    parent.add(list[i]!)
  })
  return { root, list }
}

/**
 * Build the three.js side of `model`. `textures`: the cache images are decoded through (a stage keeps one across
 * models); without it the images are decoded for this scene alone and freed with it.
 */
export function buildScene(model: BuiltModel, opts: { textures?: TextureCache } = {}): BuiltScene {
  const work = holders(model)
  const kit = holders(model)
  const surface = new THREE.MeshLambertMaterial({ color: new THREE.Color(SOLID_COLOR), side: THREE.DoubleSide })
  const wire = new THREE.LineBasicMaterial({ color: new THREE.Color(WIRE_COLOR), toneMapped: false })
  const materials = [...model.materials.map(previewMaterial), previewMaterial(null)]
  const fallback = materials[materials.length - 1]!

  const parts: PartEntry[] = []
  const byPath = new Map<string, PartEntry>()
  model.nodes.forEach((node, index) => {
    if (node.kind !== 'part' || !node.mesh) return
    const geometry = toGeometry(node.mesh)
    const object = new THREE.Mesh(geometry, surface)
    object.name = node.path
    object.layers.set(LAYER_SURFACE)
    const lines = new THREE.LineSegments(edgesGeometry(node.mesh, geometry), wire)
    lines.name = node.path
    lines.layers.set(LAYER_WIRE)
    work.list[index]!.add(object, lines)
    const material = node.material !== null ? materials[node.material] ?? fallback : fallback
    const kitObject = new THREE.Mesh(geometry, material)
    kitObject.name = node.name
    kit.list[index]!.add(kitObject)
    const groups: string[] = []
    for (let p = node.parent; p !== null && p >= 0 && p < index; p = model.nodes[p]!.parent) {
      const up = model.nodes[p]!
      if (up.kind !== 'part') groups.push(up.path)
    }
    const entry: PartEntry = { index, path: node.path, node, mesh: node.mesh, geometry, holder: work.list[index]!, object, lines, kitObject, groups }
    parts.push(entry)
    if (!byPath.has(node.path)) byPath.set(node.path, entry)
  })
  work.root.updateMatrixWorld(true)
  kit.root.updateMatrixWorld(true)

  const declared = frameOf(model.bounds)
  const drawn = posedBounds(work.root)
  const frame = !boxEmpty(model.bounds) ? declared : frameOf(drawn.isEmpty() ? null : drawn)

  const own = opts.textures ? null : new TextureCache()
  const cache = opts.textures ?? own!
  const jobs: Array<Promise<void>> = []
  model.materials.forEach((m, i) => {
    const mat = materials[i]!
    const put = (index: number | null, kind: 'color' | 'normal') => {
      const image = index !== null ? model.images[index] : undefined
      if (!image) return
      jobs.push(cache.get(image, kind).texture.then(t => {
        if (!t) return
        if (kind === 'color') mat.map = t; else mat.normalMap = t
        mat.needsUpdate = true
      }))
    }
    put(m.colorImage, 'color')
    put(m.normalImage, 'normal')
  })
  const textures = Promise.all(jobs).then(() => undefined, () => undefined)

  return {
    model, root: work.root, kitRoot: kit.root, parts, byPath, frame, materials, surface, wire, textures,
    dispose() {
      for (const p of parts) { p.geometry.dispose(); p.lines.geometry.dispose() }
      for (const m of materials) m.dispose()
      surface.dispose(); wire.dispose()
      own?.dispose()
    }
  }
}

/** The texture keys `model` uses (for `TextureCache.sweep`). */
export function textureKeys(model: BuiltModel): Set<string> {
  const out = new Set<string>()
  for (const m of model.materials) {
    const c = m.colorImage !== null ? model.images[m.colorImage] : undefined
    const n = m.normalImage !== null ? model.images[m.normalImage] : undefined
    if (c) out.add(TextureCache.key(c, 'color'))
    if (n) out.add(TextureCache.key(n, 'normal'))
  }
  return out
}

function boxEmpty(b: BuiltModel['bounds'] | null | undefined): boolean {
  if (!b) return true
  const v = [...b.min, ...b.max]
  return !v.every(Number.isFinite) || b.min[0] > b.max[0] || b.min[1] > b.max[1] || b.min[2] > b.max[2] ||
    (b.min[0] === b.max[0] && b.min[1] === b.max[1] && b.min[2] === b.max[2])
}

/**
 * The parts shown for `paths` (null: all): a part's full name shows that part; the name of a group (any node that is
 * not a part, the root's `''` included) shows every part under it. Names that match nothing are ignored.
 */
export function partsIn(scene: Pick<BuiltScene, 'parts'>, paths?: ReadonlySet<string> | null): PartEntry[] {
  if (!paths) return [...scene.parts]
  return scene.parts.filter(p => paths.has(p.path) || p.groups.some(g => paths.has(g)))
}

/** The box around some parts in model space (their geometry through their holders); empty for none. */
export function partsBounds(parts: readonly PartEntry[]): THREE.Box3 {
  const out = new THREE.Box3()
  const b = new THREE.Box3()
  for (const p of parts) {
    if (!p.geometry.boundingBox) p.geometry.computeBoundingBox()
    out.union(b.copy(p.geometry.boundingBox!).applyMatrix4(p.holder.matrixWorld))
  }
  return out
}
