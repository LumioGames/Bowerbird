/**
 * Server-side reading of model files: GLB / glTF fully from the JSON (and BIN chunk), FBX lightly
 * (builtin-plugins.md「提取的技术信息」). The browser fills in the rest of FBX when it renders the thumbnail.
 * Files that hold only animation (format `animation`, ADR-086) get their clips: count, lengths, frames.
 */
import fs from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import type { AssetFile, ProbeResult } from '@bowerbird/plugin-sdk'
import { joinMessages, type LocalizedMessage } from '@bowerbird/schema'
import { boundedSummary, type SummaryPart } from '@bowerbird/three-kit/shared/summary.en'
import { msg } from '../summary.en.js'
import { boundsSize, gltfInfo, openGltf, bytesSource, type ByteSource, type GltfInfo } from '@bowerbird/three-kit/shared/gltf'
import { fbxAnimInfo, fbxInfo, fbxMaterialLabels, parseFbx, type FbxInfo } from '@bowerbird/three-kit/shared/fbx'
import { animationBadge, clipInfo, gltfAnimInfo, type ClipInfo } from '@bowerbird/three-kit/shared/anim'
import { imageSize } from '@bowerbird/three-kit/shared/image-size'
import type { Size3 } from '@bowerbird/three-kit/shared/size'
import { trianglesBadge } from '../shared/badge.js'

export type ModelKind = 'glb' | 'gltf' | 'fbx'

export function kindOf(ext: string): ModelKind | null {
  const e = ext.toLowerCase()
  return e === '.glb' ? 'glb' : e === '.gltf' ? 'gltf' : e === '.fbx' ? 'fbx' : null
}

/** Range reads straight from disk, so a 500 MB GLB is not loaded to read its JSON chunk. */
async function fileSource(asset: AssetFile): Promise<ByteSource> {
  try {
    const fh = await fs.open(asset.absPath, 'r')
    const st = await fh.stat()
    await fh.close()
    return {
      size: st.size,
      async read(offset, length) {
        const h = await fs.open(asset.absPath, 'r')
        try {
          const n = Math.max(0, Math.min(length, st.size - offset))
          const buf = Buffer.alloc(n)
          await h.read(buf, 0, n, offset)
          return new Uint8Array(buf.buffer, buf.byteOffset, n)
        } finally { await h.close() }
      }
    }
  } catch {
    return bytesSource(await asset.read())
  }
}

/** zlib with the output capped at what the array declares (a decompression bomb stops there, review P1-2). */
export const inflateBounded = (d: Uint8Array, max: number): Uint8Array =>
  new Uint8Array(inflateSync(d, { maxOutputLength: Math.max(1, max) }))

/** FBX files larger than this are not read whole: only their head, and the counts are marked incomplete. */
export const MAX_FBX_BYTES = 256 * 1024 * 1024
/** How much of an oversized FBX is read. */
export const FBX_HEAD_BYTES = 4 * 1024 * 1024

export interface ReadOptions {
  maxFbxBytes?: number
  maxJsonBytes?: number
}

/** What the file's clips are and which nodes they move (pairing an animation with a model compares the names). */
export interface AnimPart { clips: ClipInfo[]; targets: string[]; nodeNames: string[]; frameRate: number | null }

export type ModelInfo =
  | { kind: 'glb' | 'gltf'; gltf: GltfInfo; size: Size3 | null; anim: AnimPart }
  | { kind: 'fbx'; fbx: FbxInfo & { materialLabels: string[]; clipLabels: string[] }; size: Size3 | null; anim: AnimPart }

export async function readModel(asset: AssetFile, opts: ReadOptions = {}): Promise<ModelInfo> {
  const kind = kindOf(asset.ext)
  if (kind === 'glb' || kind === 'gltf') {
    const c = await openGltf(await fileSource(asset), opts.maxJsonBytes !== undefined ? { maxJsonBytes: opts.maxJsonBytes } : {})
    const gltf = await gltfInfo(c, slot => asset.readSlot(slot))
    const a = gltfAnimInfo(c.json)
    const rates = a.clips.map(x => x.frameRate).filter((v): v is number => v !== null)
    return { kind, gltf, size: boundsSize(gltf.bounds), anim: { clips: a.clips, targets: a.targets, nodeNames: a.nodeNames, frameRate: rates[0] ?? null } }
  }
  if (kind === 'fbx') {
    const src = await fileSource(asset)
    const cap = opts.maxFbxBytes ?? MAX_FBX_BYTES
    const partial = src.size > cap
    const bytes = await src.read(0, partial ? Math.min(cap, FBX_HEAD_BYTES) : src.size)
    const doc = parseFbx(bytes, inflateBounded, { partial })
    const fbx = fbxInfo(doc)
    const a = fbxAnimInfo(doc)
    // external textures: their sizes come from the files the slots point at
    for (const t of fbx.textureList) {
      if (t.embedded || t.width) continue
      const bytes = await asset.readSlot(t.slot).catch(() => null)
      const s = bytes ? imageSize(bytes) : null
      if (s) { t.width = s.width; t.height = s.height }
    }
    fbx.maxTextureSize = fbx.textureList.reduce((m, t) => Math.max(m, t.width ?? 0, t.height ?? 0), 0)
    const anim: AnimPart = { clips: a.clips.map(x => clipInfo(x.name, x.duration, a.frameRate)), targets: a.targets, nodeNames: a.nodeNames, frameRate: a.frameRate }
    const materialLabels = fbx.materials === fbx.materialNames.length ? fbx.materialNames : fbxMaterialLabels(doc)
    const clipLabels = a.clips.map(c => c.generatedName ? '' : c.name)
    return { kind, fbx: { ...fbx, materialLabels, clipLabels }, size: null, anim }
  }
  throw new Error(`not a model file: ${asset.name}`)
}

