/**
 * Saving the view as a camera (closeout finding 5): the view is captured in scene space, the camera object's position
 * is written in its parent's space — so it is converted through the parent's transform at that moment (moved, turned,
 * scaled); `camera.target` is in scene coordinates and stays. A parent a track moves is refused: the view would fit
 * one moment only. The viewer writes `rt.inParent(rt.time, parent, captured.position)` (Viewer.tsx writeCamera).
 */
import { describe, expect, it } from 'vitest'
import { createSceneRuntime, type SceneRuntime } from '../runtime/index'
import { newCameraParent } from '../viewer/scene-view'
import { pointInParent, pointInScene } from '../../shared/v3/evaluate'
import { indexObjects } from '../../shared/v3/paths'
import { parseSceneV3 } from '../../shared/v3/parse'
import type { Vec3 } from '../../shared/v3/types'

type Json = Record<string, any>
const scene = (camPosition: Vec3 = [0, 1, 5]): Json => ({
  bowerbird: 'scene', version: 3, coordinates: 'gltf',
  objects: [
    { name: 'rig', position: [10, 0, 0], rotation: [0, 90, 0], scale: 2, children: [
      { name: 'cam', position: camPosition, components: { camera: { target: [0, 0, 0], fov: 40 } } }
    ] },
    { name: 'arm', children: [
      { name: 'inner', children: [{ name: 'follow', position: [0, 1, 3], components: { camera: { target: [0, 0, 0], fov: 30 } } }] }
    ] }
  ],
  timeline: { duration: 4, tracks: [{ object: 'arm', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 4, value: [4, 0, 0] }] }] }
})
const runtime = (json: Json): Promise<SceneRuntime> => createSceneRuntime({ json, file: 'stage/rig.scene.json' }, { shell: null })
const close = (a: Vec3, b: Vec3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6))

describe('a captured camera position in its parent\'s space', () => {
  it('under a moved, turned and scaled parent: written there, it is where the view was', async () => {
    const rt = await runtime(scene())
    const world: Vec3 = [3, 4, -2]
    const local = rt.inParent(0, 'rig', world)!
    // [3,4,-2] − [10,0,0] = [-7,4,-2]; turned back 90° about Y → [2,4,-7]; halved → [1,2,-3.5]
    close(local, [1, 2, -3.5])
    // the camera written with that position draws from `world`
    const again = await runtime(scene(local))
    close(again.cameraDef(0, 'rig/cam').position as Vec3, world)
  })

  it('at the top or under a parent that places nothing: as captured, no arithmetic', async () => {
    const rt = await runtime(scene())
    expect(rt.inParent(0, null, [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])
    const plain = await runtime({ bowerbird: 'scene', version: 3, objects: [{ name: '镜头', children: [{ name: 'a', position: [0, 1, 5], components: { camera: { target: [0, 0, 0] } } }] }] })
    expect(plain.inParent(0, '镜头', [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])
  })

  it('a parent (or an ancestor) a track moves: refused, naming it', async () => {
    const rt = await runtime(scene())
    expect(rt.inParent(2, 'arm/inner', [1, 1, 1])).toBeNull()
    expect(rt.movedBy('arm/inner')).toBe('arm')
    expect(rt.movedBy('rig')).toBeNull()
    expect(rt.movedBy(null)).toBeNull()
  })

  it('pointInParent undoes pointInScene for any parent transform', () => {
    const doc = parseSceneV3({
      bowerbird: 'scene', version: 3,
      objects: [{ name: 'a', position: [1, -2, 3], rotation: [30, -45, 60], scale: [2, 0.5, 3], children: [
        { name: 'b', position: [0, 4, 0], rotation: [10, 0, -20], scale: 1.5 }
      ] }]
    }, 'x.scene.json').doc
    const index = indexObjects(doc)
    const transforms = {
      a: { position: [1, -2, 3] as Vec3, rotation: [30, -45, 60] as Vec3, scale: [2, 0.5, 3] as Vec3, visible: true },
      'a/b': { position: [0, 4, 0] as Vec3, rotation: [10, 0, -20] as Vec3, scale: [1.5, 1.5, 1.5] as Vec3, visible: true }
    }
    const p: Vec3 = [0.7, -1.3, 2.2]
    close(pointInScene(index, transforms, new Set(), 'a/b', pointInParent(index, transforms, new Set(), 'a/b', p)), p)
  })
})

describe('where a new camera goes', () => {
  it('beside the cameras when they share a parent, else at the top', async () => {
    expect(newCameraParent(await runtime(scene()))).toBeNull()
    const one = await runtime({ bowerbird: 'scene', version: 3, objects: [{ name: '镜头', position: [0, 2, 0], children: [{ name: 'a', position: [0, 1, 5], components: { camera: { target: [0, 0, 0] } } }, { name: 'b', position: [5, 1, 0], components: { camera: { target: [0, 0, 0] } } }] }] })
    expect(newCameraParent(one)).toBe('镜头')
    close(one.inParent(0, '镜头', [1, 3, 1])!, [1, 1, 1])
  })
})
