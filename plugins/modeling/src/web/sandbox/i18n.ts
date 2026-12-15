/**
 * The words of the sandbox frame and its worker (sandbox/), merged into the plugin's dictionary by ../i18n.ts.
 * Chinese is the source; English must have every key, with the same placeholders (../__tests__/i18n.test.ts checks).
 * These are the sentences of the errors the sandbox itself gives (`ModelError.message`); the kernel words its own.
 */
export const ZH = {
  'sandbox.notLoaded': '已启用建模插件，但沙箱页面没有加载出来。请检查浏览器扩展或网络策略是否拦截了该页面，然后重试。',
  'sandbox.noWorker': '取不到沙箱 Worker 的代码（{detail}）：建模插件的安装可能不完整，重新安装后再运行一次。',
  'sandbox.timeout': '运行超时：{seconds} 秒内没有做完，已经停下。源里可能有死循环或太重的运算；确实要更久的话，在建模插件的设置里调大运行时限。',
  'sandbox.worker': '沙箱的 Worker 出错停下了（{detail}）：可能是内存不够，把源改轻一些再运行。',
  'sandbox.badResult': '沙箱回来的结果不完整，已经丢下：再运行一次；还是这样，就是建模插件出了问题。',
  'sandbox.restarted': '沙箱停止响应，已经重开：再运行一次。',
  'sandbox.cancelled': '这次运行已取消。',
  'sandbox.missingFiles': '取不到源里引用的这些文件，没有运行：{paths}。把它们放回资产库，或者改掉源里引用它们的地方。'
}

export const EN: Record<keyof typeof ZH, string> = {
  'sandbox.notLoaded': 'The sandbox page did not load. Check whether a browser extension or network policy blocked it, then try again.',
  'sandbox.noWorker': 'Could not read the sandbox worker ({detail}): the modeling plugin may be installed incompletely; reinstall it, then run again.',
  'sandbox.timeout': 'Run timed out: not done within {seconds} s, so it was stopped. The source may loop forever or do too much; if it really needs longer, raise the run time limit in the modeling plugin\'s settings.',
  'sandbox.worker': 'The sandbox worker failed ({detail}): it may have run out of memory; make the source lighter, then run again.',
  'sandbox.badResult': 'What came back from the sandbox was incomplete and was dropped: run again; if it happens again, the modeling plugin has a problem.',
  'sandbox.restarted': 'The sandbox stopped answering and was restarted: run again.',
  'sandbox.cancelled': 'This run was cancelled.',
  'sandbox.missingFiles': 'Could not read these files the source refers to, so nothing was run: {paths}. Put them back in the library, or change where the source refers to them.'
}
