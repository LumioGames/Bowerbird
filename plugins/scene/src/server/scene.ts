/**
 * Server-side handler for 3D scene files (`*.scene.json`): identifies them ahead of `bowerbird.doc`, reads a file of
 * any version into objects with components (shared/read.ts), probes what it holds, reports library-path `source`
 * relations to every file it uses (models, animation files, the looks it names and the files those use), and
 * reports the same files as `renderInputs` (so a thumbnail re-renders when any of them changes).
 *
 * The look is checked here the way the viewer composes it: the global look for the default camera, and once more
 * for every camera that carries a `volume` (that is the look a shot from it gets). Errors name the file, the object
 * and the field.
 */
import fs from 'node:fs/promises'
import type { AssetFile, FileRef, FormatHandler, MatchResult, ProbeResult, RenderInput, SettingsReader, PluginContext } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE, isScenePath, sceneBadge, SceneError } from '../shared/scene/format.js'
import { SceneLookError, composeLookdev } from '../shared/scene/compose.js'
import { parseSceneBase } from '../shared/scene/base.js'
import { readScene, sceneVersion, type ReadScene } from '../shared/read.js'
import type { ComponentDecl } from '../shared/v3/components.js'
import { volumeLook, globalVolume, type VolumeLook } from '../shared/v3/look.js'
import { indexObjects, type SceneIndex } from '../shared/v3/paths.js'
import { parseSetPath } from '../shared/v3/setpath.js'
import type { SceneDocV3, SetValue } from '../shared/v3/types.js'
import { LookdevError, checkLookdev, referencedFiles, resolvePath, type LookdevDoc } from '@bowerbird/three-kit/shared/lookdev/format'
import { isBuiltinId, builtinJson } from '@bowerbird/three-kit/shared/lookdev/builtin'
import { previewSettingValues, renderInputs as lookdevRenderInputs, thumbnailMode } from '@bowerbird/three-kit/server/render-inputs'

type Obj = Record<string, unknown>

/** Maximum size of a `*.scene.json` file read on the server (4 MiB). */
export const MAX_SCENE_BYTES = 4 * 1024 * 1024

function looksLikeText(head: Uint8Array): boolean {
  if (head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))) return true
  const n = Math.min(head.length, 8192)
  for (let i = 0; i < n; i++) if (head[i] === 0) return false
  return true
}

export async function matchScene(file: FileRef): Promise<MatchResult | null> {
  if (file.bundle || !isScenePath(file.name)) return null
  if (!looksLikeText(file.head)) return null
  return { format: FORMAT_SCENE, confidence: 1 }
}

export async function readSceneText(asset: Pick<AssetFile, 'absPath' | 'name' | 'read'>): Promise<string> {
  let bytes: Uint8Array
  try {
    const st = await fs.stat(asset.absPath)
    if (st.size > MAX_SCENE_BYTES) throw new Error(`${asset.name} 超过大小上限（${MAX_SCENE_BYTES} 字节）`)
    bytes = new Uint8Array(await fs.readFile(asset.absPath))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') bytes = await asset.read()
    else throw e
  }
  if (bytes.byteLength > MAX_SCENE_BYTES) throw new Error(`${asset.name} 超过大小上限（${MAX_SCENE_BYTES} 字节）`)
  return new TextDecoder('utf-8').decode(bytes)
}

/** The file as JSON, or a sentence that names the file. */
export function parseSceneJson(scenePath: string, text: string): unknown {
  try { return JSON.parse(text) } catch (e) { throw new Error(`${scenePath} 不是合法的 JSON（${(e as Error).message}）`) }
}

/**
 * Read any version; every failure is one sentence that names the file. Version 3 errors already do; the version 1 / 2
 * checker's are `field: code`, so the file goes in front.
 */
export function readSceneFile(json: unknown, scenePath: string, opts: Parameters<typeof readScene>[2] = {}): ReadScene {
  try { return readScene(json, scenePath, opts) } catch (e) {
    if (e instanceof SceneError) throw new Error(`${scenePath}：${e.message}`)
    throw e
  }
}

/* ───────────── bases ───────────── */

/** The base LookDev document a `volume.lookdev` string names, as raw JSON; null when it is not there (or names a plugin's preset). */
export type BaseRaws = (base: string) => Obj | null

