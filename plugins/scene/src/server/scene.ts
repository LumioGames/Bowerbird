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
import { jobMessage, LocalizedError } from '@bowerbird/plugin-sdk'
import { formatMessage, joinMessages, type MessageArg } from '@bowerbird/schema'
import { boundedSummary, type SummaryPart } from '@bowerbird/three-kit/shared/summary.en'
import { msg } from '../shared/summary.en.js'
import type { AssetFile, FileRef, FormatHandler, MatchResult, ProbeResult, RenderInput, SettingsReader, PluginContext } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE, isScenePath, sceneBadge, SceneError } from '../shared/scene/format.js'
import { SceneLookError, composeLookdev } from '../shared/scene/compose.js'
import { parseSceneBase } from '../shared/scene/base.js'
import { legacyPlaces, readScene, type ReadScene } from '../shared/read.js'
import type { ComponentDecl } from '../shared/v3/components.js'
import { volumeLook, globalVolume, type LegacyPlaces, type VolumeLook } from '../shared/v3/look.js'
import { indexObjects, type SceneIndex } from '../shared/v3/paths.js'
import type { SceneDocV3 } from '../shared/v3/types.js'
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

export function tooLarge(name: string): LocalizedError {
  return new LocalizedError(jobMessage(`${name} 超过大小上限（${MAX_SCENE_BYTES} 字节）`, {
    en: `${name} exceeds the size limit of ${MAX_SCENE_BYTES} bytes.`
  }))
}

export async function readSceneText(asset: Pick<AssetFile, 'absPath' | 'name' | 'read'>): Promise<string> {
  let bytes: Uint8Array
  try {
    const st = await fs.stat(asset.absPath)
    if (st.size > MAX_SCENE_BYTES) throw tooLarge(asset.name)
    bytes = new Uint8Array(await fs.readFile(asset.absPath))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') bytes = await asset.read()
    else throw e
  }
  return sceneText(asset.name, bytes)
}

/** A scene file's bytes as text (UTF-8), refused over the size limit. */
export function sceneText(name: string, bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_SCENE_BYTES) throw tooLarge(name)
  return new TextDecoder('utf-8').decode(bytes)
}

/** The file as JSON, or a sentence that names the file. */
export function parseSceneJson(scenePath: string, text: string): unknown {
  try { return JSON.parse(text) } catch (e) {
    const reason = (e as Error).message
    throw new LocalizedError(jobMessage(`${scenePath} 不是合法的 JSON（${reason}）`, { en: `${scenePath} contains invalid JSON. ${reason}` }))
  }
}

/**
 * Read any version; every failure is one sentence that names the file. Version 3 errors already do; the version 1 / 2
 * checker's are `field: code`, so the file goes in front.
 */
