/**
 * Poses and what is framed (ADR-085) — the regression for「一打开画面里主要是帽顶，框罩不住模型」: a skinned model
 * whose clips do not start in the rest pose and leave the rest box. The bounding box measured at load is the rest
 * pose's; once a clip is applied the box has to be measured again, and the camera has to look at the clip's volume.
 * Also: files without a mesh are shown as bones (ADR-087), animations on their model's mesh (ADR-088), transitions
 * as a pure function of time (ADR-089). No WebGL is needed for any of it.
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetDetail, RelationView } from '@bowerbird/schema'
import type { FileSource, ShellApi } from '@bowerbird/plugin-sdk/web'
// @ts-expect-error — a plain JS generator shared with the browser tests
import { animationFbx, animationGlb, puppetGlb, CLIPS, REST_BOUNDS, OTHER_JOINTS } from '../../../../../fixtures/scripts/lib/rig.mjs'
import { loadModel } from '@bowerbird/three-kit/web/three/load'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import { ModelStage } from '@bowerbird/three-kit/web/three/stage'
import { posedBounds } from '@bowerbird/three-kit/web/three/bounds'
import { isArmature } from '@bowerbird/three-kit/web/three/armature'
import { Orbit } from '@bowerbird/three-kit/web/three/orbit'
import { initialState, ViewerEngine } from '@bowerbird/three-kit/web/viewer/engine'
import type { RenderHub } from '@bowerbird/three-kit/web/three/hub'
import { GltfBuilder } from '../../__tests__/builders'
import { frame } from '@bowerbird/three-kit/web/thumbnail'
import { spinCamera } from '@bowerbird/three-kit/web/GridCell'
import { animationsOf, loadShown, pairedModel } from '@bowerbird/three-kit/web/anim/partners'
import {
  clipFps, clipLoops, clipNotes, FIELDS_NS, frameAt, rulerSteps, stepFrames, transitionAt, transitionPlan, unboundTracks, withClipNote
} from '@bowerbird/three-kit/web/anim/clips'

function dataUrl(bytes: Uint8Array | string): string {
  return 'data:application/octet-stream;base64,' + Buffer.from(bytes).toString('base64')
}
function source(main: Uint8Array | string, slots: Record<string, Uint8Array> = {}): FileSource {
  const url = dataUrl(main)
  return {
    url, version: null,
    fetch: async () => (await fetch(url)).arrayBuffer(),
    slotUrl: s => (slots[s] ? dataUrl(slots[s]!) : null),
    fetchSlot: async s => (slots[s] ? slots[s]!.buffer as ArrayBuffer : null),
    bundleUrl: i => i
  }
}
const PUPPET = new Uint8Array(puppetGlb() as Buffer)
const arr = (v: THREE.Vector3) => v.toArray().map(x => Math.round(x * 1000) / 1000)

async function puppet() {
  const model = await loadModel(source(PUPPET), 'puppet.glb')
  const info = analyze(model)
  return { model, info, stage: new ModelStage(model, info) }
}

/** Every corner of `inner` lies inside `outer` (with a millimetre of slack). */
function contains(outer: THREE.Box3, inner: THREE.Box3): boolean {
  return outer.clone().expandByScalar(1e-3).containsBox(inner)
}

afterEach(() => { vi.unstubAllGlobals() })

