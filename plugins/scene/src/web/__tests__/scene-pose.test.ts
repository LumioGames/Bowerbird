/**
 * A scene at one moment on three.js (ADR-113, scenes.md「时间轴」「动作轨道」「阴影」): which file every clip a scene
 * uses comes from (`clip` / `clipFile` / paired animation files), scene tags for the LookDev's shading rules,
 * `applySceneState` (transforms, visibility, a pose at one clip time, `inPlace`) as a pure function of the state, the
 * fixed shadow region, and version 1 scenes posed on the shared clock exactly as before. No WebGL is needed.
 */
import * as THREE from 'three'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
// @ts-expect-error — a plain JS generator shared with the browser tests
import { animationGlb, puppetGlb, REST_BOUNDS } from '../../../../../fixtures/scripts/lib/rig.mjs'
import { GltfBuilder } from '../../../../model/src/__tests__/builders'
import { applyItemTransform, findRootMotion, loadScene, SceneDocError, SceneMemberError, type LoadedScene } from '../three/scene-load'
import { createSceneRuntime } from '../runtime/index'
import { evaluateScene, itemPositionSamples } from '../../shared/scene/timeline'
import { applySceneState, computeShadowRegion } from '../three/scene-pose'
import { SceneStage } from '../three/stage'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import { loadModel } from '@bowerbird/three-kit/web/three/load'
import { matches } from '@bowerbird/three-kit/shared/lookdev/space'
import type { Coordinates, Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import type { ItemState, PoseState, SceneState } from '../../shared/scene/state'

/* ───────────── a library in memory ───────────── */

function dataUrl(bytes: Uint8Array | string): string {
  return 'data:application/octet-stream;base64,' + Buffer.from(bytes).toString('base64')
}
function source(main: Uint8Array | string): FileSource {
  const url = dataUrl(main)
  return {
    url, version: null,
    fetch: async () => (await fetch(url)).arrayBuffer(),
    slotUrl: () => null, fetchSlot: async () => null, bundleUrl: i => i
  }
}

/** Same workaround as load.test.ts: jsdom's AbortSignal is not Node's on newer Node versions. */
function requestTakesThisSignal(): boolean {
  try { new Request('data:,', { signal: new AbortController().signal }); return true } catch { return false }
}
beforeAll(() => {
  if (requestTakesThisSignal()) return
  const Native = globalThis.Request
  vi.stubGlobal('Request', class extends Native {
    constructor(input: RequestInfo | URL, init: RequestInit = {}) {
      const { signal: _dropped, ...rest } = init
      super(input, rest)
    }
  })
})
afterAll(() => { vi.unstubAllGlobals() })

interface LibFile { path: string; bytes: Uint8Array; format?: 'model' | 'animation'; tags?: string[]; /** The model this animation file is paired with (a `uses` relation, ADR-088). */ uses?: string }

let libraries = 0
/** Library paths whose bytes were asked for, in order (every library made by `library`). */
const reads: string[] = []
function library(files: LibFile[]): ShellApi {
  const id = (f: LibFile) => `a${files.indexOf(f)}`
  const byId = (i: string) => files[Number(i.slice(1))]!
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const folder = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const format = (f: LibFile) => f.format ?? 'model'
  const summary = (f: LibFile) => ({ id: id(f), name: name(f.path), path: f.path, format: format(f) })
  const rel = (from: LibFile, to: LibFile, target: LibFile) => ({
    type: 'uses', from: id(from), to: id(to), target: summary(target), targetName: name(target.path), targetInTrash: false, broken: false, stale: false
  })
  const detail = (f: LibFile): AssetDetail => ({
    id: id(f), name: name(f.path), path: f.path, format: format(f), tags: f.tags ?? [], fields: {}, flags: [],
    relations: {
      outgoing: files.filter(m => m.path === f.uses).map(m => rel(f, m, m)),
      incoming: files.filter(o => o.uses === f.path).map(o => rel(o, f, o))
    }
  }) as never
  return {
    library: { id: `scene-pose-${libraries++}` },
    api: {
      search: async (_lib: string, q: { filter: { folder: string } }) => ({ items: files.filter(f => folder(f.path) === q.filter.folder).map(summary) }),
      assets: { get: async (_lib: string, i: string) => detail(byId(i)) }
    },
    fileSource: (d: AssetDetail) => { reads.push(byId(d.id).path); return source(byId(d.id).bytes) }
  } as unknown as ShellApi
}

const PUPPET = new Uint8Array(puppetGlb() as Buffer) // clips lean, wave, walk_off
const anim = (clips: string[]) => new Uint8Array(animationGlb({ clips }) as Buffer)
const MODEL: LibFile = { path: 'models/puppet.glb', bytes: PUPPET, tags: ['hero'] }
const BOW: LibFile = { path: 'models/puppet@bow.glb', bytes: anim(['bow']), format: 'animation', uses: MODEL.path }
const MOVES: LibFile = { path: 'anims/puppet@moves.glb', bytes: anim(['jump', 'nod']), format: 'animation', uses: MODEL.path }
const JUMP: LibFile = { path: 'anims/puppet@jump.glb', bytes: anim(['jump']), format: 'animation', uses: MODEL.path }
const WALK: LibFile = { path: 'anims/puppet@walk.glb', bytes: anim(['walk_off']), format: 'animation', uses: MODEL.path }
const LOOSE: LibFile = { path: 'anims/loose@nod.glb', bytes: anim(['nod']), format: 'animation' }

const SCENE = { name: 'shot.scene.json', path: 'scenes/shot.scene.json', format: 'scene' }

async function open(doc: Record<string, unknown>, files: LibFile[] = [MODEL, BOW, MOVES]): Promise<LoadedScene> {
  return loadScene(SCENE, source(JSON.stringify(doc)), library(files))
}
async function refused(doc: Record<string, unknown>, files: LibFile[] = [MODEL, BOW, MOVES]): Promise<SceneMemberError> {
  const e = await open(doc, files).then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(SceneMemberError)
  return e as SceneMemberError
}

const member = (extra: Record<string, unknown> = {}) => ({ name: 'boy', file: '../models/puppet.glb', ...extra })
const v2 = (items: unknown[], actions?: unknown[], duration = 20) => ({
  bowerbird: 'scene', version: 2, items,
  ...(actions ? { timeline: { duration, tracks: [{ item: 'boy', actions }] } } : {})
})
const seg = (clip: string, from: number, to: number, extra: Record<string, unknown> = {}) => ({ clip, from, to, ...extra })

/* ───────────── state helpers ───────────── */

function itemState(loaded: LoadedScene, index: number, pose: PoseState | null, over: Partial<ItemState> = {}): ItemState {
  const it = loaded.doc.items[index]!
  return { index, position: it.position, rotation: it.rotation, scale: it.scale, visible: it.visible, pose, ...over }
}
function state(loaded: LoadedScene, poses: Array<PoseState | null>, over: Array<Partial<ItemState>> = []): SceneState {
  return { time: 0, items: poses.map((p, i) => itemState(loaded, i, p, over[i])), cameras: {}, camera: null, shot: null, set: {} }
}
const pose = (clip: string, time: number, extra: Partial<PoseState> = {}): PoseState => ({ clip, clipFile: null, time, loop: true, inPlace: false, ...extra })

/** Every bone's local matrix under a member, by name (the puppet's twelve joints have unique names). */
function locals(root: THREE.Object3D): Map<string, number[]> {
  const out = new Map<string, number[]>()
  root.traverse(o => { if (!(o as THREE.Bone).isBone) return; o.updateMatrix(); out.set(o.name, o.matrix.elements.slice()) })
  return out
}
function expectSamePose(a: Map<string, number[]>, b: Map<string, number[]>): void {
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort())
  expect(a.size).toBeGreaterThan(10)
  for (const [k, m] of a) {
    const n = b.get(k)!
    m.forEach((v, i) => expect(v, `${k}[${i}]`).toBeCloseTo(n[i]!, 6))
  }
}
const hips = (loaded: LoadedScene, i = 0) => loaded.items[i]!.wrapper.getObjectByName('hips')!

