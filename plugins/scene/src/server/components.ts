/**
 * Component declarations from the manifests (scene-plugin.md「组件扩展点」): what other plugins put in
 * `contributes["bowerbird.scene:components"]` becomes `ComponentDecl`s the scene reader checks `plugin:type`
 * components with. The scene plugin's own five are the built-ins (`BUILTIN_COMPONENTS`); their manifest entries say
 * the same thing and a test keeps the two equal.
 *
 * An entry is `{ id, displayName, icon, fields, animatable, requires? }`:
 * - `fields`: a JSON Schema object, or a path to a schema file relative to the contributing plugin's folder;
 * - `animatable`: the names a keyframe track can bind (kinds read from the schema), or `{ name: kind }`, or `"lookdev-path"`.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Contribution } from '@bowerbird/plugin-sdk'
import { SCENE_PLUGIN_ID, type ComponentDecl, type FieldSchema, type ValueKind } from '../shared/v3/components.js'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const KINDS: readonly string[] = ['number', 'vec3', 'color', 'boolean', 'string']

/** The value kind a schema field has, when it is one a keyframe can hold. */
export function kindOfField(f: FieldSchema | undefined): ValueKind | null {
  if (!f) return null
  if (f.type === 'number' || f.type === 'integer') return 'number'
  if (f.type === 'boolean') return 'boolean'
  if (f.type === 'string') return f.pattern === '^#[0-9a-fA-F]{6}$' ? 'color' : 'string'
  if (f.type === 'array' && (f.items?.type === 'number') && f.minItems === 3 && f.maxItems === 3) return 'vec3'
  return null
}

export interface ComponentSources {
  /** Folder of the scene plugin itself: its own `fields` paths are read from here. */
  ownDir: string
  warn(message: string): void
}

/** `rel` inside `root`, or null when it leads out of it (`..`, an absolute path, another drive). */
export function insideRoot(root: string, rel: string): string | null {
  if (path.isAbsolute(rel)) return null
  const abs = path.resolve(root, rel)
  const back = path.relative(path.resolve(root), abs)
  return back === '' || back.startsWith('..') || path.isAbsolute(back) ? null : abs
}

const fileCache = new Map<string, { mtimeMs: number; schema: FieldSchema }>()

function readSchemaFile(file: string): FieldSchema {
  const mtimeMs = fs.statSync(file).mtimeMs
  const hit = fileCache.get(file)
  if (hit && hit.mtimeMs === mtimeMs) return hit.schema
  const schema = JSON.parse(fs.readFileSync(file, 'utf8')) as FieldSchema
  fileCache.set(file, { mtimeMs, schema })
  return schema
}

/** A permissive schema, used when a contribution's own schema cannot be read: the fields are not checked, the type is known. */
const UNCHECKED: FieldSchema = { type: 'object', additionalProperties: true }

function animatableOf(raw: unknown, fields: FieldSchema): ComponentDecl['animatable'] | null {
  if (raw === undefined) return {}
  if (raw === 'lookdev-path') return 'lookdev-path'
  if (Array.isArray(raw)) {
    const out: Record<string, ValueKind> = {}
    for (const n of raw) {
      if (typeof n !== 'string') return null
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
 * One manifest entry as a declaration, or why it is not one. `plugin` is who contributed it, `root` its package
 * folder (the kernel's `Contribution.root`: a `fields` path is read from inside it); the type is written `plugin:id`
 * in scene files (the scene plugin's own are bare).
 */
export function declFromEntry(plugin: string, entry: unknown, src: ComponentSources, root?: string | null): ComponentDecl | string {
  if (!isObj(entry)) return '应是对象'
  const id = entry.id ?? entry.type // `type` is accepted for `id`
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id)) return 'id 要写小写字母、数字、连字符'
  let fields: FieldSchema | null = null
  if (isObj(entry.fields)) fields = entry.fields as FieldSchema
  else if (typeof entry.fields === 'string') {
    const dir = root || (plugin === SCENE_PLUGIN_ID ? src.ownDir : null)
    if (dir) {
      const file = insideRoot(dir, entry.fields)
      if (!file) return `fields 的路径 ${entry.fields} 不在插件 ${plugin} 自己的文件夹里（只能写插件文件夹里的相对路径）`
      try { fields = readSchemaFile(file) } catch (e) { return `读不出字段的 schema ${entry.fields}（${(e as Error).message}）` }
    } else {
      src.warn(`组件 ${plugin}:${id} 的 fields 是文件路径 ${entry.fields}，读不到那个插件的文件夹，字段不检查（可以改成直接写 JSON Schema 对象）`)
      fields = UNCHECKED
    }
  } else return 'fields 要写 JSON Schema 对象或 schema 文件的相对路径'
  const animatable = animatableOf(entry.animatable, fields)
  if (animatable === null) return 'animatable 要写字段名数组（字段必须是数、三个数、颜色或布尔值）、{ 字段: 类型 } 或 "lookdev-path"'
  if (entry.requires !== undefined && !(Array.isArray(entry.requires) && entry.requires.every(r => typeof r === 'string'))) return 'requires 要写组件名数组'
  return {
    type: plugin === SCENE_PLUGIN_ID ? id : `${plugin}:${id}`,
    plugin,
    displayName: typeof entry.displayName === 'string' ? entry.displayName : id,
    icon: typeof entry.icon === 'string' ? entry.icon : 'box',
    fields,
    animatable,
    ...(Array.isArray(entry.requires) && entry.requires.length ? { requires: entry.requires as string[] } : {})
  }
}

/**
 * The declarations other plugins contribute. The scene plugin's own entries are left out: the built-ins are the
 * source of those (they are declared once in code and once in the manifest, and a test keeps them equal). A bad
 * entry is skipped with a warning naming the plugin and the entry.
 */
export function declsFromContributions(contributions: Contribution[], src: ComponentSources): ComponentDecl[] {
  const out: ComponentDecl[] = []
  for (const c of contributions) {
    if (c.plugin === SCENE_PLUGIN_ID) continue
    c.items.forEach((item, i) => {
      const d = declFromEntry(c.plugin, item, src, c.root)
      if (typeof d === 'string') src.warn(`插件 ${c.plugin} 的组件声明第 ${i + 1} 项不能用：${d}`)
      else out.push(d)
    })
  }
  return out
}
