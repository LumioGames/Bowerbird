/**
 * A scene on three.js objects (scene-plugin.md「场景文件 version 3」, scenes.md「打开即所见」): one `THREE.Object3D` per
 * object of the file, parent and child as in the file (`userData.scenePath`), a member model under every object with a
 * `model` component, the timeline evaluated and put on them (`setTime`), and the look of any moment through any camera
 * (`look`). A file of version 1 or 2 is read as version 3 first (shared/read.ts), so the viewer, thumbnails, the grid's
 * hover and `bb render` draw every version the one way.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
import type { CameraDef } from '@bowerbird/three-kit/shared/camera'
import { fromThreeDir, toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import { framed } from '@bowerbird/three-kit/web/three/bounds'
import { buildThreeCamera } from '@bowerbird/three-kit/web/three/camera'
import type { LoadedModel } from '@bowerbird/three-kit/web/three/load'
import { resolveLookdev, type Resolved } from '@bowerbird/three-kit/web/lookdev/catalog'
import { readScene, type ReadScene, type ReadSceneOptions } from '../../shared/read'
import type { Origin } from '../../shared/v3/convert'
import type { ComponentDecl } from '../../shared/v3/components'
import {
  bindTracks, cameraAt, changesLook, evaluateSceneV3, fileTransform, hasOwnLook, keyAtTime, lookChangesV3, modelPositionSamples,
  openingTime, pointInScene, shotAt, trackFor, valuesOf, type BoundTracks, type ClipPose, type LookChangesV3, type MomentV3
} from '../../shared/v3/evaluate'
import { globalVolume } from '../../shared/v3/look'
import { indexObjects, type SceneIndex } from '../../shared/v3/paths'
import type { SceneDocV3, ShotV3, Vec3 } from '../../shared/v3/types'
import { baseSetValue, momentLook as composeMoment, momentLookKey, volumeLookdevField, type MomentLookResult } from '../../shared/scene/compose'
import { SceneError, type SceneItem } from '../../shared/scene/format'
import { composedSceneLook, resolveSceneBase, sceneBaseId } from '../lookdev/catalog'
import {
  applyItemTransform, MemberLoader, readSceneText, SceneDocError, type ClipUse, type LoadedSceneItem
} from '../three/scene-load'
import { poseMember } from '../three/scene-pose'
import { t, type T } from '../i18n'

/* ───────────── the interface ───────────── */

/** A composed look of one moment: the preset `scene:<path>`, and what it was composed from. */
export interface ComposedLook extends Resolved {
  /** Equal keys: the same composition (same base, same values). */
  key: string
  /** The object whose volume gave the base (the global volume, or a camera's own); null: the preview look. */
  baseObject: string | null
}

export interface SceneRuntime {
  readonly doc: SceneDocV3
  readonly index: SceneIndex
  readonly sourceVersion: 1 | 2 | 3
  /** The scene's root: the top-level objects' nodes are its children. */
  readonly root: THREE.Object3D
  objectOf(path: string): THREE.Object3D | undefined
  /** Put every object, its member model and its pose as the timeline says at `t` (outright, whatever was shown before). */
  setTime(t: number): void
  readonly time: number
  shotAt(t: number): ShotV3 | null
  /** The camera of a shot's moment, else `defaults.camera`, else null — as a path. */
  cameraAt(t: number): string | null
  /** Component → field → effective value of the object at `t`, `transform` included. */
  valuesAt(t: number, path: string): Record<string, Record<string, unknown>>
  /** A track drives that property (`transform` for position, rotation, scale and visible). */
  driven(path: string, component: string, property: string): boolean
  /** That property has a key at `t`. */
  keyAt(t: number, path: string, component: string, property: string): boolean
  /**
   * The look at `t` (null: no timeline values) seen through `cameraPath` (null: no camera): the global look, then that
   * camera's volume, then the keys; on the preview look when the scene has no look of its own. Needs `loadLooks`.
   * Throws `SceneLookDocError` naming the object and component.
   */
  look(t: number | null, cameraPath: string | null): ComposedLook
  /** `look(t, cameraPath).key` without composing (cheap enough for every frame). */
  lookKey(t: number | null, cameraPath: string | null): string
  /** The lights of the scene's own look: each light of the base, and every light object (`overridden`: an object writes it). */
  lookLights(): Array<{ name: string; overridden: boolean }>
  dispose(): void