/* ───────────── loading ───────────── */

describe('loading the clips a scene uses', () => {
  it('collects every (member, clip, clipFile) and records which file each clip came from', async () => {
    const loaded = await open(v2(
      [member({ name: 'still', clip: 'wave' }), member()],
      [seg('walk_off', 0, 2), seg('bow', 2, 4), seg('nod', 4, 6, { clipFile: '../anims/puppet@moves.glb' }), seg('walk_off', 6, 8, { inPlace: true })]
    ))
    expect(loaded.clipSources).toEqual([
      { item: 0, clip: 'wave', file: 'models/puppet.glb', implicit: false },
      { item: 1, clip: 'walk_off', file: 'models/puppet.glb', implicit: false },
      { item: 1, clip: 'bow', file: 'models/puppet@bow.glb', implicit: true },
      { item: 1, clip: 'nod', file: 'anims/puppet@moves.glb', implicit: false }
    ])
    expect(loaded.items[0]!.clips.size).toBe(1)
    expect(loaded.items[1]!.clips.size).toBe(3)
    expect(loaded.hasAnimatedItems).toBe(true)
    loaded.model.dispose()
  })

  it('a clipFile not paired with the model is read too; one that is not in the library is refused', async () => {
    const ok = await open(v2([member()], [seg('nod', 0, 2, { clipFile: '/anims/loose@nod.glb' })]), [MODEL, LOOSE])
    expect(ok.clipSources).toEqual([{ item: 0, clip: 'nod', file: 'anims/loose@nod.glb', implicit: false }])
    const e = await refused(v2([member()], [seg('nod', 0, 2, { clipFile: '../anims/gone.glb' })]))
    expect(e.code).toBe('noClipFile')
    expect(e.member).toBe('boy')
    expect(e.detail).toContain('../anims/gone.glb')
    const also = await refused(v2([member({ clip: 'nod', clipFile: '../anims/gone.glb' })]))
    expect(also.code).toBe('noClipFile')
  })

  it('version 2: a clip in two paired files is ambiguous unless clipFile names one; the model\'s own clip wins over paired files', async () => {
    const e = await refused(v2([member()], [seg('jump', 0, 2)]), [MODEL, MOVES, JUMP])
    expect(e.code).toBe('ambiguousClip')
    expect(e.detail).toBe('jump: anims/puppet@jump.glb, anims/puppet@moves.glb')
    const v2clip = await refused(v2([member({ clip: 'jump' })]), [MODEL, MOVES, JUMP])
    expect(v2clip.code).toBe('ambiguousClip')
    const named = await open(v2([member()], [seg('jump', 0, 2, { clipFile: '../anims/puppet@jump.glb' })]), [MODEL, MOVES, JUMP])
    expect(named.clipSources).toEqual([{ item: 0, clip: 'jump', file: 'anims/puppet@jump.glb', implicit: false }])
    const own = await open(v2([member({ clip: 'walk_off' })]), [MODEL, WALK])
    expect(own.clipSources).toEqual([{ item: 0, clip: 'walk_off', file: 'models/puppet.glb', implicit: false }])
  })

  it('version 1 means what it always did: the model\'s own clip, else the first paired file that has it, silently', async () => {
    // a version 1 file cannot write clipFile, so it cannot be asked to choose
    reads.length = 0
    const loaded = await open({ bowerbird: 'scene', version: 1, items: [member({ clip: 'jump' })] }, [MODEL, MOVES, JUMP])
    expect(loaded.clipSources).toEqual([{ item: 0, clip: 'jump', file: 'anims/puppet@jump.glb', implicit: true }])
    // the search stops at the first match: the second paired file is never read
    expect(reads).toEqual(['models/puppet.glb', 'anims/puppet@jump.glb'])
    const stage = new SceneStage(loaded.model, analyze(loaded.model), loaded.items)
    stage.poseScene(0.5)
    expect(hips(loaded).position.y).toBeCloseTo(1.1, 4) // 0.5 + 0.6 · sin(π/2)
    stage.dispose()
    // the model's own clip still wins, and nothing paired is read for it
    reads.length = 0
    const own = await open({ bowerbird: 'scene', version: 1, items: [member({ clip: 'walk_off' })] }, [MODEL, WALK, JUMP])
    expect(own.clipSources).toEqual([{ item: 0, clip: 'walk_off', file: 'models/puppet.glb', implicit: false }])
    expect(reads).toEqual(['models/puppet.glb'])
  })

  it('a clip found nowhere is noClip, as before (also in a named clipFile)', async () => {
    expect((await refused(v2([member()], [seg('fly', 0, 2)]))).code).toBe('noClip')
    expect((await refused({ bowerbird: 'scene', version: 1, items: [member({ clip: 'fly' })] })).detail).toBe('fly')
    const inFile = await refused(v2([member()], [seg('fly', 0, 2, { clipFile: '../anims/puppet@moves.glb' })]))
    expect(inFile.code).toBe('noClip')
    expect(inFile.file).toBe('../anims/puppet@moves.glb')
  })

  it('inPlace needs one root-most bone with a position track', async () => {
    const none = await refused(v2([member()], [seg('wave', 0, 2, { inPlace: true })]))
    expect(none.code).toBe('noRootMotion')
    expect(none.detail).toContain('wave')
    // without inPlace the same clip is fine
    await open(v2([member()], [seg('wave', 0, 2)]))
    const twin: LibFile = { path: 'models/twin.glb', bytes: twinGlb() }
    const two = await refused(v2([member({ file: '../models/twin.glb' })], [seg('slide', 0, 1, { inPlace: true })]), [twin])
    expect(two.code).toBe('twoRoots')
    expect(two.detail).toContain('slide')
  })

  it('the root-most bone with a position track is the one taken, whatever deeper bones do', () => {
    const root = new THREE.Group()
    const hip = new THREE.Bone(); hip.name = 'hip'
    const spine = new THREE.Bone(); spine.name = 'spine'
    root.add(hip); hip.add(spine)
    const clip = new THREE.AnimationClip('c', 2, [
      new THREE.VectorKeyframeTrack('spine.position', [0, 2], [0, 0, 0, 5, 5, 5]),
      new THREE.VectorKeyframeTrack('hip.position', [0, 1, 2], [1, 0.5, 2, 9, 0.7, 9, 3, 0.4, -1])
    ])
    const rm = findRootMotion(clip, root)
    expect('problem' in rm).toBe(false)
    if ('problem' in rm) return
    expect(rm.node).toBe(hip)
    // end − start: only the first and last keys count; the height change (−0.1) is kept
    rm.drift.forEach((v, i) => expect(v, `drift[${i}]`).toBeCloseTo([2, 0, -3][i]!, 6))
    expect(findRootMotion(new THREE.AnimationClip('r', 1, [new THREE.QuaternionKeyframeTrack('hip.quaternion', [0], [0, 0, 0, 1])]), root)).toEqual({ problem: 'noRootMotion' })
  })

  it('the drift is measured level in the model and taken out in the bone\'s parent space: a turned, scaled parent (Tripo rigs)', () => {
    // Tripo: the hips move under a BoneRoot that is turned (and the armature may be scaled); a step forward in the
    // model is x, y and z in the hips' parent space, and only the model's level part is drift
    const root = new THREE.Group()
    const boneRoot = new THREE.Object3D(); boneRoot.name = 'BoneRoot'
    boneRoot.quaternion.set(-0.566, -0.228, -0.228, 0.759).normalize()
    boneRoot.scale.setScalar(0.01)
    const hip = new THREE.Bone(); hip.name = 'Hip'
    root.add(boneRoot); boneRoot.add(hip)
    root.updateMatrixWorld(true)
    const toLocal = (m: [number, number, number]) => boneRoot.worldToLocal(new THREE.Vector3(...m)).toArray()
    const clip = new THREE.AnimationClip('walk', 2, [
      new THREE.VectorKeyframeTrack('Hip.position', [0, 2], [...toLocal([0, 0.5, 0]), ...toLocal([0.7403, 0.52, 0.1])])
    ])
    const rm = findRootMotion(clip, root)
    if ('problem' in rm) throw new Error(rm.problem)
    expect(rm.node).toBe(hip)
    // in the model: the level step, without the rise
    const inModel = new THREE.Vector3(...rm.drift).applyMatrix3(new THREE.Matrix3().setFromMatrix4(boneRoot.matrixWorld))
    inModel.toArray().forEach((v, i) => expect(v, `model[${i}]`).toBeCloseTo([0.7403, 0, 0.1][i]!, 6))
  })
})

