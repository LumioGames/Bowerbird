import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '资产库正被另一个 Bowerbird 进程使用（进程 {0}）：{1}': 'Another Bowerbird process (PID {0}) is using the library at {1}.',
  '资产库不存在：{0}': 'Library not found: {0}.',
  '路径不合法：{0}': 'Invalid path: {0}.',
  '名称不合法：{0}': 'Invalid name: {0}.',
  '{0} 的记录文件读不出来，没有覆盖它': 'Bowerbird could not read the record file for {0} and left it unchanged.',
  '{0} 的记录刚被别处改过，请再试一次': 'The record for {0} just changed elsewhere. Try again.',
  '画布标识不合法：{0}': 'Invalid canvas ID: {0}.',
  '画布目录无效': 'The canvas folder is invalid.',
  '找不到画布 {0}': 'Canvas not found: {0}.',
  '以图搜图需要语义搜索插件，现在没有安装': 'Search by image requires a semantic search plugin. None is installed.',
  '这个插件需要更新版本的 Bowerbird（{0}.x），现在是 {1}': 'This plugin requires a newer version of Bowerbird ({0}.x). You are running {1}.',
  '这个插件是给旧版本 Bowerbird（{0}.x）写的，现在是 {1}，需要插件更新': 'This plugin was written for an older version of Bowerbird ({0}.x). You are running {1}. Update the plugin.',
  '找不到插件：{0}': 'Plugin not found: {0}.',
  '插件的 package.json 不是合法的 JSON': 'The plugin’s package.json file contains invalid JSON.',
  '清单不合法：{0}': 'The plugin manifest is invalid. {0}.',
  '；': '. '
}

export const msg = createMessageTag(en)