  /* beyond the brief: what the stills, the hover and `bb render` need */
  /** The scene file's library path (errors name it). */
  readonly file: string
  /** Every member model as one model under `root` (disposing it disposes the runtime). */
  readonly model: LoadedModel
  /** The member models, in tree order (`index`: place among them). */
  readonly members: LoadedSceneItem[]
  /** The path of each member's object (same order as `members`). */
  readonly memberPaths: string[]
  /** Which file every clip came from (`item`: index into `members`). */
  readonly clipSources: Array<{ item: number; clip: string; file: string; implicit: boolean }>
  /** Where each object of a converted file came from (versions 1 and 2). */
  readonly origins: ReadonlyMap<string, Origin> | null
  /** Notes of reading the file (components of plugins not enabled, conversion notes). */
  readonly notices: string[]
  /** The name the file of its own version gives an object: a version 2 item or camera name, else the path. */
  nameOf(path: string): string
  /** The object a camera name or path names (version 2 names of a converted file too), or null. */
  cameraNamed(name: string): string | null
  /** Every camera: its name as the file calls it → its path. */
  cameras(): Record<string, string>
  /** The scene at `t`, evaluated (as `setTime` puts it). */
  moment(t: number): MomentV3
  /** A camera at `t` as a camera definition in scene coordinates (a camera without `target` looks along its -Z). */
  cameraDef(t: number, path: string): CameraDef
  /** A three.js camera for `path` at `t`, at `aspect`; the moment must be set (`setTime(t)`) when its parents move. */
  threeCamera(t: number, path: string, aspect: number, refRadius: number): THREE.PerspectiveCamera | THREE.OrthographicCamera
  /** Where the suns' shadows fall for the whole timeline: every member's rest box at each of its keyed positions. */
  shadowRegion(): { center: THREE.Vector3; radius: number }
  /** The scene has a look of its own (a global volume that names a `lookdev`). */
  readonly ownLook: boolean
  /** Something of the scene changes the look it is drawn on (volume `set`, light objects, look keys). */
  readonly changesLook: boolean
  /** What the scene changes in its look, for `bb render`'s summary. */
  lookChanges(): LookChangesV3
  /** The preset id of the global volume's base (`lib:<path>`, `builtin:…`); null without one. */
  baseId(): string | null
  /**
   * Read the bases the looks need: the global volume's, every camera volume's own, and `preview` (the look a scene
   * without a look of its own is drawn on; null: none). Again with another `preview` reads only that one.
   */
  loadLooks(preview: string | null, signal?: AbortSignal): Promise<void>
  /** Whether `look` can compose: its base is read (own look, or a preview look loaded). */
  readonly looksLoaded: boolean
  /**
   * The base document the look of `path` builds on, as read by `loadLooks`: its volume's own `lookdev`, else the global
   * volume's, else the preview look (`path` null: the global look's); null when it is not read.
   */
  baseLook(path: string | null): Record<string, unknown> | null
  /** The bases read are old (one of them changed on disk): the next `loadLooks` reads them all again. */
  forgetLooks(): void
  /**
   * The file again after an edit made here (the viewer's saves, in any version): read in place when it keeps every
   * object, model and clip — the members stay loaded, the moments are evaluated from it — and false when it does not
   * (the scene must be loaded anew). Throws as `createSceneRuntime` does for a file that does not check.
   */
  reread(json: unknown): Promise<boolean>
}

