import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '{0} 秒': '{0} s',
  '视频 {0}（{1}）': 'The video lasts {0} ({1})',
  '视频，时长未知': 'The video duration is unknown',
  '{0}×{1}': 'Its resolution is {0}×{1}',
  '{0} fps': 'Its frame rate is {0} fps',
  '编码 {0}': 'The codec is {0}',
  '编码未知': 'The codec is unknown',
  '有声音': 'The video has audio',
  '无声音': 'The video has no audio',
  '，': '. ',
  '{0}。': '{0}.'
}

export const msg = createMessageTag(en)