/** The library path of a base, or null when it names none or a built-in / plugin preset. */
export function basePath(scenePath: string, base: string): string | null {
  const b = parseSceneBase(scenePath, base)
  return b.kind === 'library' ? b.path || null : null
}

/** What a base string stands for without reading the library: a built-in's document. */
export function builtinRaw(scenePath: string, base: string): Obj | null {
  const b = parseSceneBase(scenePath, base)
  if (b.kind !== 'builtin') return null
  const id = b.id.slice('builtin:'.length)
  return isBuiltinId(id) ? builtinJson(id, id) : null
}

/** `volume.lookdev` strings the scene writes, global first, then each camera's, once each. */
export function lookBases(index: SceneIndex): Array<{ base: string; object: string }> {
  const out: Array<{ base: string; object: string }> = []
  const seen = new Set<string>()
  const add = (path: string): void => {
    const base = index.get(path)?.object.components?.volume?.lookdev
    if (base !== undefined && !seen.has(base)) { seen.add(base); out.push({ base, object: path }) }
  }
  const g = globalVolume(index)
  if (g) add(g.path)
  for (const p of index.order) if (index.get(p)!.object.components?.camera) add(p)
  return out
}

/* ───────────── the look ───────────── */

/** Cameras the look is composed for: the default camera (or none) and each camera that has a volume. */
export function lookCameras(doc: SceneDocV3, index: SceneIndex): Array<string | null> {
  const out: Array<string | null> = [doc.defaults?.camera ? index.resolve(doc.defaults.camera).path : null]
  for (const p of index.order) {
    const o = index.get(p)!.object
    if (o.components?.camera && o.components.volume && !out.includes(p)) out.push(p)
  }
  return out
}

interface Composed { doc: LookdevDoc; at: string; look: VolumeLook }

/** Light types that have no position (a `position` written on one is a LookDev error). */
const POSITIONLESS: readonly string[] = ['environment', 'hemisphere', 'sun']

/**
 * A light object under a camera's own look is an added light, and `volumeLook` then writes the object's position on
 * it; environment, hemisphere and sun lights have none, so the position is dropped from those (their type is the one
 * the scene writes, else the base's light of the same name).
 */
function withoutPositionlessPositions(look: VolumeLook, raw: Obj): VolumeLook {
  const baseLights = Array.isArray(raw.lights) ? (raw.lights as Obj[]) : []
  const lights = look.lights.map(l => {
    const type = (l.type as string | undefined) ?? (baseLights.find(b => b.id === l.id)?.type as string | undefined)
    if (type && POSITIONLESS.includes(type) && 'position' in l) { const { position: _p, ...rest } = l; return rest as typeof l }
    return l
  })
  return { ...look, lights }
}

/** The composed, checked look of one camera (null: none, or its base is not available). Throws a `SceneLookError` / `LookdevError` carrying `look` as `.look`. */
function composedLook(scenePath: string, doc: SceneDocV3, index: SceneIndex, camera: string | null, raws: BaseRaws): Composed | null {
  const first = volumeLook(doc, index, camera)
  const base = first.base
  if (base === null) return null
  const raw = raws(base)
  if (!raw) return null
  const look = withoutPositionlessPositions(first, raw)
  const path = basePath(scenePath, base)
  try {
    const composed = composeLookdev(raw, { base, lights: look.lights, set: look.set }, {
      sceneCoordinates: doc.coordinates, baseName: path ?? base, scenePath, extraSet: look.extraSet, fieldOf: look.where
    })
    return { doc: checkLookdev(composed), at: path ?? scenePath, look }
  } catch (e) {
    throw Object.assign(e as Error, { look })
  }
}

/** The sentence for a look that does not compose: the scene file, the object, the field, and what is wrong. */
function lookProblem(scenePath: string, e: unknown): Error | null {
  const look = (e as { look?: VolumeLook } | null)?.look
  if (!look) return null
  if (e instanceof SceneLookError) {
    const d = e.detail
    // the web says the same (scene.err.look.badBase / noBase)
    const why = e.code === 'badBase' ? `底子 ${d.base} 不是有效的画面设定（${d.reason}）`
      : e.code === 'noBase' ? `资产库里没有 ${d.base}`
      : e.code === 'noLight' ? `底子 ${d.base} 里没有灯 ${d.id}，要加新灯就写出它的 type`
      : e.code === 'lightType' ? `灯 ${d.id} 在底子里是 ${d.base} 类型，场景里写成了 ${d.scene}`
      : e.code === 'noPath' ? `底子 ${d.base} 里没有 ${d.path}（${d.reason}）`
      : e.code === 'valueType' ? `${d.path} 要写成 ${d.expected}`
      : `合成后的画面设定不合格（${d.reason}）`
    return new Error(`${scenePath} 的 ${look.where(e.field)}：${why}`)
  }
  if (e instanceof LookdevError) return new Error(`${scenePath} 的 ${look.where('lookdev')}：合成后的画面设定不合格（${e.field || '(document)'}: ${e.code}）`)
  return null
}