export interface RuntimeDeps {
  /** The shell members, bases and paired files are read through (null: none — a scene with members fails `noShell`). */
  shell: ShellApi | null
  signal?: AbortSignal
  /** Component types of enabled plugins beyond the built-in five. */
  components?: ComponentDecl[]
  /** Read the bases of the scene's own look at once (`loadLooks(previewLook ?? null)`); default: not until asked. */
  previewLook?: string | null
  /**
   * The look a scene without one of its own is drawn on (its preview look's id), when known before the scene is
   * read: a version 2 shot `set` goes back to that look's values after the shot. Read once here, nothing else; an
   * unreadable one leaves the set out (said where the look composes). `previewLook` does this too.
   */
  lookBase?: string | null
  /** Language of the error sentences (default: the page's). */
  tr?: T
}

/** The JSON of a scene asset (its URL, else the shell's fetch); `SceneDocError` when it is no JSON. */
export async function readSceneJson(asset: Pick<AssetDetail, 'name' | 'path'>, source: FileSource, signal?: AbortSignal): Promise<{ json: unknown; file: string }> {
  const file = asset.path || asset.name
  const text = await readSceneText(source, signal)
  try { return { json: JSON.parse(text) as unknown, file } } catch (e) {
    throw new SceneDocError(file, new SceneError('', 'json', { reason: (e as Error).message }))
  }
}

/* ───────────── building it ───────────── */

/** The clips an object's animator uses: its own `clip`, then every segment of its clip track. */
function usesOf(doc: SceneDocV3, index: SceneIndex, path: string, bound: BoundTracks): ClipUse[] {
  const a = index.get(path)!.object.components?.animator
  if (!a) return []
  const out: ClipUse[] = []
  if (a.clip !== undefined) out.push({ clip: a.clip, clipFile: a.clipFile, inPlace: a.inPlace ?? false })
  for (const s of bound.clips.get(path)?.clips ?? []) out.push({ clip: s.clip, clipFile: s.clipFile, inPlace: s.inPlace ?? false })
  return out
}

/**
 * Read the scene (any version) and load its member models. `source.file` is the scene's library path: member files
 * are relative to it. Throws `SceneFormatError` for a file that does not check, `SceneMemberError` naming a member.
 */
export async function createSceneRuntime(source: { json: unknown; file: string }, deps: RuntimeDeps): Promise<SceneRuntime> {
  const tr = deps.tr ?? t
  const file = source.file
  let read = readLegacyAware(source.json, file, { components: deps.components })
  // a version 2 shot `set` that could not move onto its camera goes back to the base's value after the shot
  if (read.unresolved.length && deps.shell) read = await withBaseValues(source.json, file, read, deps, tr)
  const doc = read.doc
  const index = indexObjects(doc)
  const bound = bindTracks(doc, index)
  const nameOf = (path: string): string => nameIn(read.origins, path)

  const members = new MemberLoader(file, file, deps.shell, doc.coordinates, { signal: deps.signal, firstPaired: read.sourceVersion === 1, objects: read.sourceVersion === 3 })
  const memberPaths: string[] = []
  const nodes = new Map<string, THREE.Object3D>()
  const root = new THREE.Group()
  root.name = doc.name || file.split('/').pop() || file
  try {
    for (const path of index.order) {
      const e = index.get(path)!
      const o = e.object
      const model = o.components?.model
      let node: THREE.Object3D
      if (model) {
        const tr0 = fileTransform(o)
        const a = o.components?.animator
        const item: SceneItem = {
          name: nameOf(path), explicitName: true, file: model.file,
          position: tr0.position, rotation: tr0.rotation, scale: tr0.scale, visible: tr0.visible, tags: [...(o.tags ?? [])],
          ...(a?.clip !== undefined ? { clip: a.clip } : {}), ...(a?.clipFile !== undefined ? { clipFile: a.clipFile } : {})
        }
        if (memberPaths.length === 0) members.needShell(item)
        const it = await members.load(memberPaths.length, item, usesOf(doc, index, path, bound))
        memberPaths.push(path)
        node = it.wrapper
      } else {
        node = new THREE.Group()
        applyItemTransform(node, fileTransform(o), doc.coordinates)
      }
      node.name = e.name
      node.userData.scenePath = path
      nodes.set(path, node)
      ;(e.parent === null ? root : nodes.get(e.parent)!).add(node)
    }
  } catch (err) {
    members.dispose()
    throw err
  }
  const rt = new Runtime(file, read, index, bound, root, nodes, members, memberPaths, deps, tr)
  if (deps.previewLook !== undefined) {
    try { await rt.loadLooks(deps.previewLook) } catch (e) { rt.dispose(); throw e }
  }
  return rt
}

