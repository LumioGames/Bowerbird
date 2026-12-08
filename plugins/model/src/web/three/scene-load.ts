/**
 * Browser loader for 3D scene files (`*.scene.json`): parses and validates the scene document, resolves each
 * member model asset through the library shell, applies coordinate-converted position / rotation / scale,
 * binds optional per-member animation clips, and stamps `userData.bbAsset` on every member mesh so LookDev
 * `shading.rules` match each member model's own file name, library path, tags, and material name.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
import { resolvePath, type Coordinates, type Vec3 } from '../../shared/lookdev/format'
import { fromThreePos, fromThreeRotMatrix, fromThreeScale, toThreePos, toThreeRotMatrix, toThreeScale } from '../../shared/lookdev/space'
import { FORMAT_MODEL } from '../../shared/anim'
import { FORMAT_SCENE, isScenePath, parseScene, SceneError, type SceneDoc, type SceneItem } from '../../shared/scene/format'
import { assetAt } from '../lookdev/catalog'
import { animationsOf, loadClipsOf } from '../anim/partners'
import { clipNotes } from '../anim/clips'
import { loadModel, ModelLoadError, type LoadedModel, type LoadOptions, type TextureEntry } from './load'

export function isSceneAsset(asset: Pick<AssetDetail, 'format'>): boolean {
  return asset.format === FORMAT_SCENE
}

/** A `*.scene.json` that failed schema/field validation. */
export class SceneDocError extends Error {
  readonly retryable = false
  constructor(readonly source: string, readonly problem: SceneError) {
    super(`${source}: ${problem.message}`)
    this.name = 'SceneDocError'
  }
}

export type SceneMemberErrorCode = 'missing' | 'nestedScene' | 'notModel' | 'noClip' | 'noShell' | 'load'

/** One member of a scene file could not be loaded (missing path, non-model, nested scene, missing clip, decode failure). */
export class SceneMemberError extends Error {
  constructor(
    readonly scene: string,
    readonly member: string,
    readonly file: string,
    readonly path: string,
    readonly code: SceneMemberErrorCode,
    readonly detail = '',
    readonly retryable = false
  ) {
    super(`${scene}: member "${member}" (${file} -> ${path}): ${code}${detail ? ` (${detail})` : ''}`)
    this.name = 'SceneMemberError'
  }
}

export interface LoadedSceneItem {
  index: number
  item: SceneItem
  asset: AssetDetail
  wrapper: THREE.Group
  model: LoadedModel
  mixer: THREE.AnimationMixer | null
  action: THREE.AnimationAction | null
  clipDuration: number
  extraDisposers: Array<() => void>
}

export interface LoadedScene {
  doc: SceneDoc
  raw: Record<string, unknown>
  model: LoadedModel
  items: LoadedSceneItem[]
  hasAnimatedItems: boolean
}

function abortError(): Error { const e = new Error('aborted'); e.name = 'AbortError'; return e }

/** Apply `position`, `rotation` (degrees), `scale`, and `visible` in `coordinates` to a member's wrapper group. */
export function applyItemTransform(
  wrapper: THREE.Object3D,
  t: { position: Vec3; rotation: Vec3; scale: Vec3; visible?: boolean },
  coordinates: Coordinates
): void {
  const p = toThreePos(t.position, coordinates)
  wrapper.position.set(p[0], p[1], p[2])
  const rm = toThreeRotMatrix(t.rotation, coordinates)
  const m4 = new THREE.Matrix4().set(
    rm[0], rm[1], rm[2], 0,
    rm[3], rm[4], rm[5], 0,
    rm[6], rm[7], rm[8], 0,
    0, 0, 0, 1
  )
  wrapper.quaternion.setFromRotationMatrix(m4)
  const s = toThreeScale(t.scale, coordinates)
  wrapper.scale.set(s[0], s[1], s[2])
  if (t.visible !== undefined) wrapper.visible = t.visible
  wrapper.updateMatrixWorld(true)
}

