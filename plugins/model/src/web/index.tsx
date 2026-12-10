/**
 * bowerbird.model — web part: the 3D viewer, the grid cell with its hover turntable, the browser-rendered
 * thumbnail and summary picture (ADR-025), `bb render` (ADR-077; frames streamed one by one, a scene as its file
 * says), and the compare views for model · model and
 * model · image — all drawn with LookDev presets (ADR-075). The `animation` format (clips without a mesh,
 * ADR-086) uses the same viewer, cell and renders; it has no compare view of its own (the shell puts two viewers
 * side by side).
 */
import { defineWebPlugin, type FormatView } from '@bowerbird/plugin-sdk/web'
import type { AssetDetail } from '@bowerbird/schema'
import { CandidateViewer } from './viewer/CandidateViewer'
import { ModelViewer } from './viewer/Viewer'
import { ModelGridCell } from './GridCell'
import { ModelCompareView } from './compare/CompareView'
import { compareModes } from './lib/compare-modes'
import { renderSummary, renderThumbnail } from './thumbnail'
import { renderModel, renderModelSequence, renderModelStream } from './render'
import { inLocale, t, type T } from './i18n'
import { animationBadgeText, modelBadge, sceneBadgeText, sizeCheckView } from './lib/check'
import { SIZE_CHECK } from '../shared/size'
import { FORMAT_ANIMATION, FORMAT_MODEL, type ClipInfo } from '../shared/anim'
import { FORMAT_SCENE } from '../shared/scene/format'

/**
 * Every tech key the plugin writes (builtin-plugins.md「提取的技术信息」), labelled, in the prototype's order
 * (compare.js `rows`: 三角面, 顶点, 材质, 贴图, 包围盒, 动画), so the inspector and the compare table never show a raw key.
 */
const TECH_KEYS = [
  'triangles', 'vertices', 'meshes', 'materials', 'textures', 'maxTextureSize', 'bones',
  'boundsX', 'boundsY', 'boundsZ', 'animations', 'hasUV', 'hasNormals', 'hasVertexColors', 'vertexColorSets'
] as const

/** The compare table's labels in the page language (the shell reads them when it draws the table). */
export function techLabels(tr: T = t): Record<string, string> {
  return Object.fromEntries(TECH_KEYS.map(k => [k, tr(`tech.${k}`)]))
}

/**
 * The inspector's「技术信息」as the prototype writes it (flows.js `techRows`): 三角面, 材质, 贴图「3 张 · 最大 1024」,
 * 动画「1 段 · open」. Clip names come from the extraction's analysis; without them the count alone.
 */
export function modelTechRows(asset: AssetDetail, tr: T): Array<[string, string]> | null {
  const tech = asset.tech
  if (typeof tech.triangles !== 'number') return null
  const n = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-US') : '—')
  const textures = typeof tech.textures === 'number' ? tech.textures : 0
  const clips = typeof tech.animations === 'number' ? tech.animations : 0
  const names = (asset.analysis?.['bowerbird.model']?.clipNames as unknown)
  const clipNames = Array.isArray(names) ? names.filter((x): x is string => typeof x === 'string' && !!x) : []
  return [
    [tr('tech.triangles'), n(tech.triangles)],
    [tr('tech.materials'), n(tech.materials)],
    [tr('tech.textures'), textures > 0 ? tr('tech.row.textures', { n: textures, size: typeof tech.maxTextureSize === 'number' ? String(tech.maxTextureSize) : '—' }) : tr('tech.row.none')],
    [tr('tech.animations'), clips > 0 ? (clipNames.length ? tr('tech.row.anim', { n: clips, names: clipNames.join(tr('tech.row.sep')) }) : tr('tech.row.animN', { n: clips })) : tr('tech.row.none')]
  ]
}