/** The name the file of its own version gives an object: a version 2 item or camera name, else the path. */
function nameIn(origins: ReadonlyMap<string, Origin> | undefined | null, path: string): string {
  const o = origins?.get(path)
  return o && (o.kind === 'item' || o.kind === 'camera') ? o.name : path
}

/**
 * What loading a scene depends on: its objects in tree order, the model of each and the clips its animator uses. Two
 * files with the same structure share their loaded members.
 */
function structureOf(doc: SceneDocV3, index: SceneIndex, bound: BoundTracks): string {
  return JSON.stringify(index.order.map(p => [p, index.get(p)!.object.components?.model?.file ?? null, usesOf(doc, index, p, bound)]))
}

/** `readScene`, a version 1 or 2 file that does not check said as before (`SceneDocError`: the file, the field). */
function readLegacyAware(json: unknown, file: string, opts: ReadSceneOptions): ReadScene {
  try { return readScene(json, file, opts) } catch (e) {
    if (e instanceof SceneError) throw new SceneDocError(file, e)
    throw e
  }
}

/** Read the file again with the base's values for the shot `set`s that need them. */
async function withBaseValues(json: unknown, file: string, first: ReadScene, deps: RuntimeDeps, tr: T): Promise<ReadScene> {
  const coords = first.doc.coordinates
  const bases = new Map<string | null, Record<string, unknown> | null>()
  for (const lookdev of new Set([globalVolume(indexObjects(first.doc))?.object.components?.volume?.lookdev ?? null])) {
    try {
      if (lookdev !== null) bases.set(lookdev, (await resolveSceneBase(deps.shell!, file, { base: lookdev }, deps.signal, tr)).raw)
      else if (deps.previewLook ?? deps.lookBase) bases.set(null, (await resolveLookdev(deps.shell!, (deps.previewLook ?? deps.lookBase)!, deps.signal, tr)).raw)
    } catch (e) {
      if (deps.signal?.aborted || (e as Error)?.name === 'AbortError') throw e
      // an unreadable base is said where the look is composed; the shot's change is then not carried over
    }
  }
  return readLegacyAware(json, file, {
    components: deps.components,
    baseValue: (lookdev, path) => {
      const raw = bases.get(lookdev)
      return raw ? baseSetValue(raw, path, coords) : undefined
    }
  })
}

class Runtime implements SceneRuntime {
  doc: SceneDocV3
  sourceVersion: 1 | 2 | 3
  origins: ReadonlyMap<string, Origin> | null
  notices: string[]
  readonly model: LoadedModel
  readonly members: LoadedSceneItem[]
  readonly clipSources: SceneRuntime['clipSources']
  ownLook: boolean
  changesLook: boolean
  private current = 0
  private moments = new Map<number, MomentV3>()
  /** Bases read: by the `lookdev` of a volume as written (relative to the scene), and the preview look (`null`). */
  private bases = new Map<string | null, Resolved>()
  private previewId: string | null | undefined = undefined
  private staleLooks = false
  private disposed = false