/** Files the composed looks use (shaders, textures, HDRs, LUTs) as library paths; none for a look that cannot be composed. */
function lookFiles(scenePath: string, doc: SceneDocV3, index: SceneIndex, raws: BaseRaws): string[] {
  const out: string[] = []
  for (const cam of lookCameras(doc, index)) {
    try {
      const c = composedLook(scenePath, doc, index, cam, raws)
      if (!c) continue
      for (const f of referencedFiles(c.doc)) {
        if (f.startsWith('builtin:')) continue
        const p = resolvePath(c.at, f)
        if (p) out.push(p)
      }
    } catch { /* reported by the probe */ }
  }
  return out
}

/** Check the look of every camera the scene has one for; throws the first problem as a sentence. */
export function checkLooks(scenePath: string, doc: SceneDocV3, index: SceneIndex, raws: BaseRaws): void {
  for (const cam of lookCameras(doc, index)) {
    try { composedLook(scenePath, doc, index, cam, raws) } catch (e) { throw lookProblem(scenePath, e) ?? e }
  }
}

/* ───────────── what a scene uses ───────────── */

export interface SceneReference { path: string; role: string; field: string; kind: 'model' | 'base' | 'look' | 'clip' }

/** Every library file the scene uses, in the order models, bases, files the looks use, animation files; one entry per path. */
export function sceneReferences(scenePath: string, doc: SceneDocV3, index: SceneIndex, raws: BaseRaws): SceneReference[] {
  const out: SceneReference[] = []
  const seen = new Set<string>()
  const add = (rel: string, role: string, field: string, kind: SceneReference['kind'], resolved = false): void => {
    const path = resolved ? rel : resolvePath(scenePath, rel)
    if (!path || seen.has(path)) return
    seen.add(path)
    out.push({ path, role, field, kind })
  }
  for (const p of index.order) {
    const m = index.get(p)!.object.components?.model
    if (m) add(m.file, p, `${p} 上的 model.file`, 'model')
  }
  for (const { base, object } of lookBases(index)) {
    const bp = basePath(scenePath, base)
    if (bp) add(bp, '画面设定', `${object} 上的 volume.lookdev`, 'base', true)
  }
  for (const f of lookFiles(scenePath, doc, index, raws)) add(f, '画面设定用到的文件', 'volume', 'look', true)
  for (const p of index.order) {
    const a = index.get(p)!.object.components?.animator
    if (a?.clipFile) add(a.clipFile, `动作 ${p}`, `${p} 上的 animator.clipFile`, 'clip')
  }
  doc.timeline?.tracks.forEach((t, ti) => {
    if (!('clips' in t)) return
    t.clips.forEach((c, ci) => { if (c.clipFile) add(c.clipFile, `动作 ${t.object}`, `timeline.tracks[${ti}].clips[${ci}].clipFile`, 'clip') })
  })
  return out
}

/** Model components: how many objects have one, and how many distinct files they name. */
function modelFiles(scenePath: string, index: SceneIndex): string[] {
  const out = new Set<string>()
  for (const p of index.order) {
    const m = index.get(p)!.object.components?.model
    if (m) { const f = resolvePath(scenePath, m.file); if (f) out.add(f) }
  }
  return [...out]
}

/** The reminders about components of plugins that are not enabled (`read.notices` also carries the lines of a conversion). */
export const componentNotices = (read: ReadScene): string[] => read.notices.filter(n => n.startsWith('组件 '))

const componentTypes = (o: { components?: Record<string, unknown> }): string[] => Object.keys(o.components ?? {})

/** How many things the global volume changes in its base: lights below it plus `set` entries. */
function lookChanges(doc: SceneDocV3, index: SceneIndex): number {
  const g = globalVolume(index)
  if (!g) return 0
  return index.children(g.path).filter(p => index.get(p)!.object.components?.light).length + Object.keys(g.object.components?.volume?.set ?? {}).length
}