describe('the box follows the pose (the framing bug)', () => {
  it('at load the box is the rest pose, to the millimetre', async () => {
    const { info } = await puppet()
    expect(arr(info.bounds.min)).toEqual(REST_BOUNDS.min.map((v: number) => Math.round(v * 1000) / 1000))
    expect(arr(info.bounds.max)).toEqual(REST_BOUNDS.max.map((v: number) => Math.round(v * 1000) / 1000))
  })

  it('the first clip\'s first frame is not the rest pose: the model leaves the box measured at load', async () => {
    const { model, info, stage } = await puppet()
    expect(stage.entries[0]!.name).toBe('lean')
    stage.pose(0, 0)
    const posed = stage.bounds()
    // 0.4 m to the side, 0.15 m up, bent forward: the old box neither holds the model nor is centred on it
    expect(contains(info.bounds, posed)).toBe(false)
    expect(posed.max.x - info.bounds.max.x).toBeGreaterThan(0.35)
    expect(posed.min.y).toBeCloseTo(0.15, 2)
    expect(posed.getCenter(new THREE.Vector3()).distanceTo(info.center)).toBeGreaterThan(0.3)
    // why it went wrong: three measures a skinned mesh once and keeps the answer
    const stale = new THREE.Box3().setFromObject(model.root)
    stage.pose(0, 1)
    expect(arr(new THREE.Box3().setFromObject(model.root).max)).toEqual(arr(stale.max))
    // what the viewer draws now: `shown`, measured for the pose on screen
    expect(arr(stage.shown.max)).toEqual(arr(info.bounds.max))
    stage.refreshBounds()
    expect(contains(stage.shown, stage.bounds())).toBe(true)
    expect(contains(info.bounds, stage.shown)).toBe(false)
  })

  it('the rest pose comes back when no clip is posed, exactly', async () => {
    const { info, stage } = await puppet()
    stage.pose(2, 0.7)
    expect(arr(stage.bounds().max)).not.toEqual(arr(info.bounds.max))
    stage.pose(-1, 0)
    expect(arr(stage.bounds().min)).toEqual(arr(info.bounds.min))
    expect(arr(stage.bounds().max)).toEqual(arr(info.bounds.max))
  })

  it('a model opens in the rest pose; an animation on its first clip', () => {
    expect(initialState(false).clip).toBe(-1)
    expect(initialState(true).clip).toBe(-1)
    expect(initialState(false, 'builtin:studio', 0).clip).toBe(0)
    expect(initialState(false).blend).toBeNull()
  })

  it('what is framed for a clip is everything it sweeps: every frame of it lies inside', async () => {
    const { info, stage } = await puppet()
    for (const [i, e] of stage.entries.entries()) {
      const sweep = stage.clipBounds(i, () => stage.pose(-1, 0))
      for (let k = 0; k <= 20; k++) {
        stage.pose(i, (k / 20) * e.duration)
        expect(contains(sweep.bounds.clone().expandByScalar(0.02), stage.bounds())).toBe(true)
      }
    }
    // walk_off ends 0.8 m from where it starts: its volume is that much wider than the model
    const walk = stage.clipBounds(2, () => stage.pose(-1, 0))
    expect(walk.size.x - info.size.x).toBeGreaterThan(0.7)
    expect(walk.center.x).toBeGreaterThan(0.3)
    // measuring a clip leaves the pose as the caller says
    stage.pose(-1, 0)
    expect(arr(stage.bounds().max)).toEqual(arr(info.bounds.max))
  })

  it('the estimate used while playing stays within a few centimetres of the exact box', async () => {
    const { model, stage } = await puppet()
    stage.pose(1, 0.4)
    const exact = posedBounds(model.root), rough = posedBounds(model.root, 40)
    expect(contains(exact, rough)).toBe(true)
    expect(exact.getSize(new THREE.Vector3()).distanceTo(rough.getSize(new THREE.Vector3()))).toBeLessThan(0.25)
  })

  it('the camera goes where the clip is: retarget keeps the direction and the zoom ratio, and frames the new centre', () => {
    const o = new Orbit(4, new THREE.Vector3(0, 0.5, 0))
    o.zoom(-400) // zoomed in
    for (let i = 0; i < 200; i++) o.step(1 / 60, false)
    const th = o.th, ph = o.ph, ratio = o.r / 4
    o.retarget(6, new THREE.Vector3(0.4, 0.5, 0))
    for (let i = 0; i < 400; i++) o.step(1 / 60, false)
    expect(o.th).toBe(th); expect(o.ph).toBe(ph)
    expect(o.r / 6).toBeCloseTo(ratio, 3)
    expect(arr(o.target)).toEqual([0.4, 0.5, 0])
    // 「复位视图」 returns to the clip's home, not to the rest pose's
    o.zoom(900); o.frameAll()
    for (let i = 0; i < 400; i++) o.step(1 / 60, false)
    expect(o.r).toBeCloseTo(6, 3)
    expect(arr(o.target)).toEqual([0.4, 0.5, 0])
  })

  it('stills frame the box they are given: a posed frame fills the thumbnail like the rest pose does', async () => {
    const { info, stage } = await puppet()
    stage.pose(0, 1)
    const posed = stage.bounds()
    const shot = { bounds: posed, center: posed.getCenter(new THREE.Vector3()), radius: posed.getSize(new THREE.Vector3()).length() / 2 }
    for (const [f, b] of [[frame(info), info.bounds], [frame(shot), posed]] as const) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (let k = 0; k < 8; k++) {
        const q = new THREE.Vector3(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).project(f.camera)
        x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y)
      }
      // inside the picture, centred, and touching 88 % of one side
      expect(Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1))).toBeLessThanOrEqual(0.881)
      expect(Math.max(x1 - x0, y1 - y0)).toBeGreaterThan(1.7)
      expect(Math.abs(x0 + x1)).toBeLessThan(0.02); expect(Math.abs(y0 + y1)).toBeLessThan(0.02)
    }
    expect(spinCamera(shot).zoom).toBeGreaterThan(0)
  })

  it('the fast path for skinned meshes gives the box three computes vertex by vertex', async () => {
    const { model, stage } = await puppet()
    for (const [clip, t] of [[0, 0.3], [1, 1.1], [2, 0.9]] as const) {
      stage.pose(clip, t)
      const slow = new THREE.Box3(), v = new THREE.Vector3()
      model.root.updateMatrixWorld(true)
      model.root.traverse(o => {
        const m = o as THREE.SkinnedMesh
        if (!m.isSkinnedMesh) return
        for (let i = 0; i < m.geometry.getAttribute('position').count; i++) slow.expandByPoint(m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld))
      })
      const fast = posedBounds(model.root)
      expect(fast.min.distanceTo(slow.min)).toBeLessThan(1e-5)
      expect(fast.max.distanceTo(slow.max)).toBeLessThan(1e-5)
    }
  })

  it('the fast path with blended weights, a scaled and turned mesh, and bones moved after binding', () => {
    // four bones in a chain, every vertex weighted to all four; the mesh itself sits scaled and rotated in the scene
    const bones = Array.from({ length: 4 }, (_, i) => { const b = new THREE.Bone(); b.name = `b${i}`; b.position.set(i ? 0.2 : 0, i ? 0.5 : 0, 0); return b })
    bones.forEach((b, i) => { if (i) bones[i - 1]!.add(b) })
    const g = new THREE.BoxGeometry(0.4, 2, 0.4, 2, 8, 2)
    const count = g.getAttribute('position').count
    const idx: number[] = [], wts: number[] = []
    for (let i = 0; i < count; i++) { idx.push(0, 1, 2, 3); const k = (i % 7) / 6; wts.push(0.4 - 0.2 * k, 0.3, 0.2, 0.1 + 0.2 * k) }
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4))
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wts, 4))
    const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial())
    const root = new THREE.Group()
    mesh.scale.set(1.5, 0.75, 2); mesh.rotation.set(0.3, -0.6, 0.2); mesh.position.set(1, 2, 3)
    root.add(mesh); mesh.add(bones[0]!)
    root.updateMatrixWorld(true)
    mesh.bind(new THREE.Skeleton(bones))
    bones[1]!.rotation.z = 0.9; bones[2]!.position.x += 0.4; bones[3]!.rotation.x = -1.1; bones[3]!.scale.setScalar(1.3)
    root.position.set(-2, 0.5, 0); root.rotation.y = 0.7
    root.updateMatrixWorld(true)
    const slow = new THREE.Box3(), v = new THREE.Vector3()
    for (let i = 0; i < count; i++) slow.expandByPoint(mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld))
    const fast = posedBounds(root)
    expect(fast.min.distanceTo(slow.min)).toBeLessThan(1e-5)
    expect(fast.max.distanceTo(slow.max)).toBeLessThan(1e-5)
    // a joint index the skeleton does not have (a broken file) leaves a finite box
    g.getAttribute('skinIndex').setX(0, 99)
    const broken = posedBounds(root)
    expect([...broken.min.toArray(), ...broken.max.toArray()].every(Number.isFinite)).toBe(true)
  })

  it('instanced meshes are measured with all their instances, lines and points count as drawn', () => {
    // what `Box3.setFromObject` gave before: the object's own box, which holds every instance
    const root = new THREE.Group()
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 3)
    inst.setMatrixAt(0, new THREE.Matrix4())
    inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(10, 0, 0))
    inst.setMatrixAt(2, new THREE.Matrix4().makeTranslation(0, 0, -7))
    root.add(inst)
    const b = posedBounds(root)
    expect(arr(b.min)).toEqual([-0.5, -0.5, -7.5]); expect(arr(b.max)).toEqual([10.5, 0.5, 0.5])
    expect(arr(b.max)).toEqual(arr(new THREE.Box3().setFromObject(root).max))
    const lines = new THREE.Group()
    lines.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 3, 0)])))
    expect(arr(posedBounds(lines).max)).toEqual([2, 3, 0])
  })

  it('the viewer engine frames the clip on its timeline and measures the box for the frame on screen', async () => {
    const { info, stage } = await puppet()
    const queue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push(cb); return queue.length })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    let now = performance.now()
    const pump = (n: number) => { for (let i = 0; i < n; i++) { now += 16; queue.shift()?.(now) } }
    const hub = { draw: () => {} } as unknown as RenderHub // no WebGL: what is drawn is not looked at here
    const st = { ...initialState(false), dims: true }
    const engine = new ViewerEngine(hub, {} as HTMLCanvasElement, st, { compact: false, pixelRatio: () => 1 })
    engine.resize(800, 600)
    engine.attach(stage)
    pump(2)
    // a model opens in its rest pose: the camera looks at the model's own box, the size box is that box
    expect(engine.span()).toBe(0)
    expect(arr(engine.orbit!.center)).toEqual(arr(info.center))
    expect(arr(stage.shown.max)).toEqual(arr(info.bounds.max))
    // `lean` is chosen: the camera's home is the clip's volume, the size box is the frame on screen
    engine.setState({ ...st, clip: 0 })
    pump(2)
    const sweep = stage.clipBounds(0, () => {})
    expect(arr(engine.orbit!.center)).toEqual(arr(sweep.center))
    expect(sweep.center.distanceTo(info.center)).toBeGreaterThan(0.3)
    expect(stage.focus).toBe(sweep) // the shadow follows too
    expect(contains(stage.shown, stage.bounds())).toBe(true)
    expect(contains(info.bounds, stage.shown)).toBe(false)
    pump(240) // the look-at point glides over
    expect(engine.orbit!.target.distanceTo(sweep.center)).toBeLessThan(1e-3)
    // the timeline: frames, clamped to the clip
    expect(engine.span()).toBe(2); expect(engine.fps()).toBe(30)
    engine.stepFrame(1); expect(engine.time).toBeCloseTo(1 / 30)
    engine.stepFrame(10); expect(engine.time).toBeCloseTo(11 / 30)
    engine.setTime(99); expect(engine.time).toBe(2)
    engine.stepFrame(1); expect(engine.time).toBe(2)
    // a transition has its own length; leaving it for the rest pose brings the model's box and home back
    engine.setState({ ...st, clip: 0, blend: { to: 1, fade: 0.3 } })
    expect(engine.span()).toBeCloseTo(2.3); expect(engine.time).toBe(0)
    engine.setState({ ...st, clip: -1 })
    pump(2)
    expect(arr(engine.orbit!.center)).toEqual(arr(info.center))
    expect(arr(stage.shown.max)).toEqual(arr(info.bounds.max))
    // nothing is measured again for a change that poses nothing (the field of view, a channel…)
    const measure = vi.spyOn(stage, 'refreshBounds')
    engine.setState({ ...st, clip: -1, fov: 50, grid: true })
    pump(3)
    expect(measure).not.toHaveBeenCalled()
    // a clip that arrives after the state already names it (an animation asset still loading) is posed and framed then
    engine.setState({ ...st, clip: 3 })
    pump(2)
    expect(engine.span()).toBe(0)
    const late = await loadModel(source(new Uint8Array(animationGlb({ clips: ['jump'] }) as Buffer)), 'puppet@jump.glb', { armature: false })
    stage.addClips(late.animations, { id: 'J', name: 'puppet@jump.glb' })
    engine.clipsChanged([3])
    pump(2)
    expect(engine.span()).toBe(1)
    expect(engine.orbit!.center.y).toBeGreaterThan(info.center.y + 0.2)
    engine.dispose()
  })

  it('skinned meshes are never frustum-culled (their culling sphere is the load pose\'s)', async () => {
    const { model } = await puppet()
    let skinned = 0
    model.root.traverse(o => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) { skinned++; expect(m.frustumCulled).toBe(false) } })
    expect(skinned).toBe(1)
  })
})

