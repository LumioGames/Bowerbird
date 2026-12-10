/**
 * Tuning a preset in the panel (ADR-075 §9): the controls are made from what the preset contains — its lights,
 * its shading parameters, each post step or the engine preset's values, its background — and every change is an
 * edit of the preset's JSON. Adding or removing steps, their order and shader files are changed in the file.
 */
import { PRESET_VALUES, type Light, type LookdevDoc, type PostStep, type Vec3 } from '../../shared/lookdev/format'
import type { Key, T } from '../i18n'

export type Path = Array<string | number>

export type Control =
  | { kind: 'number'; path: Path; label: string; value: number; min: number; max: number; step: number; format?: 'ev' | 'deg' }
  | { kind: 'text-number'; path: Path; label: string; value: number }
  | { kind: 'color'; path: Path; label: string; value: string; aria?: string }
  | { kind: 'bool'; path: Path; label: string; value: boolean }
  | { kind: 'enum'; path: Path; label: string; value: string; options: Array<{ value: string; label: string }> }
  | { kind: 'dir'; path: Path; label: string; value: Vec3 }
  | { kind: 'vec'; path: Path; label: string; value: number[] }
  | { kind: 'info'; label: string; value: string }

export interface ControlGroup { id: string; title: string; enabled?: { path: Path; value: boolean }; controls: Control[] }

/* ───────────── editing the JSON ───────────── */

export function getAt(raw: unknown, path: Path): unknown {
  let cur: unknown = raw
  for (const k of path) { if (cur === null || typeof cur !== 'object') return undefined; cur = (cur as Record<string | number, unknown>)[k] }
  return cur
}

/**
 * The shadow settings (`{ size, extent, center }`, ADR-113) of the lights whose shadow was switched off in an edited
 * copy, by light id: switching it on again brings them back instead of a bare `true`. Kept with each copy `setAt`
 * makes from it, so other edits in between do not lose them.
 */
const offShadows = new WeakMap<object, Map<string, unknown>>()

/** `['lights', i, 'shadow']` set to a switch: off keeps a settings object, on brings it back. */
function shadowSwitch(raw: Record<string | number, unknown>, root: object, path: Path, value: unknown): unknown {
  if (typeof value !== 'boolean' || path.length !== 3 || path[0] !== 'lights' || typeof path[1] !== 'number' || path[2] !== 'shadow') return value
  const light = getAt(raw, path.slice(0, 2)) as Record<string, unknown> | undefined
  const key = String(light?.id ?? path[1])
  const kept = offShadows.get(root) ?? new Map<string, unknown>()
  const was = light?.shadow
  if (!value && was !== null && typeof was === 'object') kept.set(key, structuredClone(was))
  if (value && kept.has(key)) { const back = kept.get(key); kept.delete(key); offShadows.set(root, kept); return back }
  if (kept.size) offShadows.set(root, kept)
  return value
}

/** A copy of `raw` with `value` at `path` (objects and arrays on the way are created as needed). */
export function setAt<R extends Record<string, unknown>>(raw: R, path: Path, value: unknown): R {
  const root = structuredClone(raw) as Record<string | number, unknown>
  const kept = offShadows.get(raw)
  if (kept) offShadows.set(root, new Map(kept))
  value = shadowSwitch(raw, root, path, value)
  let cur: Record<string | number, unknown> = root
  path.forEach((k, i) => {
    if (i === path.length - 1) { cur[k] = value; return }
    let next = cur[k]
    if (next === null || typeof next !== 'object') { next = typeof path[i + 1] === 'number' ? [] : {}; cur[k] = next }
    cur = next as Record<string | number, unknown>
  })
  return root as R
}

/* ───────────── controls from a document ───────────── */

const TONES = (tr: T) => [
  { value: 'aces', label: 'ACES' }, { value: 'agx', label: 'AgX' }, { value: 'neutral', label: tr('toneNeutral') },
  { value: 'reinhard', label: 'Reinhard' }, { value: 'none', label: tr('none') }
]

