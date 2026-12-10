/** Object paths (scene-plugin.md「物体」): names from the root joined with `/`; a name alone works when only one object has it. */
import { SceneFormatError } from './errors.js'
import type { SceneObject } from './types.js'

export interface IndexedObject { path: string; name: string; parent: string | null; depth: number; object: SceneObject }

export interface SceneIndex {
  /** Paths in tree order (a parent before its children). */
  order: string[]
  get(path: string): IndexedObject | undefined
  /** A full path, or a name only one object has. Throws `SceneFormatError` when there is none or when the name belongs to several. */
  resolve(ref: string): IndexedObject
  /** Paths of the direct children, in file order. */
  children(path: string): string[]
}

export function joinPath(parent: string | null, name: string): string { return parent === null ? name : `${parent}/${name}` }

/** Index the objects of a scene (`doc.objects`, or any object list). References into the same objects: edits through `.object` show in the doc. */
export function indexObjects(doc: { objects: SceneObject[] }, file = ''): SceneIndex {
  const byPath = new Map<string, IndexedObject>()
  const byName = new Map<string, string[]>()
  const kids = new Map<string, string[]>()
  const order: string[] = []
  const walk = (list: SceneObject[], parent: string | null, depth: number): void => {
    for (const object of list) {
      const path = joinPath(parent, object.name)
      if (byPath.has(path)) throw new SceneFormatError(`${file ? `${file} 的 ` : ''}${parent ?? '根'} 下有两个物体都叫 ${object.name}，同一层里不能重名`, file, path)
      byPath.set(path, { path, name: object.name, parent, depth, object })
      order.push(path)
      byName.set(object.name, [...(byName.get(object.name) ?? []), path])
      if (parent !== null) kids.set(parent, [...(kids.get(parent) ?? []), path])
      if (object.children) walk(object.children, path, depth + 1)
    }
  }
  walk(doc.objects, null, 0)
  const rootKids = doc.objects.map(o => o.name)
  return {
    order,
    get: path => byPath.get(path),
    children: path => (path === '' ? rootKids : [...(kids.get(path) ?? [])]),
    resolve(ref) {
      const exact = byPath.get(ref)
      if (exact) return exact
      const named = ref.includes('/') ? undefined : byName.get(ref)
      if (named && named.length > 1) {
        throw new SceneFormatError(`${file ? `${file}：` : ''}名字 ${ref} 对应 ${named.length} 个物体：${named.join('、')}，写路径`, file, ref)
      }
      if (named && named.length === 1) return byPath.get(named[0]!)!
      throw new SceneFormatError(`${file ? `${file}：` : ''}没有物体 ${ref}`, file, ref)
    }
  }
}