  constructor(
    readonly file: string,
    read: ReadScene,
    public index: SceneIndex,
    private bound: BoundTracks,
    readonly root: THREE.Group,
    private nodes: Map<string, THREE.Object3D>,
    private loader: MemberLoader,
    readonly memberPaths: string[],
    private deps: RuntimeDeps,
    private tr: T
  ) {
    this.doc = read.doc
    this.sourceVersion = read.sourceVersion
    this.origins = read.origins ?? null
    this.notices = read.notices
    this.members = loader.items
    this.clipSources = loader.clipSources
    const model = loader.finish(root)
    this.model = { ...model, dispose: () => this.dispose() }
    this.ownLook = hasOwnLook(index)
    this.changesLook = changesLook(this.doc, index)
  }

  get time(): number { return this.current }

  nameOf(path: string): string { return nameIn(this.origins, path) }

  async reread(json: unknown): Promise<boolean> {
    let read = readLegacyAware(json, this.file, { components: this.deps.components })
    if (read.unresolved.length && this.deps.shell) read = await withBaseValues(json, this.file, read, this.deps, this.tr)
    const index = indexObjects(read.doc)
    const bound = bindTracks(read.doc, index)
    if (structureOf(read.doc, index, bound) !== structureOf(this.doc, this.index, this.bound)) return false
    this.doc = read.doc
    this.index = index
    this.bound = bound
    this.sourceVersion = read.sourceVersion
    this.origins = read.origins ?? null
    this.notices = read.notices
    this.ownLook = hasOwnLook(index)
    this.changesLook = changesLook(this.doc, index)
    this.moments.clear()
    return true
  }

  objectOf(path: string): THREE.Object3D | undefined {
    const e = this.index.get(path)
    if (e) return this.nodes.get(path)
    try { return this.nodes.get(this.index.resolve(path).path) } catch { return undefined }
  }

  moment(t: number): MomentV3 {
    let m = this.moments.get(t)
    if (!m) {
      m = evaluateSceneV3(this.doc, this.index, t, this.bound)
      if (this.moments.size > 8) this.moments.clear()
      this.moments.set(t, m)
    }
    return m
  }

  setTime(t: number): void {
    const m = this.moment(t)
    const coords = this.doc.coordinates
    let member = 0
    for (const path of this.index.order) {
      const node = this.nodes.get(path)!
      const isMember = this.memberPaths[member] === path
      applyItemTransform(node, m.transforms[path]!, coords)
      if (!isMember) continue
      const it = this.members[member++]!
      const pose: ClipPose | null = m.poses[path] ?? null
      if (!it.mixer && !pose) continue
      poseMember(it, pose, this.file)
      it.wrapper.updateMatrixWorld(true)
    }
    this.current = t
  }

  shotAt(t: number): ShotV3 | null { return shotAt(this.doc, t) }
  cameraAt(t: number): string | null { return cameraAt(this.doc, this.index, t) }
  valuesAt(t: number, path: string): Record<string, Record<string, unknown>> { return valuesOf(this.index, this.moment(t), path) }
  driven(path: string, component: string, property: string): boolean { return trackFor(this.doc, this.index, path, component, property) !== null }
  keyAt(t: number, path: string, component: string, property: string): boolean {
    return keyAtTime(trackFor(this.doc, this.index, path, component, property), t)
  }

  cameraNamed(name: string): string | null {
    for (const [p, o] of this.origins ?? []) if (o.kind === 'camera' && o.name === name) return p
    try {
      const e = this.index.resolve(name)
      return e.object.components?.camera ? e.path : null
    } catch { return null }
  }

