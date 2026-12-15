/**
 * The scene file as the viewer writes it back (scene-plugin.md「旧版本与升级」): every change goes through `applyEdit`
 * (scene-view.ts `editFile`) in the file's own version, or version 3 when the old one cannot hold it — then people are
 * told so, once. Writes go one after the other; what this viewer wrote is known, so its own change on disk is not
 * taken for someone else's.
 */
import type { ShellApi } from '@bowerbird/plugin-sdk/web'
import type { Origin } from '../../shared/v3/convert'
import type { SceneIndex } from '../../shared/v3/paths'
import type { SceneObject, SceneDocV3 } from '../../shared/v3/types'
import { edits, serializeJson, serializeV3, type SceneEdit } from '../../shared/v3/write'
import { editFile, relativePath, type EditedFile } from './scene-view'

export function modelObject(index: SceneIndex, scene: string, path: string): SceneObject {
  // Keep short references to nested objects unambiguous, too.
  const used = new Set(index.order.map(p => index.get(p)!.name))
  const file = path.split('/').pop()!
  const stem = (file.lastIndexOf('.') > 0 ? file.slice(0, file.lastIndexOf('.')) : file).trim() || 'Model'
  let name = stem
  for (let i = 2; used.has(name); i++) name = `${stem} ${i}`
  return { name, position: [0, 0, 0], components: { model: { file: relativePath(scene, path) } } }
}

export interface SceneFileDeps {
  shell: Pick<ShellApi, 'api' | 'library'>
  asset: { id: string; name: string }
  /** The file went to version 3 to hold an edit (said once per file). */
  onUpgraded?(): void
}

export class SceneFile {
  private told = false
  private queue: Promise<unknown> = Promise.resolve()
  /** The texts written here, last first (the file read back is one of them). */
  private texts: string[] = []

  /** `origins`: where the objects of a version 1 or 2 file came from (the runtime's). */
  constructor(private deps: SceneFileDeps, public json: unknown, public version: 1 | 2 | 3, public origins: Map<string, Origin> | undefined) {}

  /** Apply `edits` (in order) and write the file. */
  edit(edits: readonly SceneEdit[], note: string): Promise<EditedFile> {
    return this.serial(() => this.put(editFile({ json: this.json, version: this.version, ...(this.origins ? { origins: this.origins } : {}) }, edits), note))
  }

  /** Capture the pre-edit file inside the queue. The viewer reloads into a new SceneFile after adding a model. */
  addModel(object: SceneObject, note: string) {
    return this.serial(async () => {
      const { json, version, origins } = this
      const before = editFile({ json, version, ...(origins ? { origins } : {}) }, [])
      const after = await this.put(editFile({ json, version, ...(origins ? { origins } : {}) },
        [edits.addObject(null, object)]), note)
      return (current: SceneFile, readText: () => Promise<string>) => current.serial(async () => {
        if (current.deps.asset.id !== this.deps.asset.id || await readText() !== after.text) return false
        if (serializeV3(current.json as SceneDocV3) !== after.text) return false
        await current.put(before, note)
        current.origins = origins
        return true
      })
    })
  }

  /** Write `next` as it is, in the file's version (a change the edits do not cover: a version 1 / 2 camera, a clip file). */
  replace(next: (json: unknown) => unknown, note: string): Promise<EditedFile> {
    return this.serial(() => {
      const json = next(this.json)
      return this.put({ json, version: this.version, upgraded: false, text: this.version === 3 ? serializeV3(json as SceneDocV3) : serializeJson(json) }, note)
    })
  }

  /** The file on disk says what this viewer has or wrote (its own change, not someone else's). */
  isOwn(text: string): boolean {
    if (this.texts.includes(text)) return true
    try { return JSON.stringify(JSON.parse(text)) === JSON.stringify(this.json) } catch { return false }
  }

  private async put(r: EditedFile, note: string): Promise<EditedFile> {
    const { shell, asset } = this.deps
    this.texts = [r.text, ...this.texts].slice(0, 8)
    await shell.api.assets.replaceContent(shell.library.id, asset.id, new File([r.text], asset.name, { type: 'application/json' }), note)
    this.json = r.json
    if (r.version !== this.version) this.origins = undefined
    this.version = r.version
    if (r.upgraded && !this.told) { this.told = true; this.deps.onUpgraded?.() }
    return r
  }

  private serial<R>(fn: () => Promise<R>): Promise<R> {
    const p = this.queue.then(fn, fn)
    this.queue = p.catch(() => undefined)
    return p
  }
}