describe('files without a mesh are shown as bones (ADR-087)', () => {
  it('animation-only GLB: a bone mesh in the scene, in the bounds, in none of the counts', async () => {
    const model = await loadModel(source(new Uint8Array(animationGlb({ clips: ['jump', 'nod'] }) as Buffer)), 'puppet@moves.glb')
    expect(model.skeletonOnly).toBe(true)
    const bones: THREE.Object3D[] = []
    model.root.traverse(o => { if (isArmature(o)) bones.push(o) })
    expect(bones).toHaveLength(1)
    const info = analyze(model)
    expect(info.tech).toMatchObject({ triangles: 0, vertices: 0, meshes: 0, materials: 0, animations: 2 })
    expect(info.meshes).toEqual([]); expect(info.materials).toEqual([])
    // the skeleton's own extent (feet at 0.04, head at 0.93, hands ±0.48), not the one-metre fallback cube
    expect(info.size.x).toBeGreaterThan(0.9); expect(info.size.x).toBeLessThan(1.1)
    expect(info.bounds.max.y).toBeGreaterThan(0.9); expect(info.bounds.max.y).toBeLessThan(1)
    // and it moves with the clip: `jump` lifts everything above the root 0.6 m at its middle (the root's own joint stays)
    const stage = new ModelStage(model, info)
    stage.pose(0, 0.5)
    expect(stage.bounds().max.y - info.bounds.max.y).toBeGreaterThan(0.55)
    expect(stage.bounds().min.y).toBeCloseTo(info.bounds.min.y, 5)
    model.dispose()
  })

  it('animation-only FBX: bones from the limb nodes, clips with the file\'s frame rate', async () => {
    const model = await loadModel(source(animationFbx({ clips: ['nod', 'bow'] }) as Buffer), 'crane@turn.fbx')
    expect(model.skeletonOnly).toBe(true)
    expect(model.frameRate).toBe(30)
    const info = analyze(model)
    const stage = new ModelStage(model, info)
    expect(stage.entries.map(e => [e.name, e.fps, e.last])).toEqual([['nod', 30, 30], ['bow', 30, 45]])
    // centimetres became metres: about a metre wide, not a hundred
    expect(info.size.x).toBeGreaterThan(0.9); expect(info.size.x).toBeLessThan(1.1)
    stage.pose(1, 0.75)
    expect(stage.bounds().max.z).toBeGreaterThan(info.bounds.max.z + 0.2) // bowing forward
  })

  it('a scene of lines only is drawn as it is: no bones are added to it', async () => {
    const b = new GltfBuilder()
    const pos = b.accessor(new Float32Array([0, 0, 0, 1, 2, 0]), 'VEC3', { minmax: true })
    b.json.meshes.push({ primitives: [{ attributes: { POSITION: pos }, mode: 1 }] })
    b.node({ name: 'guide', mesh: 0, children: [b.node({ name: 'tip', translation: [0, 1, 0] }, false)] })
    const model = await loadModel(source(b.glb()), 'guide.glb')
    expect(model.skeletonOnly).toBe(false)
    model.root.traverse(o => expect(isArmature(o)).toBe(false))
    expect(arr(analyze(model).bounds.max)).toEqual([1, 2, 0])
  })

  it('a clip the file does not name has no name here either (it is「动画 n」, and cannot be given a display name)', async () => {
    const bytes = animationGlb({ clips: ['bow', 'nod'] }) as Buffer
    const jl = bytes.readUInt32LE(12)
    const json = JSON.parse(bytes.subarray(20, 20 + jl).toString('utf8'))
    delete json.animations[1].name
    const text = Buffer.from(JSON.stringify(json).padEnd(jl, ' '))
    expect(text.length).toBe(jl)
    const model = await loadModel(source(new Uint8Array(Buffer.concat([bytes.subarray(0, 20), text, bytes.subarray(20 + jl)]))), 'two.glb')
    const stage = new ModelStage(model, analyze(model))
    expect(stage.entries.map(e => e.name)).toEqual(['bow', null])
  })

  it('a model keeps no bone mesh, and one can be left out when only the clips are wanted', async () => {
    const { model } = await puppet()
    expect(model.skeletonOnly).toBe(false)
    model.root.traverse(o => expect(isArmature(o)).toBe(false))
    const clips = await loadModel(source(new Uint8Array(animationGlb({ clips: ['bow'] }) as Buffer)), 'a.glb', { armature: false })
    expect(clips.skeletonOnly).toBe(true)
    clips.root.traverse(o => expect(isArmature(o)).toBe(false))
    expect(clips.animations).toHaveLength(1)
  })
})