export interface SceneProbeInput {
  scenePath: string
  read: ReadScene
  raws: BaseRaws
}

export function sceneProbeResult({ scenePath, read, raws }: SceneProbeInput): ProbeResult {
  const doc = read.doc
  const index = indexObjects(doc, scenePath)
  checkLooks(scenePath, doc, index, raws)
  const models = modelFiles(scenePath, index)
  const cameras = index.order.filter(p => index.get(p)!.object.components?.camera)
  const modelObjects = index.order.filter(p => index.get(p)!.object.components?.model)
  const tech: ProbeResult['tech'] = {
    objects: index.order.length,
    models: models.length,
    cameras: cameras.length,
    coordinates: doc.coordinates,
    version: read.sourceVersion
  }
  if (doc.name) tech.title = doc.name
  if (doc.timeline) { tech.duration = doc.timeline.duration; tech.shots = doc.timeline.shots.length }
  const analysis: Record<string, unknown> = {
    name: doc.name ?? '',
    version: read.sourceVersion,
    coordinates: doc.coordinates,
    objects: index.order.map(p => {
      const o = index.get(p)!.object
      return { path: p, components: componentTypes(o), ...(o.components?.model ? { file: o.components.model.file } : {}), ...(o.components?.animator?.clip ? { clip: o.components.animator.clip } : {}) }
    }),
    cameras
  }
  const g = globalVolume(index)
  const gl = g?.object.components?.volume?.lookdev
  if (gl !== undefined) analysis.lookdev = { base: gl, changes: lookChanges(doc, index) }
  if (doc.defaults) analysis.defaults = { ...doc.defaults }
  if (doc.timeline) {
    analysis.timeline = {
      duration: doc.timeline.duration,
      fps: doc.timeline.fps,
      shots: doc.timeline.shots.map(s => s.name),
      tracks: doc.timeline.tracks.length
    }
  }
  const reminders = componentNotices(read)
  if (reminders.length) analysis.notices = reminders
  if (read.unresolved.length) analysis.unresolved = read.unresolved
  return {
    tech,
    badge: sceneBadge(modelObjects.length),
    relations: sceneReferences(scenePath, doc, index, raws).map(r => ({ type: 'source', path: r.path, role: r.role })),
    analysis,
    text: [doc.name, ...index.order.map(p => index.get(p)!.name), ...models, ...cameras].filter(Boolean).join(' ')
  }
}

/* ───────────── agent summary ───────────── */

const num = (n: number): number => Number(n.toFixed(2))

function objectLine(index: SceneIndex, path: string): string {
  const e = index.get(path)!
  const o = e.object
  const c = o.components ?? {}
  const parts: string[] = []
  if (c.model) parts.push(`模型 ${c.model.file}`)
  if (c.animator) parts.push(`动作 ${c.animator.clip ?? '（未指定）'}${c.animator.clipFile ? `（来自 ${c.animator.clipFile}）` : ''}`)
  if (c.camera) parts.push(c.camera.projection === 'ortho' || (c.camera.height !== undefined && c.camera.fov === undefined) ? '正交镜头' : '镜头')
  if (c.light) parts.push(`灯 ${c.light.type ?? ''}`.trim())
  if (c.volume) parts.push(`画面${c.volume.lookdev ? `（底子 ${c.volume.lookdev}）` : ''}`)
  for (const t of Object.keys(c)) if (t.includes(':')) parts.push(t)
  const pos = o.position ? ` @ [${o.position.map(n => Number(n.toFixed(2))).join(', ')}]` : ''
  const vis = o.visible === false ? ' · 隐藏' : ''
  return `${'  '.repeat(e.depth + 1)}- ${e.name}${parts.length ? `：${parts.join(' · ')}` : ''}${pos}${vis}`
}