/** A model whose clip moves two sibling nodes: neither is closer to the root than the other. */
function twinGlb(): Uint8Array {
  const b = new GltfBuilder()
  const a = b.node({ name: 'a', mesh: b.box(0.2, 0.2, 0.2) }, false)
  const c = b.node({ name: 'b', mesh: b.box(0.2, 0.2, 0.2), translation: [1, 0, 0] }, false)
  b.node({ name: 'rig', children: [a, c] })
  const input = b.accessor(new Float32Array([0, 1]), 'SCALAR', { minmax: true })
  const outA = b.accessor(new Float32Array([0, 0, 0, 1, 0, 0]), 'VEC3')
  const outB = b.accessor(new Float32Array([1, 0, 0, 2, 0, 0]), 'VEC3')
  b.json.animations = [{
    name: 'slide',
    samplers: [{ input, output: outA }, { input, output: outB }],
    channels: [{ sampler: 0, target: { node: a, path: 'translation' } }, { sampler: 1, target: { node: c, path: 'translation' } }]
  }]
  return b.glb()
}

/** A Tripo-like rig: the hips move under a turned BoneRoot; the walk steps 0.7403 forward (x) and 0.1 aside in the model. */
function tripoGlb(): Uint8Array {
  const b = new GltfBuilder()
  const q = new THREE.Quaternion(-0.566, -0.228, -0.228, 0.759).normalize()
  const parent = new THREE.Object3D(); parent.quaternion.copy(q); parent.updateMatrixWorld(true)
  const local = (m: [number, number, number]) => parent.worldToLocal(new THREE.Vector3(...m)).toArray()
  const hip = b.node({ name: 'Hip', mesh: b.box(0.2, 0.2, 0.2), translation: local([0, 0.5, 0]) }, false)
  b.node({ name: 'BoneRoot', rotation: q.toArray(), children: [hip] })
  const input = b.accessor(new Float32Array([0, 1, 2]), 'SCALAR', { minmax: true })
  const output = b.accessor(new Float32Array([...local([0, 0.5, 0]), ...local([0.37015, 0.52, 0.05]), ...local([0.7403, 0.5, 0.1])]), 'VEC3')
  b.json.animations = [{ name: 'walk', samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: hip, path: 'translation' } }] }]
  return b.glb()
}
const TRIPO: LibFile = { path: 'models/tripo.glb', bytes: tripoGlb() }

