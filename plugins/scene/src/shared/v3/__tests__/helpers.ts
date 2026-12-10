import { parseSceneV3 } from '../parse.js'
import type { SceneDocV3 } from '../types.js'

type Json = Record<string, any>

/** A reduced copy of a real version 2 scene: 3 ortho cameras with step position/target tracks, a walker with transform and action tracks, a lookdev base with a `set`, and 3 shots of which only 跟拍 has a `set`. */
export function shareLikeV2(): Json {
  return {
    bowerbird: 'scene',
    version: 2,
    name: '分享视频「码头一角」',
    coordinates: 'gltf',
    lookdev: { base: 'sample-hd2.lookdev.json', set: { 'resolution.height': 368 } },
    defaults: { camera: 'wide', time: 0, size: [1944, 1104] },
    items: [
      { name: 'shore', file: 'models/shore-hd2.glb', position: [0, 0, 0] },
      { name: 'dock', file: 'models/dock.glb', position: [-0.33, 0, 0.6], rotation: [0, -28.5, 0] },
      { name: 'boy', file: '../models/boy.glb', position: [-3.05, 0.046188, -3.44], rotation: [0, -54.3176, 0], scale: 0.9509 }
    ],
    cameras: {
      wide: { projection: 'ortho', position: [-2.75, 6, 7.4923], target: [-2.75, 0, -2.9], height: 3.68 },
      follow: { projection: 'ortho', position: [-2.25, 6.48487, 8.27213], target: [-2.25, 0.48487, -2.12018], height: 2.76 },
      dock: { projection: 'ortho', position: [0.1, 6, 10.2923], target: [0.1, 0, -0.1], height: 3.68 }
    },
    timeline: {
      duration: 18.53333,
      fps: 60,
      tracks: [
        { camera: 'wide', property: 'position', interp: 'step', keys: [{ t: 0, value: [-2.75, 6, 7.4923] }, { t: 0.008333, value: [-2.75, 6.00001, 7.49232] }] },
        { camera: 'wide', property: 'target', interp: 'step', keys: [{ t: 0, value: [-2.75, 0, -2.9] }, { t: 0.008333, value: [-2.75, 0.00001, -2.9] }] },
        { camera: 'follow', property: 'position', interp: 'step', keys: [{ t: 0, value: [-2.25, 6.48487, 8.27213] }, { t: 4.5, value: [-1.5, 6.48487, 8.27213] }] },
        { camera: 'follow', property: 'target', interp: 'step', keys: [{ t: 0, value: [-2.25, 0.48487, -2.12018] }, { t: 4.5, value: [-1.5, 0.48487, -2.12018] }] },
        { camera: 'dock', property: 'position', interp: 'step', keys: [{ t: 0, value: [0.1, 6, 10.2923] }] },
        { item: 'boy', property: 'position', interp: 'linear', keys: [{ t: 0, value: [-3.05, 0.046188, -3.44] }, { t: 10, value: [-1, 0.046188, -1.2] }] },
        { item: 'boy', property: 'rotation', keys: [{ t: 0, value: [0, -54.3176, 0] }, { t: 10, value: [0, -20, 0] }] },
        { item: 'boy', actions: [{ clip: 'walk', from: 0, to: 18.53333, loop: true, sample: 12 }] }
      ],
      shots: [
        { name: '全景', camera: 'wide', from: 0, to: 4.5 },
        { name: '跟拍', camera: 'follow', from: 4.5, to: 12, set: { 'resolution.height': 276 } },
        { name: '码头', camera: 'dock', from: 12, to: 18.53333 }
      ]
    }
  }
}

/** The version 3 sample from the design doc, as a plain object. */
export function sampleV3(): Json {
  return {
    bowerbird: 'scene',
    version: 3,
    coordinates: 'gltf',
    defaults: { camera: '镜头/wide', time: 0, size: [1944, 1104] },
    objects: [
      { name: '画面', components: { volume: { lookdev: 'sample-hd2.lookdev.json', set: { 'resolution.height': 368 } } },
        children: [{ name: 'sun', components: { light: { direction: [0.1, -1, 0] } } }] },
      { name: 'boy', position: [-3.05, 0.046, -3.44], rotation: [0, -54.32, 0], scale: 0.9509, components: { model: { file: '../models/boy.glb' }, animator: {} } },
      { name: '镜头', children: [
        { name: 'wide', position: [-2.75, 6, 7.49], components: { camera: { projection: 'ortho', height: 3.68, target: [-2.75, 0, -2.9] } } },
        { name: 'follow', position: [-2.25, 6.48, 8.27], components: {
          camera: { projection: 'ortho', height: 2.76, target: [-2.25, 0.48, -2.12] },
          volume: { set: { 'resolution.height': 276 } } } }
      ] }
    ],
    timeline: {
      duration: 18.5,
      fps: 60,
      tracks: [
        { object: 'boy', property: 'position', keys: [{ t: 0, value: [-3.05, 0.046, -3.44] }, { t: 10, value: [-1, 0.046, -1.2] }] },
        { object: 'boy', component: 'animator', clips: [{ clip: 'walk', from: 0, to: 18.5, sample: 12 }] },
        { object: '镜头/follow', component: 'camera', property: 'target', interp: 'step', keys: [{ t: 0, value: [-2.25, 0.48, -2.12] }] },
        { object: '画面/sun', component: 'light', property: 'direction', keys: [{ t: 0, value: [0.1, -1, 0] }, { t: 9, value: [0.5, -1, 0] }] }
      ],
      shots: [{ name: '跟拍', camera: '镜头/follow', from: 4.5, to: 12 }]
    }
  }
}

export function parseOk(json: unknown, opts?: Parameters<typeof parseSceneV3>[2]): { doc: SceneDocV3; notices: string[] } {
  return parseSceneV3(json, 'test.scene.json', opts)
}

/** The message of the error `fn` throws; fails the test when nothing is thrown. */
export function messageOf(fn: () => unknown): string {
  try { fn() } catch (e) { return (e as Error).message }
  throw new Error('expected an error, none was thrown')
}

export const clone = <T>(v: T): T => structuredClone(v)