export function sceneSummaryText(name: string, read: ReadScene): string {
  const doc = read.doc
  const index = indexObjects(doc)
  const title = doc.name ? `${name}（${doc.name}）` : name
  const cameras = index.order.filter(p => index.get(p)!.object.components?.camera)
  const models = index.order.filter(p => index.get(p)!.object.components?.model)
  const lines = [`${title}：3D 场景 · ${index.order.length} 个物体 · ${models.length} 个模型 · ${cameras.length} 个镜头 · 坐标 ${doc.coordinates}`]
  if (read.sourceVersion !== 3) lines.push(`文件是 version ${read.sourceVersion}，按 version 3 的物体树读出（可用动作 bowerbird.scene:upgrade 升级）`)
  lines.push('物体：')
  for (const p of index.order) lines.push(objectLine(index, p))
  if (cameras.length) lines.push(`镜头：${cameras.join('、')}`)
  const g = globalVolume(index)
  if (g?.object.components?.volume) {
    const v = g.object.components.volume
    lines.push(`画面设定：${g.path}${v.lookdev ? `，底子 ${v.lookdev}` : '，用默认预览设定'}，改了 ${lookChanges(doc, index)} 处`)
  }
  const d = doc.defaults
  if (d && (d.camera !== undefined || d.time)) lines.push(`默认：${d.camera !== undefined ? `镜头 ${d.camera}，` : ''}时刻 ${num(d.time ?? 0)} 秒`)
  if (doc.timeline) {
    const tl = doc.timeline
    lines.push(`时间轴：时长 ${num(tl.duration)} 秒 · ${tl.fps} fps · ${tl.shots.length} 个分镜 · ${tl.tracks.length} 条轨道`)
    for (const t of tl.tracks) if ('clips' in t) lines.push(`  动作轨道 ${t.object}：${t.clips.map(a => `${a.clip}${a.clipFile ? `（来自 ${a.clipFile}）` : ''} ${num(a.from)}–${num(a.to)} 秒`).join('、')}`)
    if (tl.shots.length) lines.push(`分镜：${tl.shots.map(s => `${s.name}（镜头 ${s.camera}，${num(s.from)}–${num(s.to)} 秒）`).join('、')}`)
  }
  for (const n of componentNotices(read)) lines.push(`提醒：${n}`)
  return lines.join('\n')
}

/* ───────────── reading the library ───────────── */

/** The default base the preview settings name, for converting a scene with no look of its own. */
export const DEFAULT_BASE = 'builtin:studio'

interface BaseRead { raws: BaseRaws; /** Library path of a base that exists but cannot be read, with the object that names it. */ broken: Array<{ path: string; object: string }> }

/** Read the bases a scene names through the library. */
export async function readBases(ctx: Pick<PluginContext, 'library'>, scenePath: string, bases: Array<{ base: string; object: string }>): Promise<BaseRead> {
  const map = new Map<string, Obj | null>()
  const broken: BaseRead['broken'] = []
  for (const { base, object } of bases) {
    if (map.has(base)) continue
    const builtin = builtinRaw(scenePath, base)
    if (builtin) { map.set(base, builtin); continue }
    const path = basePath(scenePath, base)
    if (!path) { map.set(base, null); continue }
    let raw: unknown = null
    let found = false
    try {
      const a = await ctx.library.getByPath(path)
      if (a) {
        found = true
        const file = await ctx.library.filePath(a.id)
        if (file) raw = JSON.parse(await fs.readFile(file, 'utf8'))
      }
    } catch { raw = null }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) map.set(base, raw as Obj)
    else { map.set(base, null); if (found) broken.push({ path, object }) }
  }
  return { raws: base => map.get(base) ?? null, broken }
}

/** The value a LookDev path has in a raw LookDev document, or undefined. Lights and post steps are found by id. */
export function lookdevValue(raw: Obj, path: string): SetValue | undefined {
  const segs = parseSetPath(path)
  if (typeof segs === 'string') return undefined
  let cur: unknown = raw
  for (const seg of segs) {
    if ('index' in seg) {
      if (!Array.isArray(cur)) return undefined
      cur = cur[seg.index]
    } else if (Array.isArray(cur)) {
      cur = cur.find(x => x && typeof x === 'object' && (x as Obj).id === seg.key)
    } else if (cur && typeof cur === 'object') {
      cur = (cur as Obj)[seg.key]
    } else return undefined
  }
  if (typeof cur === 'number' || typeof cur === 'boolean' || typeof cur === 'string') return cur
  return Array.isArray(cur) && cur.every(x => typeof x === 'number') ? cur as number[] : undefined
}

/** The base string a version 1 / 2 file writes (`lookdev` as a string, or `lookdev.base`), if any. */
export function legacyBase(json: unknown): string | null {
  const ld = json && typeof json === 'object' ? (json as Obj).lookdev : undefined
  if (typeof ld === 'string') return ld
  if (ld && typeof ld === 'object' && typeof (ld as Obj).base === 'string') return (ld as Obj).base as string
  return null
}

