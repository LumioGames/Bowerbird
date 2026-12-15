/**
 * Strict reading of a version 3 scene file. Every problem is a Chinese sentence that names the file, the object path,
 * the component and the field (scene-plugin.md「报错」); the first problem found is thrown as a `SceneFormatError`.
 * Pure: the caller reads the file and passes the parsed JSON and the component declarations of the enabled plugins.
 */
import { formatMessage, type MessageTemplate } from '@bowerbird/schema'
import { msg } from '../summary.en.js'
import {
  BUILTIN_COMPONENTS, TRANSFORM_PROPS, lightFieldProblems, validateFields,
  type ComponentDecl, type ValueKind
} from './components.js'
import { SceneFormatError } from './errors.js'
import { indexObjects, joinPath, type SceneIndex } from './paths.js'
import { isColor, isSetValue, parseSetPath, pathKey, shapeOf } from './setpath.js'
import type {
  ClipSegmentV3, ClipTrackV3, Coordinates, DefaultsV3, Interp, KeyTrackV3, KeyV3, SceneComponents, SceneDocV3, SceneObject,
  SetValue, ShotV3, TimelineV3, TrackV3, Vec3
} from './types.js'

export interface ParseOptions {
  /** Declarations from other enabled plugins (`bowerbird.scene:components`), used to check `plugin:type` components. */
  components?: ComponentDecl[]
}
export interface ParseResult {
  doc: SceneDocV3
  /** Reminders, not errors: a component from a plugin that is not enabled. The file opens; the component is kept as written. */
  notices: string[]
  /** The summary needs the original arguments, separate from any conversion notes. */
  componentNotices: MessageTemplate[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const COORDS: readonly Coordinates[] = ['blender', 'gltf', 'unity', 'babylon', 'unreal']
const INTERPS: readonly Interp[] = ['step', 'linear', 'smooth']
const OBJECT_FIELDS = ['name', 'position', 'rotation', 'scale', 'visible', 'tags', 'components', 'children']
const TOP_FIELDS = ['bowerbird', 'version', 'name', 'coordinates', 'defaults', 'objects', 'timeline']

export function parseSceneV3(json: unknown, file: string, opts: ParseOptions = {}): ParseResult {
  return new Reader(file, opts).read(json)
}

class Reader {
  private readonly decls = new Map<string, ComponentDecl>()
  private readonly componentNotices = new Map<string, MessageTemplate>()

  constructor(private readonly file: string, opts: ParseOptions) {
    for (const d of BUILTIN_COMPONENTS) this.decls.set(d.type, d)
    for (const d of opts.components ?? []) this.decls.set(d.type, d)
  }

  /* ───────────── errors and small checks ───────────── */

  private fail(where: string, reason: string): never {
    throw new SceneFormatError(`${this.file} 的 ${where}：${reason}`, this.file, where)
  }

  private known(o: Obj, where: string, keys: readonly string[], hint?: Record<string, string>): void {
    for (const k of Object.keys(o)) {
      if (keys.includes(k)) continue
      this.fail(`${where}.${k}`, hint?.[k] ?? `没有这个字段（可用：${keys.join('、')}）`)
    }
  }

  private obj(v: unknown, where: string): Obj {
    if (!isObj(v)) this.fail(where, '应是对象')
    return v as Obj
  }

  private num(v: unknown, where: string, min = -Infinity, max = Infinity, exclusiveMin = false): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) this.fail(where, '应是数')
    const n = v as number
    if (exclusiveMin ? n <= min : n < min) this.fail(where, exclusiveMin ? `要大于 ${min}` : `不能小于 ${min}`)
    if (n > max) this.fail(where, `不能大于 ${max}`)
    return n
  }

  private str(v: unknown, where: string): string {
    if (typeof v !== 'string' || !v.trim()) this.fail(where, '应是非空字符串')
    return v as string
  }

  private bool(v: unknown, where: string): boolean {
    if (typeof v !== 'boolean') this.fail(where, '应是 true 或 false')
    return v as boolean
  }