function lightGroup(l: Light, i: number, tr: T): ControlGroup {
  const p = (k: string): Path => ['lights', i, k]
  const title = l.type === 'environment' ? tr('ld.light.environment') : l.id === 'key' && l.type === 'sun' ? tr('keyLight') : `${tr(`ld.light.${l.type}` as Key)} · ${l.id}`
  const c: Control[] = []
  switch (l.type) {
    case 'environment':
      c.push({ kind: 'number', path: p('rotation'), label: tr('rotate'), value: l.rotation, min: 0, max: 360, step: 1, format: 'deg' })
      c.push({ kind: 'number', path: p('strength'), label: tr('ld.strength'), value: l.strength, min: 0, max: 4, step: 0.05 })
      break
    case 'hemisphere':
      c.push({ kind: 'color', path: p('sky'), label: tr('ld.sky'), value: l.sky })
      c.push({ kind: 'color', path: p('ground'), label: tr('ld.ground'), value: l.ground })
      c.push({ kind: 'number', path: p('strength'), label: tr('ld.strength'), value: l.strength, min: 0, max: 4, step: 0.01 })
      break
    case 'sun':
      c.push({ kind: 'dir', path: p('direction'), label: tr('lightDir'), value: l.direction })
      c.push({ kind: 'bool', path: p('shadow'), label: tr('shadow'), value: l.shadow })
      c.push({ kind: 'color', path: p('color'), label: tr('color'), value: l.color })
      c.push({ kind: 'number', path: p('strength'), label: tr('ld.strength'), value: l.strength, min: 0, max: 10, step: 0.05 })
      break
    case 'point':
    case 'spot':
      c.push({ kind: 'vec', path: p('position'), label: tr('ld.position'), value: l.position })
      if (l.type === 'spot') c.push({ kind: 'dir', path: p('direction'), label: tr('lightDir'), value: l.direction })
      c.push({ kind: 'bool', path: p('shadow'), label: tr('shadow'), value: l.shadow })
      c.push({ kind: 'color', path: p('color'), label: tr('color'), value: l.color })
      c.push({ kind: 'number', path: p('power'), label: tr('ld.power'), value: l.power, min: 0, max: 5000, step: 10 })
      break
  }
  return { id: `light:${i}`, title, enabled: l.type === 'environment' ? undefined : { path: p('enabled'), value: l.enabled }, controls: c }
}

function stepGroup(s: PostStep, i: number, tr: T): ControlGroup {
  const p = (k: string): Path => ['post', 'steps', i, k]
  const c: Control[] = []
  switch (s.type) {
    case 'antialias':
      c.push({ kind: 'enum', path: p('samples'), label: tr('ld.samples'), value: String(s.samples), options: ['0', '2', '4', '8'].map(v => ({ value: v, label: v === '0' ? tr('none') : `${v}×` })) })
      c.push({ kind: 'bool', path: p('fxaa'), label: 'FXAA', value: s.fxaa })
      break
    case 'bloom':
      c.push({ kind: 'number', path: p('threshold'), label: tr('ld.threshold'), value: s.threshold, min: 0, max: 2, step: 0.01 })
      c.push({ kind: 'number', path: p('strength'), label: tr('ld.strength'), value: s.strength, min: 0, max: 2, step: 0.01 })
      c.push({ kind: 'number', path: p('radius'), label: tr('ld.radius'), value: s.radius, min: 1, max: 256, step: 1 })
      c.push({ kind: 'number', path: p('scale'), label: tr('ld.scale'), value: s.scale, min: 0.1, max: 1, step: 0.05 })
      break
    case 'exposure': c.push({ kind: 'number', path: p('ev'), label: tr('exposure'), value: s.ev, min: -3, max: 3, step: 0.1, format: 'ev' }); break
    case 'tonemap': c.push({ kind: 'enum', path: p('mode'), label: tr('tone'), value: s.mode, options: TONES(tr) }); break
    case 'color':
      c.push({ kind: 'number', path: p('contrast'), label: tr('ld.contrast'), value: s.contrast, min: 0, max: 2, step: 0.01 })
      c.push({ kind: 'number', path: p('saturation'), label: tr('ld.saturation'), value: s.saturation, min: 0, max: 2, step: 0.01 })
      break
    case 'lut': c.push({ kind: 'info', label: tr('ld.file'), value: s.file }, { kind: 'number', path: p('strength'), label: tr('ld.strength'), value: s.strength, min: 0, max: 1, step: 0.01 }); break
    case 'vignette':
      c.push({ kind: 'number', path: p('strength'), label: tr('ld.strength'), value: s.strength, min: 0, max: 1, step: 0.01 })
      c.push({ kind: 'number', path: p('radius'), label: tr('ld.radius'), value: s.radius, min: 0, max: 1, step: 0.01 })
      c.push({ kind: 'color', path: p('color'), label: tr('color'), value: s.color })
      break
    case 'sharpen': c.push({ kind: 'number', path: p('edge'), label: tr('ld.edge'), value: s.edge, min: 0, max: 2, step: 0.01 }); break
    case 'shader': c.push({ kind: 'info', label: tr('ld.file'), value: s.shader.file }, ...paramControls(s.params, ['post', 'steps', i, 'params'])); break
    case 'part': c.push({ kind: 'info', label: tr('ld.part'), value: s.part }, ...paramControls(s.params, ['post', 'steps', i, 'params'])); break
  }
  return { id: `step:${i}`, title: tr(`ld.step.${s.type}` as Key), enabled: { path: p('enabled'), value: s.enabled }, controls: c }
}