/**
 * Where a version 1 / 2 file's shot `set` changes go back to: the value in the base file. Looked up in the library
 * (and the built-ins); the default preview settings' base is the model plugin's `lookdev` setting, else the studio.
 */
export async function legacyBaseValue(ctx: Pick<PluginContext, 'library'>, scenePath: string, json: unknown, defaultBase: string): Promise<(lookdev: string | null, path: string) => SetValue | undefined> {
  const ver = sceneVersion(json)
  if (ver !== 2) return () => undefined
  const base = legacyBase(json) ?? defaultBase
  const { raws } = await readBases(ctx, scenePath, [{ base, object: 'lookdev' }])
  const raw = raws(base)
  return (lookdev, path) => {
    if ((lookdev ?? defaultBase) !== base) return undefined
    return raw ? lookdevValue(raw, path) : undefined
  }
}

/* ───────────── the handler ───────────── */

export interface SceneHandlerContext {
  library: PluginContext['library']
  /** The model plugin's library settings: the preview look and the thumbnail mode a scene without its own look follows. */
  settings: SettingsReader
  /** Component declarations of other plugins (current, read at each call). */
  components(): ComponentDecl[]
}

export interface LoadedScene {
  json: unknown
  read: ReadScene
  index: SceneIndex
  bases: BaseRead
  /** For converting a version 2 file's shot `set` changes (see `legacyBaseValue`). */
  baseValue: (lookdev: string | null, path: string) => SetValue | undefined
}

/** Read a scene file of any version and the bases it names. */
export async function loadScene(ctx: SceneHandlerContext, asset: Pick<AssetFile, 'absPath' | 'name' | 'path' | 'read'>): Promise<LoadedScene> {
  const json = parseSceneJson(asset.path, await readSceneText(asset))
  const defaultBase = typeof ctx.settings.get('lookdev') === 'string' && ctx.settings.get('lookdev') ? String(ctx.settings.get('lookdev')) : DEFAULT_BASE
  const baseValue = await legacyBaseValue(ctx, asset.path, json, defaultBase)
  const read = readSceneFile(json, asset.path, { components: ctx.components(), baseValue })
  const index = indexObjects(read.doc, asset.path)
  const bases = await readBases(ctx, asset.path, lookBases(index))
  return { json, read, index, bases, baseValue }
}

export function sceneHandler(ctx: SceneHandlerContext): FormatHandler {
  return {
    id: FORMAT_SCENE,
    match: matchScene,
    async probe(asset) {
      const s = await loadScene(ctx, asset)
      const b = s.bases.broken[0]
      if (b) throw new Error(`${asset.path} 的 ${b.object} 上的 volume.lookdev：指向的 ${b.path} 在资产库里，但读不出来（不是有效的 JSON 对象）`)
      return sceneProbeResult({ scenePath: asset.path, read: s.read, raws: s.bases.raws })
    },
    async summarize(asset) {
      const s = await loadScene(ctx, asset)
      return { text: sceneSummaryText(asset.name, s.read) }
    },
    async renderInputs(asset): Promise<RenderInput[]> {
      const out: RenderInput[] = []
      let loaded: LoadedScene | null = null
      try {
        loaded = await loadScene(ctx, asset)
        const refs = sceneReferences(asset.path, loaded.read.doc, loaded.index, loaded.bases.raws)
        for (const r of refs) if (r.kind === 'model') out.push({ path: r.path })
        for (const r of refs) if (r.kind === 'clip') out.push({ path: r.path })
        for (const r of refs) if (r.kind === 'base' || r.kind === 'look') out.push({ path: r.path })
      } catch { /* broken scene file: its own hash is in the cache key */ }
      const g = loaded ? globalVolume(loaded.index) : null
      if (g?.object.components?.volume?.lookdev !== undefined) {
        // the scene's own look applies whatever the mode: the base, the files the composed look uses, and the mode
        out.push({ value: `thumbnails:${thumbnailMode(previewSettingValues(ctx))}` })
        return out
      }
      const folder = await lookdevRenderInputs(ctx, asset.path)
      if (g) out.push(...(folder.length ? folder : [{ value: `thumbnails:${thumbnailMode(previewSettingValues(ctx))}` }]))
      else out.push(...folder)
      return out
    }
  }
}
