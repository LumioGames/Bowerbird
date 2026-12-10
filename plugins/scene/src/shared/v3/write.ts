/**
 * Writing a scene back (scene-plugin.md「旧版本与升级」): a version 3 file is written with a fixed key order; an edit
 * to a version 1 / 2 file stays in that version when the old format can hold it, otherwise the file goes to version 3.
 *
 * `applyEdit` works on parsed JSON, not on bytes: only the edited fields change and the order of the keys is kept, so
 * a file that was written with `JSON.stringify(x, null, 2)` (what Bowerbird's tools and generator scripts write) comes
 * back from `serializeJson` identical except for those fields. Hand-formatted JSON is re-indented to two spaces.
 */
import { convertDetailed, convertToV3, type LegacySceneJson, type Origin } from './convert.js'
import { SceneFormatError } from './errors.js'
import { parseSceneV3 } from './parse.js'
import { indexObjects, joinPath } from './paths.js'
import type { DefaultsV3, SceneDocV3, SceneObject, Vec3 } from './types.js'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/* ───────────── serializing ───────────── */

function ordered(o: Obj, order: readonly string[], deeper?: (k: string, v: unknown) => unknown): Obj {
  const out: Obj = {}
  for (const k of order) if (o[k] !== undefined) out[k] = deeper ? deeper(k, o[k]) : o[k]
  for (const k of Object.keys(o)) if (!(k in out) && o[k] !== undefined) out[k] = deeper ? deeper(k, o[k]) : o[k]
  return out
}

const OBJECT_ORDER = ['name', 'position', 'rotation', 'scale', 'visible', 'tags', 'components', 'children'] as const
const TRACK_ORDER = ['object', 'component', 'property', 'interp', 'keys', 'clips'] as const
const TIMELINE_ORDER = ['duration', 'fps', 'tracks', 'shots'] as const
const SHOT_ORDER = ['name', 'camera', 'from', 'to'] as const
const TOP_ORDER_V3 = ['bowerbird', 'version', 'name', 'coordinates', 'defaults', 'objects', 'timeline'] as const

function orderedObject(o: SceneObject): Obj {
  return ordered(o as unknown as Obj, OBJECT_ORDER, (k, v) => (k === 'children' ? (v as SceneObject[]).map(orderedObject) : v))
}

/** The document with the fixed key order: `bowerbird, version, name, coordinates, defaults, objects, timeline`; in an object `name, position, rotation, scale, visible, tags, components, children`. */
export function orderV3(doc: SceneDocV3): Obj {
  return ordered(doc as unknown as Obj, TOP_ORDER_V3, (k, v) => {
    if (k === 'objects') return (v as SceneObject[]).map(orderedObject)
    if (k === 'timeline') {
      return ordered(v as Obj, TIMELINE_ORDER, (tk, tv) => {
        if (tk === 'tracks') return (tv as Obj[]).map(t => ordered(t, TRACK_ORDER))
        if (tk === 'shots') return (tv as Obj[]).map(s => ordered(s, SHOT_ORDER))
        return tv
      })
    }
    return v
  })
}

/** Two-space JSON with a final newline. */
export function serializeJson(json: unknown): string { return `${JSON.stringify(json, null, 2)}\n` }

export function serializeV3(doc: SceneDocV3): string { return serializeJson(orderV3(doc)) }

/* ───────────── edits ───────────── */

export interface TransformPatch { position?: Vec3; rotation?: Vec3; scale?: number | Vec3; visible?: boolean }
/** Camera fields; `position` is the object's position. `null` removes an optional field (`near`, `far`, `target`). */
export interface CameraPatch {
  position?: Vec3
  target?: Vec3 | null
  projection?: 'persp' | 'ortho'
  fov?: number
  height?: number
  near?: number | null
  far?: number | null
}
export interface DefaultsPatch { camera?: string; time?: number; lookdev?: string }

export type SceneEdit =
  | { kind: 'setTransform'; path: string; transform: TransformPatch }
  | { kind: 'setCamera'; path: string; fields: CameraPatch }
  | { kind: 'setDefaults'; defaults: DefaultsPatch }
  /** Add a child object (`parent: null` = top level). Version 1 / 2 cannot hold it: the file goes to version 3. */
  | { kind: 'addObject'; parent: string | null; object: SceneObject }
  /** Set (`fields`) or remove (`null`) one component. Version 1 / 2 cannot hold it: the file goes to version 3. */
  | { kind: 'setComponent'; path: string; type: string; fields: Obj | null }

export const edits = {
  setTransform: (path: string, transform: TransformPatch): SceneEdit => ({ kind: 'setTransform', path, transform }),
  setCamera: (path: string, fields: CameraPatch): SceneEdit => ({ kind: 'setCamera', path, fields }),
  setDefaults: (defaults: DefaultsPatch): SceneEdit => ({ kind: 'setDefaults', defaults }),
  addObject: (parent: string | null, object: SceneObject): SceneEdit => ({ kind: 'addObject', parent, object }),
  setComponent: (path: string, type: string, fields: Obj | null): SceneEdit => ({ kind: 'setComponent', path, type, fields })
}

