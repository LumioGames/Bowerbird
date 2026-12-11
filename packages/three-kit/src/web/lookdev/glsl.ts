/**
 * GLSL files of a LookDev (ADR-075 §5, §6): read the uniforms a file declares and the signature of its entry
 * function, check them against the document, and wrap the file in the plugin's own shader code. Compile errors
 * are reported with the file's own line numbers (the plugin's lines do not count).
 */
import * as THREE from 'three'
import type { Params, ParamValue } from '../../shared/lookdev/format'

export class ShaderFileError extends Error {
  constructor(readonly file: string, readonly line: number | null, readonly reason: string, readonly code: 'compile' | 'entry' | 'uniform' | 'param' | 'missingParam' | 'type') {
    super(`${file}${line ? ':' + line : ''}: ${reason}`)
    this.name = 'ShaderFileError'
  }
}

/** Remove comments, keeping line breaks so positions still count lines. */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
}

export interface UniformDecl { type: string; name: string; array: number | null; line: number }

/** `uniform <type> <name>[n];` declarations, in order. */
export function uniformsOf(src: string): UniformDecl[] {
  const clean = stripComments(src)
  const out: UniformDecl[] = []
  const re = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) {
    const line = clean.slice(0, m.index).split('\n').length
    for (const part of m[2]!.split(',')) {
      const mm = /^\s*(\w+)\s*(?:\[\s*(\d+)\s*\])?\s*$/.exec(part)
      if (mm) out.push({ type: m[1]!, name: mm[1]!, array: mm[2] ? Number(mm[2]) : null, line })
    }
  }
  return out
}

export interface Signature { ret: string; params: Array<{ type: string; name: string }>; line: number }

/** The definition of `entry` (not a prototype), or null. */
export function signatureOf(src: string, entry: string): Signature | null {
  const clean = stripComments(src)
  const re = new RegExp(`\\b(\\w+)\\s+${entry}\\s*\\(([^)]*)\\)\\s*\\{`, 'g')
  const m = re.exec(clean)
  if (!m) return null
  const params = m[2]!.trim() === '' || m[2]!.trim() === 'void' ? [] : m[2]!.split(',').map(p => {
    const words = p.trim().split(/\s+/).filter(w => !['in', 'const', 'highp', 'mediump', 'lowp'].includes(w))
    return { type: words[0] ?? '', name: words[1] ?? '' }
  })
  return { ret: m[1]!, params, line: clean.slice(0, m.index).split('\n').length }
}

/** Check the entry takes the fields asked for (by type, in order) and returns `vec3` or `vec4`. */
export function checkEntry(file: string, src: string, entry: string, inputs: string[], fields: Record<string, string>): Signature {
  const sig = signatureOf(src, entry)
  if (!sig) throw new ShaderFileError(file, null, entry, 'entry')
  if (sig.ret !== 'vec3' && sig.ret !== 'vec4') throw new ShaderFileError(file, sig.line, `${entry} → ${sig.ret} (vec3 | vec4)`, 'type')
  const want = inputs.map(i => fields[i])
  if (want.length !== sig.params.length || want.some((t, i) => t !== sig.params[i]!.type)) {
    throw new ShaderFileError(file, sig.line, `${entry}(${sig.params.map(p => p.type).join(', ')}) ≠ (${want.join(', ')})`, 'type')
  }
  return sig
}

/* ───────────── params → uniforms ───────────── */

export type Bound = { kind: 'value'; value: unknown } | { kind: 'texture'; path: string } | { kind: 'light'; from: string }

const SIZE: Record<string, number> = { float: 1, int: 1, bool: 1, vec2: 2, vec3: 3, vec4: 4 }

/**
 * Match a document's params to the file's uniforms: every uniform the file declares needs a value, and every value
 * needs a uniform of a fitting type. Colours (`#RRGGBB`) fill vec3 / vec4; textures fill sampler2D. Returns the
 * bindings by uniform name.
 */