/* ───────────── tags ───────────── */

describe('scene tags', () => {
  it('the member\'s scene tags join its library tags for the shading rules', async () => {
    const loaded = await open(v2([member({ tags: ['角色', 'HERO'] }), member({ name: 'plain' })]))
    const stage = new SceneStage(loaded.model, analyze(loaded.model), loaded.items)
    const meshOf = (i: number) => {
      const found: THREE.Mesh[] = []
      loaded.items[i]!.wrapper.traverse(o => { if ((o as THREE.Mesh).isMesh) found.push(o as THREE.Mesh) })
      return found[0]!
    }
    const tagged = stage.assetOf(meshOf(0))!
    expect(tagged.tags).toEqual(['hero', '角色'])
    // the target the LookDev runtime builds for a mesh (lookdev/runtime.ts)
    const target = (a: { name: string; path: string; tags: readonly string[] }) => ({ file: a.name, path: a.path, tags: a.tags, material: 'M_puppet' })
    expect(matches({ tag: '角色' }, target(tagged))).toBe(true)
    expect(matches({ tag: '角色' }, target(stage.assetOf(meshOf(1))!))).toBe(false)
    expect(stage.assetOf(meshOf(1))!.tags).toEqual(['hero'])
    stage.dispose()
  })
})

/* ───────────── applySceneState ───────────── */

