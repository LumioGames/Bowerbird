import { createMessageTag } from '@bowerbird/schema'

export const en = {
  '找不到这个地址': 'Address not found.',
  '找不到这个资源': 'Resource not found.',
  '请求内容不合法：{0}': 'Invalid request. {0}',
  '服务内部错误，详情见运行日志': 'The server ran into an error. See the server log for details.',

  '主机名不被允许：请用 localhost、本机地址或允许列表里的地址访问': 'This host name is not allowed. Use localhost, an address on this computer, or an address on the allowlist.',
  '请求来源不被允许': 'The request origin is not allowed.',
  '请求被拒绝': 'Request denied.',
  '执行者格式不对：应为 user:<名称> 或 agent:<名称>': 'Invalid actor format. Use user:<name> or agent:<name>.',
  '警告：任何能访问这个地址的人，都能读写整个资产库，也能在这台电脑上安装插件、运行程序。': 'Warning: Anyone who can reach this address can read and write the whole library. They can also install plugins and run programs on this computer.',
  'Bowerbird 没有登录功能。只在可信的局域网里打开，不要直接暴露到公网。': 'Bowerbird has no login. Only open it on a trusted local network and never expose it directly to the internet.',
  '现在的地址：{0}': 'Current address: {0}',

  '这个操作只在服务所在的电脑上执行，只接受那台电脑发来的请求': 'This operation runs only on the computer running Bowerbird. Only requests from that computer are accepted.',
  '浏览文件夹只在服务所在的电脑上可用；从其他电脑请直接输入路径': 'You can only browse folders on the computer running Bowerbird. On other computers, enter the path directly.',
  '要给出完整的文件夹路径：{0}': 'Enter the full path to the folder “{0}”.',
  '找不到这个文件夹：{0}': 'Folder “{0}” not found.',
  '这不是文件夹：{0}': '“{0}” is not a folder.',
  '读不了这个文件夹（没有权限）：{0}': 'You do not have permission to read the folder “{0}”.',
  '{0} 已经存在，里面有内容；换一个名称': '“{0}” already exists and is not empty. Choose a different name.',
  '文件不存在': 'File not found.',
  '请求的范围超出了文件大小': 'The requested range is outside the file.',

  '请求内容不合法：需要 multipart/form-data': 'Invalid request. Use multipart/form-data.',
  '上传的文件太大': 'The uploaded file is too large.',
  '请求内容不合法：{0} 不是合法的 JSON': 'Invalid request. The {0} field must contain valid JSON.',
  '请求内容不合法：需要上传文件，或给出资产库内的路径 path': 'Invalid request. Upload a file or use the path field to specify a file inside the library.',
  '请求内容不合法：需要上传文件': 'Invalid request. Upload a file.',
  '请求内容不合法：需要图片 image': 'Invalid request. Upload an image in the image field.',
  '请求内容不合法：需要 tag，或 all: true': 'Invalid request. Provide the tag field or set all to true.',
  '请求内容不合法：表单只用来下载压缩包，导出到目录请用 JSON 请求': 'Invalid request. Forms can only be used to download a zip file. Use a JSON request to export to a folder.',
  '导出到目录只在服务所在的电脑上执行；从其他电脑请下载压缩包': 'You can only export to a folder on the computer running Bowerbird. On other computers, download the zip file.',
  '请求内容不合法：dir 必须是绝对路径': 'Invalid request. The dir field must be an absolute path.',

  '还没有资产库': 'There is no library yet.',
  '还没有缩略图': 'There is no thumbnail yet.',
  '这个位置名没有对应的资产': 'No asset matches this slot name.',
  '包内没有这个文件': 'This file is missing from the bundle.',
  '这个插件没有网页模块': 'This plugin has no web module.',
  '插件没有登记这个接口': 'The plugin has not registered this endpoint.',
  '这个版本的内核还不能启用或禁用插件': 'This version of the kernel cannot enable or disable plugins yet.',
  '当前内核版本不支持插件诊断': 'This version of the kernel does not support plugin diagnostics.',
  '这个版本的内核还不支持插件动作': 'This version of the kernel does not yet support plugin actions.',
  '这个版本的内核还不支持动态参数 Schema': 'This version of the kernel does not yet support dynamic parameter schemas.',
  '这个版本的内核还不支持候选池': 'This version of the kernel does not yet support candidate pools.',
  '这个版本的内核还不支持候选文件流': 'This version of the kernel does not yet support streaming candidate files.',
  '这个版本的内核还不支持挑选候选': 'This version of the kernel does not yet support picking candidates.',
  '这个版本的内核还不支持清理候选': 'This version of the kernel does not yet support clearing candidates.',
  '这个版本的内核还不支持列出和删除画布': 'This version of the kernel does not yet support listing and deleting canvases.',
  '这个版本的内核还不支持画布草稿': 'This version of the kernel does not yet support canvas drafts.'
}

export const msg = createMessageTag(en)