/** Controls for shader params: numbers, colours, switches, vectors; textures and light bindings are only shown. */
function paramControls(params: Record<string, unknown>, base: Path): Control[] {
  const out: Control[] = []
  for (const [k, v] of Object.entries(params)) {
    const path = [...base, k]
    if (typeof v === 'number') out.push({ kind: 'text-number', path, label: k, value: v })
    else if (typeof v === 'boolean') out.push({ kind: 'bool', path, label: k, value: v })
    else if (typeof v === 'string') out.push({ kind: 'color', path, label: k, value: v })
    else if (Array.isArray(v)) out.push({ kind: 'vec', path, label: k, value: v as number[] })
    else if (v && typeof v === 'object' && 'texture' in v) out.push({ kind: 'info', label: k, value: String((v as { texture: string }).texture) })
    else if (v && typeof v === 'object' && 'from' in v) out.push({ kind: 'info', label: k, value: '→ ' + String((v as { from: string }).from) })
  }
  return out
}

function presetGroup(doc: LookdevDoc, tr: T): ControlGroup | null {
  if (!('preset' in doc.post)) return null
  const spec = PRESET_VALUES[doc.post.preset]
  const c: Control[] = []
  for (const [k, s] of Object.entries(spec)) {
    const path: Path = ['post', 'values', k]
    const v = doc.post.values[k]
    if (s.kind === 'boolean') c.push({ kind: 'bool', path, label: k, value: v === true })
    else if (s.kind === 'color') c.push({ kind: 'color', path, label: k, value: String(v) })
    else if (s.kind === 'enum') c.push({ kind: 'enum', path, label: k, value: String(v), options: s.enum!.map(x => ({ value: x, label: x })) })
    else c.push({ kind: 'text-number', path, label: k, value: Number(v) })
  }
  return { id: 'preset', title: tr('ld.presetValues', { preset: doc.post.preset }), controls: c }
}

function backgroundGroup(doc: LookdevDoc, tr: T): ControlGroup {
  const b = doc.background
  const options = [{ value: 'environment', label: tr('bgEnv') }, { value: 'color', label: tr('bgColor') }, { value: 'transparent', label: tr('bgNone') }]
  if (b.type === 'shader') options.push({ value: 'shader', label: tr('ld.bgShader') })
  const c: Control[] = [{ kind: 'enum', path: ['background', 'type'], label: tr('background'), value: b.type, options }]
  if (b.type === 'color') c.push({ kind: 'color', path: ['background', 'color'], label: tr('color'), value: b.color, aria: tr('bgColorPick') })
  if (b.type === 'environment') {
    c.push({ kind: 'number', path: ['background', 'blur'], label: tr('ld.blur'), value: b.blur, min: 0, max: 1, step: 0.01 })
    c.push({ kind: 'number', path: ['background', 'opacity'], label: tr('ld.opacity'), value: b.opacity, min: 0, max: 1, step: 0.01 })
    c.push({ kind: 'color', path: ['background', 'color'], label: tr('color'), value: b.color, aria: tr('bgColorPick') })
  }
  if (b.type === 'shader') c.push({ kind: 'info', label: tr('ld.file'), value: 'file' in b.shader ? b.shader.file : b.shader.part }, ...paramControls(b.params, ['background', 'params']))
  return { id: 'background', title: tr('background'), controls: c }
}