describe('applySceneState', () => {
  const ACTIONS = [seg('walk_off', 0, 2), seg('wave', 2, 4), seg('lean', 4, 6)]
  const doc = v2([member(), member({ name: 'other', position: [1, 0, 0] })], ACTIONS)

  it('sets position, rotation, scale and visibility in the scene\'s coordinates', async () => {
    const loaded = await open({ ...v2([member(), member({ name: 'other' })]), coordinates: 'blender' })
    const t = { position: [1, 2, 3] as Vec3, rotation: [10, 20, 90] as Vec3, scale: [1, 2, 3] as Vec3 }
    applySceneState(loaded, state(loaded, [null, null], [{ ...t, visible: false }]), 'blender')
    const want = new THREE.Object3D()
    applyItemTransform(want, t, 'blender')
    const w = loaded.items[0]!.wrapper
    expect(w.position.toArray()).toEqual(want.position.toArray())
    expect(w.quaternion.angleTo(want.quaternion)).toBeLessThan(1e-9)
    expect(w.scale.toArray()).toEqual(want.scale.toArray())
    expect(w.visible).toBe(false)
    expect(loaded.items[1]!.wrapper.visible).toBe(true)
    applySceneState(loaded, state(loaded, [null, null]), 'blender')
    expect(w.visible).toBe(true)
    expect(w.position.toArray().map(v => v + 0)).toEqual([0, 0, 0]) // Blender's −y gives −0
  })

  it('a pose is one clip time: looping wraps it, otherwise it stops at the ends', async () => {
    const loaded = await open(doc)
    const at = (p: PoseState) => { applySceneState(loaded, state(loaded, [p, null]), 'gltf'); return hips(loaded).position.x }
    expect(at(pose('walk_off', 0.5))).toBeCloseTo(0.4, 5)
    expect(at(pose('walk_off', 2.25))).toBeCloseTo(0.2, 5)
    expect(at(pose('walk_off', -0.25))).toBeCloseTo(0.6, 5)
    expect(at(pose('walk_off', 3, { loop: false }))).toBeCloseTo(0.8, 5)
    expect(at(pose('walk_off', -1, { loop: false }))).toBeCloseTo(0, 5)
    expect(at(pose('walk_off', 1, { loop: false }))).toBeCloseTo(0.8, 5)
  })

  it('pose null is the rest pose', async () => {
    const loaded = await open(doc)
    const rest = locals(loaded.items[0]!.wrapper)
    applySceneState(loaded, state(loaded, [pose('lean', 0.3), null]), 'gltf')
    expect(hips(loaded).position.x).toBeCloseTo(0.4, 5)
    applySceneState(loaded, state(loaded, [null, null]), 'gltf')
    expectSamePose(locals(loaded.items[0]!.wrapper), rest)
    // the rest pose is the file's own node transforms
    const plain = await loadModel(source(PUPPET), 'puppet.glb')
    expectSamePose(locals(loaded.items[0]!.wrapper), locals(plain.root))
  })

  it('is stateless: the same state gives the same pose whatever was applied before', async () => {
    const stateAt = (loaded: LoadedScene, t: number) => {
      // what the evaluator gives for `doc` (offset 0, speed 1, loop)
      const s = ACTIONS.find(a => a.from <= t && t < a.to)
      return state(loaded, [s ? pose(s.clip, t - s.from) : null, null])
    }
    const a = await open(doc)
    const b = await open(doc)
    applySceneState(a, stateAt(a, 5), 'gltf')
    applySceneState(a, stateAt(a, 1), 'gltf')
    applySceneState(b, stateAt(b, 1), 'gltf')
    expectSamePose(locals(a.items[0]!.wrapper), locals(b.items[0]!.wrapper))
    const once = locals(b.items[0]!.wrapper)
    applySceneState(b, stateAt(b, 1), 'gltf')
    expectSamePose(locals(b.items[0]!.wrapper), once)
    // across every clip and back
    for (const t of [3.5, 0.2, 7, 4.4, 1]) applySceneState(a, stateAt(a, t), 'gltf')
    expectSamePose(locals(a.items[0]!.wrapper), once)
  })

  it('inPlace: walk_off keeps the hips over its first position, the height as in the clip', async () => {
    const loaded = await open(v2([member()], [seg('walk_off', 0, 2, { inPlace: true })]))
    const start = hips(loaded).position.clone() // rest = the clip's first frame here: [0, 0.5, 0]
    for (const t of [0, 0.5, 1]) {
      applySceneState(loaded, state(loaded, [pose('walk_off', t, { loop: false, inPlace: true })]), 'gltf')
      expect(hips(loaded).position.x, `t=${t}`).toBeCloseTo(start.x, 5)
      expect(hips(loaded).position.z, `t=${t}`).toBeCloseTo(start.z, 5)
      expect(hips(loaded).position.y, `t=${t}`).toBeCloseTo(0.5, 5)
    }
    // the drift is taken out once, not again for the same state; and it comes back without inPlace
    applySceneState(loaded, state(loaded, [pose('walk_off', 0.5, { inPlace: true })]), 'gltf')
    applySceneState(loaded, state(loaded, [pose('walk_off', 0.5, { inPlace: true })]), 'gltf')
    expect(hips(loaded).position.x).toBeCloseTo(0, 5)
    applySceneState(loaded, state(loaded, [pose('walk_off', 0.5)]), 'gltf')
    expect(hips(loaded).position.x).toBeCloseTo(0.4, 5)
    applySceneState(loaded, state(loaded, [pose('walk_off', 0.5, { inPlace: true })]), 'gltf')
    expect(hips(loaded).position.x).toBeCloseTo(0, 5)
    applySceneState(loaded, state(loaded, [null]), 'gltf')
    expect(hips(loaded).position.toArray().map(v => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 0.5, 0])
  })

  it('inPlace under a turned parent: the hips stay over their start in the model, the rise as in the clip', async () => {
    const loaded = await open(v2([member({ file: '../models/tripo.glb' })], [seg('walk', 0, 2, { inPlace: true })]), [TRIPO])
    const hip = loaded.items[0]!.wrapper.getObjectByName('Hip')!
    const root = loaded.items[0]!.model.root
    const inModel = () => { root.updateMatrixWorld(true); return root.worldToLocal(hip.getWorldPosition(new THREE.Vector3())) }
    for (const [t, y] of [[0, 0.5], [0.5, 0.51], [1, 0.52], [1.5, 0.51], [2, 0.5]] as const) {
      applySceneState(loaded, state(loaded, [pose('walk', t, { loop: false, inPlace: true })]), 'gltf')
      const p = inModel()
      expect(p.x, `x t=${t}`).toBeCloseTo(0, 5)
      expect(p.z, `z t=${t}`).toBeCloseTo(0, 5)
      expect(p.y, `y t=${t}`).toBeCloseTo(y, 5)
    }
    // without inPlace the clip walks forward in the model, x and z
    applySceneState(loaded, state(loaded, [pose('walk', 2, { loop: false })]), 'gltf')
    expect(inModel().x).toBeCloseTo(0.7403, 5)
    expect(inModel().z).toBeCloseTo(0.1, 5)
  })

  it('a clip named with its clipFile is the one posed', async () => {
    const loaded = await open(v2([member()], [seg('jump', 0, 2, { clipFile: '../anims/puppet@moves.glb' })]), [MODEL, MOVES, JUMP])
    applySceneState(loaded, state(loaded, [pose('jump', 0.5, { clipFile: '../anims/puppet@moves.glb' })]), 'gltf')
    expect(hips(loaded).position.y).toBeCloseTo(1.1, 4) // 0.5 + 0.6 · sin(π/2)
  })
})