/** Read a member wrapper's current world-local transform back in the scene's `coordinates`. */
export function readItemTransform(wrapper: THREE.Object3D, coordinates: Coordinates): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const position = fromThreePos([wrapper.position.x, wrapper.position.y, wrapper.position.z], coordinates)
  const m4 = new THREE.Matrix4().makeRotationFromQuaternion(wrapper.quaternion)
  const e = m4.elements
  // Matrix4.elements is column-major; fromThreeRotMatrix expects row-major 3x3
  const rRow = [e[0]!, e[4]!, e[8]!, e[1]!, e[5]!, e[9]!, e[2]!, e[6]!, e[10]!]
  const rotation = fromThreeRotMatrix(rRow, coordinates)
  const scale = fromThreeScale([wrapper.scale.x, wrapper.scale.y, wrapper.scale.z], coordinates)
  return { position, rotation, scale }
}

async function readSceneText(source: FileSource, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw abortError()
  let buf: ArrayBuffer
  try {
    const res = await fetch(source.url, { signal, cache: 'no-store' })
    if (!res.ok) throw new ModelLoadError('load', `HTTP ${res.status}`)
    buf = await res.arrayBuffer()
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    if (e instanceof ModelLoadError) throw e
    try { buf = await source.fetch(signal) } catch (e2) { throw new ModelLoadError('load', (e2 as Error).message) }
  }
  return new TextDecoder('utf-8').decode(buf)
}

function findClipInList(
  clips: THREE.AnimationClip[],
  wanted: string,
  notes: Record<string, { title?: string }>
): THREE.AnimationClip | null {
  const exact = clips.find(c => c.name === wanted)
  if (exact) return exact
  const lower = wanted.toLowerCase()
  const ci = clips.find(c => c.name && c.name.toLowerCase() === lower)
  if (ci) return ci
  const byTitle = clips.find(c => {
    const title = c.name ? notes[c.name]?.title : undefined
    return title && (title === wanted || title.toLowerCase() === lower)
  })
  if (byTitle) return byTitle
  if (/^\d+$/.test(wanted)) {
    const idx = Number(wanted)
    if (idx >= 0 && idx < clips.length) return clips[idx]!
  }
  return null
}

async function resolveMemberClip(
  loaded: LoadedModel,
  detail: AssetDetail,
  wanted: string,
  shell: ShellApi,
  signal: AbortSignal | undefined,
  extraDisposers: Array<() => void>
): Promise<THREE.AnimationClip | null> {
  const own = findClipInList(loaded.animations, wanted, clipNotes(detail.fields))
  if (own) return own
  const partners = animationsOf(detail)
  for (const p of partners) {
    if (signal?.aborted) throw abortError()
    try {
      const { detail: animDetail, model: clipModel } = await loadClipsOf(shell, p.id, signal)
      const hit = findClipInList(clipModel.animations, wanted, clipNotes(animDetail.fields))
      if (hit) {
        extraDisposers.push(() => clipModel.dispose())
        return hit
      }
      clipModel.dispose()
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
    }
  }
  return null
}

/**
 * Load a `*.scene.json` asset and all its member models.
 * Throws `SceneDocError` for invalid JSON/schema or `SceneMemberError` naming the exact offending member.
 */
