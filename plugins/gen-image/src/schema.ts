/**
 * Dynamic parameter schema builder strictly aligned with real model APIs (ADR-105):
 * - OpenAI gpt-image-2.6-sunburst / gpt-image-2.6-flare: quality (auto..max), complexity (low/medium/high),
 *   size (presets + custom WxH), background, output_format (png/jpeg/webp/gif), output_compression, markup;
 *   NO input_fidelity, NO API reference role field, NO CFG/Seed/negativePrompt/weights.
 * - OpenAI gpt-image-1.5: quality (auto..high), input_fidelity (high/low on edits only), NO complexity/custom size.
 * - Diffusion (flux/sdxl/sd3/comfy): CFG, Seed, negativePrompt, per-reference adapter weights, mask Denoise.
 * - Gemini / Imagen: native multimodal prompt-ref without fake weights or CFG/Seed.
 * - Nano Banana 3 (`gemini-nano-banana-3`, ADR-110): 14 aspect ratios, size tiers 1K..8K, background, thinking level
 *   (the form's complexity), masked local edit; NO pixel size, quality, moderation, webp/gif or markup layer.
 */
import type { DynamicParamSchema } from '@bowerbird/schema'
import type { DynamicParamQuery } from '@bowerbird/plugin-sdk'
import manifest from '../package.json' with { type: 'json' }
import { isGptImage15, isGptImage26 } from '@bowerbird/pipeline-kit'
import { IMAGE_KIND_PRESETS } from './presets.js'
import { isNanoBanana3, NANO_BANANA_ASPECTS, NANO_BANANA_RES } from './nano-banana.js'

export interface ImageGatewayProfile {
  id: string
  name: string
  protocol: 'openai-images' | 'openai-compatible' | 'google-gemini' | 'diffusion-http'
  baseUrl: string
  apiKey?: string
  models: string[]
}

export function isDiffusionModel(model: string, profile?: ImageGatewayProfile): boolean {
  if (profile?.protocol === 'diffusion-http') return true
  return /flux|sdxl|sd3|comfy/i.test(model)
}

export function isGeminiModel(model: string, profile?: ImageGatewayProfile): boolean {
  if (profile?.protocol === 'google-gemini') return true
  return /gemini|imagen/i.test(model)
}

export function allModelIds(profiles: ImageGatewayProfile[]): string[] {
  const seen = new Set<string>()
  for (const p of profiles) for (const m of p.models ?? []) if (m.trim()) seen.add(m.trim())
  return [...seen]
}

export function findProfileForModel(profiles: ImageGatewayProfile[], modelId: string, defaultProfileId?: string): ImageGatewayProfile | undefined {
  return profiles.find(p => p.id === defaultProfileId && p.models?.includes(modelId))
    ?? profiles.find(p => (p.models ?? []).includes(modelId))
    ?? profiles.find(p => p.id === defaultProfileId)
    ?? profiles[0]
}

export const DEFAULT_COUNT = 4

