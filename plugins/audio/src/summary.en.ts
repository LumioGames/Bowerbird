import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '{0} 秒': '{0} s',
  '单声道': 'is mono',
  '立体声': 'is stereo',
  '{0} 声道': 'has {0} channels',
  '{0} 位，{1}': '{0}-bit {1}',
  '音频 {0}，{1}，{2}，{3}，{4}{5}。': 'The audio lasts {0}. It {1} at {2} ({3}). {4}{5}.',
  '响度 {0} LUFS': 'Loudness is {0} LUFS',
  '响度低于门限': 'Loudness is below the threshold',
  '，峰值 {0} dBFS': '. The peak is {0} dBFS',
  '有 1 处削波。': ' Clipping occurs at 1 point.',
  '有 {0} 处削波。': ' Clipping occurs at {0} points.'
}

export const msg = createMessageTag(en)