export const modelFormat: FormatView = {
  Viewer: ModelViewer,
  CandidateViewer,
  Compare: ModelCompareView,
  compareModes: (left, right) => compareModes(left, right),
  GridCell: ModelGridCell,
  renderThumbnail,
  renderSummary,
  render: renderModel,
  renderSequence: renderModelSequence,
  renderStream: renderModelStream,
  get techLabels() { return techLabels() },
  formatBadge: (badge, locale) => modelBadge(badge, inLocale(locale)),
  techRows: (asset, locale) => modelTechRows(asset, inLocale(locale)),
  intro: locale => inLocale(locale)('intro')
}

/** The inspector's rows for an animation: 片段「3 段」, 时长, 帧率, 骨骼, then one row a clip (name · seconds · frames). */
export function animationTechRows(asset: AssetDetail, tr: T): Array<[string, string]> | null {
  const tech = asset.tech
  if (typeof tech.animations !== 'number') return null
  const rows: Array<[string, string]> = [[tr('tech.animations'), tr('tech.row.clips', { n: tech.animations })]]
  if (typeof tech.duration === 'number') rows.push([tr('tech.duration'), tr('tech.row.seconds', { s: tech.duration.toFixed(2) })])
  if (typeof tech.frameRate === 'number') rows.push([tr('tech.frameRate'), tr('tech.row.fps', { n: tech.frameRate })])
  if (typeof tech.bones === 'number') rows.push([tr('tech.bones'), tech.bones.toLocaleString('en-US')])
  const clips = asset.analysis?.['bowerbird.model']?.clips as unknown
  if (Array.isArray(clips)) {
    for (const c of clips as Array<Partial<ClipInfo>>) {
      if (typeof c?.name !== 'string' || typeof c.duration !== 'number') continue
      rows.push([c.name, typeof c.frames === 'number' ? tr('tech.row.clip', { s: c.duration.toFixed(2), n: c.frames }) : tr('tech.row.seconds', { s: c.duration.toFixed(2) })])
    }
  }
  return rows
}

const ANIMATION_TECH_KEYS = ['animations', 'duration', 'frameRate', 'bones'] as const

export const animationFormat: FormatView = {
  Viewer: ModelViewer,
  GridCell: ModelGridCell,
  renderThumbnail,
  renderSummary,
  render: renderModel,
  renderSequence: renderModelSequence,
  renderStream: renderModelStream,
  get techLabels() { return Object.fromEntries(ANIMATION_TECH_KEYS.map(k => [k, t(`tech.${k}`)])) },
  formatBadge: (badge, locale) => animationBadgeText(badge, inLocale(locale)),
  techRows: (asset, locale) => animationTechRows(asset, inLocale(locale)),
  intro: locale => inLocale(locale)('intro.anim')
}

export function sceneTechRows(asset: AssetDetail, tr: T): Array<[string, string]> | null {
  const tech = asset.tech
  if (typeof tech.items !== 'number') return null
  const rows: Array<[string, string]> = [
    [tr('tech.items'), String(tech.items)],
    [tr('tech.cameras'), String(typeof tech.cameras === 'number' ? tech.cameras : 0)]
  ]
  if (typeof tech.coordinates === 'string') rows.push([tr('tech.coordinates'), tech.coordinates])
  return rows
}

const SCENE_TECH_KEYS = ['items', 'models', 'cameras', 'coordinates'] as const

export const sceneFormat: FormatView = {
  Viewer: ModelViewer,
  Compare: ModelCompareView,
  compareModes: (left, right) => compareModes(left, right),
  GridCell: ModelGridCell,
  renderThumbnail,
  renderSummary,
  render: renderModel,
  renderSequence: renderModelSequence,
  renderStream: renderModelStream,
  get techLabels() { return Object.fromEntries(SCENE_TECH_KEYS.map(k => [k, t(`tech.${k}`)])) },
  formatBadge: (badge, locale) => sceneBadgeText(badge, inLocale(locale)),
  techRows: (asset, locale) => sceneTechRows(asset, inLocale(locale)),
  intro: locale => inLocale(locale)('intro.scene')
}

export default defineWebPlugin({
  formats: { [FORMAT_MODEL]: modelFormat, [FORMAT_ANIMATION]: animationFormat, [FORMAT_SCENE]: sceneFormat },
  validators: { [SIZE_CHECK]: sizeCheckView }
})