export { trianglesBadge }

export function probeResult(info: ModelInfo): ProbeResult {
  if (info.kind === 'fbx') {
    const f = info.fbx
    const tech: ProbeResult['tech'] = {
      triangles: f.triangles, vertices: f.vertices, meshes: f.meshes, materials: f.materials, textures: f.textures,
      maxTextureSize: f.maxTextureSize, bones: f.bones, animations: f.animations,
      hasUV: f.hasUV, hasNormals: f.hasNormals, hasVertexColors: f.hasVertexColors, vertexColorSets: f.vertexColorSets
    }
    const references = f.textureList.map(t => t.slot)
    return {
      tech,
      // an incomplete read without faces says nothing rather than「0 面」
      ...(f.complete || f.triangles > 0 ? { badge: trianglesBadge(f.triangles) } : {}),
      references,
      embedded: f.textureList.filter(t => t.embedded).map(t => t.slot),
      analysis: { clipNames: f.clipNames, materialNames: f.materialNames, clips: info.anim.clips },
      text: [...f.materialNames, ...f.clipNames].join(' ')
    }
  }
  const g = info.gltf
  const tech: ProbeResult['tech'] = {
    triangles: g.triangles, vertices: g.vertices, meshes: g.meshes, materials: g.materials, textures: g.textures,
    maxTextureSize: g.maxTextureSize, bones: g.bones, animations: g.animations,
    hasUV: g.hasUV, hasNormals: g.hasNormals, hasVertexColors: g.hasVertexColors, vertexColorSets: g.vertexColorSets
  }
  if (info.size) { tech.boundsX = info.size.x; tech.boundsY = info.size.y; tech.boundsZ = info.size.z }
  return {
    tech,
    badge: trianglesBadge(g.triangles),
    references: g.references,
    embedded: g.embedded,
    analysis: { clipNames: g.clipNames, materialNames: g.materialNames, clips: info.anim.clips },
    text: [...g.materialNames, ...g.clipNames].join(' ')
  }
}

/** Total length of the clips, seconds. */
export function totalDuration(clips: ClipInfo[]): number { return Math.round(clips.reduce((s, c) => s + c.duration, 0) * 1e4) / 1e4 }

/** Bones of an animation file: its skin joints or limb nodes; a file without either counts its nodes. */
function animationBones(info: ModelInfo): number {
  const n = info.kind === 'fbx' ? info.fbx.bones : info.gltf.bones
  return n > 0 ? n : info.anim.nodeNames.length
}

/**
 * The probe of an animation file (format `animation`): clips, total length, bones, frame rate; the badge
 * 「3 段 · 7.4 秒」. `modelSlot`: the file name of the model it pairs with, reported as a slot name so the kernel
 * makes the `uses` relation (ADR-088).
 */
export function animationProbeResult(info: ModelInfo, modelSlot: string | null): ProbeResult {
  const clips = info.anim.clips
  const duration = totalDuration(clips)
  const own = info.kind === 'fbx' ? info.fbx.textureList.map(t => t.slot) : info.gltf.references
  const embedded = info.kind === 'fbx' ? info.fbx.textureList.filter(t => t.embedded).map(t => t.slot) : info.gltf.embedded
  const tech: ProbeResult['tech'] = { animations: clips.length, duration, bones: animationBones(info) }
  if (info.anim.frameRate) tech.frameRate = info.anim.frameRate
  const names = clips.map(c => c.name)
  return {
    tech,
    badge: animationBadge(clips.length, duration),
    references: modelSlot && !own.includes(modelSlot) ? [...own, modelSlot] : own,
    embedded,
    analysis: { clipNames: names, clips },
    text: names.join(' ')
  }
}

