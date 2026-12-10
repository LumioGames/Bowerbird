/**
 * Server-side handler for 3D scene files (`*.scene.json`): identifies them ahead of `bowerbird.doc`,
 * probes member placements & cameras, reports library-path `source` relations to each member model
 * (so modifying a member triggers `stale-upstream`), and reports member paths + LookDev as `renderInputs`
 * (so thumbnails re-render automatically when any member model changes).
 */
import fs from 'node:fs/promises'
import type { AssetFile, FileRef, FormatHandler, MatchResult, PluginContext, ProbeResult, RenderInput } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE, isScenePath, parseScene, sceneBadge, sceneMemberPaths, type SceneDoc } from '../shared/scene/format.js'
import { SceneLookError, composeLookdev } from '../shared/scene/compose.js'
import { parseSceneBase } from '../shared/scene/base.js'
import { LookdevError, checkLookdev, referencedFiles, resolvePath, type LookdevDoc } from '@bowerbird/three-kit/shared/lookdev/format'
import { isBuiltinId, builtinJson } from '@bowerbird/three-kit/shared/lookdev/builtin'
import { previewSettingValues, renderInputs as lookdevRenderInputs, thumbnailMode } from '@bowerbird/three-kit/server/render-inputs'

type Ctx = Pick<PluginContext, 'settings' | 'library'>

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

async function readSceneText(asset: AssetFile): Promise<string> {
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

/**
 * The library path of the scene's base LookDev, or null when it has none or names a built-in / plugin preset — read
 * as the web reads it (`parseSceneBase`: `lib:` and `/` from the root, other paths relative to the scene).
 */
export function sceneBasePath(scenePath: string, doc: SceneDoc): string | null {
  if (doc.version !== 2 || !doc.lookdev) return null
  const base = parseSceneBase(scenePath, doc.lookdev.base)
  return base.kind === 'library' ? base.path || null : null
}

/** What the scene's look is made of: the composed, checked LookDev and the document its relative paths are read against. */
function composedLook(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): { doc: LookdevDoc; at: string } | null {
  if (doc.version !== 2 || !doc.lookdev) return null
  const look = doc.lookdev
  const basePath = sceneBasePath(scenePath, doc)
  let raw = baseRaw
  const spec = parseSceneBase(scenePath, look.base)
  if (!raw && spec.kind === 'builtin') {
    const id = spec.id.slice('builtin:'.length)
    if (isBuiltinId(id)) raw = builtinJson(id, id)
  }
  if (!raw) return null
  const composed = composeLookdev(raw, look, { sceneCoordinates: doc.coordinates, baseName: basePath ?? look.base, scenePath })
  return { doc: checkLookdev(composed), at: basePath ?? scenePath }
}

/** Files the scene's composed look uses (shaders, textures, HDRs, LUTs) as library paths; none when it cannot be composed. */
export function sceneLookFiles(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): string[] {
  try {
    const c = composedLook(scenePath, doc, baseRaw)
    if (!c) return []
    return referencedFiles(c.doc).filter(f => !f.startsWith('builtin:')).map(f => resolvePath(c.at, f)).filter(Boolean)
  } catch { return [] }
}

/** The sentence for a look that does not compose: the scene file, the field, and what is wrong. */
function lookProblem(scenePath: string, e: unknown): Error | null {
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
    return new Error(`${scenePath}：${e.field} ${why}`)
  }
  if (e instanceof LookdevError) return new Error(`${scenePath}：lookdev 合成后的画面设定不合格（${e.field || '(document)'}: ${e.code}）`)
  return null
}

export interface SceneReference { path: string; role: string; field: string }

