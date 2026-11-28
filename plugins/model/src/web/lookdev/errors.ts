/**
 * One sentence for a LookDev that could not be used (ADR-075 §3, §5): which file, which field or line, and why —
 * in the page language. Nothing falls back to another preset.
 */
import { LookdevError } from '../../shared/lookdev/format'
import { LookdevDocError, LookdevFileError } from './catalog'
import { ShaderFileError } from './glsl'
import type { Key, T } from '../i18n'

function reason(e: LookdevError, tr: T): string {
  const d = Object.fromEntries(Object.entries(e.detail).map(([k, v]) => [k, String(v)]))
  return tr(`ld.err.${e.code}` as Key, d)
}

export function describeLookdevError(e: unknown, tr: T): string {
  if (e instanceof LookdevDocError) return tr('ld.err.doc', { file: e.source, field: e.problem.field || tr('ld.err.root'), reason: reason(e.problem, tr) })
  if (e instanceof LookdevError) return tr('ld.err.doc', { file: '', field: e.field || tr('ld.err.root'), reason: reason(e, tr) })
  if (e instanceof LookdevFileError) return tr(`ld.err.file.${e.reason}` as Key, { file: e.file, status: e.status ?? '' })
  if (e instanceof ShaderFileError) return tr(`ld.err.shader.${e.code}` as Key, { file: e.file, line: e.line ?? '?', reason: e.reason })
  return (e as Error)?.message ?? String(e)
}
