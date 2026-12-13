/**
 * The messages between the page that runs a model source (`host.ts`) and the sandbox frame's page
 * (`src/server/sandbox/page.ts`, ADR-126). The frame's script is a fixed string and cannot import these types: it uses
 * the same names, and `__tests__/frame-script.test.ts` runs it against them.
 *
 *   frame → host   ready                          the page has loaded and listens
 *   host  → frame  init    { worker }              the worker's script text; the frame keeps a blob: URL of it
 *   host  → frame  run     { id, input, timeoutMs } a new Worker for this input, ended after `timeoutMs`
 *   frame → host   result  { id, outcome }         what that Worker answered, or the frame's own failure
 *   host  → frame  cancel  { id }                  end that Worker; no answer
 *
 * The frame answers a Worker that failed with `code: 'worker'` (`message`: what the browser said, maybe empty) and one
 * that ran out of time with `code: 'timeout'`; the host words both (sandbox/i18n.ts). The frame takes messages only
 * from its parent; the host only from the frame's window. Both post with the target origin `'*'`: the frame's origin
 * is `null`, and the frame cannot know its parent's.
 */
import type { RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'

export interface ReadyMessage { readonly type: 'ready' }
export interface InitMessage { readonly type: 'init'; readonly worker: string }
export interface RunMessage { readonly type: 'run'; readonly id: number; readonly input: RunInput; readonly timeoutMs: number }
export interface ResultMessage { readonly type: 'result'; readonly id: number; readonly outcome: unknown }
export interface CancelMessage { readonly type: 'cancel'; readonly id: number }

/** What the host posts to the frame. */
export type ToFrame = InitMessage | RunMessage | CancelMessage
/** What the frame posts to the host. */
export type FromFrame = ReadyMessage | ResultMessage

/** Error codes the sandbox itself gives (the kernel gives the others). */
export const SANDBOX_CODES = {
  /** The frame did not load, or the worker's script could not be read. */
  sandbox: 'sandbox',
  /** The Worker failed on its own (its `error` event), or what came back was not an outcome. */
  worker: 'worker',
  timeout: 'timeout',
  cancelled: 'cancelled',
  /** Files the source names that could not be read; nothing was run. */
  missingFile: 'missing-file'
} as const

/** A message from the frame, when `data` is one. */
export function fromFrame(data: unknown): FromFrame | null {
  if (data === null || typeof data !== 'object') return null
  const m = data as { type?: unknown; id?: unknown }
  if (m.type === 'ready') return { type: 'ready' }
  if (m.type === 'result' && typeof m.id === 'number') return data as ResultMessage
  return null
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string'
const isNumber = (v: unknown): v is number => typeof v === 'number'
const isNumberOrNull = (v: unknown): boolean => v === null || isNumber(v)
const isVec3 = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every(isNumber)
const isBox = (v: unknown): boolean => isObject(v) && isVec3(v.min) && isVec3(v.max)
const isSite = (v: unknown): boolean => v === null || (isObject(v) && isString(v.file) && isNumber(v.line) && isNumber(v.column))
const arrayOf = (v: unknown, each: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(each)

const KINDS: ReadonlySet<unknown> = new Set(['group', 'part', 'anchor', 'joint'])
const MIMES: ReadonlySet<unknown> = new Set(['image/png', 'image/jpeg', 'image/webp'])

function isMesh(v: unknown): boolean {
  return isObject(v)
    && v.positions instanceof Float32Array && v.normals instanceof Float32Array && v.uvs instanceof Float32Array
    && v.indices instanceof Uint32Array && v.triFace instanceof Uint32Array && v.edges instanceof Float32Array
    && arrayOf(v.faces, f => isObject(f) && arrayOf(f.names, isString) && isNumber(f.step))
    && arrayOf(v.edgeNames, n => arrayOf(n, isString))
}

function isNode(v: unknown): boolean {
  return isObject(v) && isString(v.name) && isString(v.path) && isNumberOrNull(v.parent) && KINDS.has(v.kind)
    && arrayOf(v.matrix, isNumber) && (v.matrix as unknown[]).length === 16
    && (v.mesh === null || isMesh(v.mesh)) && isNumberOrNull(v.material)
    && (v.joint === null || (isObject(v.joint) && (v.joint.kind === 'hinge' || v.joint.kind === 'slide') && isVec3(v.joint.axis)
      && arrayOf(v.joint.range, isNumber)))
}

function isModel(v: unknown): boolean {
  return isObject(v) && isString(v.name) && isObject(v.params) && arrayOf(v.nodes, isNode) && (v.nodes as unknown[]).length > 0
    && arrayOf(v.materials, m => isObject(m) && isString(m.name) && isString(m.color) && isNumber(m.roughness) && isNumber(m.metallic)
      && isNumberOrNull(m.colorImage) && isNumberOrNull(m.normalImage) && typeof m.defined === 'boolean')
    && arrayOf(v.images, i => isObject(i) && isString(i.path) && MIMES.has(i.mime) && i.data instanceof Uint8Array)
    && isBox(v.bounds)
}

const isStep = (v: unknown): boolean => isObject(v) && isNumber(v.index) && isString(v.op) && isString(v.label) && isSite(v.site) && arrayOf(v.parts, isString)

function isError(v: unknown): boolean {
  return isObject(v) && isString(v.code) && isString(v.message) && isSite(v.site) && isNumberOrNull(v.step)
    && (v.names === undefined || arrayOf(v.names, isString)) && (v.closest === undefined || isString(v.closest))
}

/**
 * `data` when it has the shape of a `RunOutcome`, else null. What comes out of the sandbox is checked before anything
 * uses it: a source runs in the same Worker as the kernel and could post something of its own.
 */
export function checkOutcome(data: unknown): RunOutcome | null {
  if (!isObject(data) || !isNumber(data.ms) || !arrayOf(data.steps, isStep)) return null
  if (data.ok === true) {
    return isModel(data.model) && isObject(data.paramsSpec) && arrayOf(data.warnings, isString) ? data as unknown as RunOutcome : null
  }
  if (data.ok === false) return isError(data.error) ? data as unknown as RunOutcome : null
  return null
}