describe('a model and its animations (ADR-088)', () => {
  const summary = (id: string, name: string, format: string) => ({ id, name, format } as RelationView['target'])
  const rel = (p: Partial<RelationView>): RelationView => ({ type: 'uses', from: 'A', to: 'M', target: summary('M', 'puppet.glb', 'model'), targetName: 'puppet.glb', targetInTrash: false, broken: false, stale: false, ...p })
  const BOW = new Uint8Array(animationGlb({ clips: ['bow'] }) as Buffer)
  const anim = (outgoing: RelationView[]): AssetDetail => ({ id: 'A', name: 'puppet@bow.glb', format: 'animation', fields: {}, relations: { outgoing, incoming: [] } } as never)

  it('reads both directions from the relations', () => {
    expect(pairedModel(anim([rel({})]))?.to).toBe('M')
    expect(pairedModel(anim([rel({ broken: true })]))).toBeNull()
    expect(pairedModel(anim([rel({ target: summary('T', 'skin.png', 'image') })]))).toBeNull()
    expect(pairedModel(anim([rel({ type: 'source' })]))).toBeNull()
    // the slotted relation is the one the probe keeps: it wins over a loose one
    expect(pairedModel(anim([rel({ to: 'X', target: summary('X', 'x.glb', 'model') }), rel({ slot: 'puppet.glb' })]))?.to).toBe('M')
    const model = { relations: { outgoing: [], incoming: [
      rel({ from: 'B', to: 'M', target: summary('B', 'puppet@moves.glb', 'animation') }),
      rel({ from: 'A', to: 'M', target: summary('A', 'puppet@bow.glb', 'animation') }),
      rel({ from: 'I', to: 'M', target: summary('I', 'icon.png', 'image') }),
      rel({ from: 'A', to: 'M', target: summary('A', 'puppet@bow.glb', 'animation'), slot: 'puppet.glb' })
    ] } } as never
    expect(animationsOf(model)).toEqual([{ id: 'A', name: 'puppet@bow.glb' }, { id: 'B', name: 'puppet@moves.glb' }])
  })

  it('an animation is shown on its model\'s mesh, with its own clips, read through the shell', async () => {
    const asked: string[] = []
    const shell = {
      library: { id: 'L' },
      api: { assets: { get: async (_lib: string, id: string) => { asked.push(id); return { id, name: 'puppet.glb', format: 'model', relations: { outgoing: [], incoming: [] } } } } },
      fileSource: () => source(PUPPET)
    } as unknown as ShellApi
    const shown = await loadShown(anim([rel({ slot: 'puppet.glb' })]), source(BOW), shell)
    expect(asked).toEqual(['M'])
    expect(shown.borrowed).toEqual({ id: 'M', name: 'puppet.glb' })
    expect(shown.model.skeletonOnly).toBe(false)
    expect(shown.model.animations.map(c => c.name)).toEqual(['bow']) // the animation's clips, not the model's three
    const info = analyze(shown.model)
    expect(info.tech.triangles).toBe(132)
    const stage = new ModelStage(shown.model, info)
    expect(stage.entries[0]).toMatchObject({ name: 'bow', unbound: 0, source: null })
    // the model's mesh bows: its head comes forward and down
    stage.pose(0, 0.75)
    expect(stage.bounds().max.z).toBeGreaterThan(info.bounds.max.z + 0.2)
    expect(stage.bounds().max.y).toBeLessThan(info.bounds.max.y - 0.1)
  })

  it('without a shell the model is reached through the animation\'s slot; without either it is bones', async () => {
    const viaSlot = await loadShown(anim([rel({ slot: 'puppet.glb' })]), source(BOW, { 'puppet.glb': PUPPET }), null)
    expect(viaSlot.borrowed?.name).toBe('puppet.glb')
    expect(viaSlot.model.skeletonOnly).toBe(false)
    const none = await loadShown(anim([]), source(BOW), null)
    expect(none.borrowed).toBeNull(); expect(none.failed).toBeNull()
    expect(none.model.skeletonOnly).toBe(true)
    const noSlot = await loadShown(anim([rel({})]), source(BOW), null)
    expect(noSlot.borrowed).toBeNull()
    // a model that cannot be read does not take the animation down with it
    const broken = await loadShown(anim([rel({ slot: 'puppet.glb' })]), source(BOW, { 'puppet.glb': new Uint8Array([1, 2, 3]) }), null)
    expect(broken.borrowed).toBeNull()
    expect(broken.model.skeletonOnly).toBe(true)
    expect(broken.failed).toEqual({ id: 'M', name: 'puppet.glb' }) // …and the viewer says which model it could not show
  })

  it('a model takes clips from animation assets: bound by node name, with their source; another skeleton\'s do nothing', async () => {
    const { info, stage } = await puppet()
    const moves = await loadModel(source(new Uint8Array(animationGlb({ clips: ['jump', 'nod'] }) as Buffer)), 'puppet@moves.glb', { armature: false })
    stage.addClips(moves.animations, { id: 'B', name: 'puppet@moves.glb' }, moves.frameRate)
    expect(stage.entries.map(e => [e.name, e.source?.name ?? null, e.unbound])).toEqual([
      ['lean', null, 0], ['wave', null, 0], ['walk_off', null, 0], ['jump', 'puppet@moves.glb', 0], ['nod', 'puppet@moves.glb', 0]
    ])
    stage.pose(3, 0.5)
    expect(stage.bounds().min.y).toBeCloseTo(0.6, 1)
    const crane = await loadModel(source(new Uint8Array(animationGlb({ clips: ['wave'], joints: OTHER_JOINTS }) as Buffer)), 'crane@swing.glb', { armature: false })
    stage.addClips(crane.animations, { id: 'C', name: 'crane@swing.glb' })
    const e = stage.entries[5]!
    expect(e.unbound).toBe(e.clip.tracks.length)
    stage.pose(5, 0.5)
    expect(arr(stage.bounds().max)).toEqual(arr(info.bounds.max))
  })
})