export function readSceneFile(json: unknown, scenePath: string, opts: Parameters<typeof readScene>[2] = {}): ReadScene {
  try { return readScene(json, scenePath, opts) } catch (e) {
    if (e instanceof SceneError) throw new LocalizedError(jobMessage(`${scenePath}：${e.message}`, {
      en: `Invalid scene in ${scenePath}. ${e.message}`
    }))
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

/**
 * The composed, checked look of one camera (null: none, or its base is not available). Throws a `SceneLookError` /
 * `LookdevError` carrying `look` as `.look`, whose `where` names the field (a file read from version 1 or 2, `legacy`:
 * the file's own field).
 */
function composedLook(scenePath: string, doc: SceneDocV3, index: SceneIndex, camera: string | null, raws: BaseRaws, legacy: LegacyPlaces | null = null): Composed | null {
  const first = volumeLook(doc, index, camera, legacy)
  const base = first.base
  if (base === null) return null
  const raw = raws(base)
  if (!raw) return null
  const look = first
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
function lookProblem(scenePath: string, e: unknown, index: SceneIndex, camera: string | null, legacy: LegacyPlaces | null): Error | null {
  const look = (e as { look?: VolumeLook } | null)?.look
  if (!look) return null
  if (!(e instanceof SceneLookError || e instanceof LookdevError)) return null
  const field = e instanceof SceneLookError ? e.field : 'lookdev'
  const where = look.where(field)
  // Legacy files already use field paths. For v3, name the object and component from the scene data.
  let at = field
  if (legacy) at = where
  else if (field.startsWith('lookdev.base')) at = `volume.lookdev on ${look.baseObject}`
  else if (field.startsWith('lookdev.set[')) at = `volume.${field.slice('lookdev.'.length)} on ${look.baseObject}`
  else if (field.startsWith('lookdev.lights[')) {
    const match = /^lookdev\.lights\[(\d+)\](.*)$/.exec(field)
    if (match) {
      const global = globalVolume(index)
      const paths = index.order.filter(p => {
        const obj = index.get(p)!
        return obj.object.components?.light && !(camera === look.baseObject && obj.parent === global?.path)
      })
      at = `light${match[2]} on ${paths[Number(match[1])] ?? '?'}`
    }
  } else if (camera && e instanceof SceneLookError && typeof e.detail.path === 'string' && Object.hasOwn(look.extraSet, e.detail.path)) {
    at = `volume.set[${JSON.stringify(e.detail.path)}] on ${camera}`
  }
  const failure = (why: string, en: string) => new LocalizedError(jobMessage(`${scenePath} 的 ${where}：${why}`, {
    en: `${scenePath} (${at}). ${en}`
  }))
  if (e instanceof LookdevError) {
    const reason = `${e.field || '(document)'}: ${e.code}`
    return failure(`合成后的画面设定不合格（${reason}）`, `The composed LookDev is invalid (${reason}).`)
  }
  const d = e.detail
  switch (e.code) {
    case 'badBase': return failure(`底子 ${d.base} 不是有效的画面设定（${d.reason}）`, `The base ${d.base} is not a valid LookDev (${d.reason}).`)
    case 'noBase': return failure(`资产库里没有 ${d.base}`, `The library does not contain ${d.base}.`)
    case 'noLight': return failure(`底子 ${d.base} 里没有灯 ${d.id}，要加新灯就写出它的 type`, `The base ${d.base} has no light named ${d.id}. To add a light, specify its type.`)
    case 'lightType': return failure(`灯 ${d.id} 在底子里是 ${d.base} 类型，场景里写成了 ${d.scene}`, `Light ${d.id} has type ${d.base} in the base and ${d.scene} in the scene.`)
    case 'noPath': return failure(`底子 ${d.base} 里没有 ${d.path}（${d.reason}）`, `The base ${d.base} does not contain ${d.path} (${d.reason}).`)
    case 'valueType': return failure(`${d.path} 要写成 ${d.expected}`, `Use ${d.expected} for ${d.path}.`)
    case 'invalid': return failure(`合成后的画面设定不合格（${d.reason}）`, `The composed LookDev is invalid (${d.reason}).`)
  }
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

/**
 * Check the look of every camera the scene has one for; throws the first problem as a sentence. `legacy`: the file was
 * read from version 1 or 2 (shared/read.ts `legacyPlaces`), so the sentence names its own fields (`lookdev.lights[0]`).
 */
export function checkLooks(scenePath: string, doc: SceneDocV3, index: SceneIndex, raws: BaseRaws, legacy: LegacyPlaces | null = null): void {
  for (const cam of lookCameras(doc, index)) {
    try { composedLook(scenePath, doc, index, cam, raws, legacy) } catch (e) { throw lookProblem(scenePath, e, index, cam, legacy) ?? e }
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
const componentMessages = (read: ReadScene) => read.disabledComponentTypes.map(type =>
  msg`组件 ${type} 来自没启用的插件 ${type.slice(0, type.indexOf(':'))}`)
export const componentNotices = (read: ReadScene): string[] => componentMessages(read).map(n => formatMessage(n))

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
  checkLooks(scenePath, doc, index, raws, legacyPlaces(read))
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

function objectLine(index: SceneIndex, path: string) {
  const e = index.get(path)!
  const o = e.object
  const c = o.components ?? {}
  const parts: MessageArg[] = []
  if (c.model) parts.push(msg`模型 ${c.model.file}`)
  if (c.animator) parts.push(msg`动作 ${c.animator.clip ?? msg`（未指定）`}${c.animator.clipFile ? msg`（来自 ${c.animator.clipFile}）` : ''}`)
  if (c.camera) parts.push(c.camera.projection === 'ortho' || (c.camera.height !== undefined && c.camera.fov === undefined) ? msg`正交镜头` : msg`镜头`)
  if (c.light) parts.push(c.light.type ? msg`灯 ${c.light.type}` : msg`灯`)
  if (c.volume) parts.push(c.volume.lookdev ? msg`画面（底子 ${c.volume.lookdev}）` : msg`画面`)
  for (const t of Object.keys(c)) if (t.includes(':')) parts.push(t)
  const pos = o.position ? ` @ [${o.position.map(num).join(', ')}]` : ''
  const vis = o.visible === false ? msg` · 隐藏` : ''
  const description = parts.length ? msg`：${joinMessages(parts, ' · ')}` : ''
  return joinMessages([`${'  '.repeat(e.depth + 1)}- `, e.name, description, pos, vis], '')
}

function sceneSummary(name: string, read: ReadScene) {
  const doc = read.doc
  const index = indexObjects(doc)
  const title = doc.name ? msg`${name}（${doc.name}）` : name
  const cameras = index.order.filter(p => index.get(p)!.object.components?.camera)
  const models = index.order.filter(p => index.get(p)!.object.components?.model)
  const objects = index.order.length === 1 ? msg`1 个物体` : msg`${index.order.length} 个物体`
  const modelCount = models.length === 1 ? msg`1 个模型` : msg`${models.length} 个模型`
  const cameraCount = cameras.length === 1 ? msg`1 个镜头` : msg`${cameras.length} 个镜头`
  const heading = (label: MessageArg) => msg`${label}：3D 场景 · ${objects} · ${modelCount} · ${cameraCount} · 坐标 ${doc.coordinates}`
  const lines: SummaryPart[] = [heading(title)]
  if (read.sourceVersion !== 3) lines.push(msg`文件是 version ${read.sourceVersion}，按 version 3 的物体树读出（可用动作 bowerbird.scene:upgrade 升级）`)
  lines.push(msg`物体：`)
  if (index.order.length) lines.push({
    total: index.order.length, item: i => objectLine(index, index.order[i]!),
    omitted: n => n === 1 ? msg`还有 1 个物体未列出。` : msg`还有 ${n} 个物体未列出。`
  })
  // Legacy group names are part of the paths accepted by render and written by upgrade.
  if (cameras.length) lines.push({
    total: cameras.length, item: i => cameras[i], separator: msg`、`,
    line: items => items && msg`镜头：${items}`,
    omitted: n => n === 1 ? msg`还有 1 个镜头未列出。` : msg`还有 ${n} 个镜头未列出。`
  })
  const g = globalVolume(index)
  if (g?.object.components?.volume) {
    const v = g.object.components.volume
    const base = v.lookdev ? msg`，底子 ${v.lookdev}` : msg`，用默认预览设定`
    const changes = lookChanges(doc, index)
    lines.push(msg`画面设定：${g.path}${base}，${changes === 1 ? msg`改了 1 处` : msg`改了 ${changes} 处`}`)
  }
  const d = doc.defaults
  if (d?.camera !== undefined) lines.push(msg`默认：镜头 ${d.camera}，时刻 ${num(d.time ?? 0)} 秒`)
  else if (d?.time) lines.push(msg`默认：时刻 ${num(d.time)} 秒`)
  if (doc.timeline) {
    const tl = doc.timeline
    const shotCount = tl.shots.length === 1 ? msg`1 个分镜` : msg`${tl.shots.length} 个分镜`
    const trackCount = tl.tracks.length === 1 ? msg`1 条轨道` : msg`${tl.tracks.length} 条轨道`
    lines.push(msg`时间轴：时长 ${num(tl.duration)} 秒 · ${tl.fps} fps · ${shotCount} · ${trackCount}`)
    // All action tracks share one clip list and one omission count. Keep the original line breaks.
    const actions = tl.tracks.flatMap(t => 'clips' in t ? t.clips.map((clip, i) => ({ clip, start: i === 0 ? t.object : null })) : [])
    if (actions.length) lines.push({
      total: actions.length, separator: '',
      item(i) {
        const { clip: a, start } = actions[i]!
        const segment = msg`${a.clip}${a.clipFile ? msg`（来自 ${a.clipFile}）` : ''} ${num(a.from)}–${num(a.to)} 秒`
        if (!i) return segment
        return start === null ? joinMessages([msg`、`, segment], '') : msg`\n  动作轨道 ${start}：${segment}`
      },
      line: items => items && msg`  动作轨道 ${actions[0]!.start}：${items}`,
      omitted: n => n === 1 ? msg`还有 1 段动作未列出。` : msg`还有 ${n} 段动作未列出。`
    })
    if (tl.shots.length) lines.push({
      total: tl.shots.length, separator: msg`、`,
      item(i) {
        const s = tl.shots[i]!
        return msg`${s.name}（镜头 ${s.camera}，${num(s.from)}–${num(s.to)} 秒）`
      },
      line: items => items && msg`分镜：${items}`,
      omitted: n => n === 1 ? msg`还有 1 个分镜未列出。` : msg`还有 ${n} 个分镜未列出。`
    })
  }
  const notices = componentMessages(read)
  if (notices.length) lines.push({
    total: notices.length, item: i => msg`提醒：${notices[i]}`,
    omitted: n => n === 1 ? msg`还有 1 条提醒未列出。` : msg`还有 ${n} 条提醒未列出。`
  })
  return boundedSummary(lines, joinMessages([heading(name), msg`场景信息过长，未列出详情。`]))
}

export function sceneSummaryText(name: string, read: ReadScene): string { return sceneSummary(name, read).source }

/* ───────────── reading the library ───────────── */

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
}

/** Read a scene file of any version and the bases it names (`text`: the file, read already). */
export async function loadScene(ctx: SceneHandlerContext, asset: Pick<AssetFile, 'absPath' | 'name' | 'path' | 'read'>, text?: string): Promise<LoadedScene> {
  const json = parseSceneJson(asset.path, text ?? await readSceneText(asset))
  const read = readSceneFile(json, asset.path, { components: ctx.components() })
  const index = indexObjects(read.doc, asset.path)
  const bases = await readBases(ctx, asset.path, lookBases(index))
  return { json, read, index, bases }
}

export function sceneHandler(ctx: SceneHandlerContext): FormatHandler {
  return {
    id: FORMAT_SCENE,
    match: matchScene,
    async probe(asset) {
      const s = await loadScene(ctx, asset)
      const b = s.bases.broken[0]
      if (b) throw new LocalizedError(jobMessage(
        `${asset.path} 的 ${s.read.sourceVersion === 3 ? `${b.object} 上的 volume.lookdev` : 'lookdev.base'}：指向的 ${b.path} 在资产库里，但读不出来（不是有效的 JSON 对象）`,
        { en: `${asset.path} (${s.read.sourceVersion === 3 ? `volume.lookdev on ${b.object}` : 'lookdev.base'}) points to ${b.path} in the library. It could not be read as a valid JSON object.` }
      ))
      return sceneProbeResult({ scenePath: asset.path, read: s.read, raws: s.bases.raws })
    },
    async summarize(asset) {
      const s = await loadScene(ctx, asset)
      const textI18n = sceneSummary(asset.name, s.read)
      return { text: textI18n.source, textI18n }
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
