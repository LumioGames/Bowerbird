/**
 * One `bowerbird.scene:components` manifest entry as a component declaration (scene-plugin.md「组件扩展点」), the same
 * on the server (server/components.ts, which reads a `fields` schema file from the contributing plugin's folder) and
 * in the browser (web/components.ts, which cannot read files: such a declaration is `loose`).
 *
 * An entry is `{ id, displayName, icon, fields, animatable, requires? }`:
 * - `fields`: a JSON Schema object, or a path to a schema file relative to the contributing plugin's folder;
 * - `animatable`: the names a keyframe track can bind (kinds read from the schema), or `{ name: kind }`, or `"lookdev-path"`.
 */
import { SCENE_PLUGIN_ID, type ComponentDecl, type FieldSchema, type ValueKind } from './components.js'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const KINDS: readonly string[] = ['number', 'vec3', 'color', 'boolean', 'string']

/** A permissive schema, for a contribution whose own schema cannot be read here: the fields are not checked, the type is known. */
export const UNCHECKED: FieldSchema = { type: 'object', additionalProperties: true }

/** The value kind a schema field has, when it is one a keyframe can hold. */
export function kindOfField(f: FieldSchema | undefined): ValueKind | null {
  if (!f) return null
  if (f.type === 'number' || f.type === 'integer') return 'number'
  if (f.type === 'boolean') return 'boolean'
  if (f.type === 'string') return f.pattern === '^#[0-9a-fA-F]{6}$' ? 'color' : 'string'
  if (f.type === 'array' && (f.items?.type === 'number') && f.minItems === 3 && f.maxItems === 3) return 'vec3'
  return null
}

/** What reading a `fields` path gave: the schema, why it cannot be used, or null: files cannot be read on this side. */
export type FieldsFile = FieldSchema | { error: string } | null

function animatableOf(raw: unknown, fields: FieldSchema, loose: boolean): ComponentDecl['animatable'] | null {
  if (raw === undefined) return {}
  if (raw === 'lookdev-path') return 'lookdev-path'
  if (Array.isArray(raw)) {
    if (!raw.every(n => typeof n === 'string')) return null
    // the kinds are in a schema this side cannot read: any value is taken here (`loose`)
    if (loose) return {}
    const out: Record<string, ValueKind> = {}
    for (const n of raw as string[]) {
      const k = kindOfField(fields.properties?.[n])
      if (!k) return null
      out[n] = k
    }
    return out
  }
  if (isObj(raw)) {
    const out: Record<string, ValueKind> = {}
    for (const [n, k] of Object.entries(raw)) {
      if (typeof k !== 'string' || !KINDS.includes(k)) return null
      out[n] = k as ValueKind
    }
    return out
  }
  return null
}

/**
 * One manifest entry as a declaration, or why it is not one. `plugin` is who contributed it; the type is written
 * `plugin:id` in scene files (the scene plugin's own are bare). `readFields` reads a `fields` path.
 */
export function declOfEntry(plugin: string, entry: unknown, readFields: (rel: string) => FieldsFile): ComponentDecl | string {
  if (!isObj(entry)) return '应是对象'
  const id = entry.id ?? entry.type // `type` is accepted for `id`
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id)) return 'id 要写小写字母、数字、连字符'
  let fields: FieldSchema
  let loose = false
  if (isObj(entry.fields)) fields = entry.fields as FieldSchema
  else if (typeof entry.fields === 'string') {
    const got = readFields(entry.fields)
    if (got === null) { fields = UNCHECKED; loose = true }
    else if ('error' in got && typeof got.error === 'string') return got.error
    else fields = got as FieldSchema
  } else return 'fields 要写 JSON Schema 对象或 schema 文件的相对路径'
  const animatable = animatableOf(entry.animatable, fields, loose)
  if (animatable === null) return 'animatable 要写字段名数组（字段必须是数、三个数、颜色或布尔值）、{ 字段: 类型 } 或 "lookdev-path"'
  if (entry.requires !== undefined && !(Array.isArray(entry.requires) && entry.requires.every(r => typeof r === 'string'))) return 'requires 要写组件名数组'
  return {
    type: plugin === SCENE_PLUGIN_ID ? id : `${plugin}:${id}`,
    plugin,
    displayName: typeof entry.displayName === 'string' ? entry.displayName : id,
    icon: typeof entry.icon === 'string' ? entry.icon : 'box',
    fields,
    animatable,
    ...(Array.isArray(entry.requires) && entry.requires.length ? { requires: entry.requires as string[] } : {}),
    ...(loose ? { loose: true as const } : {})
  }
}