export async function loadScene(
  asset: Pick<AssetDetail, 'name' | 'path' | 'format'>,
  source: FileSource,
  shell: ShellApi | null,
  opts: LoadOptions = {}
): Promise<LoadedScene> {
  const sceneLabel = asset.path || asset.name
  const text = await readSceneText(source, opts.signal)
  let rawObj: Record<string, unknown>
  let doc: SceneDoc
  try {
    rawObj = JSON.parse(text) as Record<string, unknown>
  } catch (e) {
    throw new SceneDocError(sceneLabel, new SceneError('', 'json', { reason: (e as Error).message }))
  }
  try {
    doc = parseScene(text)
  } catch (e) {
    if (e instanceof SceneError) throw new SceneDocError(sceneLabel, e)
    throw e
  }

  if (doc.items.length > 0 && !shell) {
    const first = doc.items[0]!
    throw new SceneMemberError(sceneLabel, first.name, first.file, resolvePath(asset.path || asset.name, first.file), 'noShell')
  }

  const sceneRoot = new THREE.Group()
  sceneRoot.name = doc.name || asset.name
  const items: LoadedSceneItem[] = []
  const detailCache = new Map<string, AssetDetail>()
  const bufferCache = new Map<string, ArrayBuffer>()

  const cleanup = () => {
    for (const it of items) {
      it.mixer?.stopAllAction()
      it.model.dispose()
      for (const fn of it.extraDisposers) fn()
    }
  }

  try {
    for (let i = 0; i < doc.items.length; i++) {
      if (opts.signal?.aborted) throw abortError()
      const item = doc.items[i]!
      const targetPath = resolvePath(asset.path || asset.name, item.file)
      if (!targetPath) {
        throw new SceneMemberError(sceneLabel, item.name, item.file, item.file, 'missing')
      }
      if (isScenePath(targetPath)) {
        throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'nestedScene')
      }

      let detail = detailCache.get(targetPath)
      if (!detail) {
        const found = await assetAt(shell!, targetPath, opts.signal, true)
        if (!found) throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'missing')
        detail = await shell!.api.assets.get(shell!.library.id, found.id)
        if (detail.flags?.includes('missing')) {
          throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'missing')
        }
        detailCache.set(targetPath, detail)
      }

      if (detail.format === FORMAT_SCENE) {
        throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'nestedScene')
      }
      if (detail.format !== FORMAT_MODEL) {
        throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'notModel', detail.format)
      }

      const memberSource = shell!.fileSource(detail)
      let buf = bufferCache.get(targetPath)
      if (!buf) {
        try {
          const res = await fetch(memberSource.url, { signal: opts.signal })
          if (!res.ok) throw new ModelLoadError('load', `HTTP ${res.status}`)
          buf = await res.arrayBuffer()
        } catch (e) {
          if ((e as Error).name === 'AbortError') throw e
          if (e instanceof ModelLoadError) {
            throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', e.message, e.retryable)
          }
          try { buf = await memberSource.fetch(opts.signal) } catch (e2) {
            throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', (e2 as Error).message, true)
          }
        }
        bufferCache.set(targetPath, buf)
      }

      let loaded: LoadedModel
      try {
        loaded = await loadModel(memberSource, detail.name, { signal: opts.signal, buffer: buf.slice(0), armature: true })
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e
        const retryable = e instanceof ModelLoadError ? e.retryable : false
        throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', (e as Error)?.message ?? String(e), retryable)
      }

      const wrapper = new THREE.Group()
      wrapper.name = item.name
      wrapper.userData.bbSceneItem = i
      wrapper.add(loaded.root)
      applyItemTransform(wrapper, item, doc.coordinates)

      const memberAssetInfo = { name: detail.name, path: detail.path, tags: detail.tags ?? [] }
      loaded.root.traverse(o => {
        const m = o as THREE.Mesh
        if (m.isMesh) {
          m.userData.bbAsset = memberAssetInfo
          m.userData.bbSceneItem = i
        }
      })

      const extraDisposers: Array<() => void> = []
      let mixer: THREE.AnimationMixer | null = null
      let action: THREE.AnimationAction | null = null
      let clipDuration = 0
      if (item.clip !== undefined) {
        const clip = await resolveMemberClip(loaded, detail, item.clip, shell!, opts.signal, extraDisposers)
        if (!clip) {
          loaded.dispose()
          for (const fn of extraDisposers) fn()
          throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'noClip', item.clip)
        }
        mixer = new THREE.AnimationMixer(loaded.root)
        action = mixer.clipAction(clip)
        action.reset()
        action.play()
        action.paused = true
        action.setEffectiveWeight(1)
        action.time = 0
        mixer.update(0)
        clipDuration = clip.duration
      }

      sceneRoot.add(wrapper)
      items.push({ index: i, item, asset: detail, wrapper, model: loaded, mixer, action, clipDuration, extraDisposers })
    }
  } catch (e) {
    cleanup()
    throw e
  }

  const missingSet = new Set<string>()
  const textures: TextureEntry[] = []
  const textureSlot = new Map<THREE.Texture, string>()
  let fromPhong = false
  for (const it of items) {
    for (const m of it.model.missing) missingSet.add(`${it.item.name}: ${m}`)
    for (const t of it.model.textures) textures.push({ ...t, index: textures.length })
    for (const [k, v] of it.model.textureSlot) textureSlot.set(k, v)
    if (it.model.fromPhong) fromPhong = true
  }

  const combined: LoadedModel = {
    kind: 'gltf',
    root: sceneRoot,
    animations: [],
    missing: [...missingSet],
    textures,
    fromPhong,
    textureSlot,
    frameRate: null,
    skeletonOnly: false,
    dispose: cleanup
  }

  return {
    doc,
    raw: rawObj,
    model: combined,
    items,
    hasAnimatedItems: items.some(it => it.action !== null)
  }
}
