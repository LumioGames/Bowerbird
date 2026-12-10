/**
 * Browser loader for 3D scene files (`*.scene.json`): parses and validates the scene document, resolves each
 * member model asset through the library shell, applies coordinate-converted position / rotation / scale,
 * readies every animation clip the scene uses on a member (its `clip` and every segment of its action track, each
 * from the model itself, a named `clipFile`, or a paired animation file — ADR-088, ADR-113), and stamps
 * `userData.bbAsset` on every member mesh so LookDev `shading.rules` match each member model's own file name,
 * library path, material name, and its library tags joined with the tags the scene gives it.
 * Posing the loaded scene at one moment is `scene-pose.ts`.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
import { resolvePath, type Coordinates, type Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import { fromThreePos, fromThreeRotMatrix, fromThreeScale, toThreePos, toThreeRotMatrix, toThreeScale } from '@bowerbird/three-kit/shared/lookdev/space'
import { FORMAT_MODEL } from '@bowerbird/three-kit/shared/anim'
import { FORMAT_SCENE, isScenePath, parseScene, SceneError, type SceneDoc, type SceneItem } from '../../shared/scene/format'
import { assetAt } from '@bowerbird/three-kit/web/lookdev/catalog'
import { animationsOf, loadClipsOf } from '@bowerbird/three-kit/web/anim/partners'
import { clipNotes } from '@bowerbird/three-kit/web/anim/clips'
import { posedBounds } from '@bowerbird/three-kit/web/three/bounds'
import { loadModel, ModelLoadError, type LoadedModel, type LoadOptions, type TextureEntry } from '@bowerbird/three-kit/web/three/load'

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
  | 'ambiguousClip' | 'noClipFile' | 'noRootMotion' | 'twoRoots'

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
  /** The member is an object of a version 3 file (`member` is its path): said as「物体」, not「成员」. */
  object = false
}

/** One clip the scene uses on a member, bound to the member's mixer. */
export interface MemberClip {
  clip: THREE.AnimationClip
  action: THREE.AnimationAction
  /** Library path of the file the clip was found in: the member's model, its `clipFile`, or a paired animation file. */
  file: string
  /** Found in a paired animation file without a `clipFile` naming it. */
  implicit: boolean
}

/** What `inPlace` takes out of a clip: the root-most node with a position track and its level drift over the clip. */
export interface RootMotion {
  node: THREE.Object3D
  /**
   * The node's local position at the track's last key minus at its first, less what is vertical in the model (y up),
   * in the node's parent space: under a turned or scaled parent (Tripo's BoneRoot) a level step is x, y and z there.
   */
  drift: [number, number, number]
}

export interface LoadedSceneItem {
  index: number
  item: SceneItem
  asset: AssetDetail
  wrapper: THREE.Group
  model: LoadedModel
  /** One mixer for every clip the scene uses on this member; null when it uses none. */
  mixer: THREE.AnimationMixer | null
  /** The action of the member's own `clip` (the version 1 field), null without one. */
  action: THREE.AnimationAction | null
  clipDuration: number
  /** Every clip the scene uses on this member, by `clipKey(clip, clipFile)` as written. */
  clips: Map<string, MemberClip>
  /** Root motion per clip, worked out once (at load for the clips used `inPlace`). */
  rootMotion: Map<THREE.AnimationClip, RootMotion>
  /** The member's rest-pose bounding box in its wrapper's own space (before position / rotation / scale). */
  restBox: THREE.Box3
  extraDisposers: Array<() => void>
}

export interface LoadedScene {
  /** The scene's library path (or name), as errors name it. */
  label: string
  doc: SceneDoc
  raw: Record<string, unknown>
  model: LoadedModel
  items: LoadedSceneItem[]
  hasAnimatedItems: boolean
  /** Which file every clip the scene uses came from; `implicit`: from a paired file no `clipFile` names. */
  clipSources: Array<{ item: number; clip: string; file: string; implicit: boolean }>
}

