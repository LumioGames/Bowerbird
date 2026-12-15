import { createMessageTag } from './messages.js'

export const en = {
  '成品的文件名「{0}」不对：只能是一个文件名，不能为空，不能有 /、\\ 或 ..': 'Invalid product file name “{0}”. Use a single, nonempty file name without /, \\ or ..',
  '{0}：没有登记上': 'Could not register {0}.',
  '{0}：{1}': '{0}: {1}'
}

export const msg = createMessageTag(en)