/* ───────────── shadow region ───────────── */

describe('computeShadowRegion', () => {
  const rest = new THREE.Box3(new THREE.Vector3(...(REST_BOUNDS.min as Vec3)), new THREE.Vector3(...(REST_BOUNDS.max as Vec3)))
  const sphere = (b: THREE.Box3) => ({ center: b.getCenter(new THREE.Vector3()), radius: b.getSize(new THREE.Vector3()).length() / 2 })
  const close = (got: { center: THREE.Vector3; radius: number }, want: { center: THREE.Vector3; radius: number }) => {
    got.center.toArray().forEach((v, i) => expect(v).toBeCloseTo(want.center.getComponent(i), 4))
    expect(got.radius).toBeCloseTo(want.radius, 4)
  }

  it('every member\'s rest box, moved to each sampled position, at its static rotation: one sphere around all', async () => {
    const loaded = await open(v2([member(), member({ name: 'b', position: [-2, 0, 0], rotation: [0, 90, 0] })]))
    const samples: Vec3[][] = [[[0, 0, 0], [4, 0, 0]], [[-2, 0, 0]]]
    const a1 = rest.clone(), a2 = rest.clone().translate(new THREE.Vector3(4, 0, 0))
    // turned 90° about +Y: x' = z, z' = −x
    const b = new THREE.Box3(
      new THREE.Vector3(-2 + rest.min.z, rest.min.y, -rest.max.x),
      new THREE.Vector3(-2 + rest.max.z, rest.max.y, -rest.min.x)
    )
    const want = sphere(a1.union(a2).union(b))
    close(computeShadowRegion(loaded, samples, 'gltf'), want)
    // what is posed at the moment does not matter
    applySceneState(loaded, state(loaded, [null, null], [{ position: [30, 0, 0] }, { position: [0, 9, 0] }]), 'gltf')
    close(computeShadowRegion(loaded, samples, 'gltf'), want)
  })

  it('samples are in the scene\'s coordinates', async () => {
    const coordinates: Coordinates = 'blender'
    const loaded = await open({ ...v2([member()]), coordinates })
    // Blender +Y is three.js −Z
    const want = sphere(rest.clone().union(rest.clone().translate(new THREE.Vector3(0, 0, -3))))
    close(computeShadowRegion(loaded, [[[0, 0, 0], [0, 3, 0]]], coordinates), want)
  })
})

/* ───────────── version 1 on the shared clock ───────────── */

describe('stage.poseScene (version 1 scenes)', () => {
  it('poses every member\'s clip at the shared clock, looping, exactly as before', async () => {
    const loaded = await open({ bowerbird: 'scene', version: 1, items: [member({ clip: 'wave' }), member({ name: 'still', position: [1, 0, 0] })] })
    const stage = new SceneStage(loaded.model, analyze(loaded.model), loaded.items)
    expect(stage.hasSceneClips).toBe(true)
    const still = locals(loaded.items[1]!.wrapper)
    // the old poseScene, on a puppet of its own
    const ref = await loadModel(source(PUPPET), 'puppet.glb')
    const mixer = new THREE.AnimationMixer(ref.root)
    const clip = ref.animations.find(c => c.name === 'wave')!
    const action = mixer.clipAction(clip)
    action.reset(); action.play(); action.paused = true; action.setEffectiveWeight(1); action.time = 0; mixer.update(0)
    for (const t of [0.3, 2.7, -0.4, 5, 0]) {
      stage.poseScene(t)
      const d = clip.duration
      action.time = ((t % d) + d) % d
      mixer.update(0)
      expectSamePose(locals(loaded.items[0]!.wrapper), locals(ref.root))
      expectSamePose(locals(loaded.items[1]!.wrapper), still)
    }
    stage.dispose()
  })

  it('a scene without clips has none to play', async () => {
    const loaded = await open({ bowerbird: 'scene', version: 1, items: [member()] })
    const stage = new SceneStage(loaded.model, analyze(loaded.model), loaded.items)
    expect(stage.hasSceneClips).toBe(false)
    expect(loaded.clipSources).toEqual([])
    stage.dispose()
  })
})

/* ───────────── the version 3 runtime ───────────── */