export function buildDynamicImageSchema(
  query: DynamicParamQuery,
  profiles: ImageGatewayProfile[],
  defaultModel = 'gpt-image-2.6-sunburst'
): DynamicParamSchema {
  const models = allModelIds(profiles)
  const model = query.modelId && models.includes(query.modelId) ? query.modelId : (query.modelId || defaultModel)
  const profile = findProfileForModel(profiles, model)
  const isEdit = query.inputCount > 0 || query.inputKinds.includes('image')
  const isDiff = isDiffusionModel(model, profile)
  const is26 = !isDiff && isGptImage26(model)
  const is15 = !isDiff && isGptImage15(model)
  const isGem = !isDiff && !is26 && !is15 && isGeminiModel(model, profile)

  const kindKeys = Object.keys(IMAGE_KIND_PRESETS)
  const sizes = is15 ? ['1024x1024', '1536x1024', '1024x1536'] : [...new Set(kindKeys.map(key => IMAGE_KIND_PRESETS[key]!.defaultSize))]
  const kindNames = kindKeys.map(k => IMAGE_KIND_PRESETS[k]!.label)

  const properties: Record<string, unknown> = {
    model: {
      type: 'string',
      title: '模型',
      enum: models.length ? models : ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-1.5'],
      default: model
    },
    prompt: {
      type: 'string',
      title: '提示词',
      'x-widget': 'textarea',
      'x-placeholder': isEdit ? '用 @图1 / @图2 描述各输入图用途及预期画面…' : '描述主体、风格、材质与构图…'
    },
    kind: {
      type: 'string',
      title: '美术类型',
      enum: kindKeys,
      enumNames: kindNames,
      default: 'concept',
      'x-defaults': Object.fromEntries(kindKeys.map(key => {
        const preset = IMAGE_KIND_PRESETS[key]!
        return [key, { size: preset.defaultSize, background: preset.defaultBackground }]
      }))
    },
    n: {
      type: 'integer',
      title: '数量 (n)',
      enum: [1, 2, 4],
      enumNames: ['×1', '×2', '×4'],
      'x-widget': 'segmented',
      default: DEFAULT_COUNT
    }
  }

  if (isDiff) {
    properties.size = {
      type: 'string',
      title: '尺寸',
      enum: [...sizes, '2048x1536'],
      default: IMAGE_KIND_PRESETS.concept!.defaultSize
    }
    const negative = '模糊, 水印, 透视畸变'
    properties.negativePrompt = {
      type: 'string',
      title: '负向提示词',
      default: negative,
      'x-defaultI18n': { source: negative, translations: { en: manifest.bowerbird.l10n.en[negative] } }
    }
    properties.cfg = {
      type: 'number',
      title: 'CFG',
      minimum: 1,
      maximum: 15,
      default: 7.0
    }
    properties.seed = {
      type: 'integer',
      title: 'Seed',
      description: '留空时每次随机生成 Seed'
    }
    properties.denoise = {
      type: 'number',
      title: '重绘幅度 (Denoise)',
      minimum: 0.1,
      maximum: 1.0,
      default: 0.65
    }
    return {
      schema: { type: 'object', properties, required: ['prompt'] },
      endpointLabel: 'Diffusion',
      refControlMode: 'adapter-weight',
      editMaskMode: 'mask-denoise'
    }
  }

  if (isGem && isNanoBanana3(model)) {
    properties.aspect = {
      type: 'string',
      title: '画幅 (aspect_ratio)',
      enum: ['auto', ...NANO_BANANA_ASPECTS],
      enumNames: [isEdit ? '自动（按美术类型，否则跟输入图）' : '自动（按美术类型，否则 1:1）', ...NANO_BANANA_ASPECTS],
      default: 'auto'
    }
    properties.res = {
      type: 'string',
      title: '清晰度 (image_size)',
      enum: [...NANO_BANANA_RES],
      enumNames: NANO_BANANA_RES.map(r => r.toUpperCase()),
      'x-widget': 'segmented',
      default: '1k'
    }
    properties.background = {
      type: 'string',
      title: '背景 (background)',
      enum: ['auto', 'opaque', 'transparent'],
      enumNames: ['auto', '不透明', '透明'],
      'x-widget': 'segmented',
      default: IMAGE_KIND_PRESETS.concept!.defaultBackground
    }
    properties.complexity = {
      type: 'string',
      title: '思考深度 (thinking_level)',
      enum: ['low', 'medium', 'high'],
      enumNames: ['minimal', 'medium', 'high'],
      'x-widget': 'segmented',
      default: 'medium'
    }
    if (isEdit) {
      properties.compositeOutsideMask = {
        type: 'boolean',
        title: '锁定遮罩外原图像素',
        description: '使用局部遮罩编辑时，只保留遮罩内和紧贴遮罩一圈的新像素（按 1024 边长约 32 像素，向外淡出），更远处与原图逐像素一致',
        default: true
      }
    }
    return {
      schema: { type: 'object', properties, required: ['prompt'] },
      endpointLabel: 'Interactions',
      refControlMode: 'prompt-ref',
      editMaskMode: 'alpha-mask',
      hints: {
        size: '不按像素定尺寸：画幅 14 种 × 清晰度 1K / 2K / 4K / 8K；固定出 PNG',
        refs: 'API 无 role 字段，仅附输入图并在提示词中以 @图1 / @图2 说明用途',
        mask: '局部编辑时画幅跟底图走；底图必须完全不透明，改出来的图也不是透明底；没有标注图层（markup）'
      }
    }
  }

  if (isGem) {
    const imagen = /^imagen-/i.test(model)
    properties.aspect = { type: 'string', title: '画幅', enum: ['1:1', '3:4', '4:3', '9:16', '16:9'], default: '1:1' }
    return { schema: { type: 'object', properties, required: ['prompt'] }, endpointLabel: imagen ? 'Imagen' : 'Gemini',
      refControlMode: imagen ? 'none' : 'prompt-ref', editMaskMode: 'none' }
  }

  // Multimodal APIs (OpenAI gpt-image-2.6 / 1.5 & Google Gemini/Imagen)
  properties.size = {
    type: 'string',
    title: '尺寸 (size)',
    enum: ['auto', ...sizes, ...(is26 ? ['custom'] : [])],
    enumNames: ['auto', ...sizes, ...(is26 ? ['自定义 宽x高'] : [])],
    default: IMAGE_KIND_PRESETS.concept!.defaultSize
  }
  if (is26) {
    properties.customSize = {
      type: 'string',
      title: '自定义尺寸',
      'x-placeholder': '2048x1536',
      'x-showWhen': { size: 'custom' },
      default: '2048x1536'
    }
  }

  if (!isGem) {
    properties.quality = {
      type: 'string',
      title: '质量 (quality)',
      enum: is26 ? ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] : ['auto', 'low', 'medium', 'high'],
      default: 'auto'
    }
  }

  if (is26) {
    properties.complexity = {
      type: 'string',
      title: '复杂度 (complexity)',
      enum: ['low', 'medium', 'high'],
      'x-widget': 'segmented',
      default: 'high'
    }
  }

  properties.background = {
    type: 'string',
    title: '背景 (background)',
    enum: ['auto', 'opaque', 'transparent'],
    enumNames: ['auto', '不透明', '透明'],
    'x-widget': 'segmented',
    default: IMAGE_KIND_PRESETS.concept!.defaultBackground
  }

  properties.outputFormat = {
    type: 'string',
    title: '格式 (output_format)',
    enum: is26 ? ['png', 'jpeg', 'webp', 'gif'] : ['png', 'jpeg', 'webp'],
    default: 'png'
  }

  properties.outputCompression = {
    type: 'integer',
    title: '压缩 (compression)',
    minimum: 0,
    maximum: 100,
    'x-showWhen': { outputFormat: ['jpeg', 'webp'] },
    default: 85
  }

  if (is26) {
    properties.frameCount = {
      type: 'integer',
      title: 'GIF 帧数',
      minimum: 2,
      maximum: 16,
      'x-showWhen': { outputFormat: 'gif' },
      default: 9
    }
    properties.frameDurationMs = {
      type: 'integer',
      title: 'GIF 帧间隔 (ms)',
      minimum: 20,
      maximum: 2000,
      'x-showWhen': { outputFormat: 'gif' },
      default: 200
    }
    properties.moderation = {
      type: 'string',
      title: '审核档位',
      enum: ['auto', 'low'],
      default: 'auto'
    }
  }

  // Only gpt-image-1.5 supports input_fidelity on edits (2.6 explicitly omits it).
  if (is15 && isEdit) {
    properties.inputFidelity = {
      type: 'string',
      title: '输入保真 (1.5)',
      enum: ['high', 'low'],
      'x-widget': 'segmented',
      default: 'high'
    }
  }

  if (isEdit && !isGem) {
    properties.compositeOutsideMask = {
      type: 'boolean',
      title: '锁定遮罩外原图像素',
      description: '使用局部遮罩编辑时，仅羽化回贴遮罩内新像素，防止模型改动画面其余部分',
      default: true
    }
  }

  return {
    schema: { type: 'object', properties, required: ['prompt'] },
    endpointLabel: isGem ? 'Gemini' : (isEdit ? 'images.edit' : 'images.generate'),
    refControlMode: 'prompt-ref',
    editMaskMode: is26 ? 'markup-png' : 'alpha-mask',
    hints: is26 ? {
      size: '16 的倍数 · 比例 1:3~3:1 · 单边 ≤ 3840 · 总像素 ≤ 4K',
      refs: 'API 无 role 字段，仅附输入图并在提示词中以 @图1 / @图2 说明用途'
    } : undefined
  }
}
