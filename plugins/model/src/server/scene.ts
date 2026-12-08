/**
 * Server-side handler for 3D scene files (`*.scene.json`): identifies them ahead of `bowerbird.doc`,
 * probes member placements & cameras, reports library-path `source` relations to each member model
 * (so modifying a member triggers `stale-upstream`), and reports member paths + LookDev as `renderInputs`
 * (so thumbnails re-render automatically when any member model changes).
 */
import fs from 'node:fs/promises'
import type { AssetFile, FileRef, FormatHandler, MatchResult, PluginContext, ProbeResult, RenderInput } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE, isScenePath, parseScene, sceneBadge, sceneMemberPaths, type SceneDoc } from '../shared/scene/format.js'
import { renderInputs as lookdevRenderInputs } from './render-inputs.js'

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

export function sceneProbeResult(scenePath: string, doc: SceneDoc): ProbeResult {
  const members = sceneMemberPaths(scenePath, doc)
  const cameraNames = Object.keys(doc.cameras)
  const tech: ProbeResult['tech'] = {
    items: doc.items.length,
    models: members.length,
    cameras: cameraNames.length,
    coordinates: doc.coordinates
  }
  if (doc.name) tech.title = doc.name
  return {
    tech,
    badge: sceneBadge(doc.items.length),
    relations: members.map(m => ({ type: 'source', path: m.path, role: m.role })),
    analysis: {
      name: doc.name,
      coordinates: doc.coordinates,
      items: doc.items.map(it => ({ name: it.name, file: it.file, ...(it.clip ? { clip: it.clip } : {}) })),
      cameras: cameraNames
    },
    text: [doc.name, ...doc.items.map(it => it.name), ...doc.items.map(it => it.file), ...cameraNames].filter(Boolean).join(' ')
  }
}

export function sceneSummaryText(name: string, doc: SceneDoc): string {
  const title = doc.name ? `${name}（${doc.name}）` : name
  const cameras = Object.keys(doc.cameras)
  const lines = [`${title}：3D 场景 · ${doc.items.length} 个成员 · ${cameras.length} 个镜头 · 坐标 ${doc.coordinates}`]
  for (const it of doc.items) {
    const pos = it.position.map(n => Number(n.toFixed(2))).join(', ')
    lines.push(`  - ${it.name}：${it.file} @ [${pos}]${it.clip ? ` · 动作 ${it.clip}` : ''}`)
  }
  if (cameras.length) lines.push(`镜头：${cameras.join('、')}`)
  return lines.join('\n')
}

export function sceneHandler(ctx: Pick<PluginContext, 'settings' | 'library'>): FormatHandler {
  return {
    id: FORMAT_SCENE,
    match: matchScene,
    async probe(asset) {
      const doc = parseScene(await readSceneText(asset))
      return sceneProbeResult(asset.path, doc)
    },
    async summarize(asset) {
      const doc = parseScene(await readSceneText(asset))
      return { text: sceneSummaryText(asset.name, doc) }
    },
    async renderInputs(asset): Promise<RenderInput[]> {
      const out: RenderInput[] = []
      try {
        const doc = parseScene(await readSceneText(asset))
        for (const m of sceneMemberPaths(asset.path, doc)) out.push({ path: m.path })
      } catch { /* broken scene file: its own hash is in the cache key */ }
      out.push(...(await lookdevRenderInputs(ctx)))
      return out
    }
  }
}
