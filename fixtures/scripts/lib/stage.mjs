// The stage sample: the rig puppet plus a `stage/` folder of scenes built from it — a version 2 route (a walker, a
// following camera, three shots), a version 1 still, two twin scenes sharing one base LookDev, the LookDev and a prop.
// Everything is generated from the repo's own builders; nothing is copied from elsewhere.
import { rigFiles } from './rig.mjs'
import { buildChest, writeGlb } from './models.mjs'

const json = x => new TextEncoder().encode(JSON.stringify(x, null, 2) + '\n')

const BASE = 'looks/dusk.lookdev.json'

const dusk = {
  bowerbird: 'lookdev',
  version: 1,
  name: 'Dusk',
  space: 'linear',
  coordinates: 'gltf',
  resolution: { height: 240, filter: 'nearest' },
  lights: [
    { id: 'sun', type: 'sun', color: '#FFD9A8', strength: 2.2, direction: [0.5, -1, -0.3], shadow: { size: 4096 } },
    { id: 'sky', type: 'hemisphere', sky: '#8FA6D6', ground: '#4A4338', strength: 0.7 }
  ],
  shading: { default: { shader: 'pbr', params: {} }, rules: [] },
  post: { steps: [{ id: 'grade', type: 'color', enabled: true, contrast: 1, saturation: 1 }] },
  background: { type: 'color', color: '#B7C4E0' }
}

const WALKER = '/rig/puppet.glb'
const CRATE = '/stage/props/crate.glb'

const route = {
  bowerbird: 'scene',
  version: 2,
  name: 'Route',
  coordinates: 'gltf',
  lookdev: {
    base: BASE,
    lights: [{ id: 'sun', direction: [-0.4, -1, 0.3] }],
    set: { 'post.steps.grade.saturation': 1.1 }
  },
  defaults: { camera: 'wide', time: 0, range: [0, 6], size: [640, 360] },
  items: [
    { name: 'walker', file: WALKER, tags: ['角色'] },
    { name: 'crate-a', file: CRATE, position: [2, 0, -1.2], scale: 0.6 },
    { name: 'crate-b', file: CRATE, position: [4.5, 0, 1], scale: 0.6 }
  ],
  cameras: {
    wide: { projection: 'persp', position: [3, 2.2, 7], target: [3, 0.8, 0], fov: 40 },
    follow: { projection: 'persp', position: [0, 1.4, 4], target: [0, 0.6, 0], fov: 30 },
    dock: { projection: 'ortho', position: [6, 1.5, 4], target: [6, 0.8, 0], height: 3 }
  },
  timeline: {
    duration: 6,
    fps: 12,
    tracks: [
      { item: 'walker', property: 'position', interp: 'smooth', keys: [
        { t: 0, value: [0, 0, 0] }, { t: 3, value: [3, 0, 0.6] }, { t: 6, value: [6, 0, 0] }
      ] },
      { item: 'walker', property: 'rotation', keys: [
        { t: 0, value: [0, 90, 0] }, { t: 6, value: [0, 90, 0] }
      ] },
      { camera: 'follow', property: 'position', interp: 'smooth', keys: [
        { t: 2, value: [1.8, 1.4, 4] }, { t: 4.5, value: [4.2, 1.4, 4] }
      ] },
      { camera: 'follow', property: 'target', interp: 'smooth', keys: [
        { t: 2, value: [1.8, 0.6, 0.4] }, { t: 4.5, value: [4.2, 0.6, 0.4] }
      ] },
      { lookdev: 'lights.sun.direction', keys: [
        { t: 0, value: [-0.4, -1, 0.3] }, { t: 6, value: [0.4, -1, 0.3] }
      ] },
      { item: 'walker', actions: [
        { clip: 'walk_off', from: 0, to: 6, loop: true, inPlace: true, sample: 12 }
      ] }
    ],
    shots: [
      { name: '开场', camera: 'wide', from: 0, to: 2 },
      { name: '跟拍', camera: 'follow', from: 2, to: 4.5, set: { 'resolution.height': 180 } },
      { name: '码头', camera: 'dock', from: 4.5, to: 6 }
    ]
  }
}

const still = {
  bowerbird: 'scene',
  version: 1,
  name: 'Still',
  coordinates: 'gltf',
  items: [
    { name: 'walker', file: WALKER, clip: 'wave' },
    { name: 'crate', file: CRATE, position: [1.2, 0, 0], scale: 0.6 }
  ],
  cameras: {
    main: { projection: 'persp', position: [2, 1.6, 4], target: [0.6, 0.6, 0], fov: 35 }
  }
}

function twin(name, lights) {
  return {
    bowerbird: 'scene',
    version: 2,
    name,
    coordinates: 'gltf',
    lookdev: { base: BASE, lights },
    defaults: { camera: 'main' },
    items: [
      { name: 'walker', file: WALKER },
      { name: 'crate', file: CRATE, position: [1.2, 0, 0], scale: 0.6 }
    ],
    cameras: {
      main: { projection: 'persp', position: [2, 1.6, 4], target: [0.6, 0.6, 0], fov: 35 },
      side: { projection: 'persp', position: [4, 1.2, 0], target: [0.6, 0.6, 0], fov: 35 }
    }
  }
}

/**
 * The files of the stage sample, by library-relative path: everything in rigFiles() plus
 *   stage/props/crate.glb          a prop model
 *   stage/looks/dusk.lookdev.json  the shared LookDev (sun with 4096 shadow, hemisphere, `grade` colour step, 240 px nearest)
 *   stage/route.scene.json         version 2: walker + two crates, three cameras, timeline of every track kind, three shots
 *   stage/still.scene.json         version 1
 *   stage/twin-a.scene.json        version 2, same base as twin-b, with the sun turned
 *   stage/twin-b.scene.json        version 2, the base as is
 */
export function stageFiles() {
  const files = new Map(rigFiles())
  files.set('stage/props/crate.glb', writeGlb(buildChest({ name: 'crate' })))
  files.set('stage/looks/dusk.lookdev.json', json(dusk))
  files.set('stage/route.scene.json', json(route))
  files.set('stage/still.scene.json', json(still))
  files.set('stage/twin-a.scene.json', json(twin('Twin A', [{ id: 'sun', direction: [0.8, -0.5, 0] }])))
  files.set('stage/twin-b.scene.json', json(twin('Twin B', [])))
  return files
}
