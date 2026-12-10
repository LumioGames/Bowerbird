/**
 * What to say when a model cannot be shown or rendered, in the shell's language, and whether trying again can
 * help. The viewer shows `describeFailure`; the render worker gets `toRenderFailure` thrown at it (the shell's
 * convention: an error with `message` and `retryable`, submitted as `RenderResultFields.error` / `retryable`).
 * Only a failed fetch is retryable: a file that does not decode, a Draco mesh, or a browser without WebGL give the
 * same answer next time, so the pipeline must not retry them forever. The same holds for the look a thumbnail is
 * drawn with (ADR-114): a scene's own look that does not resolve, a folder listed twice in `lookdevByFolder`, a
 * LookDev or shader that does not check — fixing any of them changes the thumbnail's cache key, which renders again.
 */
import { ModelLoadError } from './three/load'
import { SceneDocError, SceneMemberError } from './three/scene-load'
import { LookdevDocError, LookdevFileError, SceneLookDocError } from './lookdev/catalog'
import { describeLookdevError } from './lookdev/errors'
import { ShaderFileError } from './lookdev/glsl'
import { SceneError } from '../shared/scene/format'
import { PreviewLookError } from '../shared/preview-look'
import type { Key, T } from './i18n'

/** The browser has no usable WebGL (disabled, blocked, or no GPU). */
export class NoWebGLError extends Error {
  readonly retryable = false
  constructor() { super('WebGL is not available'); this.name = 'NoWebGLError' }
}

/** A render came out with nothing in it: the file has no mesh and no bones to draw (ADR-087). Never retried. */
export class BlankRenderError extends Error {
  readonly retryable = false
  constructor() { super('nothing was drawn'); this.name = 'BlankRenderError' }
}

/**
 * A thumbnail or summary could not learn which look to draw with (ADR-114): the render worker gave no shell and the
 * page has none, or the library's settings could not be read. Never drawn in the built-in studio instead — the server
 * keyed the task by those settings — so it is tried again.
 */
export class LookSettingsError extends Error {
  readonly retryable = true
  constructor(readonly reason: 'noShell' | 'read', readonly detail = '') {
    super(reason === 'noShell' ? 'no shell to read the library settings with' : `library settings unreadable: ${detail}`)
    this.name = 'LookSettingsError'
  }
}

/** `raw`: the detail is the loader's own message (shown in monospace), not one of ours. */
export interface FailureText { title: string; detail: string | null; raw?: boolean }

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
  return tr(`scene.err.member.${e.code}` as Key, {
    scene: e.scene, member: e.member, file: e.file, path: e.path, detail: e.detail
  })
}

/** A LookDev that cannot be used: its document, a file it names, or a shader (described as the viewer does). */
type LookFailure = LookdevDocError | LookdevFileError | ShaderFileError

function isLookFailure(e: unknown): e is LookFailure {
  return e instanceof LookdevDocError || e instanceof LookdevFileError || e instanceof ShaderFileError
}

export function describeFailure(e: unknown, tr: T): FailureText {
  if (e instanceof NoWebGLError) return { title: tr('noWebgl'), detail: tr('noWebglHint') }
  if (e instanceof BlankRenderError) return { title: tr('blank'), detail: null }
  if (e instanceof SceneDocError || e instanceof SceneMemberError || e instanceof SceneError) {
    return { title: tr('scene.err.title'), detail: describeSceneError(e, tr) }
  }
  // the sentence again in `tr`'s language (the error keeps the one it was made with as its message)
  if (e instanceof SceneLookDocError) return { title: tr('scene.err.title'), detail: new SceneLookDocError(e.source, e.problem, tr).message }
  if (e instanceof PreviewLookError) return { title: tr('lookFailed'), detail: tr(`look.err.${e.code}`, e.detail) }
  if (e instanceof LookSettingsError) return { title: tr('lookFailed'), detail: e.reason === 'noShell' ? tr('look.err.noShell') : tr('look.err.settings', { reason: e.detail }) }
  if (isLookFailure(e)) return { title: tr('lookFailed'), detail: describeLookdevError(e, tr) }
  if (e instanceof ModelLoadError) {
    switch (e.reason) {
      case 'draco': return { title: tr('draco'), detail: null }
      case 'ktx2': return { title: tr('ktx2'), detail: null }
      case 'missing': return { title: tr('loadFailed'), detail: tr('missingNote', { name: e.names.join(tr('listSep')) }) }
      case 'fbxArrays': return { title: tr('decodeFailed'), detail: tr('fbxArrays') }
      case 'notModel': return { title: tr('decodeFailed'), detail: tr('notModel', { name: e.names[0] ?? '' }) }
      case 'network': return { title: tr('loadFailed'), detail: e.message || null, raw: true }
      default: return { title: e.kind === 'unsupported' ? tr('unsupportedModel') : tr('decodeFailed'), detail: e.message || null, raw: true }
    }
  }
  return { title: tr('decodeFailed'), detail: (e as Error)?.message ?? String(e), raw: true }
}

/** The error the render worker receives: one sentence (title, then detail) and whether to retry. */
export class RenderFailure extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); this.name = 'RenderFailure' }
}

/** Whether trying the same render again can give another answer. */
function retryableFailure(e: unknown): boolean {
  if (e instanceof NoWebGLError || e instanceof BlankRenderError || e instanceof SceneDocError || e instanceof SceneError) return false
  if (e instanceof SceneLookDocError || e instanceof PreviewLookError || e instanceof LookdevDocError || e instanceof ShaderFileError) return false
  // a LookDev file that is not there, or a plugin that is not installed, is no fetch that failed: only HTTP is retried
  if (e instanceof LookdevFileError) return e.reason === 'http'
  // the render worker calls without a shell: a scene taken before the page's model components remembered one
  // (lookdev/shell.ts) loads once they have
  if (e instanceof SceneMemberError && e.code === 'noShell') return true
  // settings not read (LookSettingsError) and anything unknown: try again
  if (e instanceof SceneMemberError || e instanceof ModelLoadError) return e.retryable
  return true
}

/** One of ours, with a title and a detail (anything else is said by its own message). */
function isStructured(e: unknown): boolean {
  return e instanceof ModelLoadError || e instanceof NoWebGLError || e instanceof BlankRenderError || e instanceof SceneDocError ||
    e instanceof SceneMemberError || e instanceof SceneError || e instanceof SceneLookDocError || e instanceof PreviewLookError ||
    e instanceof LookSettingsError || isLookFailure(e)
}

export function toRenderFailure(e: unknown, tr: T): RenderFailure {
  const { title, detail } = describeFailure(e, tr)
  const message = isStructured(e) ? (detail ? `${title}: ${detail}` : title) : (detail ?? title)
  return new RenderFailure(message, retryableFailure(e))
}