  private vec3(v: unknown, where: string): Vec3 {
    if (!Array.isArray(v) || v.length !== 3) this.fail(where, '应是三个数')
    return (v as unknown[]).map((x, i) => this.num(x, `${where}[${i}]`)) as Vec3
  }

  private scale(v: unknown, where: string): number | Vec3 {
    if (typeof v === 'number') return this.nonzero(v, where)
    if (Array.isArray(v) && v.length === 3) return v.map((x, i) => this.nonzero(this.num(x, `${where}[${i}]`), `${where}[${i}]`)) as Vec3
    return this.fail(where, '应是一个数或三个数')
  }

  private nonzero(n: number, where: string): number {
    if (!Number.isFinite(n)) this.fail(where, '应是数')
    if (n === 0) this.fail(where, '不能是 0')
    return n
  }

  /* ───────────── document ───────────── */

  read(json: unknown): ParseResult {
    const o = this.obj(json, '文件')
    if (o.bowerbird !== 'scene') this.fail('bowerbird', '不是场景文件（应是 "scene"）')
    if (o.version !== 3) this.fail('version', `这里只读 version 3，现在是 ${JSON.stringify(o.version)}`)
    this.known(o, '(顶层)', TOP_FIELDS)
    const name = o.name === undefined ? undefined : this.str(o.name, 'name')
    const coordinates: Coordinates = o.coordinates === undefined ? 'gltf' : this.enumOf(o.coordinates, 'coordinates', COORDS)
    if (!Array.isArray(o.objects)) this.fail('objects', o.objects === undefined ? '缺少必填字段' : '应是数组')
    const objects = this.readObjects(o.objects as unknown[], null, 'objects')
    const doc: SceneDocV3 = { bowerbird: 'scene', version: 3, ...(name !== undefined ? { name } : {}), coordinates, objects }
    const index = indexObjects(doc)
    this.crossChecks(index)
    const timeline = o.timeline === undefined ? undefined : this.readTimeline(o.timeline, index)
    const defaults = o.defaults === undefined ? undefined : this.readDefaults(o.defaults, index, timeline)
    return {
      doc: { bowerbird: 'scene', version: 3, ...(name !== undefined ? { name } : {}), coordinates, ...(defaults ? { defaults } : {}), objects, ...(timeline ? { timeline } : {}) },
      notices: [...this.componentNotices.values()].map(n => formatMessage(n)),
      componentNotices: [...this.componentNotices.values()]
    }
  }

  private enumOf<T extends string>(v: unknown, where: string, list: readonly T[]): T {
    if (typeof v !== 'string' || !list.includes(v as T)) this.fail(where, `只能是 ${list.join('、')} 之一`)
    return v as T
  }

  /* ───────────── objects ───────────── */

  private readObjects(list: unknown[], parent: string | null, label: string): SceneObject[] {
    const seen = new Set<string>()
    return list.map((v, i) => {
      const at = `${label}[${i}]`
      const o = this.obj(v, parent === null ? at : `${parent} 的 ${at}`)
      const name = o.name
      if (typeof name !== 'string' || !name.trim()) this.fail(parent === null ? at : `${parent} 的 ${at}`, 'name 必填，且不能是空的')
      const nm = name as string
      if (nm.includes('/')) this.fail(joinPath(parent, nm), '物体名不能含 "/"')
      if (nm !== nm.trim()) this.fail(joinPath(parent, nm), '物体名前后不能有空格')
      const path = joinPath(parent, nm)
      if (seen.has(nm)) this.fail(path, `同一层里已有叫 ${nm} 的物体，不能重名`)
      seen.add(nm)
      return this.readObject(o, path)
    })
  }