const KIND_LABEL: Record<ModelKind, string> = { glb: 'GLB', gltf: 'glTF', fbx: 'FBX' }

function n(v: number): string { return v.toLocaleString('en-US') }

const bones = (count: number) => count === 1 ? msg`骨骼 1 根` : msg`骨骼 ${count} 根`
const clips = (count: number) => count === 1 ? msg`1 段` : msg`${count} 段`
const names = (items: LocalizedMessage | null) => items ? msg`：${items}` : ''
const omitted = (count: number) => count === 1 ? msg`还有 1 项未列出。` : msg`还有 ${count} 项未列出。`
const clipLabel = (name: string, i: number) => name || msg`动画 ${i + 1}（没有名字，用序号 ${i}）`

/** Agent summary of an animation file: 片段数与总时长、每段的名字、时长、帧数、骨骼数、配的模型. */
export function animationSummary(info: ModelInfo, name: string, modelName: string | null) {
  const anim = info.anim
  const labels = info.kind === 'fbx' ? info.fbx.clipLabels : info.gltf.clipLabels
  const rate = anim.frameRate ? msg` · ${anim.frameRate} 帧/秒` : ''
  return boundedSummary([
    msg`${name}：动画（${KIND_LABEL[info.kind]}）· ${clips(anim.clips.length)} · 共 ${totalDuration(anim.clips).toFixed(2)} 秒 · ${bones(animationBones(info))}${rate}`,
    {
      total: anim.clips.length, omitted,
      item(i) {
        const c = anim.clips[i]!
        const frames = c.frames === 1 ? msg`1 帧` : msg`${c.frames} 帧`
        return msg`片段 ${clipLabel(labels[i]!, i)}：${c.duration.toFixed(2)} 秒 · ${frames}`
      }
    },
    modelName ? msg`配的模型：${modelName}` : msg`没有配模型（查看时只画骨骼）`
  ], omitted(anim.clips.length))
}

export function animationSummaryText(info: ModelInfo, name: string, modelName: string | null): string {
  return animationSummary(info, name, modelName).source
}

/** Agent summary (builtin-plugins.md「Agent 摘要」): 面数、材质数、贴图清单与尺寸、骨骼数、动画片段名. */
export function modelSummary(info: ModelInfo, name: string) {
  const model = info.kind === 'fbx' ? info.fbx : info.gltf
  const triangles = model.triangles === 1 ? msg`1 面` : msg`${n(model.triangles)} 面`
  const vertices = model.vertices === 1 ? msg`1 顶点` : msg`${n(model.vertices)} 顶点`
  const meshes = model.meshes === 1 ? msg`1 个网格` : msg`${model.meshes} 个网格`
  const separator = msg`、`
  const lines: SummaryPart[] = [
    msg`${name}：3D 模型（${KIND_LABEL[info.kind]}）· ${triangles} · ${vertices} · ${meshes}`,
    {
      total: model.materials, separator, omitted,
      item: i => model.materialLabels[i] || msg`材质 ${i + 1}`,
      line: items => model.materials === 1 ? msg`材质 1 个${names(items)}` : msg`材质 ${model.materials} 个${names(items)}`
    },
    {
      total: model.textures, separator, omitted,
      item(i) {
        if (info.kind === 'fbx') {
          const t = info.fbx.textureList[i]!
          return joinMessages([t.slot, t.width ? ` ${t.width}×${t.height}` : '', t.embedded ? msg`（打包在文件内）` : ''], '')
        }
        const im = info.gltf.images[i]!
        const label = im.slot ?? msg`图像 ${im.index + 1}`
        const size = im.width ? ` ${im.width}×${im.height}` : ''
        const use = im.use ? msg`（${im.useI18n ?? im.use}）` : ''
        return joinMessages([label, size, use], '')
      },
      line(items) {
        if (!items) return model.textures === 1 ? msg`贴图 1 张` : msg`贴图 ${model.textures} 张`
        return model.textures === 1 ? msg`贴图 1 张：${items}` : msg`贴图 ${model.textures} 张：${items}`
      }
    },
    {
      total: model.animations, separator, omitted,
      item: i => clipLabel(model.clipLabels[i]!, i),
      line: items => msg`${bones(model.bones)}；动画 ${clips(model.animations)}${names(items)}`
    }
  ]
  if (info.kind === 'fbx' && !info.fbx.complete) lines.push(msg`（文件过大或部分数据读不出来，以上计数不完整）`)
  if (info.kind !== 'fbx' && info.size) lines.push(msg`包围盒 ${info.size.x.toFixed(2)} × ${info.size.y.toFixed(2)} × ${info.size.z.toFixed(2)} m`)
  return boundedSummary(lines, omitted(model.materials + model.textures + model.animations))
}

export function summaryText(info: ModelInfo, name: string): string { return modelSummary(info, name).source }
