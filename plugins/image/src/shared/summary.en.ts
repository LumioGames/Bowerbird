import { createMessageTag } from '@bowerbird/schema'

export const en = {
  'RGB 16 位': '16-bit RGB',
  '灰度': 'grayscale',
  '灰度 16 位': '16-bit grayscale',
  '带透明': 'has transparency',
  '不透明': 'is opaque',
  '图片 {0}，{1}，{2}{3}。': 'The {0} {1} image {2}{3}.',
  '；主色 {0}': '. The dominant color is {0}',
  '；主色 {0}、{1}': '. The dominant colors are {0} and {1}',
  '、': ', ',
  '动图，{0} 帧。': ' The animation has {0} frames.',
  '四视图，格子 {0}。': ' The turnaround sheet uses a {0}.',
  '{0} 行 {1} 列 · {2}': '{0}×{1} grid ({2})',
  '正面': 'front',
  '侧面': 'side',
  '背面': 'back',
  '顶面': 'top',
  '空': 'empty'
}

export const msg = createMessageTag(en)
