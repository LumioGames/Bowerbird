/**
 * Game art image generation presets incorporating verified prompt suffixes from the image generation workflow of an in-house game project
 * plus Bowerbird-native sketch & 2×2 turnaround presets.
 */
import type { ViewGrid } from '@bowerbird/schema'

export interface ImageKindPreset {
  id: string
  label: string
  defaultSize: string
  defaultBackground: 'auto' | 'opaque' | 'transparent'
  suffix: string
  views?: ViewGrid
  expectSeamless?: boolean
}

export const TURNAROUND_2X2: ViewGrid = {
  rows: 2,
  cols: 2,
  cells: ['front', 'side', 'back', 'top']
}

export const IMAGE_KIND_PRESETS: Record<string, ImageKindPreset> = {
  concept: {
    id: 'concept',
    label: '概念原画',
    defaultSize: '1536x1024',
    defaultBackground: 'opaque',
    suffix: ''
  },
  sketch: {
    id: 'sketch',
    label: '结构线稿',
    defaultSize: '1536x1024',
    defaultBackground: 'opaque',
    suffix: 'Clean black ink technical construction line art, orthographic proportion guidelines, no shading, no color fill, neutral off-white paper background.'
  },
  turnaround: {
    id: 'turnaround',
    label: '2×2 四视图',
    defaultSize: '1024x1024',
    defaultBackground: 'opaque',
    suffix: 'Orthographic turnaround sheet in an exact 2x2 grid: top-left front view, top-right side view, bottom-left back view, bottom-right top view. Consistent proportions and alignment across all four cells, neutral studio background.',
    views: TURNAROUND_2X2
  },
  texture: {
    id: 'texture',
    label: '无缝贴图',
    defaultSize: '1024x1024',
    defaultBackground: 'opaque',
    suffix: 'Seamless tileable texture, flat top-down orthographic view, even lighting, no vignette, no perspective, no large unique features, no objects crossing the edges, pattern continues identically across opposite edges.',
    expectSeamless: true
  },
  icon: {
    id: 'icon',
    label: '道具图标',
    defaultSize: '1024x1024',
    defaultBackground: 'transparent',
    suffix: 'A single centered object, isolated on a fully transparent background, no base or pedestal, no ground shadow, no text, clean edges, whole object inside the frame with a margin.'
  },
  sprite: {
    id: 'sprite',
    label: '全身精灵',
    defaultSize: '1024x1024',
    defaultBackground: 'transparent',
    suffix: 'A single full-body character or creature sprite, centered, entire figure inside the frame, isolated on a fully transparent background, no ground, no cast shadow, no text.'
  },
  decal: {
    id: 'decal',
    label: '贴花徽记',
    defaultSize: '1024x1024',
    defaultBackground: 'transparent',
    suffix: 'Flat decal artwork only, isolated on a fully transparent background, no skin, no body, no surface or wall behind it, no mockup, centered with a margin, clean edges.'
  },
  ui: {
    id: 'ui',
    label: 'UI 零件',
    defaultSize: '1536x1024',
    defaultBackground: 'transparent',
    suffix: 'A single flat UI element, centered, isolated on a fully transparent background, no text, no drop shadow outside the element, clean edges.'
  },
  vfx: {
    id: 'vfx',
    label: '半透明特效图',
    defaultSize: '1024x1024',
    defaultBackground: 'transparent',
    suffix: 'Visual effect sprite on a fully transparent background, soft translucent alpha falloff at the edges, no hard outline, no background, centered.'
  },
  portrait: {
    id: 'portrait',
    label: '角色立绘',
    defaultSize: '1024x1536',
    defaultBackground: 'opaque',
    suffix: ''
  },
  panorama: {
    id: 'panorama',
    label: '2:1 全景图',
    defaultSize: '2048x1024',
    defaultBackground: 'opaque',
    suffix: 'Equirectangular 360-degree panorama, 2:1 aspect ratio, horizon at the vertical center, left and right edges connect seamlessly.'
  },
  spritesheet: {
    id: 'spritesheet',
    label: '精灵表',
    defaultSize: '1024x1024',
    defaultBackground: 'transparent',
    suffix: 'Sprite sheet: identical frames evenly spaced in a strict grid, every frame the same size and the same character scale, nothing crossing cell borders, fully transparent background.'
  }
}

export function composeFullPrompt(basePrompt: string, opts: { kind?: string; grid?: string; styleAnchor?: string }): string {
  const parts = [basePrompt.trim()]
  const preset = opts.kind ? IMAGE_KIND_PRESETS[opts.kind] : undefined
  if (opts.kind === 'turnaround' && opts.grid === '1x4') {
    parts.push('Orthographic turnaround sheet in a single row. From left to right: front, side, back and top. Consistent proportions and alignment, neutral studio background.')
  } else if (preset?.suffix) parts.push(preset.suffix)
  if (opts.kind !== 'turnaround' && opts.grid && /^\d+x\d+$/.test(opts.grid)) {
    const [c, r] = opts.grid.split('x')
    parts.push(`Layout: exactly ${c} columns by ${r} rows (${Number(c) * Number(r)} frames).`)
  }
  if (opts.styleAnchor?.trim()) parts.push(opts.styleAnchor.trim())
  return parts
    .filter(Boolean)
    .map(p => (/[.!?。！？]$/.test(p) ? p : `${p}.`))
    .join(' ')
}