/** Everything the panel shows for a preset, in order: lights, shading, post, background. */
export function controlsOf(doc: LookdevDoc, tr: T): ControlGroup[] {
  const out: ControlGroup[] = doc.lights.map((l, i) => lightGroup(l, i, tr))
  const sh = doc.shading.default
  if (sh.shader !== 'pbr' && sh.shader !== 'unlit') {
    const name = 'file' in sh.shader ? sh.shader.file : sh.shader.part
    out.push({ id: 'shading', title: tr('ld.shading'), controls: [{ kind: 'info', label: tr('ld.file'), value: name }, ...paramControls(sh.params, ['shading', 'default', 'params'])] })
  }
  if (doc.resolution) {
    const r = doc.resolution
    const c: Control[] = []
    if ('height' in r) c.push({ kind: 'number', path: ['resolution', 'height'], label: tr('ld.resHeight'), value: r.height, min: 32, max: 2160, step: 1 })
    else c.push({ kind: 'number', path: ['resolution', 'scale'], label: tr('ld.resScale'), value: r.scale, min: 0.1, max: 2, step: 0.05 })
    c.push({
      kind: 'enum', path: ['resolution', 'filter'], label: tr('ld.resFilter'), value: r.filter,
      options: [{ value: 'linear', label: tr('ld.filter.linear') }, { value: 'nearest', label: tr('ld.filter.nearest') }]
    })
    out.push({
      id: 'resolution',
      title: tr('ld.resolution'),
      enabled: { path: ['resolution', 'enabled'], value: r.enabled },
      controls: c
    })
  }
  if ('steps' in doc.post) doc.post.steps.forEach((s, i) => out.push(stepGroup(s, i, tr)))
  const pg = presetGroup(doc, tr)
  if (pg) out.push(pg)
  out.push(backgroundGroup(doc, tr))
  return out
}

/**
 * Switching the background type keeps what the other type needs filled in (a colour, an opacity), so the edited
 * document stays valid.
 */
export function setBackgroundType(raw: Record<string, unknown>, type: string): Record<string, unknown> {
  const prev = (raw.background ?? {}) as Record<string, unknown>
  const color = typeof prev.color === 'string' ? prev.color : '#2A2C31'
  const next: Record<string, unknown> = type === 'color' ? { type, color } : type === 'transparent' ? { type } : type === 'environment' ? { type, opacity: 1, blur: 0.5, strength: 1, color } : prev
  return { ...structuredClone(raw), background: next }
}

/** Use a library HDR as the preset's environment (the panel's「资产库」list): `/path` is from the library root. */
export function withHdr(raw: Record<string, unknown>, libraryPath: string): Record<string, unknown> {
  const lights = Array.isArray(raw.lights) ? structuredClone(raw.lights) as Array<Record<string, unknown>> : []
  const i = lights.findIndex(l => l.type === 'environment')
  const hdr = '/' + libraryPath.replace(/^\/+/, '')
  if (i >= 0) lights[i] = { ...lights[i], hdr }
  else lights.unshift({ id: 'env', type: 'environment', hdr, strength: 1, rotation: 0 })
  return { ...structuredClone(raw), lights }
}

/** The environment HDR the preset uses now (library path or `builtin:…`). */
export function hdrOf(doc: LookdevDoc): string | null {
  const l = doc.lights.find(x => x.type === 'environment')
  return l && l.type === 'environment' ? l.hdr : null
}