  cameras(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const p of this.index.order) if (this.index.get(p)!.object.components?.camera) out[this.nameOf(p)] = p
    return out
  }

  /** The point `local` (in the space of `path`'s parent) in the scene, with the ancestors of moment `m`. */
  private inScene(m: MomentV3, path: string, local: Vec3): Vec3 {
    const moving = new Set<string>()
    for (const { path: p, track } of this.bound.keys) if (!track.component && track.property !== 'visible') moving.add(p)
    return pointInScene(this.index, m.transforms, moving, this.index.get(path)!.parent, local)
  }

  cameraDef(t: number, path: string): CameraDef {
    const e = this.index.get(path)
    const cam = e?.object.components?.camera
    if (!e || !cam) throw new Error(`${this.file}: ${path} is no camera`)
    const m = this.moment(t)
    const keyed = (m.keyed[path]?.camera ?? {}) as Record<string, unknown>
    const c = { ...cam, ...keyed } as typeof cam
    const position = this.inScene(m, path, m.transforms[path]!.position)
    let target = c.target
    if (!target) {
      // along -Z of the object as it is turned now (its node, placed by `setTime`)
      const node = this.nodes.get(path)!
      node.updateWorldMatrix(true, false)
      const d = new THREE.Vector3(0, 0, -1).applyQuaternion(node.getWorldQuaternion(new THREE.Quaternion()))
      const s = fromThreeDir([d.x, d.y, d.z], this.doc.coordinates)
      target = [position[0] + s[0], position[1] + s[1], position[2] + s[2]]
    }
    const clips = { ...(c.near !== undefined ? { near: c.near } : {}), ...(c.far !== undefined ? { far: c.far } : {}) }
    const ortho = c.projection === 'ortho' || (c.projection === undefined && c.height !== undefined && c.fov === undefined)
    return ortho
      ? { projection: 'ortho', position, target, height: c.height ?? 1, ...clips }
      : { projection: 'persp', position, target, fov: c.fov ?? 35, ...clips }
  }

  threeCamera(t: number, path: string, aspect: number, refRadius: number): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    const def = this.cameraDef(t, path)
    const cam = buildThreeCamera(def, aspect, this.doc.coordinates, refRadius)
    const own = { ...this.index.get(path)!.object.components!.camera!, ...(this.moment(t).keyed[path]?.camera ?? {}) }
    if (own.target === undefined) {
      // the object's own turn, roll included (a camera looks along its -Z)
      cam.quaternion.copy(this.nodes.get(path)!.getWorldQuaternion(new THREE.Quaternion()))
      cam.updateMatrixWorld(true)
    }
    return cam
  }

  shadowRegion(): { center: THREE.Vector3; radius: number } {
    const coords = this.doc.coordinates
    const samples = modelPositionSamples(this.doc, this.index, this.bound)
    const all = new THREE.Box3()
    const placed = new THREE.Object3D()
    const moved = new THREE.Box3()
    const by = new THREE.Vector3()
    const linear = new THREE.Matrix3()
    this.members.forEach((it, i) => {
      if (it.restBox.isEmpty()) return
      const path = this.memberPaths[i]!
      const file = fileTransform(this.index.get(path)!.object)
      applyItemTransform(placed, file, coords)
      const parent = this.index.get(path)!.parent
      const box = it.restBox.clone().applyMatrix4(placed.matrixWorld)
      const at = toThreePos(file.position, coords)
      const list = samples[path]!
      if (parent === null) {
        for (const s of list) {
          const p = toThreePos(s, coords)
          all.union(moved.copy(box).translate(by.set(p[0] - at[0], p[1] - at[1], p[2] - at[2])))
        }
        return
      }
      // under a parent: its place as the scene is now (`setTime`)
      const pm = this.nodes.get(parent)!.matrixWorld
      box.applyMatrix4(pm)
      linear.setFromMatrix4(pm)
      for (const s of list) {
        const p = toThreePos(s, coords)
        all.union(moved.copy(box).translate(by.set(p[0] - at[0], p[1] - at[1], p[2] - at[2]).applyMatrix3(linear)))
      }
    })
    const f = framed(all)
    return { center: f.center, radius: f.radius }
  }

  lookChanges(): LookChangesV3 { return lookChangesV3(this.doc, this.index) }

  baseId(): string | null {
    const lookdev = globalVolume(this.index)?.object.components?.volume?.lookdev
    return lookdev === undefined ? null : sceneBaseId(this.file, lookdev)
  }

  get looksLoaded(): boolean {
    return this.ownLook ? this.bases.has(globalVolume(this.index)!.object.components!.volume!.lookdev!) : this.previewId != null && this.bases.has(null)
  }

  async loadLooks(preview: string | null, signal = this.deps.signal): Promise<void> {
    const shell = this.deps.shell
    if (!shell) return
    // read again from scratch: the looks drawn meanwhile keep the old bases till the new ones are all there
    const fresh = this.staleLooks
    this.staleLooks = false
    const into = fresh ? new Map<string | null, Resolved>() : this.bases
    try {
      for (const p of this.index.order) {
        const v = this.index.get(p)!.object.components?.volume
        if (v?.lookdev === undefined || into.has(v.lookdev)) continue
        into.set(v.lookdev, await resolveSceneBase(shell, this.file, { base: v.lookdev }, signal, this.tr, volumeLookdevField(p)))
      }
      if (fresh || preview !== this.previewId) {
        into.delete(null)
        if (preview !== null) into.set(null, await resolveLookdev(shell, preview, signal, this.tr))
      }
    } catch (e) {
      if (fresh) this.staleLooks = true
      throw e
    }
    this.bases = into
    this.previewId = preview
  }

  look(t: number | null, cameraPath: string | null): ComposedLook {
    let composed: MomentLookResult | undefined
    // the preset reads files as the base it was composed on does (the global one, a camera's own, or the preview look)
    const r = composedSceneLook(this.file, () => {
      let base: Resolved | undefined
      composed = composeMoment(this.doc, this.index, t, cameraPath, lookdev => {
        base = this.baseFor(lookdev)
        return { raw: base.raw, name: base.path ?? base.id }
      }, { scenePath: this.file, ...(t !== null ? { look: this.moment(t).look } : {}), bound: this.bound })
      return { raw: composed.raw, base: base! }
    }, this.tr)
    return { ...r, key: composed!.key, baseObject: composed!.volume.baseObject }
  }

  lookKey(t: number | null, cameraPath: string | null): string {
    return momentLookKey(this.doc, this.index, t, cameraPath, { ...(t !== null ? { look: this.moment(t).look } : {}), bound: this.bound })
  }

  /** The base read for a volume's `lookdev` as written (null: the preview look). */
  private baseFor(lookdev: string | null): Resolved {
    const b = this.bases.get(lookdev)
    if (!b) throw new Error(`${this.file}: the base of its look is not read (loadLooks)`)
    return b
  }

  forgetLooks(): void { this.staleLooks = true }

  baseLook(path: string | null): Record<string, unknown> | null {
    const own = path !== null ? this.index.get(path)?.object.components?.volume?.lookdev : undefined
    const global = globalVolume(this.index)?.object.components?.volume?.lookdev
    const key = own ?? global ?? null
    return (this.bases.get(key)?.raw as Record<string, unknown> | undefined) ?? null
  }

  lookLights(): Array<{ name: string; overridden: boolean }> {
    const g = globalVolume(this.index)
    const lookdev = g?.object.components?.volume?.lookdev
    const base = (lookdev !== undefined ? this.bases.get(lookdev) : this.bases.get(null))?.raw
    const objects = this.index.order.filter(p => this.index.get(p)!.object.components?.light)
    const names = new Set(objects.map(p => this.index.get(p)!.name))
    const out: Array<{ name: string; overridden: boolean }> = []
    for (const l of Array.isArray(base?.lights) ? base.lights as Array<{ id?: unknown }> : []) {
      if (typeof l.id === 'string') out.push({ name: l.id, overridden: names.has(l.id) })
    }
    for (const p of objects) {
      const name = this.index.get(p)!.name
      if (!out.some(x => x.name === name)) out.push({ name, overridden: true })
    }
    return out
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.loader.dispose()
  }
}

/** Where the scene opens: `defaults.time`, else 0. */
export function openingOf(rt: SceneRuntime): number { return openingTime(rt.doc) }

