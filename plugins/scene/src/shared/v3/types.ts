/**
 * Scene file `version: 3` (scene-plugin.md「场景文件 version 3」): a tree of objects that carry components, and a
 * timeline bound to object → component → property. Pure types; no three.js, no file IO.
 * Keyframe, interpolation and clip fields are the same as version 2 (plugins/model/src/shared/scene/format.ts).
 */

export type Vec3 = [number, number, number]

/** A value a LookDev `set` path (and a `volume` track) can take: number, boolean, number array, or `#RRGGBB`. Same as version 2. */
export type SetValue = number | boolean | number[] | string

export type Coordinates = 'blender' | 'gltf' | 'unity' | 'babylon' | 'unreal'

/* ───────────── components (type aliases, so they also fit `Record<string, unknown>`) ───────────── */

export type ModelComponent = { file: string }
export type AnimatorComponent = { clip?: string; clipFile?: string; speed?: number; sample?: number; inPlace?: boolean }
export type CameraComponent = {
  projection?: 'persp' | 'ortho'
  fov?: number
  height?: number
  near?: number
  far?: number
  /** Scene coordinates; absent means the camera looks along the object's -Z. */
  target?: Vec3
}
/** A LookDev light without `id` and `position` (the object's name and position). In a patch child only the changed fields are written. */
export type LightComponent = { type?: 'environment' | 'hemisphere' | 'sun' | 'point' | 'spot'; [field: string]: unknown }
export type VolumeComponent = { lookdev?: string; set?: Record<string, SetValue> }

export type ComponentFields = Record<string, unknown>
/** `model`, `animator`, `camera`, `light` and `volume` are typed; other plugins' `plugin:type` components are plain field objects. */
export interface SceneComponents {
  model?: ModelComponent
  animator?: AnimatorComponent
  camera?: CameraComponent
  light?: LightComponent
  volume?: VolumeComponent
  [type: string]: ComponentFields | undefined
}

export interface SceneObject {
  name: string
  position?: Vec3
  /** Euler XYZ in degrees (as in version 2). */
  rotation?: Vec3
  scale?: number | Vec3
  visible?: boolean
  tags?: string[]
  components?: SceneComponents
  children?: SceneObject[]
}

/* ───────────── timeline (fields as version 2) ───────────── */

export type Interp = 'step' | 'linear' | 'smooth'
/**
 * One keyframe. On a `volume` or `light` property `value` may be `null` (step keys only): from that key on the
 * timeline sets nothing and the look's own value applies — how a version 2 shot's `set` ends.
 */
export interface KeyV3<V = unknown> { t: number; value: V; interp?: Interp }
/** `component` absent means the transform (`position`, `rotation`, `scale`, `visible`). */
export interface KeyTrackV3 { object: string; component?: string; property: string; interp?: Interp; keys: KeyV3[] }
/** Same fields as a version 2 action segment (`ActionSegment`, defaults not filled). */
export interface ClipSegmentV3 { clip: string; clipFile?: string; from: number; to: number; offset?: number; speed?: number; loop?: boolean; sample?: number; inPlace?: boolean }
export interface ClipTrackV3 { object: string; component: 'animator'; clips: ClipSegmentV3[] }
export type TrackV3 = KeyTrackV3 | ClipTrackV3
export const isClipTrack = (t: TrackV3): t is ClipTrackV3 => 'clips' in t

/** A shot no longer carries `set`: a change for the shot is step keys on the look (or a `volume` on its camera object). */
export interface ShotV3 { name: string; camera: string; from: number; to: number }
export interface TimelineV3 { duration: number; fps: number; tracks: TrackV3[]; shots: ShotV3[] }

export interface DefaultsV3 { camera?: string; time?: number; range?: [number, number]; size?: [number, number] }

export interface SceneDocV3 {
  bowerbird: 'scene'
  version: 3
  name?: string
  coordinates: Coordinates
  defaults?: DefaultsV3
  objects: SceneObject[]
  timeline?: TimelineV3
}