describe('createSceneRuntime (any version on three.js, as version 3)', () => {
  const lib = (files: LibFile[] = [MODEL, BOW, MOVES, WALK]) => library(files)
  const runtime = (doc: Record<string, unknown>, files?: LibFile[]) =>
    createSceneRuntime({ json: structuredClone(doc), file: SCENE.path }, { shell: lib(files) })
  const v3 = (objects: unknown[], timeline?: unknown, extra: Record<string, unknown> = {}) =>
    ({ bowerbird: 'scene', version: 3, coordinates: 'gltf', objects, ...(timeline ? { timeline } : {}), ...extra })
  const world = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); return o.getWorldPosition(new THREE.Vector3()).toArray().map(v => Math.round(v * 1e6) / 1e6 + 0) }

  /** A version 2 scene with everything that moves a member: transform keys, visibility, clips with sample, speed and inPlace. */
  const moving = {
    bowerbird: 'scene', version: 2, coordinates: 'gltf',
    items: [
      { name: 'boy', file: '../models/puppet.glb', position: [0, 0, 0], tags: ['lead'] },
      { name: 'other', file: '../models/puppet.glb', position: [-2, 0, 1], rotation: [0, 45, 0], scale: [1, 1.5, 1] },
      { name: 'waver', file: '../models/puppet.glb', clip: 'wave', position: [2, 0, 0] }
    ],
    cameras: { wide: { position: [0, 2, 8], target: [0, 1, 0] } },
    timeline: {
      duration: 8, fps: 24,
      tracks: [
        { item: 'boy', property: 'position', interp: 'smooth', keys: [{ t: 0, value: [0, 0, 0] }, { t: 3, value: [2, 0, 1] }, { t: 8, value: [4, 0, 4] }] },
        { item: 'boy', property: 'rotation', keys: [{ t: 0, value: [0, 0, 0] }, { t: 8, value: [0, 120, 0] }] },
        { item: 'other', property: 'visible', keys: [{ t: 0, value: true }, { t: 5, value: false }] },
        { item: 'boy', actions: [seg('walk_off', 0, 3, { inPlace: true, sample: 12 }), seg('bow', 3, 5, { speed: 0.5, offset: 0.2 }), seg('nod', 5, 8, { clipFile: '../anims/puppet@moves.glb', loop: false })] },
        { item: 'other', actions: [seg('jump', 1, 6, { clipFile: '../anims/puppet@moves.glb' })] }
      ],
      shots: [{ name: 'all', camera: 'wide', from: 0, to: 8 }]
    }
  }

  it('places and poses every member of a version 2 scene as loadScene and applySceneState do, at 10 moments', async () => {
    const old = await open(moving, [MODEL, BOW, MOVES])
    const rt = await runtime(moving, [MODEL, BOW, MOVES])
    expect(rt.sourceVersion).toBe(2)
    expect(rt.members.map(m => m.item.name)).toEqual(['boy', 'other', 'waver'])
    expect(rt.members[0]!.item.tags).toEqual(['lead'])
    expect(rt.clipSources).toEqual(old.clipSources)
    for (const t of [0, 0.04, 0.5, 1.3, 2.999, 3, 4.2, 5, 6.5, 8]) {
      applySceneState(old, evaluateScene(old.doc, t), 'gltf')
      rt.setTime(t)
      old.model.root.updateMatrixWorld(true)
      rt.root.updateMatrixWorld(true)
      old.items.forEach((it, i) => {
        const mine = rt.members[i]!
        expect(mine.wrapper.visible, `${it.item.name} visible at ${t}`).toBe(it.wrapper.visible)
        expect(mine.wrapper.matrixWorld.elements, `${it.item.name} at ${t}`).toEqual(it.wrapper.matrixWorld.elements)
        expectSamePose(locals(mine.wrapper), locals(it.wrapper))
      })
    }
    // the fixed shadow region is the one computeShadowRegion gives
    const want = computeShadowRegion(old, itemPositionSamples(old.doc), 'gltf')
    const got = rt.shadowRegion()
    expect(got.center.toArray()).toEqual(want.center.toArray())
    expect(got.radius).toBe(want.radius)
    rt.dispose()
    old.model.dispose()
  })

  it('builds one node per object, parent and child as in the file; a child follows its parent', async () => {
    const rt = await runtime(v3([
      { name: 'cart', position: [1, 0, 0], children: [
        { name: 'boy', position: [0, 0, 2], components: { model: { file: '../models/puppet.glb' } } },
        { name: 'lamp', position: [0, 3, 0], components: { light: { type: 'point', power: 50 } } }
      ] },
      { name: 'cam', position: [0, 2, 10], components: { camera: { target: [0, 1, 0] } } }
    ], { duration: 4, tracks: [{ object: 'cart', property: 'position', keys: [{ t: 0, value: [1, 0, 0] }, { t: 4, value: [9, 0, 0] }] }] }))
    expect(rt.root.children.map(c => c.name)).toEqual(['cart', 'cam'])
    expect(rt.objectOf('cart/boy')!.userData.scenePath).toBe('cart/boy')
    expect(rt.objectOf('boy')).toBe(rt.objectOf('cart/boy'))
    expect(rt.objectOf('cart/boy')).toBe(rt.members[0]!.wrapper)
    rt.setTime(0)
    expect(world(rt.objectOf('cart/boy')!)).toEqual([1, 0, 2])
    rt.setTime(2)
    expect(world(rt.objectOf('cart/boy')!)).toEqual([5, 0, 2])
    expect(rt.time).toBe(2)
    // the light moves with the cart in the look too
    expect(rt.moment(2).set).toEqual({ 'lights.lamp.position': [5, 3, 0] })
    expect(rt.valuesAt(2, 'cart').transform!.position).toEqual([5, 0, 0])
    expect(rt.driven('cart', 'transform', 'position')).toBe(true)
    expect(rt.driven('cart/boy', 'transform', 'position')).toBe(false)
    expect(rt.keyAt(4, 'cart', 'transform', 'position')).toBe(true)
    expect(rt.cameraAt(1)).toBeNull()
    rt.dispose()
  })

  it('a camera without target looks along its -Z, turned as the object is; with one, at it', async () => {
    const rt = await runtime(v3([
      { name: 'turned', position: [0, 1, 0], rotation: [0, 90, 0], components: { camera: { fov: 50 } } },
      { name: 'aimed', position: [0, 1, 5], components: { camera: { projection: 'ortho', height: 4, target: [0, 1, 0] } } }
    ], undefined, { defaults: { camera: 'turned' } }))
    rt.setTime(0)
    expect(rt.cameraAt(0)).toBe('turned')
    const def = rt.cameraDef(0, 'turned')
    expect(def.projection).toBe('persp')
    expect(def.target.map(v => Math.round(v * 1e6) / 1e6 + 0)).toEqual([-1, 1, 0])
    const cam = rt.threeCamera(0, 'turned', 1, 1)
    expect(cam.getWorldDirection(new THREE.Vector3()).toArray().map(v => Math.round(v * 1e6) / 1e6 + 0)).toEqual([-1, 0, 0])
    const ortho = rt.threeCamera(0, 'aimed', 2, 1)
    expect(ortho).toBeInstanceOf(THREE.OrthographicCamera)
    expect(ortho.getWorldDirection(new THREE.Vector3()).toArray().map(v => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 0, -1])
    expect(rt.cameras()).toEqual({ turned: 'turned', aimed: 'aimed' })
    rt.dispose()
  })

  it('names converted objects as their version 2 file does', async () => {
    const rt = await runtime(moving, [MODEL, BOW, MOVES])
    expect(rt.cameraNamed('wide')).toBe('镜头/wide')
    expect(rt.nameOf('镜头/wide')).toBe('wide')
    expect(rt.cameras()).toEqual({ wide: '镜头/wide' })
    expect(rt.cameraNamed('nope')).toBeNull()
    rt.dispose()
  })

  it('composes the look of a moment on the bases it reads: light objects, the camera\'s volume, keys', async () => {
    const rt = await runtime(v3([
      { name: '画面', components: { volume: { lookdev: 'builtin:studio', set: { 'background.color': '#101010' } } } },
      { name: 'lamp', position: [0, 2, 0], components: { light: { type: 'point', power: 40, color: '#ffffff' } } },
      { name: 'near', position: [0, 1, 4], components: { camera: { target: [0, 1, 0] }, volume: { set: { 'background.color': '#202020' } } } },
      { name: 'far', position: [0, 1, 9], components: { camera: { target: [0, 1, 0] } } }
    ], { duration: 2, tracks: [{ object: 'lamp', component: 'light', property: 'power', keys: [{ t: 0, value: 40 }, { t: 2, value: 80 }] }] }))
    expect(rt.ownLook).toBe(true)
    expect(rt.looksLoaded).toBe(false)
    await rt.loadLooks(null)
    expect(rt.looksLoaded).toBe(true)
    const bg = (l: { raw: Record<string, unknown> }) => (l.raw.background as { color: string }).color
    const lamp = (l: { raw: Record<string, unknown> }) => (l.raw.lights as Array<Record<string, unknown>>).find(x => x.id === 'lamp')
    expect(bg(rt.look(null, null))).toBe('#101010')
    expect(bg(rt.look(1, 'near'))).toBe('#202020')
    expect(bg(rt.look(1, 'far'))).toBe('#101010')
    expect(lamp(rt.look(1, 'far'))).toMatchObject({ type: 'point', power: 60, position: [0, 2, 0] })
    expect(rt.look(1, 'near').id).toBe(`scene:${SCENE.path}`)
    expect(rt.look(1, 'near').key).toBe(rt.lookKey(1, 'near'))
    expect(rt.look(1, 'near').key).not.toBe(rt.lookKey(1, 'far'))
    expect(rt.lookLights().at(-1)).toEqual({ name: 'lamp', overridden: true })
    expect(rt.baseId()).toBe('builtin:studio')
    rt.dispose()
  })

  it('draws a scene without a look of its own on the preview look, with its changes', async () => {
    const rt = await runtime(v3([
      { name: 'lamp', position: [0, 2, 0], components: { light: { type: 'point', power: 40, color: '#ffffff' } } }
    ]))
    expect(rt.ownLook).toBe(false)
    expect(rt.changesLook).toBe(true)
    expect(() => rt.look(0, null)).toThrow(/loadLooks/)
    await rt.loadLooks('builtin:studio')
    const look = rt.look(0, null)
    expect(look.baseObject).toBeNull()
    expect((look.raw.lights as Array<{ id: string }>).at(-1)!.id).toBe('lamp')
    rt.dispose()
  })

  it('a version 1 or 2 file that does not check says the file and the field as before', async () => {
    const e = await runtime({ bowerbird: 'scene', version: 2, items: [{ name: 'boy' }] }).then(() => null, (x: unknown) => x)
    expect(e).toBeInstanceOf(SceneDocError)
    expect((e as SceneDocError).source).toBe(SCENE.path)
  })
})