describe('frames, loops and transitions (ADR-089)', () => {
  it('frame rate from the keys, frames from 0, loops when the last key meets the first', async () => {
    const { model, stage } = await puppet()
    expect(stage.entries.map(e => [e.name, e.fps, e.last, e.loops])).toEqual([['lean', 30, 60, true], ['wave', 30, 60, true], ['walk_off', 30, 30, false]])
    const clip = model.animations[0]!
    expect(clipFps(clip)).toBe(30)
    expect(clipFps(clip, 24)).toBe(24) // what the file states wins
    expect(clipFps(new THREE.AnimationClip('empty', 1, []))).toBe(30)
    expect(clipLoops(model.animations[2]!)).toBe(false)
    expect(unboundTracks(clip, model.root)).toBe(0)
    expect(unboundTracks(clip, new THREE.Group())).toBe(clip.tracks.length)
    // a rotation that ends on −q is the same pose
    const q = new THREE.QuaternionKeyframeTrack('n.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, -1])
    expect(clipLoops(new THREE.AnimationClip('q', 1, [q]))).toBe(true)
    // a loop exported without its first frame repeated at the end: the seam is one ordinary frame, it loops
    const n = 60
    const times = Array.from({ length: n }, (_, i) => i / 30)
    const swing = times.map((_, i) => Math.sin((i / n) * Math.PI * 2))
    expect(Math.abs(swing[n - 1]! - swing[0]!)).toBeGreaterThan(0.05) // the last key is not the first
    expect(clipLoops(new THREE.AnimationClip('cycle', n / 30, [new THREE.NumberKeyframeTrack('n.position[x]', times, swing)]))).toBe(true)
    // a walk that drifts away takes sixty frames to get there: the seam is far more than a frame
    const drift = times.map((_, i) => i * 0.02)
    expect(clipLoops(new THREE.AnimationClip('walk', n / 30, [new THREE.NumberKeyframeTrack('n.position[x]', times, drift)]))).toBe(false)
    // one frame that jumps does not make a jump at the seam ordinary: a switch from 0 to 1 that then holds does not loop
    const sw = times.map((_, i) => (i < 20 ? 0 : 1))
    expect(clipLoops(new THREE.AnimationClip('switch', n / 30, [new THREE.NumberKeyframeTrack('n.position[x]', times, sw)]))).toBe(false)
    // …and a short burst that comes back to where it started does
    const blink = times.map((_, i) => (i >= 20 && i < 26 ? Math.sin(((i - 20) / 6) * Math.PI) : 0))
    expect(clipLoops(new THREE.AnimationClip('blink', n / 30, [new THREE.NumberKeyframeTrack('n.position[x]', times, blink)]))).toBe(true)
    // two keys say nothing about a frame's step: they must meet exactly
    expect(clipLoops(new THREE.AnimationClip('ab', 1, [new THREE.NumberKeyframeTrack('n.position[x]', [0, 1], [0, 1])]))).toBe(false)
  })

  it('frame steps land on the grid and stop at the ends', () => {
    expect(frameAt(1.234, 30)).toBe(37)
    expect(stepFrames(1, 1, 30, 2)).toBeCloseTo(31 / 30)
    expect(stepFrames(1, -1, 30, 2)).toBeCloseTo(29 / 30)
    expect(stepFrames(1.01, 1, 30, 2)).toBeCloseTo(31 / 30) // between 30 and 31: forward goes to 31
    expect(stepFrames(1.01, -1, 30, 2)).toBeCloseTo(30 / 30) // …back goes to 30
    expect(stepFrames(1, 10, 30, 2)).toBeCloseTo(40 / 30)
    expect(stepFrames(0, -1, 30, 2)).toBe(0)
    expect(stepFrames(1.99, 1, 30, 2)).toBe(2)
  })

  it('the ruler: ticks at least 4 px apart, numbers at least 44 px apart', () => {
    expect(rulerSteps(60, 480)).toEqual({ minor: 1, major: 10 })   // 8 px a frame
    expect(rulerSteps(119, 480)).toEqual({ minor: 1, major: 20 })  // 4.03 px a frame
    expect(rulerSteps(600, 480)).toEqual({ minor: 5, major: 100 })
    expect(rulerSteps(10, 480)).toEqual({ minor: 1, major: 1 })
    expect(rulerSteps(0, 480).minor).toBe(1)
  })

  it('a transition is lead + fade + tail, and a pure function of its time', () => {
    const p = transitionPlan(2, 1.5, 0.3)
    expect(p).toEqual({ lead: 1, fade: 0.3, tail: 1, length: 2.3 })
    expect(transitionAt(p, 2, 0)).toEqual({ timeA: 0.7, timeB: 0, weightB: 0 })
    expect(transitionAt(p, 2, 1)).toMatchObject({ timeA: 1.7, timeB: 0, weightB: 0 })
    const mid = transitionAt(p, 2, 1.15)
    expect(mid.weightB).toBeCloseTo(0.5); expect(mid.timeA).toBeCloseTo(1.85); expect(mid.timeB).toBeCloseTo(0.15)
    const end = transitionAt(p, 2, 2.3)
    expect(end.weightB).toBe(1); expect(end.timeA).toBe(2); expect(end.timeB).toBeCloseTo(1.3)
    // short clips: the fade is cut to the shorter one, the shoulders to what is left
    expect(transitionPlan(0.2, 5, 0.5)).toMatchObject({ lead: 0, fade: 0.2, tail: 1 })
    expect(transitionPlan(1, 1, 0)).toMatchObject({ lead: 1, fade: 0, tail: 1 })
    expect(transitionAt(transitionPlan(1, 1, 0), 1, 1).weightB).toBe(1)
  })

  it('mixing two clips: all of the first at 0, all of the second at 1, in between in between; then back to one', async () => {
    const { info, stage } = await puppet()
    const tip = () => stage.bounds().max.clone()
    stage.pose(0, 0); const a = tip()
    stage.pose(2, 1); const b = tip()
    stage.poseBlend(0, 0, 2, 1, 0); expect(arr(tip())).toEqual(arr(a))
    stage.poseBlend(0, 0, 2, 1, 1); expect(arr(tip())).toEqual(arr(b))
    stage.poseBlend(0, 0, 2, 1, 0.5)
    const m = tip()
    expect(m.x).toBeGreaterThan(Math.min(a.x, b.x) - 1e-6); expect(m.x).toBeLessThan(Math.max(a.x, b.x) + 1e-6)
    expect(arr(m)).not.toEqual(arr(a)); expect(arr(m)).not.toEqual(arr(b))
    // the same time gives the same pose, whatever was shown before (seeking back and forth)
    stage.poseTransition(0, 2, transitionPlan(2, 1, 0.3), 1.15); const once = tip()
    stage.pose(1, 0.3)
    stage.poseTransition(0, 2, transitionPlan(2, 1, 0.3), 1.15)
    expect(arr(tip())).toEqual(arr(once))
    stage.pose(-1, 0)
    expect(arr(tip())).toEqual(arr(info.bounds.max))
    // what the camera frames for a transition holds both ends
    const sweep = stage.transitionBounds(0, 2, 0.3, () => stage.pose(-1, 0))
    stage.pose(2, 1)
    expect(contains(sweep.bounds.clone().expandByScalar(0.02), stage.bounds())).toBe(true)
    expect(Object.keys(CLIPS)).toContain('walk_off')
  })

  it('display names live in the .bmeta fields of the file the clip is in, under the plugin\'s namespace', () => {
    const fields = { [FIELDS_NS]: { clips: { row: { title: '划船', loop: true }, bad: 3, empty: { title: '  ' } }, other: 1 }, 'someone.else': { a: 1 } }
    expect(clipNotes(fields)).toEqual({ row: { title: '划船', loop: true } })
    expect(clipNotes(undefined)).toEqual({})
    expect(withClipNote(fields, 'cast', { title: ' 抛竿 ' })).toEqual({ clips: { row: { title: '划船', loop: true }, cast: { title: '抛竿' } }, other: 1 })
    expect(withClipNote(fields, 'row', { title: null })).toEqual({ clips: { row: { loop: true } }, other: 1 })
    expect(withClipNote(fields, 'row', { title: '', loop: null })).toEqual({ other: 1 })
    // nothing left in the namespace: null drops it
    expect(withClipNote({ [FIELDS_NS]: { clips: { row: { title: '划船' } } } }, 'row', { title: '' })).toBeNull()
    expect(withClipNote(undefined, 'row', { loop: false })).toEqual({ clips: { row: { loop: false } } })
  })
})
