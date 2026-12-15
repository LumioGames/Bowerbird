import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '标题：{0}': 'The title is “{0}”.',
  '目标尺寸：{0} × {1} × {2} m（宽 × 高 × 深）': 'The target size is {0} × {1} × {2} m (width × height × depth).'
}

export const msg = createMessageTag(en)