  private readObject(o: Obj, path: string): SceneObject {
    this.known(o, path, OBJECT_FIELDS)
    const out: SceneObject = { name: o.name as string }
    if (o.position !== undefined) out.position = this.vec3(o.position, `${path}.position`)
    if (o.rotation !== undefined) out.rotation = this.vec3(o.rotation, `${path}.rotation`)
    if (o.scale !== undefined) out.scale = this.scale(o.scale, `${path}.scale`)
    if (o.visible !== undefined) out.visible = this.bool(o.visible, `${path}.visible`)
    if (o.tags !== undefined) {
      if (!Array.isArray(o.tags)) this.fail(`${path}.tags`, '应是字符串数组')
      out.tags = (o.tags as unknown[]).map((t, i) => this.str(t, `${path}.tags[${i}]`))
    }
    if (o.components !== undefined) out.components = this.readComponents(this.obj(o.components, `${path}.components`), path)
    if (o.children !== undefined) {
      if (!Array.isArray(o.children)) this.fail(`${path}.children`, '应是数组')
      out.children = this.readObjects(o.children as unknown[], path, 'children')
    }
    return out
  }

  private readComponents(raw: Obj, path: string): SceneComponents {
    const out: SceneComponents = {}
    for (const [type, value] of Object.entries(raw)) {
      const decl = this.decls.get(type)
      const at = `${path} 上的 ${type}`
      if (!decl) {
        if (!type.includes(':')) this.fail(at, `组件 ${type} 不认识（别的插件的组件要写成 插件标识:类型）`)
        if (!isObj(value)) this.fail(at, '应是对象')
        this.componentNotices.set(type, msg`组件 ${type} 来自没启用的插件 ${type.slice(0, type.indexOf(':'))}`)
        out[type] = structuredClone(value) as Obj
        continue
      }
      if (!isObj(value)) this.fail(at, '应是对象')
      const problems = validateFields(decl.fields, value, `${this.file} 的 ${at}`)
      if (problems.length) throw new SceneFormatError(problems[0]!, this.file, at)
      const fields = value as Obj
      if (decl.plugin === 'bowerbird.scene') this.builtinRules(type, fields, at)
      for (const need of decl.requires ?? []) {
        if (raw[need] === undefined) this.fail(at, `物体 ${path} 上没有 ${need} 组件（${type} 需要它）`)
      }
      out[type] = structuredClone(fields)
    }
    return out
  }

  /** Rules beyond field shape for the five built-in components. */
  private builtinRules(type: string, f: Obj, at: string): void {
    if (type === 'light') {
      const bad = lightFieldProblems(f)[0]
      if (bad) this.fail(`${at}.${bad}`, bad === 'id' ? '灯的 id 就是物体名，不写在组件里' : '灯的位置就是物体的位置，不写在组件里')
    } else if (type === 'camera') {
      const projection = f.projection ?? (f.height !== undefined && f.fov === undefined ? 'ortho' : 'persp')
      if (projection === 'ortho') {
        if (f.fov !== undefined) this.fail(`${at}.fov`, '正交镜头用 height，不用 fov')
        if (f.height === undefined) this.fail(`${at}.height`, '缺少必填字段（正交镜头要写 height）')
      } else if (f.height !== undefined) this.fail(`${at}.height`, '透视镜头用 fov，不用 height')
      if (f.near !== undefined && f.far !== undefined && (f.far as number) <= (f.near as number)) this.fail(`${at}.far`, '要大于 near')
    } else if (type === 'volume' && isObj(f.set)) {
      for (const k of Object.keys(f.set)) {
        const r = parseSetPath(k)
        if (typeof r === 'string') this.fail(`${at}.set[${JSON.stringify(k)}]`, r)
      }
    }
  }

