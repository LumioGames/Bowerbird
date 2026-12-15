/**
 * What to say when a scene cannot be shown or rendered (its document, a member, its look), in the shell's language,
 * and whether trying again can help — registered with the kit's failures (`registerFailureKind`), so the viewer,
 * thumbnails and renders say them as everything else. A scene that does not check, or a look of its own that does
 * not resolve, gives the same answer next time; a member that did not load is tried again when its loader says so.
 * A member of a version 3 file is an object (「物体」 and its path), one of version 1 or 2 a member (「成员」).
 */
import { registerFailureKind, type FailureText } from '@bowerbird/three-kit/web/failure'
import { SceneDocError, SceneMemberError } from './three/scene-load'
import { SceneLookDocError } from './lookdev/catalog'
import { SceneError } from '../shared/scene/format'
import { SceneFormatError } from '../shared/v3/errors'
import type { Key, T } from './i18n'

export { describeFailure, LookSettingsError, NoWebGLError, RenderFailure, toRenderFailure } from '@bowerbird/three-kit/web/failure'
export type { FailureText } from '@bowerbird/three-kit/web/failure'

function sceneReason(e: SceneError, tr: T): string {
  const d = Object.fromEntries(Object.entries(e.detail).map(([k, v]) => [k, String(v)]))
  return tr(`scene.err.${e.code}` as Key, d)
}

export function describeSceneError(e: SceneDocError | SceneMemberError | SceneError, tr: T): string {
  if (e instanceof SceneDocError) {
    return tr('scene.err.doc', { file: e.source, field: e.problem.field || tr('ld.err.root'), reason: sceneReason(e.problem, tr) })
  }
  if (e instanceof SceneError) {
    return tr('scene.err.doc', { file: '', field: e.field || tr('ld.err.root'), reason: sceneReason(e, tr) })
  }
  return tr(`scene.err.${e.object ? 'object' : 'member'}.${e.code}` as Key, {
    scene: e.scene, member: e.member, file: e.file, path: e.path, detail: e.detail
  })
}

export class SceneContextLost extends Error {}

type SceneFailure = SceneContextLost | SceneDocError | SceneMemberError | SceneError | SceneLookDocError | SceneFormatError

function isSceneFailure(e: unknown): e is SceneFailure {
  return e instanceof SceneContextLost || e instanceof SceneDocError || e instanceof SceneMemberError || e instanceof SceneError || e instanceof SceneLookDocError || e instanceof SceneFormatError
}

function describeScene(e: SceneFailure, tr: T): FailureText {
  if (e instanceof SceneContextLost) return { title: tr('scene.err.contextLost'), detail: '' }
  // the sentence again in `tr`'s language (the error keeps the one it was made with as its message)
  if (e instanceof SceneLookDocError) return { title: tr('scene.err.title'), detail: new SceneLookDocError(e.source, e.problem, tr).message }
  // a version 3 file that does not check: the reader's sentence (it names the file, the object and the field)
  if (e instanceof SceneFormatError) return { title: tr('scene.err.title'), detail: e.message }
  return { title: tr('scene.err.title'), detail: describeSceneError(e, tr) }
}

function retryableScene(e: SceneFailure): boolean {
  if (e instanceof SceneContextLost) return true
  // the render worker calls without a shell: a scene taken before the page's components remembered one
  // (lookdev/shell.ts) loads once they have
  if (e instanceof SceneMemberError) return e.code === 'noShell' ? true : e.retryable
  return false
}

registerFailureKind({
  is: isSceneFailure,
  describe: (e, tr) => describeScene(e as SceneFailure, tr as T),
  retryable: e => retryableScene(e as SceneFailure)
})
