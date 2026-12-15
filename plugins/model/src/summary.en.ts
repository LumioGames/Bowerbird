import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '、': ', ',
  '：{0}': ' ({0})',
  '还有 1 项未列出。': '1 more entry is not listed.',
  '还有 {0} 项未列出。': '{0} more entries are not listed.',
  '1 面': '1 triangle',
  '{0} 面': '{0} triangles',
  '1 顶点': '1 vertex',
  '{0} 顶点': '{0} vertices',
  '1 个网格': '1 mesh',
  '{0} 个网格': '{0} meshes',
  '{0}：3D 模型（{1}）· {2} · {3} · {4}': '{0} is a 3D model ({1}) with {2}, {3} and {4}.',
  '材质 1 个{0}': 'It has 1 material{0}.',
  '材质 {0} 个{1}': 'It has {0} materials{1}.',
  '贴图 0 张': 'It uses 0 textures.',
  '贴图 1 张：{0}': 'It uses 1 texture: {0}.',
  '贴图 {0} 张：{1}': 'It uses {0} textures: {1}.',
  '图像 {0}': 'Image {0}',
  '（打包在文件内）': ' (embedded)',
  '（{0}）': ' ({0})',
  '骨骼 1 根': '1 bone',
  '骨骼 {0} 根': '{0} bones',
  '1 段': '1 animation clip',
  '{0} 段': '{0} animation clips',
  '{0}；动画 {1}{2}': 'It has {0} and {1}{2}.',
  '包围盒 {0} × {1} × {2} m': 'The bounding box measures {0} × {1} × {2} m.',
  '（文件过大或部分数据读不出来，以上计数不完整）': 'These counts are incomplete because the file is too large or some data could not be read.',
  ' · {0} 帧/秒': ' at {0} fps',
  '{0}：动画（{1}）· {2} · 共 {3} 秒 · {4}{5}': '{0} is an animation ({1}) with {4} and {2} totaling {3} s{5}.',
  '1 帧': '1 frame',
  '{0} 帧': '{0} frames',
  '片段 {0}：{1} 秒 · {2}': 'The {0} clip lasts {1} s and has {2}.',
  '配的模型：{0}': 'The paired model is {0}.',
  '没有配模型（查看时只画骨骼）': 'No model is paired. The viewer shows only the skeleton.'
}

export const msg = createMessageTag(en)