export interface EditSource { json: unknown; version: 1 | 2 | 3; origins?: Map<string, Origin> }
/** `version`: the file's version after the edit — its own, 2 for a version 1 file that takes a version 2 field (ADR-113 §4), or 3 (`upgraded`). */
export interface EditResult { json: unknown; version: 1 | 2 | 3; upgraded: boolean }

/**
 * Apply one edit. A version 1 / 2 file that cannot hold it goes to version 3 — never losing anything: when the
 * conversion cannot carry something over, or the result does not read as version 3, this throws a
 * `SceneFormatError` and nothing is to be written.
 */
export function applyEdit(source: EditSource, edit: SceneEdit): EditResult {
  if (!isObj(source.json)) throw new SceneFormatError('场景文件的内容应是对象')
  if (source.version === 3) {
    return { json: editV3(structuredClone(source.json), edit), version: 3, upgraded: false }
  }
  const legacy = source.json as LegacySceneJson
  const origins = source.origins ?? convertToV3(legacy, source.version).origins
  const fitted = editLegacy(structuredClone(legacy), source.version, origins, edit)
  if (fitted) return { json: fitted, version: fitted.version === 2 ? 2 : source.version, upgraded: false }
  const { doc, lost } = convertDetailed(legacy, source.version)
  if (lost.length) throw new SceneFormatError(`这个改动要把场景存成 version 3，但升级会丢掉：${lost.join('；')}。没有保存（这是插件的问题，请报告）`)
  const json = editV3(orderV3(doc), edit)
  // what is written must read back as version 3 (other plugins' components only remind, they do not fail here)
  parseSceneV3(json, '场景文件')
  return { json, version: 3, upgraded: true }
}

function collapse(s: number | Vec3): number | Vec3 {
  return Array.isArray(s) && s[0] === s[1] && s[1] === s[2] ? s[0] : s
}

/** Insert `key` at its place in `order` (after the nearest earlier key that exists), keeping the other keys' order. */
function insertKey(o: Obj, key: string, value: unknown, order: readonly string[]): Obj {
  if (key in o) { o[key] = value; return o }
  const before = new Set(order.slice(0, order.indexOf(key)))
  const entries = Object.entries(o)
  let at = 0
  entries.forEach(([k], i) => { if (before.has(k)) at = i + 1 })
  entries.splice(at, 0, [key, value])
  return Object.fromEntries(entries)
}

/* ───────────── version 1 / 2: only what the old format can hold ───────────── */

const TOP_ORDER_V2 = ['bowerbird', 'version', 'name', 'coordinates', 'lookdev', 'defaults', 'items', 'cameras', 'timeline'] as const

function findOrigin(origins: Map<string, Origin>, ref: string): { path: string; origin: Origin } {
  const exact = origins.get(ref)
  if (exact) return { path: ref, origin: exact }
  const hits = [...origins].filter(([p]) => !ref.includes('/') && p.split('/').pop() === ref)
  if (hits.length > 1) throw new SceneFormatError(`名字 ${ref} 对应 ${hits.length} 个物体：${hits.map(h => h[0]).join('、')}，写路径`, '', ref)
  if (!hits.length) throw new SceneFormatError(`没有物体 ${ref}`, '', ref)
  return { path: hits[0]![0], origin: hits[0]![1] }
}

/** The edited copy when version 1 / 2 can hold the edit, else null. */
function editLegacy(json: Obj, version: 1 | 2, origins: Map<string, Origin>, edit: SceneEdit): Obj | null {
  switch (edit.kind) {
    case 'setTransform': {
      const { path, origin } = findOrigin(origins, edit.path)
      const t = edit.transform
      if (origin.kind === 'item') {
        const it = (json.items as Obj[])[origin.index ?? (json.items as Obj[]).findIndex(x => x.name === origin.name)]
        if (!it) return null
        if (t.position) it.position = t.position
        if (t.rotation) it.rotation = t.rotation
        if (t.scale !== undefined) it.scale = collapse(t.scale)
        if (t.visible !== undefined) { if (t.visible) delete it.visible; else it.visible = false }
        return json
      }
      if (origin.kind === 'camera') {
        // a version 2 camera has a position and looks at a target: no rotation, scale or visibility of its own
        if (t.rotation || t.scale !== undefined || t.visible !== undefined) return null
        const cam = (json.cameras as Record<string, Obj>)[origin.name]
        if (!cam) return null
        if (t.position) cam.position = t.position
        return json
      }
      void path
      return null
    }
    case 'setCamera': {
      const { path, origin } = findOrigin(origins, edit.path)
      if (origin.kind !== 'camera') throw new SceneFormatError(`物体 ${path} 上没有 camera 组件`, '', path)
      const cam = (json.cameras as Record<string, Obj>)[origin.name]
      if (!cam) return null
      applyCameraFields(cam, edit.fields)
      if (edit.fields.position) cam.position = edit.fields.position
      // a version 2 camera always has a target
      if (edit.fields.target === null) return null
      return json
    }
    case 'setDefaults': {
      // version 1 has no `defaults` or `lookdev`: it takes them as version 2, the smallest step up (ADR-113 §4)
      const d = edit.defaults
      let out = version === 1 ? insertKey(json, 'version', 2, TOP_ORDER_V2) : json
      if (d.camera !== undefined || d.time !== undefined) {
        const defaults = isObj(out.defaults) ? out.defaults : {}
        if (d.camera !== undefined) {
          const { path, origin } = findOrigin(origins, d.camera)
          if (origin.kind !== 'camera') throw new SceneFormatError(`物体 ${path} 上没有 camera 组件，不能当默认镜头`, '', path)
          defaults.camera = origin.name
        }
        if (d.time !== undefined) defaults.time = d.time
        out = insertKey(out, 'defaults', defaults, TOP_ORDER_V2)
      }
      if (d.lookdev !== undefined) {
        if (isObj(out.lookdev)) out.lookdev.base = d.lookdev
        else out = insertKey(out, 'lookdev', d.lookdev, TOP_ORDER_V2)
      }
      return out
    }
    default:
      return null
  }
}

