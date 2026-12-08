/**
 * Named camera conversion between Bowerbird's `CameraDef` (in `gltf` or any LookDev/scene coordinate system)
 * and three.js cameras. Used by both the interactive viewer and `bb render` so saved cameras frame identically
 * across both and preserve vertical FOV / vertical ortho height when output aspect changes.
 */
import * as THREE from 'three'
import type { Coordinates, Vec3 } from '../../shared/lookdev/format'
import { fromThreePos, toThreePos } from '../../shared/lookdev/space'
import type { CameraDef } from '../../shared/scene/format'

/**
 * Build a three.js camera from a saved `CameraDef`.
 * When output `aspect` differs from the aspect when the camera was saved:
 * - perspective preserves vertical `fov` (degrees), adapting horizontal FOV by `aspect`;
 * - orthographic preserves vertical `height`, adapting horizontal width to `height * aspect`.
 * `near` / `far` default deterministically from `dist` and `refRadius` when omitted.
 */
export function buildThreeCamera(
  def: CameraDef,
  aspect: number,
  coordinates: Coordinates = 'gltf',
  refRadius = 1
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const unit = coordinates === 'unreal' ? 0.01 : 1
  const p = toThreePos(def.position, coordinates)
  const t = toThreePos(def.target, coordinates)
  const pos = new THREE.Vector3(p[0], p[1], p[2])
  const tgt = new THREE.Vector3(t[0], t[1], t[2])
  const dir = new THREE.Vector3().subVectors(tgt, pos)
  const dist = Math.max(1e-6, dir.length())
  dir.divideScalar(dist)

  const scale = Math.max(dist, refRadius, 0.1)
  const near = def.near !== undefined ? def.near * unit : Math.max(0.005, scale * 0.002)
  const far = def.far !== undefined ? def.far * unit : Math.max(near + 10, scale * 60, dist + refRadius * 12)

  let cam: THREE.PerspectiveCamera | THREE.OrthographicCamera
  if (def.projection === 'ortho') {
    const hh = (def.height * unit) / 2
    const hw = hh * safeAspect
    cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, near, far)
  } else {
    cam = new THREE.PerspectiveCamera(def.fov, safeAspect, near, far)
  }
  cam.position.copy(pos)
  if (Math.abs(dir.y) > 0.9999) cam.up.set(0, 0, -1)
  else cam.up.set(0, 1, 0)
  cam.lookAt(tgt)
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld(true)
  return cam
}

/**
 * Capture the current viewer camera and target as a `CameraDef` in `coordinates`.
 * Omits `near`/`far` unless `explicitClip` is provided so saved files stay minimal and deterministic.
 */
export function cameraFromThree(
  cam: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
  coordinates: Coordinates = 'gltf',
  explicitClip?: { near?: number; far?: number }
): CameraDef {
  const pos3: Vec3 = [cam.position.x, cam.position.y, cam.position.z]
  const tgt3: Vec3 = [target.x, target.y, target.z]
  const position = fromThreePos(pos3, coordinates)
  const tgt = fromThreePos(tgt3, coordinates)
  const clips = {
    ...(explicitClip?.near !== undefined ? { near: explicitClip.near } : {}),
    ...(explicitClip?.far !== undefined ? { far: explicitClip.far } : {})
  }
  if ((cam as THREE.OrthographicCamera).isOrthographicCamera) {
    const o = cam as THREE.OrthographicCamera
    const invUnit = coordinates === 'unreal' ? 100 : 1
    const height = Math.max(1e-4, Math.abs(o.top - o.bottom) / (o.zoom || 1) * invUnit)
    return { projection: 'ortho', position, target: tgt, height, ...clips }
  }
  const p = cam as THREE.PerspectiveCamera
  const fov = THREE.MathUtils.clamp(p.fov, 1, 179)
  return { projection: 'persp', position, target: tgt, fov, ...clips }
}