/** How a member's clip is looked up: the clip and `clipFile` as written (`PoseState.clip`, `PoseState.clipFile`). */
export function clipKey(clip: string, clipFile: string | null | undefined): string {
  return `${clip}\u0000${clipFile ?? ''}`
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

/** The text of a scene file: its URL, else the shell's fetch. */
export async function readSceneText(source: FileSource, signal?: AbortSignal): Promise<string> {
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

/**
 * The node `inPlace` holds over its start: of the nodes a position track of `clip` moves (bound by name under `root`,
 * as the mixer binds them), the one fewest steps below `root`. Two at that depth: `twoRoots`; none: `noRootMotion`.
 * Its drift is the level part of its step as the model sees it, measured with the parents between it and `root` as
 * they stand when this is called (at load: the rest pose), and put back into its parent space to be taken out there.
 */
export function findRootMotion(
  clip: THREE.AnimationClip,
  root: THREE.Object3D
): RootMotion | { problem: 'noRootMotion' } | { problem: 'twoRoots'; nodes: [string, string] } {
  let best: Array<{ node: THREE.Object3D; track: THREE.KeyframeTrack }> = []
  let bestDepth = Infinity
  for (const track of clip.tracks) {
    let parsed: ReturnType<typeof THREE.PropertyBinding.parseTrackName>
    try { parsed = THREE.PropertyBinding.parseTrackName(track.name) } catch { continue }
    if (parsed.propertyName !== 'position' || parsed.objectName || parsed.propertyIndex !== undefined || track.getValueSize() !== 3) continue
    const node = THREE.PropertyBinding.findNode(root, parsed.nodeName) as THREE.Object3D | null
    if (!node || best.some(b => b.node === node)) continue
    let depth = 0
    for (let o: THREE.Object3D | null = node; o && o !== root; o = o.parent) depth++
    if (depth < bestDepth) { best = [{ node, track }]; bestDepth = depth } else if (depth === bestDepth) best.push({ node, track })
  }
  if (!best.length) return { problem: 'noRootMotion' }
  if (best.length > 1) return { problem: 'twoRoots', nodes: [best[0]!.node.name, best[1]!.node.name] }
  const { node, track } = best[0]!
  // set on every track by `setInterpolation` (and replaced by GLTFLoader for cubic splines); not in the typings
  const at = (track as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant()
  const first = Array.from(at.evaluate(track.times[0]!) as ArrayLike<number>)
  const last = Array.from(at.evaluate(track.times[track.times.length - 1]!) as ArrayLike<number>)
  const step = new THREE.Vector3(last[0]! - first[0]!, last[1]! - first[1]!, last[2]! - first[2]!)
  // the node's parent space → the model's (`root`'s own space), from the nodes' transforms now: the rest pose at load
  const toModel = new THREE.Matrix4()
  for (let o = node === root ? null : node.parent; o && o !== root; o = o.parent) { o.updateMatrix(); toModel.premultiply(o.matrix) }
  const linear = new THREE.Matrix3().setFromMatrix4(toModel)
  if (Math.abs(linear.determinant()) < 1e-12) return { node, drift: [step.x, 0, step.z] }
  const level = step.applyMatrix3(linear).setY(0).applyMatrix3(linear.invert())
  return { node, drift: [level.x, level.y, level.z] }
}

/** Root motion of `clip` on this member (`written`: the clip as the scene names it), worked out once. */
export function memberRootMotion(scene: string, it: LoadedSceneItem, clip: THREE.AnimationClip, written: string): RootMotion {
  const known = it.rootMotion.get(clip)
  if (known) return known
  const found = findRootMotion(clip, it.model.root)
  if ('problem' in found) {
    const detail = found.problem === 'twoRoots' ? `${written} (${found.nodes.join(', ')})` : written
    throw new SceneMemberError(scene, it.item.name, it.item.file, it.asset.path, found.problem, detail)
  }
  it.rootMotion.set(clip, found)
  return found
}

/** One use of a clip on a member, as written: its `clip`, or one segment of its action track. */
export interface ClipUse { clip: string; clipFile: string | undefined; inPlace: boolean }

function usesOf(doc: SceneDoc, item: SceneItem): ClipUse[] {
  const out: ClipUse[] = []
  if (item.clip !== undefined) out.push({ clip: item.clip, clipFile: item.clipFile, inPlace: false })
  for (const t of doc.timeline?.tracks ?? []) {
    if (t.kind !== 'actions' || t.item !== item.name) continue
    for (const a of t.actions) out.push({ clip: a.clip, clipFile: a.clipFile, inPlace: a.inPlace })
  }
  return out
}

/** The clips of an animation (or model) file, read once for the whole scene. */
interface ClipFile { detail: AssetDetail; model: LoadedModel }

/**
 * Loads the member models of one scene, one after another, sharing what they share: asset details and file bytes
 * read once, animation files read once and kept only when a clip of theirs is used. A version 2 `SceneItem` describes
 * a member (`loadScene`); the version 3 runtime makes one for every object with a `model` component, named by the
 * object's path. Each member's wrapper group holds its model, placed by `item`; its rest box is measured before.
 */
export class MemberLoader {
  /** Which file every clip the scene uses came from; `implicit`: from a paired file no `clipFile` names. */
  readonly clipSources: LoadedScene['clipSources'] = []
  readonly items: LoadedSceneItem[] = []
  private readonly detailCache = new Map<string, AssetDetail>()
  private readonly bufferCache = new Map<string, ArrayBuffer>()
  // animation files read for this scene (by asset id), shared by its members; disposed with the scene unless unused
  private readonly clipFiles = new Map<string, Promise<ClipFile>>()
  private readonly opened = new Set<LoadedModel>()
  private readonly usedFiles = new Set<LoadedModel>()

  /**
   * `label`: the scene as errors name it; `scenePath`: the scene file's library path, members' files are relative to
   * it; `firstPaired`: a clip not in the model is the first paired file's that has it, silently (version 1);
   * `objects`: the members are objects of a version 3 file, and its errors say so (`SceneMemberError.object`).
   */
  constructor(
    readonly label: string,
    readonly scenePath: string,
    readonly shell: ShellApi | null,
    readonly coordinates: Coordinates,
    readonly opts: { signal?: AbortSignal; firstPaired?: boolean; objects?: boolean } = {}
  ) {}

  private said<E>(e: E): E {
    if (this.opts.objects && e instanceof SceneMemberError) e.object = true
    return e
  }

  private readClips(id: string): Promise<ClipFile> {
    let p = this.clipFiles.get(id)
    if (!p) {
      p = loadClipsOf(this.shell!, id, this.opts.signal).then(r => { this.opened.add(r.model); return r })
      p.catch(() => {})
      this.clipFiles.set(id, p)
    }
    return p
  }

  /** Throw `noShell` naming `item` when there is no shell to load members through. */
  needShell(item: SceneItem): void {
    if (!this.shell) throw this.said(new SceneMemberError(this.label, item.name, item.file, resolvePath(this.scenePath, item.file), 'noShell'))
  }

  /** Load one member (`index`: its place among the members) and every clip `uses` names; it is kept in `items`. */
  async load(index: number, item: SceneItem, uses: ClipUse[]): Promise<LoadedSceneItem> {
    try { return await this.loadOne(index, item, uses) } catch (e) { throw this.said(e) }
  }

  private async loadOne(index: number, item: SceneItem, uses: ClipUse[]): Promise<LoadedSceneItem> {
    const { label: sceneLabel, scenePath, shell } = this
    const signal = this.opts.signal
    if (signal?.aborted) throw abortError()
    const targetPath = resolvePath(scenePath, item.file)
    if (!targetPath) {
      throw new SceneMemberError(sceneLabel, item.name, item.file, item.file, 'missing')
    }
    if (isScenePath(targetPath)) {
      throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'nestedScene')
    }

    let detail = this.detailCache.get(targetPath)
    if (!detail) {
      const found = await assetAt(shell!, targetPath, signal, true)
      if (!found) throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'missing')
      detail = await shell!.api.assets.get(shell!.library.id, found.id)
      if (detail.flags?.includes('missing')) {
        throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'missing')
      }
      this.detailCache.set(targetPath, detail)
    }

    if (detail.format === FORMAT_SCENE) {
      throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'nestedScene')
    }
    if (detail.format !== FORMAT_MODEL) {
      throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'notModel', detail.format)
    }

    const memberSource = shell!.fileSource(detail)
    let buf = this.bufferCache.get(targetPath)
    if (!buf) {
      try {
        const res = await fetch(memberSource.url, { signal })
        if (!res.ok) throw new ModelLoadError('load', `HTTP ${res.status}`)
        buf = await res.arrayBuffer()
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e
        if (e instanceof ModelLoadError) {
          throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', e.message, e.retryable)
        }
        try { buf = await memberSource.fetch(signal) } catch (e2) {
          throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', (e2 as Error).message, true)
        }
      }
      this.bufferCache.set(targetPath, buf)
    }

    let loaded: LoadedModel
    try {
      loaded = await loadModel(memberSource, detail.name, { signal, buffer: buf.slice(0), armature: true })
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      const retryable = e instanceof ModelLoadError ? e.retryable : false
      throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'load', (e as Error)?.message ?? String(e), retryable)
    }

    const wrapper = new THREE.Group()
    wrapper.name = item.name
    wrapper.userData.bbSceneItem = index
    wrapper.add(loaded.root)
    // the rest pose's box, measured while the wrapper is still at the origin: its own space
    const restBox = posedBounds(wrapper)
    applyItemTransform(wrapper, item, this.coordinates)

    // the library's tags, then the scene's own (ADR-113): the shading rules match either
    const tags = [...(detail.tags ?? [])]
    for (const t of item.tags) if (!tags.some(x => x.toLowerCase() === t.toLowerCase())) tags.push(t)
    const memberAssetInfo = { name: detail.name, path: detail.path, tags }
    loaded.root.traverse(o => {
      const m = o as THREE.Mesh
      if (m.isMesh) {
        m.userData.bbAsset = memberAssetInfo
        m.userData.bbSceneItem = index
      }
    })

    const it: LoadedSceneItem = {
      index, item, asset: detail, wrapper, model: loaded, mixer: null, action: null, clipDuration: 0,
      clips: new Map(), rootMotion: new Map(), restBox, extraDisposers: []
    }
    const memberDetail = detail
    try {
      const ownNotes = clipNotes(memberDetail.fields)
      /**
       * Where the clip `use` names is: the named `clipFile`, else the model's own clips, else exactly one paired file
       * (version 1: the first paired file that has it).
       */
      const find = async (use: ClipUse): Promise<{ clip: THREE.AnimationClip; file: string; implicit: boolean }> => {
        if (use.clipFile !== undefined) {
          const path = resolvePath(scenePath, use.clipFile)
          if (path && path === targetPath) {
            const own = findClipInList(loaded.animations, use.clip, ownNotes)
            if (!own) throw new SceneMemberError(sceneLabel, item.name, use.clipFile, path, 'noClip', use.clip)
            return { clip: own, file: path, implicit: false }
          }
          const found = path ? await assetAt(shell!, path, signal, true) : null
          if (!found) {
            throw new SceneMemberError(sceneLabel, item.name, item.file, path || use.clipFile, 'noClipFile', path && path !== use.clipFile ? `${use.clipFile} (${path})` : use.clipFile)
          }
          let file: ClipFile
          try { file = await this.readClips(found.id) } catch (e) {
            if ((e as Error).name === 'AbortError') throw e
            const retryable = e instanceof ModelLoadError ? e.retryable : false
            throw new SceneMemberError(sceneLabel, item.name, use.clipFile, path, 'load', (e as Error)?.message ?? String(e), retryable)
          }
          const hit = findClipInList(file.model.animations, use.clip, clipNotes(file.detail.fields))
          if (!hit) throw new SceneMemberError(sceneLabel, item.name, use.clipFile, path, 'noClip', use.clip)
          this.usedFiles.add(file.model)
          return { clip: hit, file: file.detail.path || path, implicit: false }
        }
        const own = findClipInList(loaded.animations, use.clip, ownNotes)
        if (own) return { clip: own, file: targetPath, implicit: false }
        const hits: Array<{ clip: THREE.AnimationClip; file: ClipFile }> = []
        for (const p of animationsOf(memberDetail)) {
          if (signal?.aborted) throw abortError()
          let file: ClipFile
          try { file = await this.readClips(p.id) } catch (e) {
            if ((e as Error).name === 'AbortError') throw e
            continue // an unreadable paired file has no clips to offer
          }
          const hit = findClipInList(file.model.animations, use.clip, clipNotes(file.detail.fields))
          if (hit) hits.push({ clip: hit, file })
          // version 1 means what it always did: the first paired file that has the clip, silently — such a file
          // cannot write clipFile, so it cannot be asked to choose (version 2: every paired file is looked in)
          if (hit && this.opts.firstPaired) break
        }
        if (!hits.length) throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'noClip', use.clip)
        if (hits.length > 1) {
          throw new SceneMemberError(sceneLabel, item.name, item.file, targetPath, 'ambiguousClip', `${use.clip}: ${hits.map(h => h.file.detail.path).join(', ')}`)
        }
        this.usedFiles.add(hits[0]!.file.model)
        return { clip: hits[0]!.clip, file: hits[0]!.file.detail.path, implicit: true }
      }

      for (const use of uses) {
        const key = clipKey(use.clip, use.clipFile)
        let mc = it.clips.get(key)
        if (!mc) {
          const { clip, file, implicit } = await find(use)
          it.mixer ??= new THREE.AnimationMixer(loaded.root)
          mc = { clip, action: it.mixer.clipAction(clip), file, implicit }
          it.clips.set(key, mc)
          this.clipSources.push({ item: index, clip: use.clip, file, implicit })
        }
        if (use.inPlace) memberRootMotion(sceneLabel, it, mc.clip, use.clip)
      }
    } catch (e) {
      it.mixer?.stopAllAction()
      loaded.dispose()
      throw e
    }

    // the version 1 field: its clip shows at time 0 until the scene is posed (as before)
    if (item.clip !== undefined) {
      const own = it.clips.get(clipKey(item.clip, item.clipFile))!
      const action = own.action
      action.reset()
      action.play()
      action.paused = true
      action.setEffectiveWeight(1)
      action.time = 0
      it.mixer!.update(0)
      it.action = action
      it.clipDuration = own.clip.duration
    }

    this.items.push(it)
    return it
  }

  /** Free every member loaded so far and every animation file read (a load that failed). */
  dispose(): void {
    for (const it of this.items) {
      it.mixer?.stopAllAction()
      it.model.dispose()
      for (const fn of it.extraDisposers) fn()
    }
    for (const m of this.opened) m.dispose()
    this.opened.clear()
  }

  /**
   * After the last member: paired files that offered no clip this scene uses are not kept; the members as one model
   * under `root` (textures, missing files and the old-material flag of all of them; disposing it frees them all).
   */
  finish(root: THREE.Object3D): LoadedModel {
    for (const m of this.opened) if (!this.usedFiles.has(m)) { m.dispose(); this.opened.delete(m) }
    const missingSet = new Set<string>()
    const textures: TextureEntry[] = []
    const textureSlot = new Map<THREE.Texture, string>()
    let fromPhong = false
    for (const it of this.items) {
      for (const m of it.model.missing) missingSet.add(`${it.item.name}: ${m}`)
      for (const t of it.model.textures) textures.push({ ...t, index: textures.length })
      for (const [k, v] of it.model.textureSlot) textureSlot.set(k, v)
      if (it.model.fromPhong) fromPhong = true
    }
    return {
      kind: 'gltf',
      root,
      animations: [],
      missing: [...missingSet],
      textures,
      fromPhong,
      textureSlot,
      frameRate: null,
      skeletonOnly: false,
      dispose: () => this.dispose()
    }
  }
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
  const scenePath = asset.path || asset.name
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

  const members = new MemberLoader(sceneLabel, scenePath, shell, doc.coordinates, { signal: opts.signal, firstPaired: doc.version === 1 })
  if (doc.items.length > 0) members.needShell(doc.items[0]!)

  const sceneRoot = new THREE.Group()
  sceneRoot.name = doc.name || asset.name
  try {
    for (let i = 0; i < doc.items.length; i++) {
      const item = doc.items[i]!
      const it = await members.load(i, item, usesOf(doc, item))
      sceneRoot.add(it.wrapper)
    }
  } catch (e) {
    members.dispose()
    throw e
  }

  const items = members.items
  return {
    label: sceneLabel,
    doc,
    raw: rawObj,
    model: members.finish(sceneRoot),
    items,
    hasAnimatedItems: items.some(it => it.clips.size > 0),
    clipSources: members.clipSources
  }
}