/** Every library file the scene uses, in the order members, base, files the look uses, action files; one entry per path. */
export function sceneReferences(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): SceneReference[] {
  const out: SceneReference[] = []
  const seen = new Set<string>()
  const add = (rel: string, role: string, field: string, resolved = false): void => {
    const path = resolved ? rel : resolvePath(scenePath, rel)
    if (!path || seen.has(path)) return
    seen.add(path)
    out.push({ path, role, field })
  }
  doc.items.forEach((it, i) => add(it.file, it.name, `items[${i}].file`))
  if (doc.version === 2) {
    const base = sceneBasePath(scenePath, doc)
    if (base) add(base, '画面设定', 'lookdev.base', true)
    for (const f of sceneLookFiles(scenePath, doc, baseRaw)) add(f, '画面设定用到的文件', 'lookdev', true)
    doc.items.forEach((it, i) => { if (it.clipFile) add(it.clipFile, `动作 ${it.name}`, `items[${i}].clipFile`) })
    doc.timeline?.tracks.forEach((t, ti) => {
      if (t.kind !== 'actions') return
      t.actions.forEach((a, ai) => { if (a.clipFile) add(a.clipFile, `动作 ${t.item}`, `timeline.tracks[${ti}].actions[${ai}].clipFile`) })
    })
  }
  return out
}

/** How many things the scene changes in its base: lights patched or added, plus `set` entries. */
function lookChanges(doc: SceneDoc): number {
  return doc.lookdev ? doc.lookdev.lights.length + Object.keys(doc.lookdev.set).length : 0
}

export function sceneProbeResult(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): ProbeResult {
  try { composedLook(scenePath, doc, baseRaw) } catch (e) { throw lookProblem(scenePath, e) ?? e }
  const members = sceneMemberPaths(scenePath, doc)
  const cameraNames = Object.keys(doc.cameras)
  const tech: ProbeResult['tech'] = {
    items: doc.items.length,
    models: members.length,
    cameras: cameraNames.length,
    coordinates: doc.coordinates
  }
  if (doc.name) tech.title = doc.name
  const analysis: Record<string, unknown> = {
    name: doc.name,
    coordinates: doc.coordinates,
    items: doc.items.map(it => ({ name: it.name, file: it.file, ...(it.clip ? { clip: it.clip } : {}) })),
    cameras: cameraNames
  }
  if (doc.version === 2) {
    if (doc.timeline) { tech.duration = doc.timeline.duration; tech.shots = doc.timeline.shots.length }
    if (doc.lookdev) analysis.lookdev = { base: doc.lookdev.base, changes: lookChanges(doc) }
    analysis.defaults = { ...doc.defaults }
    if (doc.timeline) {
      analysis.timeline = {
        duration: doc.timeline.duration,
        fps: doc.timeline.fps,
        shots: doc.timeline.shots.map(s => s.name),
        tracks: doc.timeline.tracks.length
      }
    }
  }
  return {
    tech,
    badge: sceneBadge(doc.items.length),
    relations: sceneReferences(scenePath, doc, baseRaw).map(r => ({ type: 'source', path: r.path, role: r.role })),
    analysis,
    text: [doc.name, ...doc.items.map(it => it.name), ...doc.items.map(it => it.file), ...cameraNames].filter(Boolean).join(' ')
  }
}

const num = (n: number): number => Number(n.toFixed(2))