  /** Rules across objects: one global volume, unique light names, a camera that does not look at itself. */
  private crossChecks(index: SceneIndex): void {
    const lights = new Map<string, string>()
    let globalVolume: string | null = null
    for (const path of index.order) {
      const o = index.get(path)!.object
      const c = o.components
      if (!c) continue
      if (c.light) {
        const other = lights.get(o.name)
        if (other !== undefined) this.fail(`${path} 上的 light`, `灯的名字 ${o.name} 在场景里已被 ${other} 用了，所有灯的名字要唯一`)
        lights.set(o.name, path)
      }
      if (c.volume && !c.camera) {
        if (globalVolume !== null) this.fail(`${path} 上的 volume`, `全局画面整个场景只能有一个，${globalVolume} 上已经有了（只在某个镜头生效的画面挂到镜头物体上）`)
        globalVolume = path
      }
      if (c.camera?.target) {
        const p = o.position ?? [0, 0, 0]
        const t = c.camera.target
        if (Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]) <= 1e-6) this.fail(`${path} 上的 camera.target`, '和镜头的位置重合，看不出方向')
      }
    }
  }

  /* ───────────── timeline ───────────── */

  private readTimeline(v: unknown, index: SceneIndex): TimelineV3 {
    const o = this.obj(v, 'timeline')
    this.known(o, 'timeline', ['duration', 'fps', 'tracks', 'shots'])
    if (o.duration === undefined) this.fail('timeline.duration', '缺少必填字段')
    const duration = this.num(o.duration, 'timeline.duration', 0, Infinity, true)
    const fps = o.fps === undefined ? 30 : this.num(o.fps, 'timeline.fps', 0, 240, true)
    const trackList = o.tracks ?? []
    if (!Array.isArray(trackList)) this.fail('timeline.tracks', '应是数组')
    const seen = new Map<string, number>()
    const tracks = (trackList as unknown[]).map((t, i) => {
      const { track, key } = this.readTrack(t, `timeline.tracks[${i}]`, duration, index)
      const other = seen.get(key)
      if (other !== undefined) this.fail(`timeline.tracks[${i}]`, `和 tracks[${other}] 绑了同一个属性，同一个物体的同一个组件的同一个属性只能有一条轨道`)
      seen.set(key, i)
      return track
    })
    const shotList = o.shots ?? []
    if (!Array.isArray(shotList)) this.fail('timeline.shots', '应是数组')
    const names = new Map<string, number>()
    const shots = (shotList as unknown[]).map((s, i) => {
      const shot = this.readShot(s, `timeline.shots[${i}]`, duration, index)
      const other = names.get(shot.name)
      if (other !== undefined) this.fail(`timeline.shots[${i}].name`, `分镜名 ${shot.name} 已被 shots[${other}] 用了`)
      names.set(shot.name, i)
      return shot
    })
    this.noOverlap(shots, 'timeline.shots', duration)
    return { duration, fps, tracks, shots }
  }

  private resolve(index: SceneIndex, ref: unknown, where: string): { path: string; object: SceneObject } {
    const s = this.str(ref, where)
    try { return index.resolve(s) } catch (e) {
      if (e instanceof SceneFormatError) this.fail(where, e.message)
      throw e
    }
  }

  private noOverlap(list: Array<{ from: number; to: number }>, label: string, duration: number): void {
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!, cur = list[i]!
      if (cur.from >= prev.to) continue
      if (cur.to > prev.from) this.fail(`${label}[${i}]`, `和 ${label.split('.').pop()}[${i - 1}] 在 ${Math.max(cur.from, prev.from)}–${Math.min(cur.to, prev.to)} 秒重叠`)
      this.fail(`${label}[${i}].from`, `要按开始时间排列（不早于 ${prev.to}，不晚于 ${duration}）`)
    }
  }

  private span(o: Obj, where: string, duration: number): { from: number; to: number } {
    if (o.from === undefined) this.fail(`${where}.from`, '缺少必填字段')
    if (o.to === undefined) this.fail(`${where}.to`, '缺少必填字段')
    const from = this.num(o.from, `${where}.from`, 0, duration)
    const to = this.num(o.to, `${where}.to`, 0, duration)
    if (to <= from) this.fail(`${where}.to`, `要大于 from（${from}），且不晚于 ${duration}`)
    return { from, to }
  }

  private readShot(v: unknown, where: string, duration: number, index: SceneIndex): ShotV3 {
    const o = this.obj(v, where)
    this.known(o, where, ['name', 'camera', 'from', 'to'], {
      set: '分镜不再带 set：只在这段换的画面要挂到这段的镜头物体上，写成它的 volume 组件'
    })
    if (o.name === undefined) this.fail(`${where}.name`, '缺少必填字段')
    const name = this.str(o.name, `${where}.name`)
    if (o.camera === undefined) this.fail(`${where}.camera`, '缺少必填字段')
    const cam = this.resolve(index, o.camera, `${where}.camera`)
    if (!cam.object.components?.camera) this.fail(`${where}.camera`, `物体 ${cam.path} 上没有 camera 组件，不能当分镜的镜头`)
    const { from, to } = this.span(o, where, duration)
    return { name, camera: o.camera as string, from, to }
  }

  private readTrack(v: unknown, where: string, duration: number, index: SceneIndex): { track: TrackV3; key: string } {
    const o = this.obj(v, where)
    this.known(o, where, ['object', 'component', 'property', 'interp', 'keys', 'clips'])
    if (o.object === undefined) this.fail(`${where}.object`, '缺少必填字段')
    const target = this.resolve(index, o.object, `${where}.object`)
    const comp = o.component === undefined ? undefined : this.str(o.component, `${where}.component`)
    const label = `轨道 ${target.path}${comp ? ` · ${comp}` : ''}`
    const comps = target.object.components ?? {}
    if (comp !== undefined && !comps[comp] && o.clips === undefined) {
      this.fail(label, `物体 ${target.path} 上没有 ${comp} 组件`)
    }
    if (o.clips !== undefined) return this.readClipTrack(o, where, label, target, comp, duration)
    if (o.keys === undefined) this.fail(`${label}`, '要写 keys（关键帧）或 clips（动作片段）')
    if (o.property === undefined) this.fail(`${label}.property`, '缺少必填字段')
    const property = this.str(o.property, `${label}.property`)

    // what this property is, and what its keys hold
    let kinds: ValueKind[] | 'lookdev' | 'any'
    let propKey = property
    const decl = comp === undefined ? undefined : this.decls.get(comp)
    if (comp === undefined) {
      const k = (TRANSFORM_PROPS as Record<string, ValueKind[]>)[property]
      if (!k) this.fail(`${label}.property`, `变换里不能给 ${property} 打关键帧（能打的：${Object.keys(TRANSFORM_PROPS).join('、')}）`)
      kinds = k!
    } else if (!decl || decl.loose) {
      kinds = 'any' // another plugin's component that is not enabled, or whose schema is not readable here: kept, not checked
    } else if (decl.animatable === 'lookdev-path') {
      const segs = parseSetPath(property)
      if (typeof segs === 'string') this.fail(`${label}.property`, segs)
      propKey = pathKey(segs as Exclude<typeof segs, string>)
      kinds = 'lookdev'
    } else {
      const k = decl.animatable[property]
      if (!k) {
        const can = Object.keys(decl.animatable)
        this.fail(`${label}.property`, can.length ? `${comp} 的 ${property} 不能打关键帧（能打的：${can.join('、')}）` : `${comp} 没有能打关键帧的属性`)
      }
      kinds = [k!]
      if (comp === 'camera') {
        const cam = comps.camera!
        const projection = cam.projection ?? (cam.height !== undefined && cam.fov === undefined ? 'ortho' : 'persp')
        if ((property === 'fov' && projection === 'ortho') || (property === 'height' && projection === 'persp')) {
          this.fail(`${label}.property`, `${projection === 'ortho' ? '正交' : '透视'}镜头没有 ${property}`)
        }
      }
    }
    const stepOnly = comp === undefined && property === 'visible'
    /** A key may say `null` (from here on the timeline sets nothing): only on a volume's or a light's property. */
    const nullable = comp === 'volume' || comp === 'light'
    let interp: Interp | undefined
    if (o.interp !== undefined) {
      interp = this.enumOf(o.interp, `${label}.interp`, INTERPS)
      if (stepOnly && interp !== 'step') this.fail(`${label}.interp`, 'visible 只能是 step')
    }
    if (!Array.isArray(o.keys) || !o.keys.length) this.fail(`${label}.keys`, '应是非空数组')
    let prev: number | undefined
    const keys: KeyV3[] = (o.keys as unknown[]).map((k, i) => {
      const kw = `${label}.keys[${i}]`
      const ko = this.obj(k, kw)
      this.known(ko, kw, ['t', 'value', 'interp'])
      if (ko.t === undefined) this.fail(`${kw}.t`, '缺少必填字段')
      if (ko.value === undefined) this.fail(`${kw}.value`, '缺少必填字段')
      const t = this.num(ko.t, `${kw}.t`, 0, duration)
      if (prev !== undefined && t <= prev) this.fail(`${kw}.t`, `要大于前一个关键帧的时间 ${prev}`)
      prev = t
      if (ko.value === null) {
        if (!nullable) this.fail(`${kw}.value`, `${comp ?? '变换'} 的 ${property} 不能写 null（null 只用在 volume 和 light 的属性上）`)
      } else {
        const r = this.keyValue(kinds, property, ko.value)
        if (r) this.fail(`${kw}.value`, r)
      }
      const key: KeyV3 = { t, value: structuredClone(ko.value) }
      if (ko.interp !== undefined) {
        const ki = this.enumOf(ko.interp, `${kw}.interp`, INTERPS)
        if (stepOnly && ki !== 'step') this.fail(`${kw}.interp`, 'visible 只能是 step')
        key.interp = ki
      }
      return key
    })
    // `null`: the timeline sets nothing from that key on (the look's own value applies) — a step has to lead into it
    // and away from it, so it never sits at either end of a blend
    const stepAt = (i: number): boolean => (keys[i]!.interp ?? interp ?? 'linear') === 'step'
    // a LookDev path's values blend only between keys of one shape; a track that only steps blends nothing, so its
    // keys may differ (version 2's shot sets: a number in one shot, an array in another) — each value is checked
    // against the look when it is composed at its moment, as version 2 did
    if (kinds === 'lookdev' && !keys.every((_, i) => i === keys.length - 1 || stepAt(i))) {
      let shape: string | undefined
      keys.forEach((k, i) => {
        if (k.value === null) return
        const sh = shapeOf(k.value as SetValue)
        shape ??= sh
        if (sh !== shape) this.fail(`${label}.keys[${i}].value`, `同一条轨道的值要同一种形状，应是 ${shape}（只有每一段都是 step 的轨道可以不同）`)
      })
    }
    keys.forEach((k, i) => {
      if (k.value !== null) return
      if (!stepAt(i)) this.fail(`${label}.keys[${i}].value`, `${property} 的关键帧值 null 只能用在 step 上（把轨道或这个关键帧的 interp 写成 "step"）`)
      if (i > 0 && !stepAt(i - 1)) this.fail(`${label}.keys[${i - 1}].interp`, `${property} 的下一个关键帧是 null，这一段要是 step`)
    })
    const track: KeyTrackV3 = { object: o.object as string, ...(comp !== undefined ? { component: comp } : {}), property, ...(interp ? { interp } : {}), keys }
    return { track, key: `${target.path}\u0000${comp ?? ''}\u0000${propKey}` }
  }

  /** Why `v` is not a valid keyframe value for these kinds, or null. */
  private keyValue(kinds: ValueKind[] | 'lookdev' | 'any', property: string, v: unknown): string | null {
    if (kinds === 'any') return null
    if (kinds === 'lookdev') return isSetValue(v) ? null : '应是数、true/false、#RRGGBB 或数组'
    const ok = (k: ValueKind): boolean => {
      switch (k) {
        case 'number': return typeof v === 'number' && Number.isFinite(v)
        case 'vec3': return Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x))
        case 'color': return isColor(v)
        case 'boolean': return typeof v === 'boolean'
        case 'string': return typeof v === 'string'
      }
    }
    if (!kinds.some(ok)) return `应是 ${kinds.map(k => ({ number: '一个数', vec3: '三个数', color: '#RRGGBB', boolean: 'true/false', string: '字符串' })[k]).join(' 或 ')}`
    if (property === 'scale' && (v === 0 || (Array.isArray(v) && v.includes(0)))) return '缩放不能是 0'
    if (property === 'fov' && ((v as number) < 1 || (v as number) > 179)) return '应在 1 到 179 之间'
    if (property === 'height' && (v as number) <= 0) return '要大于 0'
    return null
  }

  private readClipTrack(o: Obj, where: string, label: string, target: { path: string; object: SceneObject }, comp: string | undefined, duration: number): { track: ClipTrackV3; key: string } {
    if (comp !== 'animator') this.fail(`${where}.component`, 'clips 轨道的 component 要写 "animator"')
    for (const k of ['property', 'interp', 'keys']) if (o[k] !== undefined) this.fail(`${label}.${k}`, '动作轨道只有 object、component、clips')
    const c = target.object.components ?? {}
    if (!c.model) this.fail(label, `物体 ${target.path} 上没有 model 组件`)
    if (!c.animator) this.fail(label, `物体 ${target.path} 上没有 animator 组件`)
    if (c.animator!.clip !== undefined) this.fail(`${target.path} 上的 animator.clip`, `物体上写了 clip，又有动作轨道，只能留一个`)
    if (!Array.isArray(o.clips) || !o.clips.length) this.fail(`${label}.clips`, '应是非空数组')
    const clips = (o.clips as unknown[]).map((v, i) => this.readClip(v, `${label}.clips[${i}]`, duration))
    this.noOverlap(clips, `${label}.clips`, duration)
    return { track: { object: o.object as string, component: 'animator', clips }, key: `${target.path}\u0000animator\u0000clips` }
  }

  private readClip(v: unknown, where: string, duration: number): ClipSegmentV3 {
    const o = this.obj(v, where)
    this.known(o, where, ['clip', 'clipFile', 'from', 'to', 'offset', 'speed', 'loop', 'sample', 'inPlace'])
    if (o.clip === undefined) this.fail(`${where}.clip`, '缺少必填字段')
    const out: ClipSegmentV3 = { clip: this.str(o.clip, `${where}.clip`), ...this.span(o, where, duration) }
    if (o.clipFile !== undefined) out.clipFile = this.str(o.clipFile, `${where}.clipFile`)
    if (o.offset !== undefined) out.offset = this.num(o.offset, `${where}.offset`, 0)
    if (o.speed !== undefined) out.speed = this.num(o.speed, `${where}.speed`, 0, Infinity, true)
    if (o.loop !== undefined) out.loop = this.bool(o.loop, `${where}.loop`)
    if (o.sample !== undefined) out.sample = this.num(o.sample, `${where}.sample`, 0, Infinity, true)
    if (o.inPlace !== undefined) out.inPlace = this.bool(o.inPlace, `${where}.inPlace`)
    return out
  }

  /* ───────────── defaults (same rules as version 2) ───────────── */

  private readDefaults(v: unknown, index: SceneIndex, timeline: TimelineV3 | undefined): DefaultsV3 {
    const o = this.obj(v, 'defaults')
    this.known(o, 'defaults', ['camera', 'time', 'range', 'size'])
    const out: DefaultsV3 = {}
    if (o.camera !== undefined) {
      const cam = this.resolve(index, o.camera, 'defaults.camera')
      if (!cam.object.components?.camera) this.fail('defaults.camera', `物体 ${cam.path} 上没有 camera 组件`)
      out.camera = o.camera as string
    }
    let range: [number, number] | undefined
    if (o.range !== undefined) {
      if (!timeline) this.fail('defaults.range', '没有 timeline 时不能写 range')
      if (!Array.isArray(o.range) || o.range.length !== 2) this.fail('defaults.range', '应是两个数')
      const r = (o.range as unknown[]).map((x, i) => this.num(x, `defaults.range[${i}]`, 0, timeline!.duration)) as [number, number]
      if (r[1] <= r[0]) this.fail('defaults.range[1]', `要大于 ${r[0]}，且不晚于 ${timeline!.duration}`)
      range = r
      out.range = r
    }
    if (o.time !== undefined) {
      const [lo, hi] = range ?? [0, timeline?.duration ?? Infinity]
      out.time = this.num(o.time, 'defaults.time', lo, hi)
    }
    if (o.size !== undefined) {
      if (!Array.isArray(o.size) || o.size.length !== 2) this.fail('defaults.size', '应是两个整数')
      out.size = (o.size as unknown[]).map((x, i) => {
        const n = this.num(x, `defaults.size[${i}]`, 1, 8192)
        if (!Number.isInteger(n)) this.fail(`defaults.size[${i}]`, '应是整数')
        return n
      }) as [number, number]
    }
    return out
  }
}