export function bindParams(file: string, src: string, params: Params, defaults: Params = {}): Map<string, { decl: UniformDecl; bound: Bound }> {
  const decls = uniformsOf(src).filter(u => !u.name.startsWith('bb'))
  const out = new Map<string, { decl: UniformDecl; bound: Bound }>()
  const merged: Params = { ...defaults, ...params }
  for (const name of Object.keys(params)) if (!decls.some(d => d.name === name)) throw new ShaderFileError(file, null, name, 'param')
  for (const d of decls) {
    const v = merged[d.name]
    if (v === undefined) throw new ShaderFileError(file, d.line, d.name, 'missingParam')
    out.set(d.name, { decl: d, bound: fit(file, d, v) })
  }
  return out
}

function fit(file: string, d: UniformDecl, v: ParamValue): Bound {
  const bad = () => new ShaderFileError(file, d.line, `${d.name}: ${d.type}`, 'uniform')
  if (d.array !== null) throw bad()
  if (typeof v === 'object' && !Array.isArray(v) && 'texture' in v) { if (d.type !== 'sampler2D') throw bad(); return { kind: 'texture', path: v.texture } }
  if (typeof v === 'object' && !Array.isArray(v) && 'from' in v) return { kind: 'light', from: v.from }
  if (d.type === 'sampler2D') throw bad()
  if (typeof v === 'boolean') { if (d.type !== 'bool') throw bad(); return { kind: 'value', value: v } }
  if (typeof v === 'number') { if (d.type !== 'float' && d.type !== 'int') throw bad(); return { kind: 'value', value: v } }
  if (typeof v === 'string') { if (d.type !== 'vec3' && d.type !== 'vec4') throw bad(); return { kind: 'value', value: v } }
  if (Array.isArray(v)) { if (SIZE[d.type] !== v.length || d.type === 'float') throw bad(); return { kind: 'value', value: v } }
  throw bad()
}

/** A three.js uniform value for a plain param value; colours are converted with `color` (by the shader's space). */
export function uniformValue(type: string, v: unknown, color: (hex: string) => [number, number, number]): unknown {
  if (typeof v === 'string') {
    const c = color(v)
    return type === 'vec4' ? new THREE.Vector4(c[0], c[1], c[2], 1) : new THREE.Vector3(c[0], c[1], c[2])
  }
  if (Array.isArray(v)) {
    if (v.length === 2) return new THREE.Vector2(v[0], v[1])
    if (v.length === 3) return new THREE.Vector3(v[0], v[1], v[2])
    return new THREE.Vector4(v[0], v[1], v[2], v[3])
  }
  return v
}

/* ───────────── compile diagnostics ───────────── */

export interface Wrapped { source: string; userStart: number; file: string }

/**
 * Marks where the file's own code starts inside the plugin's shader, so errors can be mapped back. Nothing before
 * the marker may use `#include` (three expands includes, which would shift the lines).
 */
export const USER_BEGIN = '// ---- bowerbird lookdev: user file begins ----'

/**
 * After a compile, read three's diagnostics for `material` and turn a failure into a `ShaderFileError` with the
 * file's line number. Lines outside the file are reported without a number.
 */
export function shaderError(renderer: THREE.WebGLRenderer, material: THREE.Material, file: string): ShaderFileError | null {
  const props = renderer.properties.get(material) as { currentProgram?: { diagnostics?: { runnable: boolean; fragmentShader: { log: string; prefix: string }; vertexShader: { log: string; prefix: string } } } }
  const d = props.currentProgram?.diagnostics
  if (!d || d.runnable) return null
  const log = d.fragmentShader.log || d.vertexShader.log || 'compile failed'
  const fs = (material as THREE.ShaderMaterial).fragmentShader ?? ''
  const prefixLines = d.fragmentShader.prefix.split('\n').length - 1
  const before = fs.slice(0, fs.indexOf(USER_BEGIN)).split('\n').length
  const m = /ERROR:\s*\d+:(\d+):\s*(.*)/.exec(log)
  if (!m) return new ShaderFileError(file, null, log.trim(), 'compile')
  // final source = '#version 300 es' line + three's prefix + this material's source (no #include before the marker)
  const line = Number(m[1]) - 1 - prefixLines - before
  return new ShaderFileError(file, line > 0 ? line : null, m[2]!.trim(), 'compile')
}