export function sceneSummaryText(name: string, doc: SceneDoc): string {
  const title = doc.name ? `${name}（${doc.name}）` : name
  const cameras = Object.keys(doc.cameras)
  const lines = [`${title}：3D 场景 · ${doc.items.length} 个成员 · ${cameras.length} 个镜头 · 坐标 ${doc.coordinates}`]
  const v2 = doc.version === 2
  const actionsOf = (item: string) => (doc.timeline?.tracks ?? []).flatMap(t => (t.kind === 'actions' && t.item === item ? t.actions : []))
  for (const it of doc.items) {
    const pos = it.position.map(n => Number(n.toFixed(2))).join(', ')
    lines.push(`  - ${it.name}：${it.file} @ [${pos}]${it.clip ? ` · 动作 ${it.clip}${v2 && it.clipFile ? `（来自 ${it.clipFile}）` : ''}` : ''}`)
    if (v2) {
      const acts = actionsOf(it.name)
      if (acts.length) lines.push(`    动作轨道：${acts.map(a => `${a.clip}${a.clipFile ? `（来自 ${a.clipFile}）` : ''} ${num(a.from)}–${num(a.to)} 秒`).join('、')}`)
    }
  }
  if (cameras.length) lines.push(`镜头：${cameras.join('、')}`)
  if (v2) {
    if (doc.lookdev) lines.push(`画面设定：底子 ${doc.lookdev.base}，改了 ${lookChanges(doc)} 处`)
    const d = doc.defaults
    if (d.camera !== null || d.time !== 0) lines.push(`默认：${d.camera !== null ? `镜头 ${d.camera}，` : ''}时刻 ${num(d.time)} 秒`)
    if (doc.timeline) {
      lines.push(`时间轴：时长 ${num(doc.timeline.duration)} 秒 · ${doc.timeline.fps} fps · ${doc.timeline.shots.length} 个分镜`)
      if (doc.timeline.shots.length) lines.push(`分镜：${doc.timeline.shots.map(s => `${s.name}（镜头 ${s.camera}，${num(s.from)}–${num(s.to)} 秒）`).join('、')}`)
    }
  }
  return lines.join('\n')
}

/** The scene's base LookDev read through the library: null when it names no library file, or the file is missing, unreadable or not JSON. */
async function readBase(ctx: Ctx, scenePath: string, doc: SceneDoc): Promise<{ raw: Record<string, unknown> | null; broken: string | null }> {
  const path = sceneBasePath(scenePath, doc)
  if (!path) return { raw: null, broken: null }
  try {
    const a = await ctx.library.getByPath(path)
    if (!a) return { raw: null, broken: null }
    let raw: unknown = null
    try {
      const file = await ctx.library.filePath(a.id)
      if (file) raw = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch { raw = null }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { raw: raw as Record<string, unknown>, broken: null }
    return { raw: null, broken: path }
  } catch { return { raw: null, broken: null } }
}

export function sceneHandler(ctx: Pick<PluginContext, 'settings' | 'library'>): FormatHandler {
  return {
    id: FORMAT_SCENE,
    match: matchScene,
    async probe(asset) {
      const doc = parseScene(await readSceneText(asset))
      const base = await readBase(ctx, asset.path, doc)
      if (base.broken) throw new Error(`${asset.path}：lookdev.base 指向的 ${base.broken} 在资产库里，但读不出来（不是有效的 JSON 对象）`)
      return sceneProbeResult(asset.path, doc, base.raw)
    },
    async summarize(asset) {
      const doc = parseScene(await readSceneText(asset))
      return { text: sceneSummaryText(asset.name, doc) }
    },
    async renderInputs(asset): Promise<RenderInput[]> {
      const out: RenderInput[] = []
      let doc: SceneDoc | null = null
      let baseRaw: Record<string, unknown> | null = null
      try {
        doc = parseScene(await readSceneText(asset))
        baseRaw = (await readBase(ctx, asset.path, doc)).raw
        const refs = sceneReferences(asset.path, doc, baseRaw)
        const members = new Set(sceneMemberPaths(asset.path, doc).map(m => m.path))
        for (const r of refs) if (members.has(r.path)) out.push({ path: r.path })
        for (const r of refs) if (!members.has(r.path) && r.role.startsWith('动作 ')) out.push({ path: r.path })
      } catch { /* broken scene file: its own hash is in the cache key */ }
      if (doc && doc.version === 2 && doc.lookdev) {
        // the scene's own look applies whatever the mode: the base, the files the composed look uses, and the mode
        const base = sceneBasePath(asset.path, doc)
        if (base) out.push({ path: base })
        for (const f of sceneLookFiles(asset.path, doc, baseRaw)) out.push({ path: f })
        out.push({ value: `thumbnails:${thumbnailMode(previewSettingValues(ctx))}` })
        return out
      }
      out.push(...(await lookdevRenderInputs(ctx, asset.path)))
      return out
    }
  }
}