/** Merge camera fields (not position) into a camera def or camera component; projection decides which of `fov` / `height` stays. */
function applyCameraFields(c: Obj, f: CameraPatch): void {
  for (const k of ['projection', 'fov', 'height'] as const) if (f[k] !== undefined) c[k] = f[k]
  for (const k of ['near', 'far', 'target'] as const) {
    if (f[k] === null) delete c[k]
    else if (f[k] !== undefined) c[k] = f[k]
  }
  const projection = c.projection ?? (c.height !== undefined && c.fov === undefined ? 'ortho' : 'persp')
  if (projection === 'ortho' && f.projection === 'ortho' && f.fov === undefined) delete c.fov
  if (projection === 'persp' && f.projection === 'persp' && f.height === undefined) delete c.height
}

/* ───────────── version 3 ───────────── */

function editV3(json: Obj, edit: SceneEdit): Obj {
  if (!Array.isArray(json.objects)) throw new SceneFormatError('场景文件缺少 objects')
  const index = indexObjects(json as unknown as { objects: SceneObject[] })
  switch (edit.kind) {
    case 'setTransform': {
      const o = index.resolve(edit.path).object
      const t = edit.transform
      if (t.position) o.position = t.position
      if (t.rotation) o.rotation = t.rotation
      if (t.scale !== undefined) o.scale = collapse(t.scale)
      if (t.visible !== undefined) { if (t.visible) delete o.visible; else o.visible = false }
      return json
    }
    case 'setCamera': {
      const hit = index.resolve(edit.path)
      const cam = hit.object.components?.camera
      if (!cam) throw new SceneFormatError(`物体 ${hit.path} 上没有 camera 组件`, '', hit.path)
      applyCameraFields(cam as Obj, edit.fields)
      if (edit.fields.position) hit.object.position = edit.fields.position
      return json
    }
    case 'setDefaults': {
      const d = edit.defaults
      let out = json
      if (d.camera !== undefined || d.time !== undefined) {
        const defaults = (isObj(json.defaults) ? json.defaults : {}) as DefaultsV3 & Obj
        if (d.camera !== undefined) {
          const hit = index.resolve(d.camera)
          if (!hit.object.components?.camera) throw new SceneFormatError(`物体 ${hit.path} 上没有 camera 组件，不能当默认镜头`, '', hit.path)
          defaults.camera = hit.path
        }
        if (d.time !== undefined) defaults.time = d.time
        out = insertKey(json, 'defaults', defaults, TOP_ORDER_V3)
      }
      if (d.lookdev !== undefined) {
        const global = index.order.map(p => index.get(p)!.object).find(o => o.components?.volume && !o.components.camera)
        if (global) global.components!.volume!.lookdev = d.lookdev
        else {
          const names = new Set((json.objects as SceneObject[]).map(o => o.name))
          let name = '画面'
          for (let n = 2; names.has(name); n++) name = `画面${n}`
          ;(json.objects as SceneObject[]).unshift({ name, components: { volume: { lookdev: d.lookdev } } })
        }
      }
      return out
    }
    case 'addObject': {
      const list = edit.parent === null ? (json.objects as SceneObject[]) : (() => {
        const p = index.resolve(edit.parent!).object
        return (p.children ??= [])
      })()
      const name = edit.object.name
      const where = edit.parent === null ? '顶层' : index.resolve(edit.parent).path
      if (!name || name.includes('/')) throw new SceneFormatError(`物体名不能是空的或含 "/"：${JSON.stringify(name)}`, '', where)
      if (list.some(o => o.name === name)) throw new SceneFormatError(`${where} 下已有叫 ${name} 的物体，同一层里不能重名`, '', joinPath(edit.parent, name))
      list.push(structuredClone(edit.object))
      return json
    }
    case 'setComponent': {
      const o = index.resolve(edit.path).object
      if (edit.fields === null) {
        if (o.components) { delete o.components[edit.type]; if (!Object.keys(o.components).length) delete o.components }
      } else {
        o.components ??= {}
        o.components[edit.type] = structuredClone(edit.fields)
      }
      return json
    }
  }
}
