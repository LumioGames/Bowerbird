import type { SceneIndex } from './v3/paths.js'
import type { SceneObject } from './v3/types.js'

/** A relative path from the folder of `fromFile` to the library path `to`. */
export function relativePath(fromFile: string, to: string): string {
  const from = fromFile.split('/').slice(0, -1).filter(Boolean)
  const parts = to.split('/').filter(Boolean)
  let i = 0
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++
  return [...from.slice(i).map(() => '..'), ...parts.slice(i)].join('/')
}

export function modelObject(index: SceneIndex, scene: string, path: string): SceneObject {
  return modelObjects(index, scene, [path])[0]!
}

export function modelObjects(index: SceneIndex, scene: string, paths: string[]): SceneObject[] {
  // Keep short references to nested objects unambiguous, too.
  const used = new Set(index.order.map(p => index.get(p)!.name))
  return paths.map((path): SceneObject => {
    const file = path.split('/').pop()!
    const stem = (file.lastIndexOf('.') > 0 ? file.slice(0, file.lastIndexOf('.')) : file).trim() || 'Model'
    let name = stem
    for (let i = 2; used.has(name); i++) name = `${stem} ${i}`
    used.add(name)
    return { name, position: [0, 0, 0], components: { model: { file: relativePath(scene, path) } } }
  })
}
