/**
 * Component declarations from the manifests (scene-plugin.md「组件扩展点」): what other plugins put in
 * `contributes["bowerbird.scene:components"]` becomes `ComponentDecl`s the scene reader checks `plugin:type`
 * components with. The scene plugin's own five are the built-ins (`BUILTIN_COMPONENTS`); their manifest entries say
 * the same thing and a test keeps the two equal. The entry format is read in shared/v3/declare.ts (the web reads the
 * same entries); here a `fields` path is read from the contributing plugin's folder (`Contribution.root`).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Contribution } from '@bowerbird/plugin-sdk'
import { SCENE_PLUGIN_ID, type ComponentDecl, type FieldSchema } from '../shared/v3/components.js'
import { declOfEntry } from '../shared/v3/declare.js'

export { kindOfField } from '../shared/v3/declare.js'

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

/**
 * One manifest entry as a declaration, or why it is not one. `plugin` is who contributed it, `root` its package
 * folder (the kernel's `Contribution.root`: a `fields` path is read from inside it); the type is written `plugin:id`
 * in scene files (the scene plugin's own are bare).
 */
export function declFromEntry(plugin: string, entry: unknown, src: ComponentSources, root?: string | null): ComponentDecl | string {
  return declOfEntry(plugin, entry, rel => {
    const dir = root || (plugin === SCENE_PLUGIN_ID ? src.ownDir : null)
    if (!dir) {
      const id = (entry as { id?: unknown; type?: unknown }).id ?? (entry as { type?: unknown }).type
      src.warn(`组件 ${plugin}:${String(id)} 的 fields 是文件路径 ${rel}，读不到那个插件的文件夹，字段不检查（可以改成直接写 JSON Schema 对象）`)
      return null
    }
    const file = insideRoot(dir, rel)
    if (!file) return { error: `fields 的路径 ${rel} 不在插件 ${plugin} 自己的文件夹里（只能写插件文件夹里的相对路径）` }
    try { return readSchemaFile(file) } catch (e) { return { error: `读不出字段的 schema ${rel}（${(e as Error).message}）` } }
  })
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
